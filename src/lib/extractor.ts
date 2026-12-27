import type {
  ActionLinkConfig,
  ExtractedCode,
  ExtractedEmailData,
  ExtractedLink,
  ReceiptSummary,
} from "@/db/schema";
import { validateRegexPattern } from "./rules";
import { stripHtmlToText } from "./sanitizer";

export interface ExtractorInput {
  fromAddress: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
  customRegex?: string | null;
}

interface PlatformRule {
  name: string;
  match: (from: string, subject: string) => boolean;
}

const PLATFORM_RULES: PlatformRule[] = [
  { name: "Netflix", match: (f, s) => f.includes("netflix.com") || /\bnetflix\b/i.test(s) },
  { name: "Apple", match: (f, s) => f.includes("apple.com") || f.includes("icloud.com") || /\bapple\b/i.test(s) },
  { name: "OpenAI", match: (f, s) => f.includes("openai.com") || /chatgpt|openai/i.test(s) },
  { name: "Google", match: (f, s) => f.includes("google.com") || f.includes("accounts.google") || /\bgoogle\b/i.test(s) },
  { name: "Microsoft", match: (f, s) => f.includes("microsoft.com") || f.includes("accountprotection.microsoft.com") || /\bmicrosoft\b/i.test(s) },
  { name: "Steam", match: (f, s) => f.includes("steampowered.com") || /\bsteam\b/i.test(s) },
  { name: "Spotify", match: (f, s) => f.includes("spotify.com") || /\bspotify\b/i.test(s) },
  { name: "GitHub", match: (f, s) => f.includes("github.com") || /\bgithub\b/i.test(s) },
  { name: "Discord", match: (f, s) => f.includes("discord.com") || /\bdiscord\b/i.test(s) },
];

const KEYWORD_CONTEXT =
  /(验证码|校验码|动态码|安全码|登录码|临时访问码|确认码|一次性密码|verification\s*code|access\s*code|sign[\s-]*in\s*code|login\s*code|security\s*code|one[\s-]*time\s*(?:pass)?code|passcode|\botp\b|\bpin\b|\bcode\b)/i;

const REJECT_BEFORE = /[#¥$€£￥]|https?:\/\/\S*$/i;

function isLikelyYearOrNoise(code: string, text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 8), index);
  const after = text.slice(index + code.length, Math.min(text.length, index + code.length + 8));

  // Reject hex colors like #123456
  if (REJECT_BEFORE.test(before.trimEnd().slice(-1))) return true;
  // Reject currency decimals like 19.99 or 1,234
  if (/^\.\d{2}\b/.test(after) || /,\d{3}\b/.test(before + code + after)) return true;
  // Reject currency amounts like "1500 TL", "USD 2500", "200 元"
  if (/^\s?(?:TL|TRY|USD|EUR|GBP|CNY|RMB|JPY|HKD|TWD|KRW|INR|AUD|CAD|元|円|圓|₺|\$|€|£|¥|￥|lira|dollars?|euros?)(?![A-Za-z])/i.test(after)) {
    return true;
  }
  if (/(?:TL|TRY|USD|EUR|GBP|CNY|RMB|JPY|HKD|TWD|KRW|INR|AUD|CAD|₺)\s*$/i.test(before.trimEnd())) {
    return true;
  }
  // Reject standalone years 1990-2039 unless immediately preceded by strong code label
  if (/^(199\d|20[0-3]\d)$/.test(code)) {
    const nearBefore = text.slice(Math.max(0, index - 28), index);
    if (!/(code|otp|验证码|校验码|访问码|pin)/i.test(nearBefore)) {
      return true;
    }
  }
  // Reject obvious date/time fragments like 2026-12-27 or 12:30
  if (/^[-/]\d{1,2}\b/.test(after) || /\d{1,2}[-/]$/.test(before)) return true;
  if (/^:\d{2}\b/.test(after) || /\d{1,2}:$/.test(before)) return true;
  // Reject copyright lines
  if (/©|copyright/i.test(text.slice(Math.max(0, index - 20), index))) return true;

  return false;
}

function addUniqueCode(list: ExtractedCode[], candidate: ExtractedCode): void {
  const existing = list.find((c) => c.code === candidate.code);
  if (!existing) {
    list.push(candidate);
  } else if (candidate.confidence > existing.confidence) {
    existing.confidence = candidate.confidence;
    existing.label = candidate.label;
    existing.source = candidate.source;
  }
}

