import { randomUUID } from "node:crypto";
import { statfs } from "node:fs/promises";
import { Client } from "pg";
import { and, asc, eq, lt, lte, isNull, or, sql } from "drizzle-orm";
import {
  closeDb,
  getDb,
  getPool,
  getDatabaseUrl,
  withAccountLock,
  withSyncSlot,
  type AccountLock,
} from "@/db";
import { runMigrations } from "@/db/migrate";
import { closePubSub, subscribeEvents, type SyncRequestEvent } from "@/db/pubsub";
import { accounts, adminSessions } from "@/db/schema";
import { getDataDir } from "@/lib/storage";
import { processFlagJobs } from "@/lib/mail/flags";
import { CapacityControl, sampleHost } from "@/lib/mail/host-pressure";
import { isPermanentAuthError } from "@/lib/mail/backoff";
import { ImapIdleManager } from "@/lib/mail/imap";
import { withProvider } from "@/lib/mail/provider-policy";
import { credentialGuard, decodeCredentials, syncAccount, providerFailure } from "@/lib/mail/sync";
import {
  claimSync,
  renewLease,
  finishSync,
  requestSync,
  reconcileQueue,
  pruneSyncHistory,
  type Claim,
} from "@/lib/mail/queue";
import type { ImapCredentials } from "@/lib/mail/types";

const tick = Math.max(1000, Number(process.env.WORKER_TICK_MS) || 10000);
const id = randomUUID();
let stopping = false;
let leader: Client | null = null;
const tasks = new Set<Promise<void>>();
const timers: ReturnType<typeof setInterval>[] = [];
let pumping = false;
let running = 0;
const capacity = new CapacityControl();
let slots = 1;
let writing = false;
let flagsDue = false;
function track(work: () => Promise<unknown>, name: string) {
  if (stopping) return;
  const task = work()
    .then(() => {})
    .catch((e) => console.error("[worker]", name, e?.code || e?.name || "failed"))
    .finally(() => tasks.delete(task));
  tasks.add(task);
}
function every(ms: number, name: string, fn: () => Promise<void>, immediate = true) {
  let busy = false;
  const run = () => {
    if (stopping || busy) return;
    busy = true;
    track(
      () =>
        fn().finally(() => {
          busy = false;
        }),
      name,
    );
  };
  timers.push(setInterval(run, ms));
  if (immediate) run();
}

async function processClaim(job: Claim, lock: AccountLock) {
  const timer = setInterval(() => track(() => renewLease(job), "lease"), 30000);
  try {
    const result = await syncAccount(job.account_id, lock);
    if (result.paused) await finishSync(job, "cancelled");
    else if (result.busy || result.retryAt || result.hasMore)
      await finishSync(
        job,
        "queued",
        result.inserted,
        result.fetched,
        result.retryAt
          ? Math.max(500, result.retryAt.getTime() - Date.now())
          : result.busy
            ? 1500
            : slots < 4
              ? 15000
              : 1250,
      );
    else await finishSync(job, "done", result.inserted, result.fetched);
  } catch {
    await finishSync(job, "failed");
  } finally {
    clearInterval(timer);
  }
}

async function pump() {
  if (pumping || stopping) return;
  pumping = true;
  try {
    while (!stopping && running < slots) {
      // Reserve the next free slot for due writes, then return it to sync.
      // This keeps both queues moving even with only one available slot.
      if (flagsDue && !writing) {
        const lanes = Math.min(slots - running, slots < 4 ? 1 : 2);
        flagsDue = false;
        writing = true;
        running += lanes;
        track(async () => {
          try {
            await processFlagJobs(lanes, slots < 4 ? 1 : 100);
          } finally {
            writing = false;
            running -= lanes;
            track(pump, "drain");
          }
        }, "flags");
        continue;
      }
      running++;
      track(async () => {
        let claimed = false;
        try {
          await withSyncSlot(async (lock) => {
            if (stopping) return;
            const job = await claimSync();
            if (!job) return;
            claimed = true;
            track(pump, "fill");
            await processClaim(job, lock);
          });
        } finally {
          running--;
          if (claimed) track(pump, "drain");
        }
      }, "sync");
      // Speculate one lane only. A real claim above will fill the next lane.
      break;
    }
  } finally {
    pumping = false;
  }
}

const idle = new ImapIdleManager(
  (account) => track(() => requestSync("idle", [account]), "idle-wake"),
  async (row, connect) => {
    const admitted = await withAccountLock(
      row.id,
      async () => {
        const [box] = await getDb().select().from(accounts).where(eq(accounts.id, row.id));
        if (
          !box ||
          box.status !== "active" ||
          box.authBlocked ||
          (box.retryAt && box.retryAt.getTime() > Date.now()) ||
          isPermanentAuthError(box.lastError) ||
          JSON.stringify(decodeCredentials(box.credentialsEnc)) !== JSON.stringify(row.credentials)
        )
          return;
        const guard = credentialGuard(row.id, box.credentialsEnc);
        try {
          await withProvider(guard.context, connect);
        } catch (err) {
          await providerFailure(row.id, guard.credentials(), err, "idle");
          throw err;
        }
      },
      true,
    );
    // Only a failed local lock returns null. Skips (paused, cooldown,
    // credentials changed) and real provider failures must not be retried.
    if (admitted === null) return "busy" as const;
  },
);

