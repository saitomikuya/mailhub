import { and, asc, eq, inArray, lt, lte, ne, notInArray, sql, or, isNull } from "drizzle-orm";
import { getDb, withAccountLock } from "@/db";
import { accounts, emailFlagJobs as jobs, emails } from "@/db/schema";
import { publishEvent } from "@/db/pubsub";
import { decryptJson, sha256Hex } from "@/lib/crypto";
import { credentialGuard, providerFailure } from "./sync";
import { withProvider } from "./provider-policy";
import type { AccountCredentials, EmailFlagPatch } from "./types";
import { PASSIVE_PROVIDERS } from "./providers";

/** Commit the visible change and the provider work together. No old value is
 * written back to the inbox if a slower provider operation finishes later. */
export async function saveEmailFlags(
  ids: string[],
  patch: EmailFlagPatch,
  view?: string,
  verify?: (
    tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  ) => Promise<void>,
) {
  const removed = new Set<string>();
  const deliveries = new Set<string>();
  let allKnown = true;
  const result = await getDb().transaction(
    async (tx) => {
      await verify?.(tx);
      // Lock in a consistent order. Only changed fields should replace pending
      // remote jobs. A no-op must not reset a failed job's retry budget.
      const existing = await tx
        .select({
          id: emails.id,
          accountId: emails.accountId,
          remote: emails.remoteId,
          delivery: patch.isDeleted ? emails.envelopeTo : sql<null>`null`,
          isRead: emails.isRead,
          isStarred: emails.isStarred,
          isDeleted: emails.isDeleted,
        })
        .from(emails)
        .where(and(inArray(emails.id, ids), eq(emails.isDeleted, false)))
        .orderBy(asc(emails.id))
        .for("update");
      const rows = existing.flatMap((row) => {
        const delta: EmailFlagPatch = {};
        if (patch.isRead != null && patch.isRead !== row.isRead) delta.isRead = patch.isRead;
        if (patch.isStarred != null && patch.isStarred !== row.isStarred)
          delta.isStarred = patch.isStarred;
        if (patch.isDeleted) delta.isDeleted = true;
        return Object.keys(delta).length ? [{ ...row, delta }] : [];
      });
      if (!rows.length) return { affected: 0, queued: 0, matched: existing.length };
      const updated = await tx
        .update(emails)
        .set(patch)
        .where(
          inArray(
            emails.id,
            rows.map((row) => row.id),
          ),
        )
        .returning({ id: emails.id, revision: sql<string>`xmin::text` });
      if (patch.isDeleted)
        for (const row of rows) {
          removed.add(row.accountId);
          const addr = row.delivery?.trim().toLowerCase();
          if (!addr) allKnown = false;
          else if (deliveries.size <= 80) deliveries.add(sha256Hex(addr));
        }
      const linked = await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          and(
            inArray(accounts.id, [...new Set(rows.map((r) => r.accountId))]),
            ne(accounts.status, "paused"),
            notInArray(accounts.provider, [...PASSIVE_PROVIDERS]),
          ),
        );
      const remoteIds = new Set(linked.map((a) => a.id));
      const tasks = rows.filter((r) => remoteIds.has(r.accountId) && !r.remote.startsWith("cf:"));
      if (tasks.length) {
        await tx
          .insert(jobs)
          .values(tasks.map(({ id, delta }) => ({ emailId: id, patch: delta })))
          .onConflictDoUpdate({
            target: jobs.emailId,
            set: {
              revision: sql`gen_random_uuid()`,
              patch: sql`${jobs.patch} || excluded.patch`,
              attempts: 0,
              lastError: null,
              nextAttemptAt: new Date(),
              updatedAt: new Date(),
            },
          });
      }
      return {
        affected: rows.length,
        queued: tasks.length,
        matched: existing.length,
        revisions: updated,
      };
    },
    { isolationLevel: "repeatable read" },
  );
  if (result.affected) {
    if (!removed.size) await publishEvent("flags_changed", { view });
    else {
      // Keep each NOTIFY safely below PostgreSQL's payload limit. Only a
      // complete set of envelope hashes can narrow the affected audience.
      const accountIds = [...removed];
      const hints =
        allKnown && deliveries.size <= 80 && accountIds.length <= 40 ? [...deliveries] : undefined;
      for (let i = 0; i < accountIds.length; i += 100)
        await publishEvent("flags_changed", {
          accountIds: accountIds.slice(i, i + 100),
          removed: true,
          deliveries: hints,
          view,
        });
    }
  }
  return result;
}

