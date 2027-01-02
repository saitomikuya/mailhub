import type { ActionLinkConfig } from "@/db/schema";
import type { EvaluatableRule } from "@/lib/rules";
import { evaluateCandidates } from "@/lib/public-share";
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
  const { candidates, count } = await evaluateCandidates(rule, includeHtml, true);
  const matched = [];
  const blockedByBlacklist = [];
  for (const { email, result, expired, limited } of candidates) {
    const base = {
      id: email.id,
      subject: email.subject,
      fromAddress: email.fromAddress,
      recipient: email.envelopeTo ?? undefined,
      receivedAt: email.receivedAt.toISOString(),
    };
    if (result.allowed) {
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
      scanned: candidates.length,
      matchedTotal: matched.length,
      matchedWithinWindow: count,
      blockedTotal: blockedByBlacklist.length,
    },
  };
}
