import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { emails } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";
import { generateEmailPdf } from "@/lib/pdf";
import { safeDownloadName } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的邮件 ID", 400);

    const db = getDb();
    const [email] = await db
      .select({ id: emails.id, subject: emails.subject })
      .from(emails)
      .where(and(eq(emails.id, id), eq(emails.isDeleted, false)))
      .limit(1);

    if (!email) return jsonError("邮件不存在", 404);

    const pdf = await generateEmailPdf(email.id);
    const filename = `${safeDownloadName(email.subject || id, id)}.pdf`;

    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
