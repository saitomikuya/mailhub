import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { emails } from "@/db/schema";
import { getClientIp, handleApiError, isValidUuid, jsonError, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { getActiveRuleByToken, verifyPublicEmailAccess } from "@/lib/public-share";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string; emailId: string }> },
) {
  try {
    const { token, emailId } = await context.params;
    if (!isValidUuid(emailId)) return jsonError("无效的邮件", 400);
    if (!checkRateLimit("pub:body:" + getClientIp(request), 90, 60_000).allowed)
      return jsonError("请稍后重试", 429);
    const rule = await getActiveRuleByToken(token);
    if (!rule?.allowRawBody) return jsonError("未开放原文", 403);
    const verified = await verifyPublicEmailAccess(rule, emailId);
    if (!verified) return jsonError("邮件不可用", 404);
    const [body] = await getDb()
      .select({
        htmlBodySanitized: emails.htmlBodySanitized,
      })
      .from(emails)
      .where(and(eq(emails.id, emailId), eq(emails.isDeleted, false)));
    if (!body) return jsonError("邮件不可用", 404);
    return NextResponse.json(
      { htmlBodySanitized: body.htmlBodySanitized, textBody: verified.textBody },
      { headers: PUBLIC_NOINDEX_HEADERS },
    );
  } catch (err) {
    return handleApiError(err);
  }
}
