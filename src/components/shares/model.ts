import type {
  AccountProvider,
  ActionLinkConfig,
  ShareRule,
  ShareMode,
  WhitelistConfig,
} from "@/db/schema";
import type { ShareRulePreset } from "@/lib/rules";
import type { Message } from "../inbox/model";

export type Box = {
  id: string;
  email: string;
  displayName: string;
  groupName: string;
  provider?: AccountProvider;
};
export type Rule = Omit<ShareRule, "createdAt" | "updatedAt" | "expiresAt" | "passcodeHash"> & {
  updatedAt: string;
  expiresAt: string | null;
  hasPasscode: boolean;
  removed?: boolean;
  review?: boolean;
  firstEmail?: string | null;
  liveCount?: number;
  accessCount: number;
  lastAccessAt: string | null;
};
export type Shares = {
  page: number;
  pageSize: number;
  total: number;
  matched: number;
  accountCount: number;
  reviewCount: number;
  rules: Rule[];
  presets: ShareRulePreset[];
  appBaseUrl: string;
};
export type SourceMail = Pick<
  Message,
  "id" | "subject" | "accountId" | "accountEmail" | "fromAddress" | "fromName" | "extractedData"
> & { envelopeTo?: string | null; accountProvider?: string };
export type EditorSource = { preset?: ShareRulePreset; rule?: Rule; source?: SourceMail };
export type Candidate = {
  id: string;
  recipient?: string;
  fromAddress: string;
  subject: string;
  receivedAt: string;
  expired?: boolean;
  limited?: boolean;
  codeCount?: number;
  actionLinks?: string[];
  blockedTerm?: string;
  reason?: string;
};
export type PreviewResult = {
  matched: Candidate[];
  blockedByBlacklist: Candidate[];
  summary: {
    scanned: number;
    matchedTotal: number;
    matchedWithinWindow: number;
    blockedTotal: number;
  };
};
export const actionLabels: Record<string, string> = {
  VIEW: "访问页面",
  REFRESH: "手动刷新",
  DOWNLOAD_EML: "下载 EML",
  DOWNLOAD_PDF: "导出 PDF",
  DOWNLOAD_ATTACHMENT: "下载附件",
};

