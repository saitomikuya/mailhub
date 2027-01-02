import { desc, eq, inArray, and, gte, ilike, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import {
  attachments,
  emails,
  shareAccessLogs,
  type ExtractedEmailData,
  type ShareAction,
  type ShareRule,
} from "@/db/schema";
import { extractEmailData, filterActionLinks, hasCustomActionLinkFilter } from "./extractor";
import { prepareRuleMatcher, type EvaluatableRule } from "./rules";
import { cleanSnippet } from "./sanitizer";

export { getActiveRuleByToken } from "./share-access";

export function buildPublicRulePayload(rule: ShareRule, cooldownRemainingSec: number) {
  return {
    name: rule.name,
    single: Boolean(rule.sourceEmailId),
    expiresAt: rule.expiresAt ? rule.expiresAt.toISOString() : null,
    version: rule.updatedAt.toISOString(),
    description: rule.description,
    mode: rule.mode,
    timeWindowMinutes: rule.timeWindowMinutes,
    allowRawBody: rule.allowRawBody,
    allowActionLinks: rule.allowActionLinks,
    allowDownloadEml: rule.allowRawBody && rule.allowDownloadEml,
    allowDownloadPdf: rule.allowRawBody && rule.allowDownloadPdf,
    allowDownloadAttachments: rule.allowDownloadAttachments,
    refreshCooldownSec: rule.refreshCooldownSec,
    cooldownRemainingSec,
  };
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

function normalizeWhitelistValues(items?: string[]): string[] {
  if (!items?.length) return [];
  return items.map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export async function logShareAccess(params: {
  ruleId: string;
  action: ShareAction;
  emailId?: string | null;
  clientIp: string;
  userAgent: string;
}): Promise<void> {
  try {
    const db = getDb();
    await db.insert(shareAccessLogs).values({
      ruleId: params.ruleId,
      action: params.action,
      emailId: params.emailId ?? null,
      clientIp: params.clientIp.slice(0, 128),
      userAgent: params.userAgent.slice(0, 500),
    });
  } catch (err) {
    console.error("[share-audit] failed to log access:", err);
  }
}

export interface PublicEmailDTO {
  id: string;
  fromAddress: string;
  fromName: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  extractedData: ExtractedEmailData;
  htmlBodySanitized?: string;
  textBody?: string;
  hasRawEml: boolean;
  attachments: Array<{
    id: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
  }>;
}

export const SHARE_SCAN_LIMIT = 200;

export async function getRuleCandidates(
  rule: EvaluatableRule,
  includeHtml = false,
  ignoreWindow = false,
  now = new Date(),
  scanLimit = SHARE_SCAN_LIMIT,
) {
  if (!rule.accountIds?.length) return [];
  const conditions: SQL[] = [
    inArray(emails.accountId, rule.accountIds),
    eq(emails.isDeleted, false),
  ];
  if (rule.sourceEmailId) {
    conditions.push(eq(emails.id, rule.sourceEmailId));
  }
  if (!ignoreWindow && rule.timeWindowMinutes) {
    conditions.push(
      gte(emails.receivedAt, new Date(now.getTime() - rule.timeWindowMinutes * 60_000)),
    );
  }
  if (rule.whitelistConfig) {
    const wl = rule.whitelistConfig;
    const domains = normalizeWhitelistValues(wl.senderDomains).map((d) => d.replace(/^@/, ""));
    const senderEmails = normalizeWhitelistValues(wl.senderEmails);
    if (domains.length > 0 || senderEmails.length > 0) {
      const senderPreds: SQL[] = [];
      for (const e of senderEmails) {
        senderPreds.push(sql`lower(trim(${emails.fromAddress})) = ${e}`);
      }
      for (const d of domains) {
        const atPattern = `%@${escapeLike(d)}`;
        const dotPattern = `%.${escapeLike(d)}`;
        senderPreds.push(sql`lower(trim(${emails.fromAddress})) LIKE ${atPattern}`);
        senderPreds.push(sql`lower(trim(${emails.fromAddress})) LIKE ${dotPattern}`);
      }
      const senderOr = or(...senderPreds);
      if (senderOr) conditions.push(senderOr);
    }

    const recipientEmails = normalizeWhitelistValues(wl.recipientEmails);
    if (recipientEmails.length > 0) {
      const delivered = inArray(sql`lower(trim(${emails.envelopeTo}))`, recipientEmails);
      const headers = sql`mailhub_normalized_recipients(${emails.toAddresses}) && ARRAY[${sql.join(
        recipientEmails.map((r) => sql`${r}`),
        sql`,`,
      )}]::text[]`;
      conditions.push(wl.recipientScope === "envelope" ? delivered : or(delivered, headers)!);
    }

    const subjectKeywords = normalizeWhitelistValues(wl.subjectKeywords);
    if (subjectKeywords.length > 0) {
      const kwPreds = subjectKeywords.map((kw) => ilike(emails.subject, `%${escapeLike(kw)}%`));
      const kwOr = or(...kwPreds);
      if (kwOr) conditions.push(kwOr);
    }
  }
  return getDb()
    .select({
      id: emails.id,
      accountId: emails.accountId,
      fromAddress: emails.fromAddress,
      fromName: emails.fromName,
      envelopeTo: emails.envelopeTo,
      toAddresses: emails.toAddresses,
      subject: emails.subject,
      snippet: emails.snippet,
      textBody: emails.textBody,
      htmlBodySanitized: includeHtml ? emails.htmlBodySanitized : sql<string>`''`,
      extractedData: emails.extractedData,
      rawEmlPath: emails.rawEmlPath,
      receivedAt: emails.receivedAt,
      isDeleted: emails.isDeleted,
    })
    .from(emails)
    .where(and(...conditions))
    .orderBy(desc(emails.receivedAt), desc(emails.id))
    .limit(Math.min(SHARE_SCAN_LIMIT, scanLimit));
}

// Expired diagnostics can only follow in-window rows (identical descending
// order). A preview may show them, but cannot displace any visible row.
export async function evaluateCandidates(
  rule: EvaluatableRule & { maxItems?: number },
  includeHtml: boolean,
  diagnostics = false,
) {
  const now = new Date();
  const maxItems = rule.maxItems ?? 10;
  const evaluate = prepareRuleMatcher(rule, now, { ignoreTimeWindow: diagnostics });
  async function read(limit: number) {
    const rows = await getRuleCandidates(rule, includeHtml, diagnostics, now, limit);
    let count = 0;
    const candidates = [];
    for (const email of rows) {
      const result = evaluate(email);
      const expired = !!(
        rule.timeWindowMinutes &&
        email.receivedAt.getTime() < now.getTime() - rule.timeWindowMinutes * 60_000
      );
      const limited = !expired && count >= maxItems;
      if (result.allowed && !expired && !limited) count++;
      candidates.push({ email, result, expired, limited });
      if (!diagnostics && count >= maxItems) break;
    }
    return { candidates, count };
  }

  // Most feeds fill from the newest few rows. Keep a small cushion for blocked
  // messages. Keep the full window when matching both envelope and headers:
  // a small LIMIT can make PostgreSQL scan by date instead of combining the
  // two address indexes on a large shared mailbox.
  const matchHeaders =
    rule.whitelistConfig?.recipientEmails?.length &&
    rule.whitelistConfig.recipientScope !== "envelope";
  if (
    !diagnostics &&
    !matchHeaders &&
    maxItems <= SHARE_SCAN_LIMIT / 2 &&
    !rule.whitelistConfig?.bodyKeywords?.length &&
    !rule.whitelistConfig?.subjectRegex &&
    !rule.blacklistConfig?.regex
  ) {
    const limit = maxItems + 4;
    const head = await read(limit);
    if (head.count >= maxItems || head.candidates.length < limit) return head;
  }
  // Re-read from the top instead of merging two snapshots. A concurrent arrival
  // or deletion cannot create gaps, duplicates or an extra visible item.
  return read(SHARE_SCAN_LIMIT);
}

async function visibleRows(rule: ShareRule, includeHtml = false) {
  const { candidates } = await evaluateCandidates(rule, includeHtml);
  return candidates.filter((c) => c.result.allowed && !c.expired && !c.limited).map((c) => c.email);
}

export async function visiblePublicIds(rule: ShareRule) {
  return new Set((await visibleRows(rule)).map((row) => row.id));
}

// Form batches only until the next turn of the event loop. Remove the key
// BEFORE reading: a later visitor must never inherit a pre-deletion snapshot.
// The route checks each request's own rate limit, passcode and expiry.
const waiting = new Map<string, Promise<PublicEmailDTO[]>>();
export async function getFilteredPublicEmails(
  rule: ShareRule,
  options: { q?: string; summary?: boolean } = {},
): Promise<PublicEmailDTO[]> {
  if (!options.summary || options.q) return readPublicEmails(rule, options);
  const key = JSON.stringify([rule.id, rule.token, rule.updatedAt.valueOf()]);
  const existing = waiting.get(key);
  if (existing) return existing;
  const result = new Promise<PublicEmailDTO[]>((resolve) => {
    setImmediate(() => {
      waiting.delete(key);
      resolve(readPublicEmails(rule, options));
    });
  });
  waiting.set(key, result);
  return result;
}

async function readPublicEmails(
  rule: ShareRule,
  options: { q?: string; summary?: boolean },
): Promise<PublicEmailDTO[]> {
  const db = getDb();
  const q = options.q?.trim().toLowerCase() ?? "";
  const needHtml =
    (rule.allowRawBody && !options.summary) ||
    (rule.allowActionLinks && hasCustomActionLinkFilter(rule.actionLinkConfig)) ||
    Boolean(rule.customExtractRegex);
  // Scope and limit come before search. A hidden snippet never influences matches.
  const visible = await visibleRows(rule, needHtml);
  const sliced = visible.filter((row) => {
    if (!q) return true;
    const summary = rule.mode === "RECEIPT" ? row.extractedData?.receiptSummary : undefined;
    const text = [
      row.subject,
      row.fromAddress,
      row.fromName,
      summary?.orderId,
      summary?.amount,
      rule.allowRawBody ? cleanSnippet(row.snippet, row.subject) : "",
    ].join(" ");
    return text.toLowerCase().includes(q);
  });
  if (!sliced.length) return [];

  const attMap = new Map<
    string,
    Array<{ id: string; filename: string; contentType: string; sizeBytes: number }>
  >();

  if (rule.allowDownloadAttachments) {
    const ids = sliced.map((e) => e.id);
    const attRows = await db
      .select({
        id: attachments.id,
        emailId: attachments.emailId,
        filename: attachments.filename,
        contentType: attachments.contentType,
        sizeBytes: attachments.sizeBytes,
        isInline: attachments.isInline,
      })
      .from(attachments)
      .where(inArray(attachments.emailId, ids));

    for (const att of attRows) {
      if (att.isInline) continue;
      const list = attMap.get(att.emailId) ?? [];
      list.push({
        id: att.id,
        filename: att.filename,
        contentType: att.contentType,
        sizeBytes: att.sizeBytes,
      });
      attMap.set(att.emailId, list);
    }
  }

  return sliced.map((row) => {
    // Re-run custom extraction regex if configured on the rule
    const extracted = rule.customExtractRegex
      ? extractEmailData({
          fromAddress: row.fromAddress,
          subject: row.subject,
          textBody: row.textBody,
          htmlBody: row.htmlBodySanitized,
          customRegex: rule.customExtractRegex,
        })
      : row.extractedData;

    const dto: PublicEmailDTO = {
      id: row.id,
      fromAddress: row.fromAddress,
      fromName: row.fromName,
      subject: row.subject,
      snippet: rule.allowRawBody ? cleanSnippet(row.snippet, row.subject) : "",
      receivedAt: row.receivedAt.toISOString(),
      extractedData: {
        platform: extracted?.platform,
        codes: rule.mode === "OTP" ? (extracted?.codes ?? []) : [],
        actionLinks: rule.allowActionLinks
          ? filterActionLinks({
              extractedLinks: extracted?.actionLinks ?? [],
              htmlBody: row.htmlBodySanitized,
              textBody: row.textBody,
              config: rule.actionLinkConfig,
            })
          : [],
        receiptSummary: rule.mode === "RECEIPT" ? extracted?.receiptSummary : undefined,
      },
      hasRawEml: rule.allowRawBody && rule.allowDownloadEml && Boolean(row.rawEmlPath),
      attachments: rule.allowDownloadAttachments ? (attMap.get(row.id) ?? []) : [],
    };

    if (rule.allowRawBody && !options.summary) {
      dto.htmlBodySanitized = row.htmlBodySanitized;
      dto.textBody = row.textBody;
    }

    return dto;
  });
}

export async function verifyPublicEmailAccess(rule: ShareRule, emailId: string) {
  const visible = await visibleRows(rule);
  return visible.find((row) => row.id === emailId) ?? null;
}
