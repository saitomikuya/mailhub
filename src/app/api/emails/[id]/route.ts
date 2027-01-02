import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts, emails } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { sanitizeStoredActionLinks } from "@/lib/extractor";
import { handleApiError, inboxView, isValidUuid, jsonError } from "@/lib/http";
import { getEmailDetail } from "@/lib/inbox-data";
import { saveEmailFlags } from "@/lib/mail/flags";

export const dynamic = "force-dynamic";

const patchEmailSchema = z.object({
  isRead: z.boolean().optional(),
  isStarred: z.boolean().optional(),
  isDeleted: z.boolean().optional(),
});

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的邮件 ID", 400);

    const db = getDb();
    if (new URL(request.url).searchParams.get("summary") === "1") {
      const [email] = await db
        .select({
          id: emails.id,
          accountId: emails.accountId,
          accountEmail: accounts.email,
          accountProvider: accounts.provider,
          envelopeTo: emails.envelopeTo,
          fromAddress: emails.fromAddress,
          fromName: emails.fromName,
          subject: emails.subject,
          extractedData: emails.extractedData,
        })
        .from(emails)
        .innerJoin(accounts, eq(emails.accountId, accounts.id))
        .where(and(eq(emails.id, id), eq(emails.isDeleted, false)))
        .limit(1);
      return email
        ? NextResponse.json({
            email: {
              ...email,
              extractedData: {
                ...email.extractedData,
                actionLinks: sanitizeStoredActionLinks(email.extractedData?.actionLinks),
              },
            },
          })
        : jsonError("邮件不存在或已删除", 404);
    }
    const email = await getEmailDetail(id);
    if (!email) return jsonError("邮件不存在", 404);
    return NextResponse.json({ email });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的邮件 ID", 400);

    const body = await request.json().catch(() => null);
    const parsed = patchEmailSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "参数错误", 400);
    }

    if (!Object.keys(parsed.data).length) return jsonError("没有要更新的状态");
    const result = await saveEmailFlags([id], parsed.data, inboxView(request));
    if (!result.matched) return jsonError("邮件不存在或已删除", 404);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleApiError(err);
  }
}