export function localDate(iso: string | number) {
  const d = new Date(iso);
  return new Date(d.valueOf() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export function windowLabel(minutes: number | null) {
  if (!minutes) return "不限时间";
  if (minutes % 1440 === 0) return "最近 " + minutes / 1440 + " 天";
  if (minutes % 60 === 0) return "最近 " + minutes / 60 + " 小时";
  return "最近 " + minutes + " 分钟";
}
export function defaults(mode: ShareMode) {
  const receipt = mode === "RECEIPT";
  return {
    mode,
    allowRawBody: receipt,
    allowActionLinks: false,
    allowDownloadEml: false,
    allowDownloadPdf: receipt,
    allowDownloadAttachments: false,
    maxItems: receipt ? "50" : "10",
    timeWindowMinutes: receipt ? "" : "15",
  };
}
function list(input?: string[]) {
  return (input || []).join("，");
}
function values(str: string) {
  return [
    ...new Set(
      str
        .split(/[\n,，;；]+/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
}
export function initialDraft({ rule, preset, source }: EditorSource, boxes: Box[]) {
  const base = rule || preset;
  const otp = !!source?.extractedData?.codes?.length;
  const mode = base?.mode ?? (source && !otp ? "RECEIPT" : "OTP");
  const init = defaults(mode);
  const wl = base?.whitelistConfig;
  const bl = base?.blacklistConfig;
  const singleId = rule?.sourceEmailId || source?.id || "";
  return {
    name:
      rule?.name ??
      preset?.label ??
      (source
        ? (source.fromName || source.fromAddress.split("@")[0] || "邮件") +
          (otp ? " 验证码" : " 邮件")
        : ""),
    description: rule?.description || "",
    mode,
    accountIds:
      rule?.accountIds ?? (source ? [source.accountId] : boxes.length === 1 ? [boxes[0].id] : []),
    single: !!singleId,
    senders: list([...(wl?.senderDomains || []), ...(wl?.senderEmails || [])]),
    recipientEmails: list(wl?.recipientEmails),
    recipientScope: (wl?.recipientScope ?? (rule ? "legacy" : "envelope")) as
      NonNullable<WhitelistConfig["recipientScope"]> | "legacy",
    subjectKeywords: list(wl?.subjectKeywords),
    subjectRegex: wl?.subjectRegex || "",
    bodyKeywords: list(wl?.bodyKeywords),
    useDefault: bl?.useDefaultSensitivePreset ?? true,
    disabledDefaults: (bl?.disabledDefaultKeywords ?? [])
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    blacklist: list(bl?.keywords),
    blacklistRegex: bl?.regex || "",
    timeWindowMinutes: base ? String(base.timeWindowMinutes ?? "") : init.timeWindowMinutes,
    maxItems: base ? String(base.maxItems) : init.maxItems,
    allowRawBody: base?.allowRawBody ?? init.allowRawBody,
    allowActionLinks: base?.allowActionLinks ?? init.allowActionLinks,
    linkLabels: list(base?.actionLinkConfig?.labelKeywords),
    linkUrls: list(base?.actionLinkConfig?.urlKeywords),
    linkExclude: list(base?.actionLinkConfig?.excludeKeywords),
    linkRegex: base?.actionLinkConfig?.allowRegex || "",
    blockSensitiveLinks: base?.actionLinkConfig?.blockSensitiveLinks ?? true,
    maxActionLinks: base?.actionLinkConfig?.maxLinks ? String(base.actionLinkConfig.maxLinks) : "",
    allowDownloadEml: base?.allowDownloadEml ?? init.allowDownloadEml,
    allowDownloadPdf: base?.allowDownloadPdf ?? init.allowDownloadPdf,
    allowDownloadAttachments: base?.allowDownloadAttachments ?? init.allowDownloadAttachments,
    cooldown: String(base?.refreshCooldownSec || 15),
    customExtractRegex: rule?.customExtractRegex || "",
    expiresAt: rule?.expiresAt
      ? localDate(rule.expiresAt)
      : rule
        ? ""
        : localDate(Date.now() + (singleId ? 1 : 7) * 86400000),
    locked: !!rule?.hasPasscode,
    passcode: "",
  };
}
export type Draft = ReturnType<typeof initialDraft>;
export function scopeFor(d: Draft, sourceId?: string) {
  const senders = values(d.senders);
  const whitelistConfig: WhitelistConfig = {
    senderEmails: senders.filter((x) => x.includes("@") && !x.startsWith("@")),
    senderDomains: senders
      .filter((x) => !x.includes("@") || x.startsWith("@"))
      .map((x) => x.replace(/^@/, "")),
    recipientEmails:
      d.recipientScope === "domain" ? [] : values(d.recipientEmails).map((x) => x.toLowerCase()),
    recipientScope:
      d.recipientScope === "legacy" || (d.recipientScope !== "domain" && !d.recipientEmails.trim())
        ? undefined
        : d.recipientScope,
    subjectKeywords: values(d.subjectKeywords),
    bodyKeywords: values(d.bodyKeywords),
    subjectRegex: d.subjectRegex.trim() || undefined,
  };
  const single = !!sourceId && d.single;
  const maxLinksNum = Number(d.maxActionLinks);
  const actionLinkConfig: ActionLinkConfig = {
    labelKeywords: values(d.linkLabels),
    urlKeywords: values(d.linkUrls),
    excludeKeywords: values(d.linkExclude),
    allowRegex: d.linkRegex.trim() || undefined,
    blockSensitiveLinks: d.blockSensitiveLinks,
    ...(d.maxActionLinks.trim() && Number.isInteger(maxLinksNum) && maxLinksNum >= 1
      ? { maxLinks: Math.min(5, maxLinksNum) }
      : {}),
  };
  return {
    mode: d.mode,
    accountIds: d.accountIds,
    sourceEmailId: single ? sourceId : null,
    whitelistConfig,
    blacklistConfig: {
      useDefaultSensitivePreset: d.useDefault,
      disabledDefaultKeywords: d.disabledDefaults,
      keywords: values(d.blacklist),
      regex: d.blacklistRegex.trim() || undefined,
    },
    timeWindowMinutes: single || d.timeWindowMinutes === "" ? null : Number(d.timeWindowMinutes),
    maxItems: single ? 1 : Number(d.maxItems),
    allowActionLinks: d.allowActionLinks,
    actionLinkConfig,
    customExtractRegex: d.customExtractRegex.trim() || null,
  };
}

export function permissionLabel(
  value: Pick<
    Rule,
    | "allowRawBody"
    | "allowActionLinks"
    | "allowDownloadAttachments"
    | "allowDownloadEml"
    | "allowDownloadPdf"
    | "mode"
  >,
) {
  const list = [value.allowRawBody ? "正文" : value.mode === "OTP" ? "验证码" : "收据摘要"];
  if (value.allowActionLinks) list.push("操作按钮");
  if (value.allowRawBody && value.allowDownloadPdf) list.push("PDF");
  if (value.allowRawBody && value.allowDownloadEml) list.push("EML");
  if (value.allowDownloadAttachments) list.push("附件");
  return list.join(" · ");
}
export function hasFilter(wl: WhitelistConfig) {
  return !!(
    wl.senderEmails?.length ||
    wl.senderDomains?.length ||
    wl.recipientEmails?.length ||
    wl.bodyKeywords?.length ||
    wl.subjectKeywords?.length ||
    wl.subjectRegex
  );
}
export function getPayload(d: Draft, id?: string, rule?: Rule) {
  return {
    ...scopeFor(d, id),
    name: d.name.trim(),
    description: d.description.trim(),
    allowRawBody: d.allowRawBody,
    allowActionLinks: d.allowActionLinks,
    allowDownloadPdf: d.allowRawBody && d.allowDownloadPdf,
    allowDownloadEml: d.allowRawBody && d.allowDownloadEml,
    allowDownloadAttachments: d.allowDownloadAttachments,
    refreshCooldownSec: Number(d.cooldown),
    expiresAt: d.expiresAt
      ? rule?.expiresAt && localDate(rule.expiresAt) === d.expiresAt
        ? rule.expiresAt
        : new Date(d.expiresAt).toISOString()
      : null,
    passcode: !d.locked ? null : d.passcode.trim() || undefined,
  };
}
