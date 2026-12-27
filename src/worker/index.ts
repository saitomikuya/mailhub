import { and, eq, lt, ne, notInArray } from "drizzle-orm";
import { closeDb, getDb } from "@/db";
import { runMigrations } from "@/db/migrate";
import { closePubSub, subscribeEvents, type SyncRequestEvent } from "@/db/pubsub";
import { accounts, adminSessions } from "@/db/schema";
import { encryptJson } from "@/lib/crypto";
import { processFlagJobs } from "@/lib/mail/flags";
import { isAccountDueForSync } from "@/lib/mail/backoff";
import { ImapIdleManager } from "@/lib/mail/imap";
import { decodeCredentials, syncAccount } from "@/lib/mail/sync";
import { PASSIVE_PROVIDERS } from "@/lib/mail/providers";
import type { ImapCredentials } from "@/lib/mail/types";

const TICK_MS = Math.max(1_000, Number(process.env.WORKER_TICK_MS) || 10_000);
const RECONCILE_IDLE_MS = 60_000;
const SESSION_PRUNE_MS = 6 * 60 * 60_000;
const MAX_CONCURRENT_SYNCS = 5;

let shuttingDown = false;
let polling = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let idleTimer: ReturnType<typeof setInterval> | null = null;
let pruneTimer: ReturnType<typeof setInterval> | null = null;
let initialPruneTimer: ReturnType<typeof setTimeout> | null = null;

const idleManager = new ImapIdleManager(
  (accountId) => {
    console.log(`[worker] IMAP IDLE triggered sync for ${accountId}`);
    void syncAccount(accountId).catch((err) => {
      console.error(`[worker] IDLE sync error (${accountId}):`, err.message);
    });
  },
  async (accountId, updatedCreds, original) => {
    const db = getDb();
    const [box] = await db
      .select({ enc: accounts.credentialsEnc })
      .from(accounts)
      .where(eq(accounts.id, accountId));
    if (!box?.enc || JSON.stringify(decodeCredentials(box.enc)) !== JSON.stringify(original)) return;
    await db
      .update(accounts)
      .set({
        credentialsEnc: encryptJson(updatedCreds),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(accounts.id, accountId),
          eq(accounts.credentialsEnc, box.enc),
          ne(accounts.status, "paused"),
        ),
      );
  },
);

async function pruneExpiredSessions(): Promise<void> {
  if (shuttingDown) return;
  try {
    const db = getDb();
    const deleted = await db
      .delete(adminSessions)
      .where(lt(adminSessions.expiresAt, new Date()))
      .returning({ id: adminSessions.id });
    if (deleted.length > 0) {
      console.log(`[worker] pruned ${deleted.length} expired admin sessions`);
    }
  } catch (err) {
    console.error("[worker] session prune error:", err instanceof Error ? err.message : err);
  }
}

async function pollDueAccounts(): Promise<void> {
  if (shuttingDown || polling) return;
  polling = true;
  try {
    const db = getDb();
    const rows = await db
      .select({
        id: accounts.id,
        provider: accounts.provider,
        status: accounts.status,
        syncIntervalSec: accounts.syncIntervalSec,
        lastSyncAt: accounts.lastSyncAt,
        updatedAt: accounts.updatedAt,
        lastError: accounts.lastError,
      })
      .from(accounts)
      .where(notInArray(accounts.provider, [...PASSIVE_PROVIDERS]));

    const now = Date.now();
    const due = rows.filter((acc) => isAccountDueForSync(acc, now));

    if (due.length === 0) return;

    let cursor = 0;
    const workerCount = Math.min(MAX_CONCURRENT_SYNCS, due.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!shuttingDown) {
        const index = cursor;
        cursor += 1;
        if (index >= due.length) break;
        const acc = due[index];
        try {
          const res = await syncAccount(acc.id);
          if (res.inserted > 0) {
            console.log(`[worker] synced ${acc.id}: +${res.inserted} new (fetched ${res.fetched})`);
          }
        } catch (err) {
          console.error(`[worker] sync failed for ${acc.id}:`, err instanceof Error ? err.message : err);
        }
      }
    });

    await Promise.allSettled(workers);
  } finally {
    polling = false;
  }
}

async function reconcileImapIdle(): Promise<void> {
  if (shuttingDown) return;
  const db = getDb();
  const imapRows = await db
    .select({
      id: accounts.id,
      status: accounts.status,
      credentialsEnc: accounts.credentialsEnc,
    })
    .from(accounts)
    .where(eq(accounts.provider, "imap"));

  const active: Array<{ id: string; credentials: ImapCredentials }> = [];
  for (const row of imapRows) {
    if (row.status === "paused" || !row.credentialsEnc) continue;
    try {
      const creds = decodeCredentials(row.credentialsEnc);
      if (creds?.type === "imap") {
        active.push({ id: row.id, credentials: creds });
      }
    } catch {
      // skip invalid credentials
    }
  }
  idleManager.reconcile(active);
}

async function main(): Promise<void> {
  console.log("[worker] starting MailHub sync worker...");

  if (process.env.AUTO_MIGRATE !== "false") {
    await runMigrations();
  }

  const unsubscribe = subscribeEvents("sync_request", (payload) => {
    try {
      const evt = JSON.parse(payload) as SyncRequestEvent;
      if (evt.accountId) {
        console.log(`[worker] received sync_request for ${evt.accountId}`);
        void syncAccount(evt.accountId).catch((err) => {
          console.error(`[worker] on-demand sync error (${evt.accountId}):`, err.message);
        });
      }
    } catch {
      // ignore malformed event
    }
  });

  let flagsRunning = false;
  const flagTimer = setInterval(() => {
    if (flagsRunning || shuttingDown) return;
    flagsRunning = true;
    void processFlagJobs()
      .catch(() => console.error("[worker] failed to process pending flags"))
      .finally(() => {
        flagsRunning = false;
      });
  }, 2500);

  await reconcileImapIdle();
  void pollDueAccounts().catch(() => console.error("[worker] initial poll failed"));

  pollTimer = setInterval(() => {
    void pollDueAccounts().catch((err) => console.error("[worker] poll error:", err));
  }, TICK_MS);

  idleTimer = setInterval(() => {
    void reconcileImapIdle().catch((err) => console.error("[worker] idle reconcile error:", err));
  }, RECONCILE_IDLE_MS);

  initialPruneTimer = setTimeout(() => {
    void pruneExpiredSessions();
  }, 30_000);
  initialPruneTimer.unref?.();

  pruneTimer = setInterval(() => {
    void pruneExpiredSessions();
  }, SESSION_PRUNE_MS);
  pruneTimer.unref?.();

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[worker] received ${signal}, shutting down...`);
    clearInterval(flagTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (idleTimer) clearInterval(idleTimer);
    if (pruneTimer) clearInterval(pruneTimer);
    if (initialPruneTimer) clearTimeout(initialPruneTimer);
    unsubscribe();
    idleManager.stopAll();
    await closePubSub();
    await closeDb();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch(async (err) => {
  console.error("[worker] fatal startup error:", err);
  await closeDb();
  process.exit(1);
});
