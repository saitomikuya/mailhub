import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, emails, type ShareRule } from "@/db/schema";
import { RequestError } from "./http";

export function adminRule({ passcodeHash, ...rule }: ShareRule) {
  return { ...rule, hasPasscode: Boolean(passcodeHash) };
}

export async function checkShareScope(scope: { accountIds: string[]; sourceEmailId?: string | null }) {
  const db = getDb();
  const ids = new Set(scope.accountIds);
  const available = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(inArray(accounts.id, [...ids]));
  if (!ids.size || available.length !== ids.size) throw new RequestError("关联邮箱不存在，请重新选择");
  if (scope.sourceEmailId) {
    const [mail] = await db
      .select({ accountId: emails.accountId })
      .from(emails)
      .where(and(eq(emails.id, scope.sourceEmailId), eq(emails.isDeleted, false)));
    if (!mail || ids.size !== 1 || !ids.has(mail.accountId)) {
      throw new RequestError("指定邮件不属于所选邮箱或已被删除");
    }
  }
}
