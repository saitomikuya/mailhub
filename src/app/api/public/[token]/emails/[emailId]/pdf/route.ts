import { NextResponse } from "next/server";
import { getClientIp, handleApiError, isValidUuid, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { generateEmailPdf } from "@/lib/pdf";
import { getActiveRuleByToken, logShareAccess, verifyPublicEmailAccess } from "@/lib/public-share";
import { checkRateLimit } from "@/lib/rate-limit";
import { safeDownloadName } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string; emailId: string }> },
) {
  try {
    const { token, emailId } = await context.params;
    if (!isValidUuid(emailId)) {
      return NextResponse.json(
        { error: "无效的邮件 ID" },
        { status: 400, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const ip = getClientIp(request);
    const rl = checkRateLimit(`pub:pdf:${token}:${ip}`, 15, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "导出过于频繁，请稍后再试" },
        { status: 429, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const rule = await getActiveRuleByToken(token);
    if (!rule?.allowRawBody || !rule.allowDownloadPdf) {
      return NextResponse.json(
        { error: "无权导出 PDF" },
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

    const pdf = await generateEmailPdf(email.id);
    const filename = `${safeDownloadName(email.subject || email.id, email.id)}.pdf`;

    void logShareAccess({
      ruleId: rule.id,
      action: "DOWNLOAD_PDF",
      emailId: email.id,
      clientIp: ip,
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        ...PUBLIC_NOINDEX_HEADERS,
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
