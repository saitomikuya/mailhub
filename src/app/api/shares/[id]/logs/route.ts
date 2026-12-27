import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { emails, shareAccessLogs } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的规则 ID", 400);

    const { searchParams } = new URL(request.url);
    const limit = Math.min(200, Math.max(1, Number(searchParams.get("limit") ?? 100) || 100));

    const db = getDb();
    const logs = await db
      .select({
        id: shareAccessLogs.id,
        action: shareAccessLogs.action,
        emailId: shareAccessLogs.emailId,
        emailSubject: emails.subject,
        clientIp: shareAccessLogs.clientIp,
        userAgent: shareAccessLogs.userAgent,
        createdAt: shareAccessLogs.createdAt,
      })
      .from(shareAccessLogs)
      .leftJoin(emails, eq(shareAccessLogs.emailId, emails.id))
      .where(eq(shareAccessLogs.ruleId, id))
      .orderBy(desc(shareAccessLogs.createdAt))
      .limit(limit);

    return NextResponse.json({ logs });
  } catch (err) {
    return handleApiError(err);
  }
}