async function reconcileIdle() {
  const limit = Math.max(0, Math.min(64, Number(process.env.IMAP_IDLE_MAX ?? 16) || 0));
  if (!limit || stopping) return;
  if (!leader) {
    const client = new Client({
      connectionString: getDatabaseUrl(),
      connectionTimeoutMillis: 5000,
    });
    const reset = () => {
      if (leader === client) {
        leader = null;
        idle.stopAll();
      }
    };
    client.on("error", reset);
    client.on("end", reset);
    try {
      await client.connect();
      if (
        (await client.query("select pg_try_advisory_lock(38118,1) as ok")).rows[0].ok &&
        !stopping
      )
        leader = client;
    } finally {
      if (leader !== client) await client.end().catch(() => {});
    }
    if (!leader) return;
  }
  const rows = await getDb()
    .select({
      id: accounts.id,
      credentialsEnc: accounts.credentialsEnc,
      lastError: accounts.lastError,
    })
    .from(accounts)
    .where(
      and(
        eq(accounts.provider, "imap"),
        eq(accounts.status, "active"),
        eq(accounts.authBlocked, false),
        or(isNull(accounts.retryAt), lte(accounts.retryAt, new Date())),
      ),
    )
    .orderBy(asc(accounts.createdAt), asc(accounts.id))
    .limit(limit * 20);
  const active: Array<{ id: string; credentials: ImapCredentials }> = [];
  for (const row of rows) {
    if (isPermanentAuthError(row.lastError)) continue;
    try {
      const creds = decodeCredentials(row.credentialsEnc);
      if (creds?.type === "imap") active.push({ id: row.id, credentials: creds });
    } catch {
      /* handled by scheduled jobs */
    }
  }
  if (leader && !stopping)
    idle.reconcile(
      active,
      limit,
      Math.max(1, Math.min(16, Number(process.env.IMAP_IDLE_PER_HOST) || 4)),
    );
}

async function heartbeat() {
  const pool = getPool();
  const dbWait = pool.waitingCount;
  const [host, disk, recent] = await Promise.all([
    sampleHost(),
    statfs(getDataDir()).catch(() => null),
    pool.query(`select coalesce(sum(throttled),0)::int as limited from mail_traffic
      where minute>=now()-interval '2 minutes'`),
  ]);
  const space = disk ? disk.bsize * disk.bavail : null;
  const decision = capacity.update({
    ...host,
    dbWait,
    freeBytes: space,
    limited: recent.rows[0].limited,
  });
  const { rows } = await pool.query(
    `insert into mail_worker(id,seen_at,idle,free_bytes,db_wait,provider_limit,pressure_reason)
    values($1,now(),$2,$3,$4,$5,$6) on conflict(id) do update set seen_at=now(),idle=excluded.idle,
      free_bytes=excluded.free_bytes,db_wait=excluded.db_wait,
      provider_limit=excluded.provider_limit,pressure_reason=excluded.pressure_reason
    returning (select coalesce(min(provider_limit),4) from mail_worker
      where id<>$1 and seen_at>now()-interval '55 seconds') as peer`,
    [id, idle.connected, space, dbWait, decision.limit, decision.reason],
  );
  slots = Math.max(1, Math.min(decision.limit, rows[0].peer));
}
async function main() {
  if (process.env.AUTO_MIGRATE !== "false") await runMigrations();
  await heartbeat();
  const unsubscribe = subscribeEvents("sync_request", (payload) => {
    let event: SyncRequestEvent;
    try {
      event = JSON.parse(payload);
    } catch {
      return;
    }
    if (event.accountId) track(() => requestSync("initial", [event.accountId]), "request");
    else track(pump, "wake");
  });
  every(15000, "heartbeat", heartbeat, false);
  every(tick, "schedule", async () => {
    await reconcileQueue();
    // Do not starve due accounts behind a long-running sync under pressure.
    await requestSync("timer", undefined, false, slots < 4 ? slots * 25 : 250);
    await pump();
  });
  every(2000, "drain", pump, false);
  every(
    2500,
    "flags",
    async () => {
      if (writing) return;
      flagsDue = true;
      await pump();
    },
    false,
  );
  every(60000, "idle", reconcileIdle);
  every(30 * 60000, "prune", async () => {
    await getDb().delete(adminSessions).where(lt(adminSessions.expiresAt, new Date()));
    await pruneSyncHistory();
  });
  console.log("[worker] queue ready");
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    for (const timer of timers) clearInterval(timer);
    unsubscribe();
    idle.stopAll();
    await leader?.end().catch(() => {});
    await closePubSub();
    await Promise.allSettled([...tasks]);
    await getPool()
      .query("delete from mail_worker where id=$1", [id])
      .catch(() => {});
    await closeDb();
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => void shutdown());
}
main().catch(async (e) => {
  console.error("[worker] startup failed", e?.code || e?.name);
  await closeDb();
  process.exit(1);
});
