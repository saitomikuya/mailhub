import { and, asc, eq, inArray, lt, lte, ne, notInArray, sql } from "drizzle-orm";
import { getDb, withAccountLock } from "@/db";
import { accounts, emailFlagJobs as jobs, emails } from "@/db/schema";
import { publishEvent } from "@/db/pubsub";
import { decryptJson, encryptJson } from "@/lib/crypto";
import type { AccountCredentials, EmailFlagPatch } from "./types";
import { PASSIVE_PROVIDERS } from "./providers";

/** Commit the visible change and the provider work together. No old value is
 * written back to the inbox if a slower provider operation finishes later. */
export async function saveEmailFlags(
  ids: string[],
  patch: EmailFlagPatch,
  view?: string,
  verify?: (tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0]) => Promise<void>,
) {
  const removed = new Set<string>();
  const result = await getDb().transaction(async (tx) => {
    await verify?.(tx);
    // Lock in a consistent order. Only changed fields should replace pending
    // remote jobs. A no-op must not reset a failed job's retry budget.
    const existing = await tx.select({
      id: emails.id, accountId: emails.accountId, remote: emails.remoteId,
      isRead: emails.isRead, isStarred: emails.isStarred, isDeleted: emails.isDeleted,
    }).from(emails).where(and(inArray(emails.id, ids), eq(emails.isDeleted, false)))
      .orderBy(asc(emails.id)).for("update");
    const rows = existing.flatMap(row => {
      const delta: EmailFlagPatch = {};
      if (patch.isRead != null && patch.isRead !== row.isRead) delta.isRead = patch.isRead;
      if (patch.isStarred != null && patch.isStarred !== row.isStarred) delta.isStarred = patch.isStarred;
      if (patch.isDeleted) delta.isDeleted = true;
      return Object.keys(delta).length ? [{...row, delta}] : [];
    });
    if (!rows.length) return { affected: 0, queued: 0, matched: existing.length };
    const updated = await tx.update(emails).set(patch)
      .where(inArray(emails.id, rows.map(row => row.id)))
      .returning({ id: emails.id, revision: sql<string>`xmin::text` });
    if (patch.isDeleted) for (const row of rows) removed.add(row.accountId);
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
    return { affected: rows.length, queued: tasks.length, matched: existing.length, revisions: updated };
  }, { isolationLevel: "repeatable read" });
  if (result.affected) {
    await publishEvent(
      "flags_changed",
      removed.size ? { accountIds: [...removed], removed: true, view } : { view },
    );
  }
  return result;
}

export async function processFlagJobs() {
  const db = getDb();
  const due = and(
    lt(jobs.attempts, 4),
    lte(jobs.nextAttemptAt, new Date()),
    ne(accounts.status, "paused"),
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
    .limit(32);
  if (!ready.length) return;
  const { updateGmailFlags } = await import("./gmail");
  const { updateImapFlags } = await import("./imap");
  const { updateOutlookFlags } = await import("./outlook");
  const work = [...new Set(ready.map((r) => r.accountId))];
  const handle = async () => {
    while (work.length) {
      const accountId = work.shift()!;
      await withAccountLock(accountId, async () => {
        const started = Date.now();
        for (const row of ready.filter((r) => r.accountId === accountId)) {
          if (Date.now() - started > 12_000) break;
          const unchanged = and(eq(jobs.emailId, row.id), eq(jobs.revision, row.revision));
          const [job] = await db
            .select({
              patch: jobs.patch,
              attempts: jobs.attempts,
              remoteId: emails.remoteId,
              credentials: accounts.credentialsEnc,
              provider: accounts.provider,
            })
            .from(jobs)
            .innerJoin(emails, eq(emails.id, jobs.emailId))
            .innerJoin(accounts, eq(accounts.id, emails.accountId))
            .where(and(unchanged, due));
          if (!job) continue;
          try {
            if (!job.credentials) throw new Error("缺少凭据");
            const creds = decryptJson<AccountCredentials>(job.credentials);
            if (creds.type !== job.provider) throw new Error("请检查邮箱凭据");
            let updated: AccountCredentials | undefined;
            if (creds.type === "gmail_oauth") {
              updated = await updateGmailFlags(creds, job.remoteId, job.patch);
            } else if (creds.type === "outlook_oauth") {
              updated = await updateOutlookFlags(creds, job.remoteId, job.patch);
            } else {
              updated = await updateImapFlags(creds, job.remoteId, job.patch);
            }
            if (updated && JSON.stringify(updated) !== JSON.stringify(creds)) {
              await db
                .update(accounts)
                .set({ credentialsEnc: encryptJson(updated) })
                .where(and(eq(accounts.id, accountId), eq(accounts.credentialsEnc, job.credentials)));
            }
            await db.delete(jobs).where(unchanged);
          } catch {
            await db
              .update(jobs)
              .set({
                attempts: job.attempts + 1,
                nextAttemptAt: new Date(Date.now() + 15_000 * 3 ** job.attempts),
                lastError: "远端标记失败，请检查授权或回收站设置",
              })
              .where(unchanged);
          }
        }
      });
    }
  };
  await Promise.all([handle(), handle()]);
}
