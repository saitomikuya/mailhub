import { and, asc, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, attachments, emails, type ExtractedEmailData } from "@/db/schema";
import { emailWhere, type EmailFilters } from "./email-filters";
import { sanitizeStoredActionLinks } from "./extractor";
import { cleanSnippet } from "./sanitizer";

function sanitizeExtracted(data: ExtractedEmailData): ExtractedEmailData {
  if (!data?.actionLinks?.length) return data;
  return {
    ...data,
    actionLinks: sanitizeStoredActionLinks(data.actionLinks),
  };
}

export async function getInboxAccounts() {
  const db = getDb();
  const [rows, unreadStats] = await Promise.all([
    db
      .select({
        id: accounts.id,
        email: accounts.email,
        displayName: accounts.displayName,
        groupName: accounts.groupName,
        notes: accounts.notes,
        provider: accounts.provider,
        isCatchAll: accounts.isCatchAll,
        parentCatchAllId: accounts.parentCatchAllId,
        syncIntervalSec: accounts.syncIntervalSec,
        status: accounts.status,
        lastSyncAt: accounts.lastSyncAt,
        lastError: accounts.lastError,
      })
      .from(accounts)
      .orderBy(asc(accounts.groupName), asc(accounts.email)),
    db
      .select({
        accountId: emails.accountId,
        unreadCount: sql<number>`count(*)::int`,
      })
      .from(emails)
      .where(and(eq(emails.isDeleted, false), eq(emails.isRead, false)))
      .groupBy(emails.accountId),
  ]);

  const unreadMap = new Map(unreadStats.map((s) => [s.accountId, s.unreadCount]));

  return rows.map((r) => ({
    ...r,
    lastSyncAt: r.lastSyncAt ? r.lastSyncAt.toISOString() : null,
    unreadCount: unreadMap.get(r.id) ?? 0,
    totalCount: 0,
    pendingChanges: 0,
    failedChanges: 0,
  }));
}

export async function getEmailListPage(filters: EmailFilters, page: number, pageSize: number) {
  const where = emailWhere(filters);
  const db = getDb();
  const [[{ total, unread }], rows] = await Promise.all([
    db
      .select({
        total: sql<number>`count(*)::int`,
        unread: sql<number>`count(*) filter (where ${emails.isRead} = false)::int`,
      })
      .from(emails)
      .where(where),
    db
      .select({
        id: emails.id,
        accountId: emails.accountId,
        accountEmail: accounts.email,
        accountDisplayName: accounts.displayName,
        accountProvider: accounts.provider,
        fromAddress: emails.fromAddress,
        fromName: emails.fromName,
        toAddresses: emails.toAddresses,
        envelopeTo: emails.envelopeTo,
        subject: emails.subject,
        snippet: emails.snippet,
        extractedData: emails.extractedData,
        receivedAt: emails.receivedAt,
        isRead: emails.isRead,
        isStarred: emails.isStarred,
        hasAttachments: emails.hasAttachments,
      })
      .from(emails)
      .innerJoin(accounts, eq(emails.accountId, accounts.id))
      .where(where)
      .orderBy(desc(emails.receivedAt), desc(emails.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);

  return {
    emails: rows.map((row) => ({
      ...row,
      snippet: cleanSnippet(row.snippet, row.subject),
      receivedAt: row.receivedAt.toISOString(),
      extractedData: sanitizeExtracted(row.extractedData),
    })),
    total,
    unread,
    page,
    pageSize,
  };
}

export async function getEmailDetail(id: string) {
  const db = getDb();
  const [[row], attRows] = await Promise.all([
    db
      .select({
        id: emails.id,
        accountId: emails.accountId,
        accountEmail: accounts.email,
        accountDisplayName: accounts.displayName,
        accountProvider: accounts.provider,
        fromAddress: emails.fromAddress,
        fromName: emails.fromName,
        toAddresses: emails.toAddresses,
        envelopeTo: emails.envelopeTo,
        subject: emails.subject,
        snippet: emails.snippet,
        textBody: emails.textBody,
        htmlBodySanitized: emails.htmlBodySanitized,
        extractedData: emails.extractedData,
        receivedAt: emails.receivedAt,
        isRead: emails.isRead,
        isStarred: emails.isStarred,
        isDeleted: emails.isDeleted,
        hasAttachments: emails.hasAttachments,
        hasRawEml: emails.rawEmlPath,
      })
      .from(emails)
      .innerJoin(accounts, eq(emails.accountId, accounts.id))
      .where(and(eq(emails.id, id), eq(emails.isDeleted, false)))
      .limit(1),
    db
      .select({
        id: attachments.id,
        filename: attachments.filename,
        contentType: attachments.contentType,
        sizeBytes: attachments.sizeBytes,
        isInline: attachments.isInline,
      })
      .from(attachments)
      .where(eq(attachments.emailId, id)),
  ]);

  if (!row) return null;

  return {
    ...row,
    receivedAt: row.receivedAt.toISOString(),
    extractedData: sanitizeExtracted(row.extractedData),
    hasRawEml: Boolean(row.hasRawEml),
    attachments: attRows.filter((a) => !a.isInline),
  };
}
