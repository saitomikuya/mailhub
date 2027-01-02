import { and, eq, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts } from "@/db/schema";
import { RequestError } from "@/lib/http";
import { PASSIVE_PROVIDERS } from "./providers";

type DbTx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type Input = typeof accounts.$inferInsert;

export async function validateParent(tx: DbTx, parentId: string) {
  const [parent] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      and(
        eq(accounts.id, parentId),
        notInArray(accounts.provider, [...PASSIVE_PROVIDERS]),
        eq(accounts.isCatchAll, true),
      ),
    )
    .for("share");
  if (!parent) throw new RequestError("请选择已开启总收集的直连邮箱");
}

/** A shared lock key avoids duplicate accounts from imports or concurrent webhooks,
 * without requiring operators to merge existing accounts on upgrade. */
export async function insertMailbox(input: Input, upsertOAuth = false) {
  const email = input.email.trim().toLowerCase();
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.provider + ":" + email}))`);
    const [existing] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.provider, input.provider), sql`lower(${accounts.email}) = ${email}`))
      .limit(1);
    if (existing) {
      if (upsertOAuth && input.credentialsEnc) {
        await tx
          .update(accounts)
          .set({
            credentialsEnc: input.credentialsEnc,
            status: sql`case when ${accounts.status}='paused' then 'paused' else 'active' end`,
            lastError: null,
            authBlocked: false,
            syncFailures: 0,
            retryAt: sql`case when ${accounts.retryAt}>now() then ${accounts.retryAt} end`,
            syncDueAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(accounts.id, existing.id));
      }
      return { id: existing.id, created: false };
    }
    if (input.parentCatchAllId) await validateParent(tx, input.parentCatchAllId);
    const [account] = await tx
      .insert(accounts)
      .values({ ...input, email })
      .returning({ id: accounts.id });
    return { id: account.id, created: true };
  });
}
