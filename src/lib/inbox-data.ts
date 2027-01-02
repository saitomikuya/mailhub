import { withSearchSlot } from "./mail-search";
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

interface ListOptions { cursor?: string; deferCount?: boolean; signal?: AbortSignal }

function cursorBoundary(input?: string) {
  if (!input || input.length > 140) return;
  const [direction, at, id] = Buffer.from(input, "base64url").toString().split("|");
  if (!/^(next|previous)$/.test(direction) ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) || !Number.isFinite(Date.parse(at)) ||
      !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(id)) return;
  return { before: direction === "previous", at, id };
}

export async function getEmailListPage(filters: EmailFilters, page: number, pageSize: number, options: ListOptions = {}) {
  const where = emailWhere(filters);
  const boundary = cursorBoundary(options.cursor);
  const order = boundary?.before ? asc : desc;
  // Compare all six fractional digits of a PostgreSQL timestamp. Truncating
  // them via Date would skip arrivals within the same millisecond.
  const scoped = !boundary ? where : and(where, sql`(${emails.receivedAt},${emails.id})
    ${boundary.before ? sql`>` : sql`<`} (${boundary.at}::timestamptz,${boundary.id}::uuid)`);
  const read = async (db: Pick<ReturnType<typeof getDb>, "select">) => {
    const count = options.deferCount ? undefined : db
      .select({
        total: sql<number>`count(*)::int`,
        unread: sql<number>`count(*) filter (where ${emails.isRead} = false)::int`,
      }).from(emails).where(where);
    const query = db
      .select({
        id: emails.id,
        at: sql<string>`to_char(emails.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        revision: sql<string>`emails.xmin::text`,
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
      .where(scoped)
      .orderBy(order(emails.receivedAt), order(emails.id))
      .limit(pageSize + 1)
      .offset(boundary ? 0 : (page - 1) * pageSize);
    if (filters.q) {
      const rows = await query;
      return { rows, totals: count && !options.signal?.aborted ? (await count)[0] : undefined };
    }
    const [rows, counts] = await Promise.all([query, count]);
    return { rows, totals: counts?.[0] };
  };
  const { rows, totals } = filters.q ? await withSearchSlot(read, options.signal) : await read(getDb());
  const visible = rows.slice(0, pageSize);
  if (boundary?.before) visible.reverse();
  const hasNext = boundary?.before || rows.length > pageSize;
  const cursor = (direction: string, row?: typeof rows[number]) =>
    row ? Buffer.from([direction, row.at, row.id].join("|")).toString("base64url") : undefined;
  return {
    emails: visible.map(({ at: _at, ...row }) => ({
      ...row, snippet: cleanSnippet(row.snippet, row.subject),
      receivedAt: row.receivedAt.toISOString(), extractedData: sanitizeExtracted(row.extractedData),
    })),
    total: totals?.total ?? ((page - 1) * pageSize + visible.length),
    unread: totals?.unread ?? visible.filter(row => !row.isRead).length,
    precise: Boolean(totals) || (page === 1 && !hasNext),
    hasNext,
    nextCursor: hasNext ? cursor("next", visible.at(-1)) : undefined,
    prevCursor: page > 1 ? cursor("previous", visible[0]) : undefined,
    page, pageSize,
  };
}

export async function getEmailDetail(id: string) {
  const db = getDb();
  const [[row], attRows] = await Promise.all([
    db
      .select({
        id: emails.id,
        revision: sql<string>`emails.xmin::text`,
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
