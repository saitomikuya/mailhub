import { and, eq, ne, notInArray } from "drizzle-orm";
import { getDb, withAccountLock } from "@/db";
import { accounts } from "@/db/schema";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { isTransientNetworkError } from "./backoff";
import { syncGmailAccount } from "./gmail";
import { syncImapAccount } from "./imap";
import { syncOutlookAccount } from "./outlook";
import { PASSIVE_PROVIDERS } from "./providers";
import type {
  AccountCredentials,
  GmailOAuthCredentials,
  ImapCredentials,
  OutlookOAuthCredentials,
  SyncResult,
} from "./types";

const inflightSyncs = new Map<string, Promise<SyncResult>>();

export function decodeCredentials(enc: string | null): AccountCredentials | null {
  if (!enc) return null;
  return decryptJson<AccountCredentials>(enc);
}

export async function syncAccount(accountId: string): Promise<SyncResult> {
  const existing = inflightSyncs.get(accountId);
  if (existing) return existing;

  const task = resolveSync(accountId).finally(() => {
    inflightSyncs.delete(accountId);
  });
  inflightSyncs.set(accountId, task);
  return task;
}

async function resolveSync(accountId: string): Promise<SyncResult> {
  const db = getDb();
  const [target] = await db
    .select({
      provider: accounts.provider,
      parent: accounts.parentCatchAllId,
      status: accounts.status,
    })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (!target) throw new Error("邮箱不存在");
  if (target.status === "paused") return { fetched: 0, inserted: 0, paused: true };
  if (target.provider === "cloudflare_domain") return { fetched: 0, inserted: 0 };
  if (target.provider === "forward_virtual") {
    if (!target.parent) return { fetched: 0, inserted: 0 };
    const [parent] = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(
        and(
          eq(accounts.id, target.parent),
          notInArray(accounts.provider, [...PASSIVE_PROVIDERS]),
          eq(accounts.isCatchAll, true),
        ),
      );
    if (!parent) throw new Error("请重新选择总收集邮箱");
    return syncAccount(parent.id);
  }
  const result = await withAccountLock(accountId, () => doSyncAccount(accountId));
  return result ?? { fetched: 0, inserted: 0, busy: true };
}

async function doSyncAccount(accountId: string): Promise<SyncResult> {
  const db = getDb();
  const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1);

  if (!account) throw new Error("邮箱不存在");
  if (account.status === "paused") return { fetched: 0, inserted: 0, paused: true };

  // Never overwrite a new authorization or undo a pause made during a slow sync.
  const unchanged = and(
    eq(accounts.id, accountId),
    ne(accounts.status, "paused"),
    account.credentialsEnc ? eq(accounts.credentialsEnc, account.credentialsEnc) : undefined,
  );
  try {
    const creds = decodeCredentials(account.credentialsEnc);
    if (!creds || creds.type !== account.provider) throw new Error("请检查邮箱凭据");
    let result: SyncResult;
    if (account.provider === "gmail_oauth") {
      result = await syncGmailAccount(
        account.id,
        creds as GmailOAuthCredentials,
        account.syncCursor,
        account.isCatchAll,
      );
    } else if (account.provider === "outlook_oauth") {
      result = await syncOutlookAccount(
        account.id,
        creds as OutlookOAuthCredentials,
        account.syncCursor,
        account.isCatchAll,
      );
    } else if (account.provider === "imap") {
      result = await syncImapAccount(
        account.id,
        creds as ImapCredentials,
        account.syncCursor,
        account.isCatchAll,
      );
    } else {
      throw new Error(`Unsupported provider: ${account.provider}`);
    }

    await db
      .update(accounts)
      .set({
        syncCursor: result.nextCursor === undefined ? account.syncCursor : result.nextCursor,
        credentialsEnc: result.updatedCredentials
          ? encryptJson(result.updatedCredentials)
          : account.credentialsEnc,
        status: "active",
        lastSyncAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(unchanged);

    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const keepActiveOnFirstFlake =
      account.status === "active" && !account.lastError && isTransientNetworkError(message);
    await db
      .update(accounts)
      .set({
        ...(keepActiveOnFirstFlake ? {} : { status: "error" as const }),
        lastError: message.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(unchanged);
    throw err;
  }
}
