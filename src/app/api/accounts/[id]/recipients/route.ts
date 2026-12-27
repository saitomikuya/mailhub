import { NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { emails } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的账户 ID", 400);

    const recipientExpr = sql<string>`coalesce(nullif(lower(trim(${emails.envelopeTo})), ''), lower(trim(${emails.toAddresses}->>0)))`;

    const rows = await getDb()
      .select({
        recipient: recipientExpr,
        latestAt: sql<Date>`max(${emails.receivedAt})`,
      })
      .from(emails)
      .where(and(eq(emails.accountId, id), eq(emails.isDeleted, false), sql`${recipientExpr} is not null and ${recipientExpr} <> ''`))
      .groupBy(recipientExpr)
      .orderBy(desc(sql`max(${emails.receivedAt})`))
      .limit(50);

    return NextResponse.json({
      recipients: rows.map((r) => r.recipient).filter(Boolean),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
