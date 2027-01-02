import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";
import { getSyncRun, cancelQueued, retryFailed, requestSync } from "@/lib/mail/queue";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const params = new URL(request.url).searchParams;
    if (params.get("preview") === "1")
      return NextResponse.json(await requestSync("all", undefined, true));
    const id = params.get("run");
    if (id && !isValidUuid(id)) return jsonError("任务编号无效");
    return NextResponse.json({ run: await getSyncRun(id) });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST() {
  try {
    await requireAdmin();
    return NextResponse.json({ ok: true, ...(await requestSync("all")) }, { status: 202 });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    await requireAdmin();
    const data = await request.json().catch(() => null);
    if (typeof data?.runId !== "string" || !isValidUuid(data.runId))
      return jsonError("任务编号无效");
    if (data.action === "cancel") return NextResponse.json({ run: await cancelQueued(data.runId) });
    if (data.action === "retry")
      return NextResponse.json(await retryFailed(data.runId), { status: 202 });
    return jsonError("请选择取消排队或重试失败项");
  } catch (err) {
    return handleApiError(err);
  }
}
