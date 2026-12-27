import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { emails } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";
import { readRawEml, safeDownloadName } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的邮件 ID", 400);

    const db = getDb();
    const [email] = await db
      .select({
        subject: emails.subject,
        rawEmlPath: emails.rawEmlPath,
      })
      .from(emails)
      .where(and(eq(emails.id, id), eq(emails.isDeleted, false)))
      .limit(1);

    if (!email || !email.rawEmlPath) return jsonError("原始 .eml 文件不存在", 404);

    const buf = await readRawEml(email.rawEmlPath);
    const filename = `${safeDownloadName(email.subject || id, id)}.eml`;

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": "message/rfc822",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
