import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, emails, type ShareRule, type WhitelistConfig } from "@/db/schema";
import { RequestError } from "./http";

export function adminRule({ passcodeHash, ...rule }: ShareRule) {
  return { ...rule, hasPasscode: Boolean(passcodeHash) };
}

export async function checkShareScope(scope: { accountIds: string[]; sourceEmailId?: string | null; whitelistConfig?: WhitelistConfig }, previous?: ShareRule) {
  const db = getDb();
  const ids = new Set(scope.accountIds);
  const available = await db
    .select({ id: accounts.id, provider: accounts.provider })
    .from(accounts)
    .where(inArray(accounts.id, [...ids]));
  if (!ids.size || available.length !== ids.size) throw new RequestError("关联邮箱不存在，请重新选择");
  const wl = scope.whitelistConfig ?? {};
  const recipients = wl.recipientEmails?.map(s => s.trim().toLowerCase()).filter(Boolean) ?? [];
  if (wl.recipientScope === "envelope" && (!recipients.length ||
      recipients.some(s => !/^[^\s@*]+@[^\s@*]+$/.test(s)))) {
    throw new RequestError("请填写完整的实际投递地址");
  }
  if (wl.recipientScope === "domain" && recipients.length)
    throw new RequestError("请在限定地址和整个域名中选择一项");
  if (!scope.sourceEmailId && available.some(a => a.provider === "cloudflare_domain")) {
    // Edits to unrelated fields must not alter the meaning of an old link.
    const unchangedLegacy = previous && !previous.sourceEmailId &&
      !previous.whitelistConfig.recipientScope && !wl.recipientScope &&
      previous.accountIds.length === ids.size && previous.accountIds.every(id => ids.has(id)) &&
      JSON.stringify(previous.whitelistConfig.recipientEmails?.map(s => s.trim().toLowerCase()).filter(Boolean) ?? []) === JSON.stringify(recipients);
    if (!unchangedLegacy && wl.recipientScope !== "envelope" && wl.recipientScope !== "domain" &&
        !(wl.recipientScope === "headers" && recipients.length > 0))
      throw new RequestError("请选择实际投递地址，或明确允许整个域名");
  }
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
