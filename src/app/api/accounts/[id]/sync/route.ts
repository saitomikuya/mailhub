import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";
import { syncAccount } from "@/lib/mail/sync";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的账户 ID", 400);

    const res = await syncAccount(id);
    if (res.paused) return jsonError("邮箱已暂停，请先恢复同步", 409);
    return NextResponse.json({
      busy: res.busy ?? false,
      ok: true,
      fetched: res.fetched,
      inserted: res.inserted,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
