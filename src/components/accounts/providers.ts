export const providers = [
  ["gmail", "Gmail", "使用 Google 账号授权"],
  ["outlook", "Outlook", "使用 Microsoft 账号授权"],
  ["imap", "其他邮箱 · IMAP", "QQ、163、企业邮箱等"],
  ["forward", "转发地址", "按原始收件地址分拣邮件"],
  ["cf", "Cloudflare 路由", "通过 Email Workers 收信"],
  ["import", "批量导入", "粘贴 CSV 或 JSON"],
] as const;
export type ConnectKind = (typeof providers)[number][0] | "choose";
export function validKind(value: string | null): value is ConnectKind {
  return value === "choose" || providers.some(([v]) => v === value);
}
