import { and, eq, ne, sql } from "drizzle-orm";
import { getDb, type AccountLock } from "@/db";
import { accounts } from "@/db/schema";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { isPermanentAuthError, isTransientNetworkError } from "./backoff";
import { failurePolicy, recordUsage, withProvider } from "./provider-policy";
import { syncGmailAccount } from "./gmail";
import { syncImapAccount } from "./imap";
import { syncOutlookAccount } from "./outlook";
import type { AccountCredentials, SyncResult } from "./types";

export function decodeCredentials(enc: string | null): AccountCredentials | null {
  if (!enc) return null;
  return decryptJson<AccountCredentials>(enc);
}

// A rotated refresh token must survive a later MIME, storage or quota failure.
// Compare ciphertext so a slow call can never clobber a newer authorization.
export function credentialGuard(id: string, initial: string | null) {
  let current = initial;
  const unchanged = () =>
    and(
      eq(accounts.id, id),
      ne(accounts.status, "paused"),
      current ? eq(accounts.credentialsEnc, current) : sql`${accounts.credentialsEnc} is null`,
    );
  const onRefresh = async (credentials: AccountCredentials) => {
    const next = encryptJson(credentials);
    const result = await getDb()
      .update(accounts)
      .set({ credentialsEnc: next })
      .where(unchanged())
      .returning({ id: accounts.id });
    if (!result.length) throw new Error("邮箱已暂停或授权已更新");
    current = next;
  };
  return { unchanged, onRefresh, context: { account: id, onRefresh }, credentials: () => current };
}

export async function providerFailure(
  id: string,
  credentials: string | null,
  err: unknown,
  source: "sync" | "idle" | "flag",
) {
  const db = getDb();
  const [box] = await db
    .select({
      status: accounts.status,
      failures: accounts.syncFailures,
      lastError: accounts.lastError,
      provider: accounts.provider,
    })
    .from(accounts)
    .where(eq(accounts.id, id));
  const policy = failurePolicy(err, box?.failures ?? 0);
  if (!box) return policy;
  const network = isTransientNetworkError(policy.message);
  // A message-specific write error must not disable incoming mail.
  if (
    source === "flag" &&
    !policy.blocked &&
    !policy.throttled &&
    !network &&
    !(err instanceof Error && "retryAt" in err && err.retryAt)
  )
    return policy;
  const keep =
    policy.deferred || (!policy.blocked && box.status === "active" && !box.lastError && network);
  await db
    .update(accounts)
    .set({
      ...(keep ? {} : { status: "error" as const }),
      ...(policy.deferred
        ? {}
        : {
            lastError: policy.message,
            updatedAt: new Date(),
            syncFailures: sql`${accounts.syncFailures}+1`,
          }),
      ...(policy.blocked ? { authBlocked: true } : {}),
      retryAt: policy.retryAt
        ? sql`greatest(${accounts.retryAt},${policy.retryAt.toISOString()}::timestamptz)`
        : null,
    })
    .where(credentialGuard(id, credentials).unchanged());
  await recordUsage(box.provider, {
    throttled: policy.throttled ? 1 : 0,
    retries: policy.blocked ? 0 : 1,
  });
  return policy;
}

const inflight = new Map<string, Promise<SyncResult>>();
export async function syncAccount(id: string, lock: AccountLock): Promise<SyncResult> {
  const existing = inflight.get(id);
  if (existing) return existing;
  const task = lock(id, () => perform(id))
    .then((r) => r ?? { fetched: 0, inserted: 0, busy: true })
    .finally(() => inflight.delete(id));
  inflight.set(id, task);
  return task;
}

async function perform(id: string): Promise<SyncResult> {
  const db = getDb();
  const [box] = await db.select().from(accounts).where(eq(accounts.id, id));
  if (!box || box.status === "paused" || box.authBlocked || isPermanentAuthError(box.lastError))
    return { fetched: 0, inserted: 0, paused: true };
  if (box.retryAt && box.retryAt.getTime() > Date.now())
    return { fetched: 0, inserted: 0, retryAt: box.retryAt };

  const guard = credentialGuard(id, box.credentialsEnc);
  try {
    const creds = decodeCredentials(box.credentialsEnc);
    if (!creds || creds.type !== box.provider) throw new Error("请检查邮箱凭据");
    const result = await withProvider(guard.context, () => {
      const params = [box.syncCursor, box.isCatchAll, box.lastSyncAt] as const;
      if (creds.type === "gmail_oauth") return syncGmailAccount(id, creds, ...params);
      if (creds.type === "outlook_oauth") return syncOutlookAccount(id, creds, ...params);
      return syncImapAccount(id, creds, ...params);
    });
    const now = new Date();
    const interval = Math.max(30, box.syncIntervalSec);
    const due = new Date(
      now.getTime() + 1000 * (interval + Math.random() * Math.min(15, interval / 10)),
    );
    const updated = result.updatedCredentials;
    const changed =
      updated && JSON.stringify(updated) !== JSON.stringify(decodeCredentials(guard.credentials()));
    const committed = await db
      .update(accounts)
      .set({
        syncCursor: result.nextCursor,
        ...(changed ? { credentialsEnc: encryptJson(updated) } : {}),
        lastSyncAt: result.hasMore ? box.lastSyncAt : now,
        syncDueAt: result.hasMore ? new Date(now.getTime() + 1000) : due,
        ...(result.warning ? { syncWarning: result.warning } : {}),
        status: "active",
        lastError: null,
        updatedAt: now,
        syncFailures: 0,
        retryAt: null,
        authBlocked: false,
      })
      .where(guard.unchanged())
      .returning({ id: accounts.id });
    return committed.length ? result : { ...result, paused: true };
  } catch (err) {
    const policy = await providerFailure(id, guard.credentials(), err, "sync");
    if (policy.deferred && policy.retryAt)
      return { fetched: 0, inserted: 0, retryAt: policy.retryAt };
    throw err;
  }
}
