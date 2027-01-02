import type { ActionLinkConfig, BlacklistConfig, ShareMode, WhitelistConfig } from "@/db/schema";

export const DEFAULT_SENSITIVE_BLACKLIST: string[] = [
  "reset password",
  "password reset",
  "reset your password",
  "password changed",
  "password was changed",
  "change your password",
  "your password has been changed",
  "account recovery",
  "recovery email changed",
  "added a recovery email",
  "email address changed",
  "change your email address",
  "changed your email address",
  "security alert",
  "suspicious sign-in",
  "unauthorized access",
  "two-factor disabled",
  "disable two-factor",
  "two-factor authentication disabled",
  "2fa disabled",
  "disable verification",
  "billing address changed",
  "delete your account",
  "重置密码",
  "重设密码",
  "密码已更改",
  "密码已修改",
  "修改密码",
  "找回密码",
  "账号恢复",
  "帐户恢复",
  "更改邮箱",
  "修改邮箱",
  "修改绑定",
  "安全警告",
  "安全提醒",
  "异常登录",
  "可疑登录",
  "停用双重验证",
  "关闭两步验证",
  "注销账号",
  "réinitialiser votre mot de passe",
  "reinitialiser votre mot de passe",
  "réinitialisation du mot de passe",
  "reinitialisation du mot de passe",
  "réinitialisation de mot de passe",
  "reinitialisation de mot de passe",
  "mot de passe a été réinitialisé",
  "mot de passe a ete reinitialise",
  "mot de passe réinitialisé",
  "mot de passe reinitialise",
  "mot de passe a été modifié",
  "mot de passe a ete modifie",
  "mot de passe modifié",
  "mot de passe modifie",
  "modifier votre mot de passe",
  "changer votre mot de passe",
  "changement de mot de passe",
  "alerte de sécurité",
  "alerte de securite",
];

export interface ShareRulePreset {
  id: string;
  label: string;
  description: string;
  mode: ShareMode;
  whitelistConfig: WhitelistConfig;
  blacklistConfig: BlacklistConfig;
  timeWindowMinutes: number | null;
  maxItems: number;
  allowRawBody: boolean;
  allowActionLinks: boolean;
  actionLinkConfig: ActionLinkConfig;
  allowDownloadEml: boolean;
  allowDownloadPdf: boolean;
  allowDownloadAttachments: boolean;
  refreshCooldownSec: number;
}

