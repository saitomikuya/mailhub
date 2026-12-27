import { NextResponse } from "next/server";
import { getClientIp, handleApiError, isValidUuid, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { getActiveRuleByToken, logShareAccess, verifyPublicEmailAccess } from "@/lib/public-share";
import { checkRateLimit } from "@/lib/rate-limit";
import { readRawEml, safeDownloadName } from "@/lib/storage";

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
    const rl = checkRateLimit(`pub:dl:${token}:${ip}`, 30, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "下载过于频繁" },
        { status: 429, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const rule = await getActiveRuleByToken(token);
    if (!rule?.allowRawBody || !rule.allowDownloadEml) {
      return NextResponse.json(
        { error: "无权下载 .eml 文件" },
        { status: 403, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const email = await verifyPublicEmailAccess(rule, emailId);
    if (!email || !email.rawEmlPath) {
      return NextResponse.json(
        { error: "文件不存在或无权访问" },
        { status: 404, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const buf = await readRawEml(email.rawEmlPath);
    const filename = `${safeDownloadName(email.subject || email.id, email.id)}.eml`;

    void logShareAccess({
      ruleId: rule.id,
      action: "DOWNLOAD_EML",
      emailId: email.id,
      clientIp: ip,
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        ...PUBLIC_NOINDEX_HEADERS,
        "Content-Type": "message/rfc822",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
