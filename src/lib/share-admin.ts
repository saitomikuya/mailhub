import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, emails, shareRules, type ShareRule, type WhitelistConfig } from "@/db/schema";
import { RequestError } from "./http";

export function adminRule({ passcodeHash, ...rule }: ShareRule) {
  return { ...rule, hasPasscode: Boolean(passcodeHash) };
}

// The list and editor hold millisecond-precision JSON timestamps. Check
// both the client version and the version used to validate the new scope.
export const nextShareVersion = sql`greatest(clock_timestamp(),${shareRules.updatedAt} + interval '1 millisecond')`;
export function unchangedRule(request: Request, id: string, previous?: ShareRule) {
  const expected = request.headers.get("x-mailhub-version");
  if (
    expected !== null &&
    (!Number.isFinite(Date.parse(expected)) ||
      (previous && previous.updatedAt.getTime() !== Date.parse(expected)))
  )
    throw new RequestError("规则已更新，请刷新后重新核对", 409);
  const version = previous?.updatedAt ?? (expected ? new Date(expected) : null);
  return and(
    eq(shareRules.id, id),
    version
      ? sql`date_trunc('milliseconds',${shareRules.updatedAt})=${version.toISOString()}::timestamptz`
      : undefined,
  );
}

export async function checkShareScope(
  db: Pick<ReturnType<typeof getDb>, "select">,
  scope: { accountIds: string[]; sourceEmailId?: string | null; whitelistConfig?: WhitelistConfig },
  previous?: ShareRule,
) {
  const ids = new Set(scope.accountIds);
  const available = await db
    .select({ id: accounts.id, provider: accounts.provider })
    .from(accounts)
    .where(inArray(accounts.id, [...ids]))
    .orderBy(asc(accounts.id))
    .for("share");
  if (!ids.size || available.length !== ids.size)
    throw new RequestError("关联邮箱不存在，请重新选择");
  const wl = scope.whitelistConfig ?? {};
  const recipients = wl.recipientEmails?.map((s) => s.trim().toLowerCase()).filter(Boolean) ?? [];
  if (
    wl.recipientScope === "envelope" &&
    (!recipients.length || recipients.some((s) => !/^[^\s@*]+@[^\s@*]+$/.test(s)))
  ) {
    throw new RequestError("请填写完整的实际投递地址");
  }
  if (wl.recipientScope === "domain" && recipients.length)
    throw new RequestError("请在限定地址和整个域名中选择一项");
  if (!scope.sourceEmailId && available.some((a) => a.provider === "cloudflare_domain")) {
    // Edits to unrelated fields must not alter the meaning of an old link.
    const unchangedLegacy =
      previous &&
      !previous.sourceEmailId &&
      !previous.whitelistConfig.recipientScope &&
      !wl.recipientScope &&
      previous.accountIds.length === ids.size &&
      previous.accountIds.every((id) => ids.has(id)) &&
      JSON.stringify(
        previous.whitelistConfig.recipientEmails
          ?.map((s) => s.trim().toLowerCase())
          .filter(Boolean) ?? [],
      ) === JSON.stringify(recipients);
    if (
      !unchangedLegacy &&
      wl.recipientScope !== "envelope" &&
      wl.recipientScope !== "domain" &&
      !(wl.recipientScope === "headers" && recipients.length > 0)
    )
      throw new RequestError("请选择实际投递地址，或明确允许整个域名");
  }
  if (scope.sourceEmailId) {
    const [mail] = await db
      .select({ accountId: emails.accountId })
      .from(emails)
      .where(and(eq(emails.id, scope.sourceEmailId), eq(emails.isDeleted, false)))
      .for("share");
    if (!mail || ids.size !== 1 || !ids.has(mail.accountId)) {
      throw new RequestError("指定邮件不属于所选邮箱或已被删除");
    }
  }
}
