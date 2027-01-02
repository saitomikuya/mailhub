import crypto from "node:crypto";
import { and, eq, inArray, or } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, attachments, emails } from "@/db/schema";
import { publishEvent } from "@/db/pubsub";
import { extractEmailData, sanitizeStoredActionLinks } from "@/lib/extractor";
import { makeSnippet, sanitizeEmailHtml, stripHtmlToText } from "@/lib/sanitizer";
import { deleteEmailFiles, saveAttachment, saveRawEml } from "@/lib/storage";
import { matchVirtualAccountByCandidates, parseRawMime } from "./mime";

export interface IngestRawEmailInput {
  accountId: string;
  remoteId: string;
  rawBuffer: Buffer;
  isRead?: boolean;
  isStarred?: boolean;
  envelopeTo?: string;
  isCatchAll?: boolean;
  fallbackDate?: Date;
}

export interface IngestResult {
  inserted: boolean;
  emailId?: string;
  assignedAccountId: string;
}

// Gmail history and Graph deltas can replay messages after a connection failure,
// and a Graph flag change can re-send the same ID. Check IDs before retrieving MIME.
export async function storedRemoteIds(accountId: string, ids: string[], catchAll: boolean) {
  const found = new Set<string>();
  if (!ids.length) return found;
  const db = getDb();
  const target = eq(emails.accountId, accountId);
  const scope = catchAll
    ? or(
        target,
        inArray(
          emails.accountId,
          db
            .select({ id: accounts.id })
            .from(accounts)
            .where(eq(accounts.parentCatchAllId, accountId)),
        ),
      )
    : target;
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db
      .select({ remoteId: emails.remoteId })
      .from(emails)
      .where(and(scope, inArray(emails.remoteId, ids.slice(i, i + 500))));
    for (const row of rows) found.add(row.remoteId);
  }
  return found;
}

export async function ingestRawEmail(input: IngestRawEmailInput): Promise<IngestResult> {
  const db = getDb();

  const parsed = await parseRawMime(input.rawBuffer, input.envelopeTo, input.fallbackDate);

  let assignedAccountId = input.accountId;
  if (input.isCatchAll && parsed.forwardingCandidates.length > 0) {
    const candidateAccounts = await db
      .select({
        id: accounts.id,
        email: accounts.email,
        provider: accounts.provider,
        parentCatchAllId: accounts.parentCatchAllId,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.parentCatchAllId, input.accountId),
          eq(accounts.provider, "forward_virtual"),
          inArray(accounts.email, parsed.forwardingCandidates.slice(0, 500)),
        ),
      );
    const matchedId = matchVirtualAccountByCandidates(
      parsed.forwardingCandidates,
      candidateAccounts,
      input.accountId,
    );
    if (matchedId) {
      assignedAccountId = matchedId;
    }
  }

  // Fast deduplication check before writing files to disk
  const existing = await db
    .select({ id: emails.id })
    .from(emails)
    .where(and(eq(emails.accountId, assignedAccountId), eq(emails.remoteId, input.remoteId)))
    .limit(1);

  if (existing.length > 0) {
    return { inserted: false, emailId: existing[0].id, assignedAccountId };
  }

  const emailId = crypto.randomUUID();
  const receivedAt = parsed.date;

  // Save raw RFC822 .eml.gz
  const rawEmlPath = await saveRawEml(emailId, receivedAt, input.rawBuffer);

  try {
    // Save attachments & build inline CID map for local preview URLs
    const cidMap: Record<string, string> = {};
    const attRows: Array<{
      emailId: string;
      filename: string;
      contentType: string;
      sizeBytes: number;
      cid: string | null;
      storagePath: string;
      isInline: boolean;
    }> = [];

    for (const att of parsed.attachments) {
      const storagePath = await saveAttachment(emailId, att.filename, att.content);
      const attIdRow = {
        emailId,
        filename: att.filename,
        contentType: att.contentType,
        sizeBytes: att.sizeBytes,
        cid: att.cid,
        storagePath,
        isInline: att.isInline,
      };
      attRows.push(attIdRow);
      // Keep small inline images as data URIs inside sanitized HTML so both Admin and Public sandboxed iframes render seamlessly without extra token exposure
      if (
        att.cid &&
        att.isInline &&
        att.contentType.startsWith("image/") &&
        att.sizeBytes <= 512 * 1024
      ) {
        cidMap[att.cid] = `data:${att.contentType};base64,${att.content.toString("base64")}`;
      }
    }

    const htmlBodySanitized = parsed.html
      ? sanitizeEmailHtml(parsed.html, { cidMap, blockRemoteImages: false })
      : "";
    const textBody = parsed.text || stripHtmlToText(parsed.html);
    const snippet = makeSnippet(textBody, parsed.html, parsed.subject);

    const rawExtracted = extractEmailData({
      fromAddress: parsed.fromAddress,
      subject: parsed.subject,
      textBody,
      htmlBody: parsed.html,
    });
    const extractedData = {
      ...rawExtracted,
      actionLinks: sanitizeStoredActionLinks(rawExtracted.actionLinks),
    };

    const nonInlineCount = attRows.filter((a) => !a.isInline).length;

    const insertedRow = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(emails)
        .values({
          id: emailId,
          accountId: assignedAccountId,
          remoteId: input.remoteId,
          messageId: parsed.messageId,
          fromAddress: parsed.fromAddress,
          fromName: parsed.fromName,
          toAddresses: parsed.toAddresses,
          envelopeTo: input.envelopeTo?.trim().toLowerCase() || null,
          subject: parsed.subject,
          snippet,
          textBody,
          htmlBodySanitized,
          extractedData,
          rawEmlPath,
          receivedAt,
          isRead: input.isRead ?? false,
          isStarred: input.isStarred ?? false,
          isDeleted: false,
          hasAttachments: nonInlineCount > 0,
        })
        .onConflictDoNothing()
        .returning({ id: emails.id });
      if (row && attRows.length > 0) await tx.insert(attachments).values(attRows);
      return row;
    });

    if (!insertedRow) {
      await deleteEmailFiles(emailId, rawEmlPath);
      const [same] = await db
        .select({ id: emails.id })
        .from(emails)
        .where(and(eq(emails.accountId, assignedAccountId), eq(emails.remoteId, input.remoteId)))
        .limit(1);
      return { inserted: false, emailId: same?.id, assignedAccountId };
    }
  } catch (err) {
    await deleteEmailFiles(emailId, rawEmlPath);
    throw err;
  }

  await publishEvent("new_email", {
    emailId,
    accountId: assignedAccountId,
    receivedAt: receivedAt.toISOString(),
    delivery: input.envelopeTo
      ? crypto.createHash("sha256").update(input.envelopeTo.trim().toLowerCase()).digest("hex")
      : undefined,
  });

  return { inserted: true, emailId, assignedAccountId };
}
