import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";
import { requestSync } from "@/lib/mail/queue";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的账户 ID", 400);

    const result = await requestSync("single", [id]);
    if (result.paused) return jsonError("邮箱已暂停，请先恢复同步", 409);
    if (result.blocked) return jsonError("授权已失效，请先更新凭据或重新授权", 409);
    if (!result.total && !result.cooling && !result.passive) return jsonError("邮箱不存在", 404);
    return NextResponse.json({ ok: true, ...result }, { status: 202 });
  } catch (err) {
    return handleApiError(err);
  }
}