export const SHARE_RULE_PRESETS: ShareRulePreset[] = [
  {
    id: "netflix-otp",
    label: "Netflix 验证码 / 获取代码",
    description:
      "仅展示 Netflix 验证码和「获取代码」按钮，禁止查看邮件原文，自动屏蔽更改密码等敏感链接",
    mode: "OTP",
    whitelistConfig: {
      senderDomains: ["account.netflix.com", "netflix.com"],
      subjectKeywords: [
        "temporary access code",
        "sign-in code",
        "update your netflix household",
        "travel",
        "验证码",
        "临时访问码",
        "临时访问代码",
        "获取代码",
        "同户",
        "登录代码",
      ],
    },
    blacklistConfig: {
      useDefaultSensitivePreset: true,
      keywords: ["phone number changed", "membership canceled", "取消会员", "更改手机"],
    },
    timeWindowMinutes: 30,
    maxItems: 10,
    allowRawBody: false,
    allowActionLinks: true,
    actionLinkConfig: {
      labelKeywords: ["获取代码", "取得代碼", "Get Code"],
      excludeKeywords: [
        "更改密码",
        "重设密码",
        "重置密码",
        "注销",
        "password",
        "loginhelp",
        "help",
      ],
      blockSensitiveLinks: true,
      maxLinks: 1,
    },
    allowDownloadEml: false,
    allowDownloadPdf: false,
    allowDownloadAttachments: false,
    refreshCooldownSec: 15,
  },
  {
    id: "apple-receipt",
    label: "Apple 收据与发票",
    description: "展示 Apple 购买收据与账单邮件，支持下载原始 .eml、导出 .pdf 与附件",
    mode: "RECEIPT",
    whitelistConfig: {
      senderDomains: ["email.apple.com", "apple.com"],
      subjectKeywords: [
        "receipt",
        "invoice",
        "reçu",
        "facture",
        "收据",
        "发票",
        "your receipt from apple",
      ],
    },
    blacklistConfig: {
      useDefaultSensitivePreset: true,
      keywords: ["apple id code", "verify your", "verification code", "验证码"],
    },
    timeWindowMinutes: null,
    maxItems: 50,
    allowRawBody: true,
    allowActionLinks: false,
    actionLinkConfig: {},
    allowDownloadEml: true,
    allowDownloadPdf: true,
    allowDownloadAttachments: true,
    refreshCooldownSec: 20,
  },
  {
    id: "openai-otp",
    label: "OpenAI / ChatGPT 验证码",
    description: "仅放行最近 15 分钟内的 OpenAI 登录验证码",
    mode: "OTP",
    whitelistConfig: {
      senderDomains: ["openai.com", "tm.openai.com"],
      subjectKeywords: ["verification code", "code", "login", "验证码"],
    },
    blacklistConfig: {
      useDefaultSensitivePreset: true,
    },
    timeWindowMinutes: 15,
    maxItems: 8,
    allowRawBody: false,
    allowActionLinks: false,
    actionLinkConfig: {},
    allowDownloadEml: false,
    allowDownloadPdf: false,
    allowDownloadAttachments: false,
    refreshCooldownSec: 15,
  },
  {
    id: "generic-otp",
    label: "通用验证码",
    description: "最近 15 分钟 · 仅显示验证码",
    mode: "OTP",
    whitelistConfig: {
      subjectKeywords: ["code", "otp", "verify", "验证码", "动态码"],
    },
    blacklistConfig: {
      useDefaultSensitivePreset: true,
    },
    timeWindowMinutes: 15,
    maxItems: 10,
    allowRawBody: false,
    allowActionLinks: false,
    actionLinkConfig: {},
    allowDownloadEml: false,
    allowDownloadPdf: false,
    allowDownloadAttachments: false,
    refreshCooldownSec: 15,
  },
];

export interface EvaluatableEmail {
  id: string;
  accountId: string;
  fromAddress: string;
  envelopeTo?: string | null;
  toAddresses?: string[] | null;
  subject: string;
  textBody: string;
  receivedAt: Date | string;
  isDeleted?: boolean;
}

export interface EvaluatableRule {
  accountIds: string[];
  sourceEmailId?: string | null;
  whitelistConfig: WhitelistConfig;
  blacklistConfig: BlacklistConfig;
  timeWindowMinutes?: number | null;
}

export interface RuleEvaluationResult {
  allowed: boolean;
  expired: boolean;
  accountMatched: boolean;
  whitelistMatched: boolean;
  blockedByBlacklist: boolean;
  blockedTerm?: string;
  reason: string;
}

