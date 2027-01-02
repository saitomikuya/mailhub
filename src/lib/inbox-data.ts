import { withSearchSlot } from "./mail-search";
import { sha256Hex } from "./crypto";
import { and, asc, desc, eq, sql, inArray, or, ilike } from "drizzle-orm";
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

export async function getFolderRows(
  options: { group?: string; q?: string; ids?: string[]; page?: number } = {},
) {
  const q = options.q?.trim().slice(0, 200);
  const pattern = "%" + (q ?? "").replace(/[\\%_]/g, "\\$&") + "%";
  const filters = and(
    options.group !== undefined ? eq(accounts.groupName, options.group) : undefined,
    options.ids ? inArray(accounts.id, options.ids) : undefined,
    q
      ? or(
          ilike(accounts.email, pattern),
          ilike(accounts.groupName, pattern),
          ilike(accounts.displayName, pattern),
        )
      : undefined,
  );
  const rows = await getDb()
    .select({
      id: accounts.id,
      email: accounts.email,
      displayName: accounts.displayName,
      groupName: accounts.groupName,
      provider: accounts.provider,
      isCatchAll: accounts.isCatchAll,
      parentCatchAllId: accounts.parentCatchAllId,
      status: accounts.status,
      unreadCount: sql<number>`(select count(*)::int from emails e where e.account_id=accounts.id and not e.is_deleted and not e.is_read)`,
    })
    .from(accounts)
    .where(filters)
    .orderBy(asc(accounts.groupName), asc(accounts.email), asc(accounts.id))
    .limit(31)
    .offset((Math.max(1, options.page || 1) - 1) * 30);
  return { accounts: rows.slice(0, 30), hasNext: rows.length > 30 };
}

export async function getInboxAccounts(selected = "") {
  const db = getDb();
  const [groups, [stats]] = await Promise.all([
    db
      .select({
        name: accounts.groupName,
        n: sql<number>`count(*)::int`,
        error: sql<string | null>`min(id::text) filter(where status='error')`,
        active: sql<boolean>`bool_or(status<>'paused' and provider not in ('cloudflare_domain','forward_virtual'))`,
      })
      .from(accounts)
      .groupBy(accounts.groupName)
      .orderBy(asc(accounts.groupName)),
    db
      .select({ unread: sql<number>`count(*)::int` })
      .from(emails)
      .where(and(eq(emails.isDeleted, false), eq(emails.isRead, false))),
  ]);
  const total = groups.reduce((n, g) => n + g.n, 0);
  const ids = [selected, groups.find((g) => g.error)?.error].filter((id): id is string => !!id);
  const rows = await getFolderRows(total <= 30 ? {} : { ids });
  return {
    accounts: rows.accounts,
    total,
    selected,
    active: groups.some((g) => g.active),
    unread: stats.unread,
    groups: groups.map((g) => ({ name: g.name, n: g.n, id: sha256Hex(g.name).slice(0, 20) })),
  };
}

interface ListOptions {
  cursor?: string;
  deferCount?: boolean;
  signal?: AbortSignal;
}

function cursorBoundary(input?: string) {
  if (!input || input.length > 140) return;
  const [direction, at, id] = Buffer.from(input, "base64url").toString().split("|");
  if (
    !/^(next|previous)$/.test(direction) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) ||
    !Number.isFinite(Date.parse(at)) ||
    !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(id)
  )
    return;
  return { before: direction === "previous", at, id };
}

export async function getEmailListPage(
  filters: EmailFilters,
  page: number,
  pageSize: number,
  options: ListOptions = {},
) {
  const where = emailWhere(filters);
  const boundary = cursorBoundary(options.cursor);
  const order = boundary?.before ? asc : desc;
  // Compare all six fractional digits of a PostgreSQL timestamp. Truncating
  // them via Date would skip arrivals within the same millisecond.
  const scoped = !boundary
    ? where
    : and(
        where,
        sql`(${emails.receivedAt},${emails.id})
    ${boundary.before ? sql`>` : sql`<`} (${boundary.at}::timestamptz,${boundary.id}::uuid)`,
      );
  const read = async (db: Pick<ReturnType<typeof getDb>, "select">) => {
    const count = options.deferCount
      ? undefined
      : db
          .select({
            total: sql<number>`count(*)::int`,
            unread: sql<number>`count(*) filter (where ${emails.isRead} = false)::int`,
          })
          .from(emails)
          .where(where);
    // A direct jump can skip 100k records. Resolve only the narrow index
    // keys before joining accounts or reading snippets, JSON and revisions.
    const skip = !boundary && page > 1;
    const ids = skip
      ? db
          .select({ id: emails.id })
          .from(emails)
          .where(scoped)
          .orderBy(desc(emails.receivedAt), desc(emails.id))
          .limit(pageSize + 1)
          .offset((page - 1) * pageSize)
      : null;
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
      .where(ids ? inArray(emails.id, ids) : scoped)
      .orderBy(order(emails.receivedAt), order(emails.id))
      .limit(pageSize + 1);
    if (filters.q) {
      const rows = await query;
      return { rows, totals: count && !options.signal?.aborted ? (await count)[0] : undefined };
    }
    const [rows, counts] = await Promise.all([query, count]);
    return { rows, totals: counts?.[0] };
  };
  const { rows, totals } = filters.q
    ? await withSearchSlot(read, options.signal)
    : await read(getDb());
  const visible = rows.slice(0, pageSize);
  if (boundary?.before) visible.reverse();
  const hasNext = boundary?.before || rows.length > pageSize;
  const cursor = (direction: string, row?: (typeof rows)[number]) =>
    row ? Buffer.from([direction, row.at, row.id].join("|")).toString("base64url") : undefined;
  return {
    emails: visible.map(({ at: _at, ...row }) => ({
      ...row,
      snippet: cleanSnippet(row.snippet, row.subject),
      receivedAt: row.receivedAt.toISOString(),
      extractedData: sanitizeExtracted(row.extractedData),
    })),
    total: totals?.total ?? (page - 1) * pageSize + visible.length,
    unread: totals?.unread ?? visible.filter((row) => !row.isRead).length,
    precise: Boolean(totals) || (page === 1 && !hasNext),
    hasNext,
    nextCursor: hasNext ? cursor("next", visible.at(-1)) : undefined,
    prevCursor: page > 1 ? cursor("previous", visible[0]) : undefined,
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
