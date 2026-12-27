import type { ActionLinkConfig } from "@/db/schema";
import { evaluateEmailAgainstRule, type EvaluatableRule } from "@/lib/rules";
import { getRuleCandidates } from "@/lib/public-share";
import { extractEmailData, filterActionLinks, hasCustomActionLinkFilter } from "@/lib/extractor";

export async function simulateShare(
  rule: EvaluatableRule & {
    maxItems?: number;
    customExtractRegex?: string | null;
    allowActionLinks?: boolean;
    actionLinkConfig?: ActionLinkConfig;
  },
) {
  const includeHtml =
    Boolean(rule.allowActionLinks && hasCustomActionLinkFilter(rule.actionLinkConfig)) ||
    Boolean(rule.customExtractRegex);
  const rows = await getRuleCandidates(rule, includeHtml, true);
  const now = new Date();
  const matched = [];
  const blockedByBlacklist = [];
  let visible = 0;
  for (const email of rows) {
    const result = evaluateEmailAgainstRule(email, rule, now, { ignoreTimeWindow: true });
    const base = {
      id: email.id,
      subject: email.subject,
      fromAddress: email.fromAddress,
      receivedAt: email.receivedAt.toISOString(),
    };
    if (result.allowed) {
      const { expired } = evaluateEmailAgainstRule(email, rule, now);
      const limited = !expired && visible >= (rule.maxItems ?? 10);
      if (!expired && !limited) visible++;
      const data = rule.customExtractRegex
        ? extractEmailData({
            fromAddress: email.fromAddress,
            subject: email.subject,
            textBody: email.textBody,
            htmlBody: email.htmlBodySanitized,
            customRegex: rule.customExtractRegex,
          })
        : email.extractedData;
      const actionLinks = rule.allowActionLinks
        ? filterActionLinks({
            extractedLinks: data.actionLinks,
            htmlBody: email.htmlBodySanitized,
            textBody: email.textBody,
            config: rule.actionLinkConfig,
          }).map((l) => l.label)
        : [];
      matched.push({ ...base, expired, limited, codeCount: data.codes.length, actionLinks });
    } else if (result.blockedByBlacklist) {
      blockedByBlacklist.push({ ...base, blockedTerm: result.blockedTerm, reason: result.reason });
    }
  }
  return {
    matched,
    blockedByBlacklist,
    summary: {
      scanned: rows.length,
      matchedTotal: matched.length,
      matchedWithinWindow: visible,
      blockedTotal: blockedByBlacklist.length,
    },
  };
}
