import { and, eq, gte, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { emails, accounts, emailFlagJobs } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError, RequestError } from "@/lib/http";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的邮箱");
    const body = await request.json().catch(() => null);
    if (!Number.isSafeInteger(body?.expected) || body.expected < 1)
      return jsonError("请确认待重试的数量");
    const count = await getDb().transaction(async (tx) => {
      const [box] = await tx
        .select({ status: accounts.status })
        .from(accounts)
        .where(eq(accounts.id, id))
        .for("share");
      if (!box) throw new RequestError("邮箱不存在", 404);
      if (box.status === "paused") throw new RequestError("请先恢复同步", 409);
      const result = await tx
        .update(emailFlagJobs)
        .set({ nextAttemptAt: new Date(), attempts: 0, lastError: null, updatedAt: new Date() })
        .where(
          and(
            gte(emailFlagJobs.attempts, 4),
            inArray(
              emailFlagJobs.emailId,
              tx.select({ id: emails.id }).from(emails).where(eq(emails.accountId, id)),
            ),
          ),
        );
      if (result.rowCount !== body.expected)
        throw new RequestError("待重试的数量已变化，请刷新后重试", 409);
      return result.rowCount;
    });
    return NextResponse.json({ ok: true, count });
  } catch (e) {
    return handleApiError(e);
  }
}
