import { and, asc, eq, gt } from "drizzle-orm";
import { closeDb, getDb } from "./index";
import { emails } from "./schema";
import { extractEmailData } from "../lib/extractor";
import { makeSnippet } from "../lib/sanitizer";

const BATCH_SIZE = 200;

async function main(): Promise<void> {
  const db = getDb();
  let lastId: string | null = null;
  let scanned = 0;
  let updated = 0;
  let snippetChanged = 0;
  let codesChanged = 0;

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
      const nextSnippet = makeSnippet(row.textBody, row.htmlBodySanitized);
      const oldData = row.extractedData;
      const oldCodes = oldData?.codes ?? [];

      const fresh = extractEmailData({
        fromAddress: row.fromAddress,
        subject: row.subject,
        textBody: row.textBody,
        htmlBody: row.htmlBodySanitized,
      });

      const nextCodes = oldCodes.filter(
        (c) => c.source !== "heuristic" || fresh.codes.some((n) => n.code === c.code),
      );

      const snippetDiff = nextSnippet !== row.snippet;
      const codesDiff =
        nextCodes.length !== oldCodes.length ||
        nextCodes.some((c, i) => c.code !== oldCodes[i]?.code);

      if (!snippetDiff && !codesDiff) continue;

      updated += 1;
      if (snippetDiff) snippetChanged += 1;
      if (codesDiff) codesChanged += 1;

      await db
        .update(emails)
        .set({
          ...(snippetDiff ? { snippet: nextSnippet } : {}),
          ...(codesDiff
            ? {
                extractedData: {
                  ...oldData,
                  codes: nextCodes,
                },
              }
            : {}),
        })
        .where(eq(emails.id, row.id));
    }

    lastId = rows[rows.length - 1].id;
    if (rows.length < BATCH_SIZE) break;
  }

  console.log(
    `[refresh-derived] scanned=${scanned} updated=${updated} snippetChanged=${snippetChanged} codesChanged=${codesChanged}`,
  );
}

if (typeof require !== "undefined" && require.main === module) {
  main()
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