const SENSITIVE_LINK_URL_PATTERNS = [
  /help\.netflix\.com/i,
  /\/manageaccountaccess(?:[/?#]|$)/i,
  /\/password(?:[/?#]|$)/i,
  /\/loginhelp(?:[/?#]|$)/i,
  /\/security(?:[/?#]|$)/i,
  /\/unsubscribe(?:[/?#]|$)/i,
  /\/notifications(?:[/?#]|$)/i,
  /\/youraccount(?:[/?#]|$)/i,
  /\/accountaccess(?:[/?#]|$)/i,
  /\/membership(?:[/?#]|$)/i,
  /\/cancel(?:[/?#]|$)/i,
  /\/billing(?:[/?#]|$)/i,
  /\/signout(?:[/?#]|$)/i,
  /\/logout(?:[/?#]|$)/i,
  /\/support(?:[/?#]|$)/i,
  /\/contactus(?:[/?#]|$)/i,
  /\/privacy(?:[/?#]|$)/i,
  /\/terms(?:[/?#]|$)/i,
  /\/help(?:\/|$)/i,
  /\/reset[-_]?password(?:[/?#]|$)/i,
  /\/change[-_]?password(?:[/?#]|$)/i,
  /\/recover(?:[/?#]|$)/i,
  /\/delete[-_]?account(?:[/?#]|$)/i,
  /\/deactivate(?:[/?#]|$)/i,
  /\/disable[-_]?2fa(?:[/?#]|$)/i,
];

const SENSITIVE_LINK_LABEL_PATTERNS = [
  /password/i,
  /密码/,
  /sign\s*out/i,
  /log\s*out/i,
  /退出/,
  /注销/,
  /管理访问/,
  /cancel/i,
  /取消/,
  /\bhelp\b/i,
  /帮助/,
  /support/i,
  /支持/,
  /unsubscribe/i,
  /退订/,
  /manage\s*account/i,
  /your\s*account/i,
  /管理账[户戶]/,
  /账[户戶]设置/,
  /not\s*me/i,
  /wasn'?t\s*me/i,
  /didn'?t\s*request/i,
  /不是我/,
  /非本人/,
  /未请求/,
  /privacy/i,
  /隐私/,
  /terms/i,
  /条款/,
  /contact/i,
  /联系/,
  /learn\s*more/i,
  /了解更多/,
];

const NETFLIX_SAFE_PATH_RE = /\/(?:account\/)?(?:travel\/verify|update-primary-location|get-code)(?:\/|$)/i;
const NETFLIX_SAFE_LABEL_RE =
  /^(?:get\s*(?:temporary\s*access\s*)?code|yes,?\s*this\s*was\s*me|confirm\s*update|update\s*(?:your\s*)?netflix\s*household|获取代码|获取临时访问代码|取得代碼|是我本人|是[，,]?\s*这是我本人|确认更新同户|更新\s*netflix\s*同户)/i;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}

function parseHttpsOrHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isSensitiveActionLink(link: Pick<ExtractedLink, "url" | "label">): boolean {
  const url = (link.url ?? "").trim();
  const label = (link.label ?? "").trim();
  const parsed = parseHttpsOrHttpUrl(url);
  const urlTarget = parsed ? `${parsed.hostname}${parsed.pathname}${parsed.search}` : url;

  if (SENSITIVE_LINK_URL_PATTERNS.some((re) => re.test(urlTarget))) return true;
  if (label && SENSITIVE_LINK_LABEL_PATTERNS.some((re) => re.test(label))) return true;
  return false;
}

function isSafeNetflixLink(url: string, label: string): { safe: boolean; parsed?: URL } {
  const parsed = parseHttpsOrHttpUrl(url);
  if (!parsed || parsed.protocol !== "https:") return { safe: false };
  const host = parsed.hostname.toLowerCase();
  if (!(host === "netflix.com" || host.endsWith(".netflix.com"))) return { safe: false };
  if (host === "help.netflix.com") return { safe: false };
  if (isSensitiveActionLink({ url, label })) return { safe: false };
  const isSafePath = NETFLIX_SAFE_PATH_RE.test(parsed.pathname);
  const isSafeLabel = Boolean(label) && NETFLIX_SAFE_LABEL_RE.test(label);
  return {
    safe: isSafePath || (parsed.pathname !== "/" && isSafeLabel),
    parsed,
  };
}

export function sanitizeStoredActionLinks(links?: ExtractedLink[] | null): ExtractedLink[] {
  if (!links?.length) return [];
  const result: ExtractedLink[] = [];
  for (const link of links) {
    if (!link?.url) continue;
    if (isSensitiveActionLink(link)) continue;
    const parsed = parseHttpsOrHttpUrl(link.url);
    if (!parsed) continue;
    const host = parsed.hostname.toLowerCase();
    if (host === "netflix.com" || host.endsWith(".netflix.com")) {
      if (!isSafeNetflixLink(link.url, link.label).safe) continue;
    }
    result.push(link);
  }
  return result;
}

export function extractCandidateLinksFromHtml(html: string, text = ""): ExtractedLink[] {
  const candidates: ExtractedLink[] = [];
  const seen = new Map<string, number>();

  const pushCandidate = (url: string, rawLabel: string) => {
    const cleanUrl = decodeHtmlEntities(url).trim();
    const parsed = parseHttpsOrHttpUrl(cleanUrl);
    if (!parsed) return;
    const label = rawLabel.trim();
    if (!label) return;
    const existingIdx = seen.get(cleanUrl);
    if (existingIdx !== undefined) {
      const existing = candidates[existingIdx];
      if (existing.label === cleanUrl && label !== cleanUrl) {
        existing.label = label;
      }
      return;
    }
    if (candidates.length >= 50) return;
    seen.set(cleanUrl, candidates.length);
    candidates.push({ url: cleanUrl, label, kind: "action" });
  };

  if (html) {
    const linkRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while ((match = linkRegex.exec(html)) !== null) {
      const rawUrl = decodeHtmlEntities(match[1]).trim();
      if (/^(?:javascript|vbscript|mailto|data):/i.test(rawUrl)) continue;
      const label = stripHtmlToText(match[2]).trim();
      pushCandidate(rawUrl, label);
    }
  }

  if (candidates.length === 0 && text) {
    const rawUrls = text.match(/https?:\/\/[^\s"'<>)]+/gi) ?? [];
    for (const u of rawUrls) {
      if (candidates.length >= 20) break;
      pushCandidate(u, u);
    }
  }

  return candidates;
}

export function hasCustomActionLinkFilter(config?: ActionLinkConfig | null): boolean {
  return Boolean(
    config?.labelKeywords?.some((s) => s.trim()) ||
      config?.urlKeywords?.some((s) => s.trim()) ||
      config?.allowRegex?.trim(),
  );
}

function normalizeKeywords(items?: string[]): string[] {
  if (!items?.length) return [];
  return items.map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function filterActionLinks(params: {
  extractedLinks?: ExtractedLink[] | null;
  htmlBody?: string;
  textBody?: string;
  config?: ActionLinkConfig | null;
}): ExtractedLink[] {
  const config = params.config ?? {};
  const hasCustom = hasCustomActionLinkFilter(config);
  const candidates: ExtractedLink[] = [];
  const seen = new Set<string>();

  const append = (link: ExtractedLink) => {
    if (!link?.url || seen.has(link.url)) return;
    seen.add(link.url);
    candidates.push(link);
  };

  for (const link of params.extractedLinks ?? []) {
    append(link);
  }
  if (hasCustom && (params.htmlBody || params.textBody)) {
    for (const link of extractCandidateLinksFromHtml(params.htmlBody ?? "", params.textBody)) {
      append(link);
    }
  }

  if (!candidates.length) return [];

  const allowRegexStr = config.allowRegex?.trim() ?? "";
  let allowRegex: RegExp | null = null;
  if (allowRegexStr) {
    const validation = validateRegexPattern(allowRegexStr);
    if (!validation.valid) return [];
    allowRegex = new RegExp(allowRegexStr, "i");
  }

  const labelKeywords = normalizeKeywords(config.labelKeywords);
  const urlKeywords = normalizeKeywords(config.urlKeywords);
  const excludeKeywords = normalizeKeywords(config.excludeKeywords);
  const blockSensitive = config.blockSensitiveLinks !== false;
  const maxLinks = Math.min(5, Math.max(1, Math.trunc(config.maxLinks ?? 5)));

  const filtered: ExtractedLink[] = [];
  for (const link of candidates) {
    if (!parseHttpsOrHttpUrl(link.url)) continue;
    if (blockSensitive && isSensitiveActionLink(link)) continue;

    const labelLower = (link.label ?? "").toLowerCase();
    const urlLower = (link.url ?? "").toLowerCase();
    const combinedLower = `${labelLower} ${urlLower}`;

    if (excludeKeywords.length > 0 && excludeKeywords.some((kw) => combinedLower.includes(kw))) {
      continue;
    }
    if (labelKeywords.length > 0 && !labelKeywords.some((kw) => labelLower.includes(kw))) {
      continue;
    }
    if (urlKeywords.length > 0 && !urlKeywords.some((kw) => urlLower.includes(kw))) {
      continue;
    }
    if (allowRegex && !allowRegex.test(`${link.label}\n${link.url}`)) {
      continue;
    }

    filtered.push(link);
    if (filtered.length >= maxLinks) break;
  }

  return filtered;
}

function extractNetflix(text: string, html: string): {
  codes: ExtractedCode[];
  links: ExtractedLink[];
} {
  const codes: ExtractedCode[] = [];
  const links: ExtractedLink[] = [];
  const seenUrl = new Map<string, number>();

  // 4-digit Netflix sign-in / temporary access code
  const codePatterns = [
    /(?:sign[\s-]*in\s*code|temporary\s*access\s*code|access\s*code|验证码|临时访问码|登录代码|输入此代码)[^\d]{0,40}(\d{4})\b/gi,
    /\b(\d{4})\b[^\n]{0,30}(?:enter this code|sign in to netflix|输入此代码|登录 Netflix)/gi,
  ];
  for (const re of codePatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[1]) {
        addUniqueCode(codes, {
          code: m[1],
          label: "Netflix 验证码",
          confidence: 0.98,
          source: "platform",
        });
      }
    }
  }

  // Fallback standalone 4-digit line typical of Netflix emails
  const lineMatch = text.match(/^\s*(\d{4})\s*$/m);
  if (lineMatch && !isLikelyYearOrNoise(lineMatch[1], text, lineMatch.index ?? 0)) {
    addUniqueCode(codes, {
      code: lineMatch[1],
      label: "Netflix 登录码",
      confidence: 0.92,
      source: "platform",
    });
  }

  const pushLink = (url: string, label: string, parsed: URL) => {
    const kind: ExtractedLink["kind"] = /primary-location|household|同户|是我本人|was\s*me/i.test(
      `${parsed.pathname} ${label}`,
    )
      ? "household"
      : "verify";
    const resolvedLabel = label || (kind === "household" ? "更新 Netflix 同户设备" : "获取代码");
    const existingIdx = seenUrl.get(url);
    if (existingIdx !== undefined) {
      const existing = links[existingIdx];
      const existingIsUrl = /^https?:\/\//i.test(existing.label);
      const nextIsUrl = /^https?:\/\//i.test(resolvedLabel);
      if (existingIsUrl && !nextIsUrl) {
        existing.label = resolvedLabel;
      }
      return;
    }
    seenUrl.set(url, links.length);
    links.push({ url, label: resolvedLabel, kind });
  };

  // Strict action links (only household update / temporary access / get code)
  const linkRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRegex.exec(html)) !== null) {
    const url = decodeHtmlEntities(lm[1]).trim();
    const label = stripHtmlToText(lm[2]).trim();
    const check = isSafeNetflixLink(url, label);
    if (!check.safe || !check.parsed) continue;
    pushLink(url, label, check.parsed);
  }

  // Plain-text URL fallback (strict safe pathname only)
  if (links.length === 0) {
    const rawUrls = text.match(/https:\/\/(?:[a-z0-9-]+\.)*netflix\.com\/[^\s"'<>)]+/gi) ?? [];
    for (const u of rawUrls) {
      const parsed = parseHttpsOrHttpUrl(u);
      if (!parsed || parsed.protocol !== "https:") continue;
      if (parsed.hostname.toLowerCase() === "help.netflix.com") continue;
      if (isSensitiveActionLink({ url: u, label: "" })) continue;
      if (!NETFLIX_SAFE_PATH_RE.test(parsed.pathname)) continue;
      pushLink(u, "", parsed);
    }
  }

  return { codes, links };
}

function extractApple(subject: string, text: string): {
  codes: ExtractedCode[];
  receiptSummary?: ReceiptSummary;
} {
  const codes: ExtractedCode[] = [];
  const normalized = text.replace(/[\u00A0\u202F]/g, " ");

  // 6-digit Apple ID verification code
  const codeMatch = normalized.match(
    /(?:verification\s*code|apple\s*(?:id|account)\s*code|验证码)[^\d]{0,40}(\d{6})\b/i,
  );
  if (codeMatch?.[1]) {
    addUniqueCode(codes, {
      code: codeMatch[1],
      label: "Apple ID 验证码",
      confidence: 0.98,
      source: "platform",
    });
  }

  // Apple receipt summary extraction (EN / ZH / FR / TR)
  const isReceipt =
    /receipt|invoice|reçu|facture|achats|收据|发票|order|订单|your purchase/i.test(
      `${subject} ${normalized}`,
    );
  if (!isReceipt) return { codes };

  const orderMatch =
    normalized.match(
      /(?:order\s*id|n°\s*de\s*commande|commande|订单号|订单\s*ID)[\s:：#]*([A-Za-z0-9]{6,20})\b/i,
    ) ??
    normalized.match(
      /(?:document\s*no\.?|n°\s*de\s*document|document|单据编号)[\s:：#]*([A-Za-z0-9]{6,20})\b/i,
    );

  const CUR = "([¥$€£￥₺₩₹]|USD|HKD|CNY|JPY|GBP|EUR|TWD|SGD|TRY|KRW|AUD|CAD|CHF|INR)";
  const NUM = "(-?\\d{1,3}(?:[.,]\\d{3})+[.,]\\d{1,2}|-?\\d{1,6}(?:[.,]\\d{1,2})?)";

  const currencyMap: Record<string, string> = {
    "¥": "CNY",
    "￥": "CNY",
    $: "USD",
    "€": "EUR",
    "£": "GBP",
    "₺": "TRY",
    "₩": "KRW",
    "₹": "INR",
  };
  const symbolRe = /^[¥$€£￥₺₩₹]$/;

  const formatAmount = (num: string, curRaw: string, trailing: boolean) => {
    const currency = currencyMap[curRaw] || curRaw || undefined;
    let amount = num;
    if (curRaw) {
      if (symbolRe.test(curRaw)) {
        amount = trailing ? `${num} ${curRaw}` : `${curRaw}${num}`;
      } else {
        amount = `${num} ${curRaw}`;
      }
    }
    return { amount, currency };
  };

  let amountInfo: { amount: string; currency?: string } | undefined;

  // Priority 1: Explicit total (strictly exclude Sous-total / Subtotal / Sub-total)
  const totalRe = new RegExp(
    `(?<![a-zA-Z-])(?:total|总计|合计|实付|金额)[\\s:：]*(?:${CUR}\\s*${NUM}|${NUM}\\s*${CUR}?)`,
    "gi",
  );
  let fallbackNoCurrency: { amount: string; currency?: string } | undefined;
  let tm: RegExpExecArray | null;
  while ((tm = totalRe.exec(normalized)) !== null) {
    if (tm[1] && tm[2]) {
      amountInfo = formatAmount(tm[2], tm[1], false);
      break;
    }
    if (tm[3]) {
      const candidate = formatAmount(tm[3], tm[4] || "", true);
      if (tm[4]) {
        amountInfo = candidate;
        break;
      }
      if (!fallbackNoCurrency) fallbackNoCurrency = candidate;
    }
  }

  // Priority 2: Payment method total fallback (modern Apple localized receipts omit TOTAL)
  if (!amountInfo) {
    const paymentRe = new RegExp(
      `(?:PayPal(?:\\s*\\([^)\\n]*\\))?|Apple\\s*Pay|Store\\s*Credit|Solde\\s*du\\s*compte\\s*Apple|Visa(?:\\s*[•*x\\d]+)?|Mastercard(?:\\s*[•*x\\d]+)?|Amex(?:\\s*[•*x\\d]+)?|Alipay|WeChat\\s*Pay|支付宝|微信支付)[\\s:：]*(?:${CUR}\\s*${NUM}|${NUM}\\s*${CUR})`,
      "i",
    );
    const pm = normalized.match(paymentRe);
    if (pm) {
      if (pm[1] && pm[2]) amountInfo = formatAmount(pm[2], pm[1], false);
      else if (pm[3] && pm[4]) amountInfo = formatAmount(pm[3], pm[4], true);
    }
  }

  if (!amountInfo && fallbackNoCurrency) {
    amountInfo = fallbackNoCurrency;
  }

  const dateMatch =
    normalized.match(
      /(?:invoice\s*date|date\s*de\s*la\s*facture|date|日期)[\s:：]*(\d{4}[年\-/]\d{1,2}[月\-/]\d{1,2}日?|[A-Z][a-z]{2,8}\s+\d{1,2},\s*\d{4}|\d{1,2}\s+[A-Za-zÀ-ÿ]{2,12}\.?\s+\d{4})/i,
    ) ??
    normalized.match(/^\s*(\d{1,2}\s+[A-Za-zÀ-ÿ]{2,12}\.?\s+\d{4})\s*$/m);

  const summary: ReceiptSummary = {};
  if (orderMatch?.[1]) summary.orderId = orderMatch[1];
  if (amountInfo?.amount) summary.amount = amountInfo.amount;
  if (amountInfo?.currency) summary.currency = amountInfo.currency;
  if (dateMatch?.[1]) summary.date = dateMatch[1];

  return {
    codes,
    receiptSummary: Object.keys(summary).length > 0 ? summary : undefined,
  };
}

function extractHeuristicCodes(subject: string, bodyText: string): ExtractedCode[] {
  const results: ExtractedCode[] = [];
  const combined = `${subject}\n${bodyText}`;

  const tokenRe = /\b([0-9]{4,8}|[A-Z0-9]{6,8})\b/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(combined)) !== null) {
    const token = match[1];
    const index = match.index;

    // Alphanumeric tokens must contain at least one digit and not be all uppercase words
    if (!/\d/.test(token)) continue;
    if (/[A-Z]/.test(token) && !/(code|otp|验证码|校验码)/i.test(combined.slice(Math.max(0, index - 40), index + 40))) {
      continue;
    }

    if (isLikelyYearOrNoise(token, combined, index)) continue;

    const windowStart = Math.max(0, index - 60);
    const windowEnd = Math.min(combined.length, index + token.length + 40);
    const context = combined.slice(windowStart, windowEnd);

    if (!KEYWORD_CONTEXT.test(context)) continue;

    const distanceToKeyword = (() => {
      const before = combined.slice(windowStart, index);
      const km = before.match(/(验证码|校验码|动态码|安全码|登录码|code|otp|pin|passcode)/gi);
      if (!km) return 50;
      const last = km[km.length - 1];
      const pos = before.lastIndexOf(last);
      return before.length - pos - last.length;
    })();

    let confidence = 0.65;
    if (distanceToKeyword <= 12) confidence += 0.2;
    else if (distanceToKeyword <= 28) confidence += 0.1;
    if (/^\d{6}$/.test(token)) confidence += 0.08;
    else if (/^\d{4}$/.test(token)) confidence += 0.05;
    if (index < subject.length) confidence += 0.04;

    addUniqueCode(results, {
      code: token,
      label: "验证码",
      confidence: Math.min(0.95, Number(confidence.toFixed(2))),
      source: "heuristic",
    });
  }

  return results;
}

export function extractEmailData(input: ExtractorInput): ExtractedEmailData {
  const fromLower = (input.fromAddress ?? "").toLowerCase();
  const subject = input.subject ?? "";
  const html = input.htmlBody ?? "";
  const textBody = (input.textBody || stripHtmlToText(html)).slice(0, 50_000);

  const matchedPlatform = PLATFORM_RULES.find((p) => p.match(fromLower, subject))?.name;
  const codes: ExtractedCode[] = [];
  const actionLinks: ExtractedLink[] = [];
  let receiptSummary: ReceiptSummary | undefined;

  // Custom regex override (e.g. from share rule)
  if (input.customRegex) {
    try {
      const re = new RegExp(input.customRegex, "i");
      const m = `${subject}\n${textBody}`.match(re);
      const captured = m?.[1] ?? m?.[0];
      if (captured) {
        addUniqueCode(codes, {
          code: captured.trim(),
          label: "自定义提取",
          confidence: 1.0,
          source: "custom",
        });
      }
    } catch {
      // Ignore invalid user-supplied regex safely
    }
  }

  // Platform-specific extractors
  let skipHeuristic = false;
  if (matchedPlatform === "Netflix") {
    const nf = extractNetflix(textBody, html);
    for (const c of nf.codes) addUniqueCode(codes, c);
    actionLinks.push(...nf.links);
  } else if (matchedPlatform === "Apple") {
    const ap = extractApple(subject, textBody);
    for (const c of ap.codes) addUniqueCode(codes, c);
    receiptSummary = ap.receiptSummary;
    if (ap.receiptSummary) skipHeuristic = true;
  }

  // Generic heuristic OTP extractor
  if (!skipHeuristic) {
    const heuristic = extractHeuristicCodes(subject, textBody);
    for (const c of heuristic) {
      addUniqueCode(codes, c);
    }
  }

  // Sort codes by confidence descending and keep top 5
  codes.sort((a, b) => b.confidence - a.confidence);

  return {
    platform: matchedPlatform,
    codes: codes.slice(0, 5),
    actionLinks: actionLinks.slice(0, 5),
    receiptSummary,
  };
}
