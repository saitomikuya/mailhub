import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { attachments } from "@/db/schema";
import { getClientIp, handleApiError, isValidUuid, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { getActiveRuleByToken, logShareAccess, verifyPublicEmailAccess } from "@/lib/public-share";
import { checkRateLimit } from "@/lib/rate-limit";
import { readAttachment, safeDownloadName } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string; emailId: string; attId: string }> },
) {
  try {
    const { token, emailId, attId } = await context.params;
    if (!isValidUuid(emailId) || !isValidUuid(attId)) {
      return NextResponse.json({ error: "无效的 ID" }, { status: 400, headers: PUBLIC_NOINDEX_HEADERS });
    }

    const ip = getClientIp(request);
    const rl = checkRateLimit(`pub:dl:${token}:${ip}`, 30, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "下载过于频繁" },
        { status: 429, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const rule = await getActiveRuleByToken(token);
    if (!rule || !rule.allowDownloadAttachments) {
      return NextResponse.json(
        { error: "无权下载附件" },
        { status: 403, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const email = await verifyPublicEmailAccess(rule, emailId);
    if (!email) {
      return NextResponse.json(
        { error: "邮件不存在或无权访问" },
        { status: 404, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const db = getDb();
    const [att] = await db
      .select()
      .from(attachments)
      .where(and(eq(attachments.id, attId), eq(attachments.emailId, email.id)))
      .limit(1);

    if (!att || att.isInline) {
      return NextResponse.json(
        { error: "附件不存在" },
        { status: 404, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const buf = await readAttachment(att.storagePath);
    const filename = safeDownloadName(att.filename, "attachment");

    void logShareAccess({
      ruleId: rule.id,
      action: "DOWNLOAD_ATTACHMENT",
      emailId: email.id,
      clientIp: ip,
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        ...PUBLIC_NOINDEX_HEADERS,
        "Content-Type": att.contentType || "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
