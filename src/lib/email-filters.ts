import { and, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { accounts, emails } from "@/db/schema";

// A mass update must use exactly the same scope as the visible result count.
export const emailFilters = z.object({
  accountId: z.string().uuid("无效的邮箱").optional(),
  group: z.string().trim().max(60).optional(),
  q: z.string().trim().max(300, "搜索内容不能超过 300 字").optional(),
  recipient: z.string().trim().max(254, "收件地址不能超过 254 字").optional(),
  unreadOnly: z.boolean().optional(),
  starredOnly: z.boolean().optional(),
  hasOtp: z.boolean().optional(),
  hasAttachments: z.boolean().optional(),
});

export type EmailFilters = z.infer<typeof emailFilters>;

function escapeLike(input: string): string {
  // PostgreSQL's default LIKE escape character is backslash.
  return "%" + input.replace(/[\\%_]/g, "\\$&") + "%";
}

// Keep the expression aligned with emails_delivery_page_idx.
export function deliveryAddress() {
  return sql<string>`coalesce(nullif(lower(trim(${emails.envelopeTo})), ''),
    lower(trim(${emails.toAddresses}->>0)))`;
}

export function emailWhere(filters: EmailFilters) {
  const { accountId, group, unreadOnly, starredOnly, hasOtp, hasAttachments, q, recipient } =
    filters;
  const conditions: SQL[] = [eq(emails.isDeleted, false)];
  if (accountId) conditions.push(eq(emails.accountId, accountId));
  if (group) {
    const ids = getDb()
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.groupName, group));
    conditions.push(inArray(emails.accountId, ids));
  }
  if (unreadOnly) conditions.push(eq(emails.isRead, false));
  if (starredOnly) conditions.push(eq(emails.isStarred, true));
  if (hasAttachments) conditions.push(eq(emails.hasAttachments, true));
  if (hasOtp) {
    conditions.push(sql`(jsonb_array_length(coalesce(${emails.extractedData}->'codes', '[]'::jsonb)) > 0
      OR jsonb_array_length(coalesce(${emails.extractedData}->'actionLinks', '[]'::jsonb)) > 0)`);
  }
  if (recipient) {
    // Address selection is exact. Free-form search still includes header
    // recipients, but a Cc entry must not widen an envelope filter.
    conditions.push(sql`${deliveryAddress()} = ${recipient.toLowerCase()}`);
  }
  if (q) {
    const pattern = escapeLike(q);
    conditions.push(
      or(
        ilike(emails.subject, pattern),
        ilike(emails.fromAddress, pattern),
        ilike(emails.fromName, pattern),
        ilike(emails.envelopeTo, pattern),
        sql`${emails.toAddresses}::text ILIKE ${pattern}`,
        ilike(emails.textBody, pattern),
      )!,
    );
  }
  return and(...conditions)!;
}
