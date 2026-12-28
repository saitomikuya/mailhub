import { and, asc, eq, gt } from "drizzle-orm";
import { closeDb, getDb } from "./index";
import { appMeta, emails } from "./schema";
import { extractEmailData, sanitizeStoredActionLinks } from "../lib/extractor";
import { makeSnippet } from "../lib/sanitizer";

const BATCH_SIZE = 200;
export const DERIVED_EMAIL_VERSION = "2026-12-28-v2";
const META_KEY = "derived_email_version";

export interface RefreshDerivedSummary {
  skipped: boolean;
  scanned: number;
  updated: number;
  snippetChanged: number;
  extractedChanged: number;
}

export async function ensureDerivedEmailDataFresh(
  version = DERIVED_EMAIL_VERSION,
  options: { force?: boolean } = {},
): Promise<RefreshDerivedSummary> {
  const db = getDb();

  if (!options.force) {
    const [existing] = await db
      .select({ value: appMeta.value })
      .from(appMeta)
      .where(eq(appMeta.key, META_KEY))
      .limit(1);
    if (existing?.value === version) {
      return { skipped: true, scanned: 0, updated: 0, snippetChanged: 0, extractedChanged: 0 };
    }
  }

  let lastId: string | null = null;
  let scanned = 0;
  let updated = 0;
  let snippetChanged = 0;
  let extractedChanged = 0;

  while (true) {
    const rows: Array<{
      id: string;
      subject: string;
      fromAddress: string;
      textBody: string;
      htmlBodySanitized: string;
      snippet: string;
      extractedData: typeof emails.$inferSelect.extractedData;
    }> = await db
      .select({
        id: emails.id,
        subject: emails.subject,
        fromAddress: emails.fromAddress,
        textBody: emails.textBody,
        htmlBodySanitized: emails.htmlBodySanitized,
        snippet: emails.snippet,
        extractedData: emails.extractedData,
      })
      .from(emails)
      .where(
        lastId
          ? and(eq(emails.isDeleted, false), gt(emails.id, lastId))
          : eq(emails.isDeleted, false),
      )
      .orderBy(asc(emails.id))
      .limit(BATCH_SIZE);

    if (rows.length === 0) break;

    for (const row of rows) {
      scanned += 1;
      const nextSnippet = makeSnippet(row.textBody, row.htmlBodySanitized, row.subject);
      const oldData = row.extractedData ?? { codes: [], actionLinks: [] };
      const customCodes = (oldData.codes ?? []).filter((c) => c.source === "custom");

      const fresh = extractEmailData({
        fromAddress: row.fromAddress,
        subject: row.subject,
        textBody: row.textBody,
        htmlBody: row.htmlBodySanitized,
      });

      const mergedCodes = [...customCodes];
      for (const code of fresh.codes) {
        if (!mergedCodes.some((c) => c.code === code.code)) {
          mergedCodes.push(code);
        }
      }
      mergedCodes.sort((a, b) => b.confidence - a.confidence);

      const nextExtracted: typeof emails.$inferSelect.extractedData = {
        ...(fresh.platform ? { platform: fresh.platform } : {}),
        codes: mergedCodes.slice(0, 5),
        actionLinks: sanitizeStoredActionLinks(fresh.actionLinks),
        ...(fresh.receiptSummary ? { receiptSummary: fresh.receiptSummary } : {}),
      };

      const snippetDiff = nextSnippet !== row.snippet;
      const extractedDiff = JSON.stringify(nextExtracted) !== JSON.stringify(oldData);

      if (!snippetDiff && !extractedDiff) continue;

      updated += 1;
      if (snippetDiff) snippetChanged += 1;
      if (extractedDiff) extractedChanged += 1;

      await db
        .update(emails)
        .set({
          ...(snippetDiff ? { snippet: nextSnippet } : {}),
          ...(extractedDiff ? { extractedData: nextExtracted } : {}),
        })
        .where(eq(emails.id, row.id));
    }

    lastId = rows[rows.length - 1].id;
    if (rows.length < BATCH_SIZE) break;
  }

  await db
    .insert(appMeta)
    .values({ key: META_KEY, value: version, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: appMeta.key,
      set: { value: version, updatedAt: new Date() },
    });

  console.log(
    `[refresh-derived] version=${version} scanned=${scanned} updated=${updated} snippetChanged=${snippetChanged} extractedChanged=${extractedChanged}`,
  );

  return { skipped: false, scanned, updated, snippetChanged, extractedChanged };
}

if (typeof require !== "undefined" && require.main === module) {
  ensureDerivedEmailDataFresh(DERIVED_EMAIL_VERSION, { force: true })
    .then(async () => {
      await closeDb();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("[refresh-derived] failed:", err);
      await closeDb();
      process.exit(1);
    });
}
