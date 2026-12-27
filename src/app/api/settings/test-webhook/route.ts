import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getAppBaseUrl, handleApiError, jsonError } from "@/lib/http";
import { getRuntimeSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await requireAdmin();
    const settings = await getRuntimeSettings();
    if (!settings.inboundWebhookSecret) {
      return jsonError("尚未配置 INBOUND_WEBHOOK_SECRET，请先生成或填写密钥", 400);
    }

    const effectiveBaseUrl = (settings.appBaseUrl || getAppBaseUrl(request)).replace(/\/+$/, "");
    const targetUrl = `${effectiveBaseUrl}/api/inbound/cloudflare`;
    const startedAt = Date.now();

    try {
      const res = await fetch(targetUrl, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "text/plain",
          "X-Webhook-Secret": settings.inboundWebhookSecret,
          "X-Webhook-Dry-Run": "1",
        },
        body: "mailhub-dry-run",
        signal: AbortSignal.timeout(10_000),
      });
      const elapsedMs = Date.now() - startedAt;
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        dryRun?: boolean;
        message?: string;
        error?: string;
      } | null;

      const passed = res.ok && data?.ok === true && data.dryRun === true;
      return NextResponse.json({
        ok: passed,
        status: res.status,
        targetUrl,
        elapsedMs,
        message: passed ? data?.message || "Webhook 密钥校验通过，服务端接收正常" : undefined,
        error: !passed
          ? data?.error ||
            (res.ok ? "未收到 MailHub 测试响应，请检查站点地址" : `Webhook 返回 HTTP ${res.status}`)
          : undefined,
      });
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      const msg = err instanceof Error ? err.message : "请求失败";
      return NextResponse.json({
        ok: false,
        status: 0,
        targetUrl,
        elapsedMs,
        error: `无法连通 ${targetUrl}：${msg}`,
      });
    }
  } catch (err) {
    return handleApiError(err);
  }
}