export async function processFlagJobs(lanes = 2, maxAccounts = 100) {
  const db = getDb();
  const due = and(
    lt(jobs.attempts, 4),
    lte(jobs.nextAttemptAt, new Date()),
    ne(accounts.status, "paused"),
    eq(accounts.authBlocked, false),
    or(isNull(accounts.retryAt), lte(accounts.retryAt, new Date())),
  );
  const ready = await db
    .select({
      id: jobs.emailId,
      revision: jobs.revision,
      accountId: emails.accountId,
    })
    .from(jobs)
    .innerJoin(emails, eq(emails.id, jobs.emailId))
    .innerJoin(accounts, eq(accounts.id, emails.accountId))
    .where(due)
    .orderBy(asc(jobs.nextAttemptAt))
    .limit(100);
  if (!ready.length) return;
  const { updateGmailFlags } = await import("./gmail");
  const { updateImapFlags } = await import("./imap");
  const { updateOutlookFlags } = await import("./outlook");
  const work = [...new Set(ready.map((r) => r.accountId))].slice(0, maxAccounts);
  const handle = async () => {
    while (work.length) {
      const accountId = work.shift()!;
      await withAccountLock(
        accountId,
        async () => {
          const started = Date.now();
          for (let pass = 0; pass < 8 && Date.now() - started < 12000; pass++) {
            const group = await db
              .select({
                id: jobs.emailId,
                revision: jobs.revision,
                patch: jobs.patch,
                attempts: jobs.attempts,
                remoteId: emails.remoteId,
                credentials: accounts.credentialsEnc,
                provider: accounts.provider,
              })
              .from(jobs)
              .innerJoin(emails, eq(emails.id, jobs.emailId))
              .innerJoin(accounts, eq(accounts.id, emails.accountId))
              .where(and(eq(accounts.id, accountId), due))
              .orderBy(asc(jobs.nextAttemptAt))
              .limit(100);
            const job = group[0];
            if (!job) break;
            const same = group.filter(
              (other) =>
                !job.patch.isDeleted &&
                JSON.stringify(job.patch) === JSON.stringify(other.patch) &&
                (job.provider !== "imap" ||
                  other.remoteId.split(":")[0] === job.remoteId.split(":")[0]),
            );
            const batch =
              (job.provider === "gmail_oauth" && same.length >= 10) ||
              (job.provider === "imap" && same.length > 1)
                ? same
                : [job];
            const ids = batch.length === 1 ? job.remoteId : batch.map((r) => r.remoteId);
            const unchanged = or(
              ...batch.map((r) => and(eq(jobs.emailId, r.id), eq(jobs.revision, r.revision))),
            );
            const guard = credentialGuard(accountId, job.credentials);
            try {
              if (!job.credentials) throw new Error("缺少凭据");
              const creds = decryptJson<AccountCredentials>(job.credentials);
              if (creds.type !== job.provider) throw new Error("请检查邮箱凭据");
              const updated = await withProvider<AccountCredentials | undefined>(
                guard.context,
                async () => {
                  if (creds.type === "gmail_oauth") return updateGmailFlags(creds, ids, job.patch);
                  if (creds.type === "outlook_oauth")
                    return updateOutlookFlags(creds, job.remoteId, job.patch);
                  return updateImapFlags(creds, ids, job.patch);
                },
              );
              if (
                updated &&
                guard.credentials() === job.credentials &&
                JSON.stringify(updated) !== JSON.stringify(creds)
              )
                await guard.onRefresh(updated);
              await db.delete(jobs).where(unchanged);
            } catch (error) {
              const policy = await providerFailure(accountId, guard.credentials(), error, "flag");
              const hold = policy.blocked || policy.deferred || policy.throttled;
              await db
                .update(jobs)
                .set({
                  attempts: hold ? sql`${jobs.attempts}` : sql`${jobs.attempts}+1`,
                  nextAttemptAt: policy.retryAt ?? new Date(Date.now() + 15000 * 3 ** job.attempts),
                  lastError: "远端标记失败，请检查授权或回收站设置",
                })
                .where(unchanged);
              break;
            }
          }
        },
        true,
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(lanes, work.length) }, handle));
}
