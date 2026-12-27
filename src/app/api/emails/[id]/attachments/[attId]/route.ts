import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { attachments, emails } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";
import { readAttachment, safeDownloadName } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; attId: string }> },
) {
  try {
    await requireAdmin();
    const { id, attId } = await context.params;
    if (!isValidUuid(id) || !isValidUuid(attId)) return jsonError("无效的 ID", 400);

    const db = getDb();
    const [att] = await db
      .select({
        filename: attachments.filename,
        storagePath: attachments.storagePath,
        contentType: attachments.contentType,
      })
      .from(attachments)
      .innerJoin(emails, eq(emails.id, attachments.emailId))
      .where(and(eq(attachments.id, attId), eq(attachments.emailId, id), eq(emails.isDeleted, false)))
      .limit(1);

    if (!att) return jsonError("附件不存在", 404);

    const buf = await readAttachment(att.storagePath);
    const filename = safeDownloadName(att.filename, "attachment");

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": att.contentType || "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