function normalizeList(items?: string[]): string[] {
  if (!items) return [];
  return items.map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function validateRegexPattern(pattern: string): {
  valid: boolean;
  error?: string;
} {
  const trimmed = pattern.trim();
  if (!trimmed) return { valid: true };
  if (trimmed.length > 200) {
    return { valid: false, error: "正则表达式长度不能超过 200 个字符" };
  }
  // Reject obvious catastrophic nested quantifiers (basic ReDoS guard)
  if (
    /\([^)]*[+*][^)]*\)[+*]/.test(trimmed) ||
    /\(\?:[^)]*[+*][^)]*\)[+*]/.test(trimmed) ||
    /\(\.\*\|\.\+\)\{2,}/.test(trimmed) ||
    /\(\.\*\)\{2,}/.test(trimmed) ||
    /\(\.\*\)\s*\(\.\*\)/.test(trimmed)
  ) {
    return { valid: false, error: "正则表达式存在嵌套量词风险，请简化表达式" };
  }
  try {
    new RegExp(trimmed, "i");
    return { valid: true };
  } catch (err) {
    return {
      valid: false,
      error: `正则表达式语法无效: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function evaluateEmailAgainstRule(
  email: EvaluatableEmail,
  rule: EvaluatableRule,
  now: Date = new Date(),
  options: { ignoreTimeWindow?: boolean } = {},
): RuleEvaluationResult {
  return prepareRuleMatcher(rule, now, options)(email);
}

// Only built-in literal terms are compiled. Custom text stays literal and is
// evaluated separately, including cases where a default was explicitly disabled.
const sensitivePreset = new RegExp(
  DEFAULT_SENSITIVE_BLACKLIST.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
);

function prepareFilters(rule: EvaluatableRule) {
  const wl = rule.whitelistConfig ?? {};
  const domains = normalizeList(wl.senderDomains).map((d) => d.replace(/^@/, ""));
  const emails = normalizeList(wl.senderEmails);
  const recipientEmails = normalizeList(wl.recipientEmails);
  const subjectKeywords = normalizeList(wl.subjectKeywords);
  const bodyKeywords = normalizeList(wl.bodyKeywords);
  const subjectRegexStr = wl.subjectRegex?.trim() ?? "";

  const bl = rule.blacklistConfig ?? { useDefaultSensitivePreset: true };
  const disabledDefaults = new Set(normalizeList(bl.disabledDefaultKeywords));
  const defaultTerms = bl.useDefaultSensitivePreset
    ? DEFAULT_SENSITIVE_BLACKLIST.filter((t) => !disabledDefaults.has(t.toLowerCase()))
    : [];
  return {
    accounts: new Set(rule.accountIds),
    wl,
    domains,
    emails,
    recipientEmails,
    subjectKeywords,
    bodyKeywords,
    subjectRegexStr,
    bl,
    defaultTerms,
    keywords: normalizeList(bl.keywords),
  };
}

// Reuse normalized criteria within one read, never across edits or visitors.
export function prepareRuleMatcher(
  rule: EvaluatableRule,
  now: Date,
  options: { ignoreTimeWindow?: boolean } = {},
) {
  const filters = prepareFilters(rule);
  return (email: EvaluatableEmail) => matchPrepared(email, rule, filters, now, options);
}

function matchPrepared(
  email: EvaluatableEmail,
  rule: EvaluatableRule,
  filters: ReturnType<typeof prepareFilters>,
  now: Date,
  options: { ignoreTimeWindow?: boolean },
): RuleEvaluationResult {
  const {
    accounts,
    wl,
    domains,
    emails,
    recipientEmails,
    subjectKeywords,
    bodyKeywords,
    subjectRegexStr,
    bl,
    defaultTerms,
    keywords,
  } = filters;
  if (email.isDeleted) {
    return {
      allowed: false,
      expired: false,
      accountMatched: false,
      whitelistMatched: false,
      blockedByBlacklist: false,
      reason: "邮件已删除",
    };
  }

  // 1. Account check
  const accountMatched =
    accounts.has(email.accountId) && (!rule.sourceEmailId || rule.sourceEmailId === email.id);
  if (!accountMatched) {
    return {
      allowed: false,
      expired: false,
      accountMatched: false,
      whitelistMatched: false,
      blockedByBlacklist: false,
      reason: "不在目标账户范围内",
    };
  }

  // 2. Time window check
  const receivedMs =
    email.receivedAt instanceof Date
      ? email.receivedAt.getTime()
      : new Date(email.receivedAt).getTime();
  if (!options.ignoreTimeWindow && rule.timeWindowMinutes && rule.timeWindowMinutes > 0) {
    const cutoffMs = now.getTime() - rule.timeWindowMinutes * 60_000;
    if (!Number.isFinite(receivedMs) || receivedMs < cutoffMs) {
      return {
        allowed: false,
        expired: true,
        accountMatched: true,
        whitelistMatched: false,
        blockedByBlacklist: false,
        reason: `超出时间窗口（仅显示最近 ${rule.timeWindowMinutes} 分钟）`,
      };
    }
  }

  const fromLower = (email.fromAddress ?? "").toLowerCase().trim();
  const fromDomain = fromLower.includes("@") ? (fromLower.split("@").pop() ?? "") : "";
  const subjectLower = (email.subject ?? "").toLowerCase();
  const bodyLower = (email.textBody ?? "").toLowerCase();
  const combinedLower = `${subjectLower}\n${bodyLower}`;

  // 3. Whitelist check (every configured field category must match at least one item)
  if (recipientEmails.length > 0 || wl.recipientScope === "envelope") {
    const actualRecipients = new Set<string>();
    const env = (email.envelopeTo ?? "").trim().toLowerCase();
    if (env) actualRecipients.add(env);
    for (const addr of wl.recipientScope === "envelope" ? [] : (email.toAddresses ?? [])) {
      const clean = addr.trim().toLowerCase();
      if (clean) actualRecipients.add(clean);
    }
    const recipientHit = recipientEmails.some((r) => actualRecipients.has(r));
    if (!recipientHit) {
      return {
        allowed: false,
        expired: false,
        accountMatched: true,
        whitelistMatched: false,
        blockedByBlacklist: false,
        reason: "收件地址未命中白名单",
      };
    }
  }

  if (domains.length > 0 || emails.length > 0) {
    const domainHit = domains.some((d) => fromDomain === d || fromDomain.endsWith(`.${d}`));
    const emailHit = emails.some((e) => fromLower === e);
    if (!domainHit && !emailHit) {
      return {
        allowed: false,
        expired: false,
        accountMatched: true,
        whitelistMatched: false,
        blockedByBlacklist: false,
        reason: "发件人未命中白名单",
      };
    }
  }

  if (subjectKeywords.length > 0) {
    const hit = subjectKeywords.some((kw) => subjectLower.includes(kw));
    if (!hit) {
      return {
        allowed: false,
        expired: false,
        accountMatched: true,
        whitelistMatched: false,
        blockedByBlacklist: false,
        reason: "主题未命中白名单关键词",
      };
    }
  }

  if (subjectRegexStr) {
    try {
      const re = new RegExp(subjectRegexStr, "i");
      if (!re.test(email.subject ?? "")) {
        return {
          allowed: false,
          expired: false,
          accountMatched: true,
          whitelistMatched: false,
          blockedByBlacklist: false,
          reason: "主题未匹配白名单正则",
        };
      }
    } catch {
      return {
        allowed: false,
        expired: false,
        accountMatched: true,
        whitelistMatched: false,
        blockedByBlacklist: false,
        reason: "白名单正则配置无效",
      };
    }
  }

  if (bodyKeywords.length > 0) {
    const hit = bodyKeywords.some((kw) => bodyLower.includes(kw));
    if (!hit) {
      return {
        allowed: false,
        expired: false,
        accountMatched: true,
        whitelistMatched: false,
        blockedByBlacklist: false,
        reason: "正文未命中白名单关键词",
      };
    }
  }

  // 4. Blacklist check (any hit forces DENY)
  // The constant literal prefilter only skips a full scan for misses.
  // Preserve list order and disabled defaults when reporting a match.
  const presetHit =
    defaultTerms.length && sensitivePreset.test(combinedLower)
      ? defaultTerms.find((t) => combinedLower.includes(t))
      : undefined;
  const term = presetHit ?? keywords.find((t) => combinedLower.includes(t));
  if (term) {
    return {
      allowed: false,
      expired: false,
      accountMatched: true,
      whitelistMatched: true,
      blockedByBlacklist: true,
      blockedTerm: term,
      reason: `命中安全黑名单: "${term}"`,
    };
  }

  if (bl.regex?.trim()) {
    try {
      const re = new RegExp(bl.regex.trim(), "i");
      const m = `${email.subject ?? ""}\n${email.textBody ?? ""}`.match(re);
      if (m) {
        return {
          allowed: false,
          expired: false,
          accountMatched: true,
          whitelistMatched: true,
          blockedByBlacklist: true,
          blockedTerm: m[0],
          reason: `命中黑名单正则: "${m[0]}"`,
        };
      }
    } catch {
      return {
        allowed: false,
        expired: false,
        accountMatched,
        whitelistMatched: true,
        blockedByBlacklist: true,
        reason: "黑名单正则配置无效",
      };
    }
  }

  return {
    allowed: true,
    expired: false,
    accountMatched: true,
    whitelistMatched: true,
    blockedByBlacklist: false,
    reason: "通过规则放行",
  };
}

export const matchesShareRule = evaluateEmailAgainstRule;
