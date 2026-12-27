import { NextResponse } from "next/server";
import { verifyPassword } from "@/lib/crypto";
import { getClientIp, handleApiError, jsonError, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { findActiveRule, unlockRule } from "@/lib/share-access";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await context.params;
    const ip = getClientIp(request);
    const limit = checkRateLimit("unlock:" + ip, 10, 60_000);
    if (!limit.allowed) return jsonError(`请在 ${limit.retryAfterSec} 秒后重试`, 429);
    const rule = await findActiveRule(token);
    if (!rule) return jsonError("分享链接已失效", 404);
    if (rule.passcodeHash) {
      const body = await request.json().catch(() => null);
      const passcode = typeof body?.passcode === "string" ? body.passcode.trim() : "";
      if (!passcode || passcode.length > 128 || !(await verifyPassword(passcode, rule.passcodeHash))) {
        return jsonError("访问口令不正确", 401);
      }
      await unlockRule(rule, request);
    }
    return NextResponse.json({ ok: true }, { headers: PUBLIC_NOINDEX_HEADERS });
  } catch (err) {
    return handleApiError(err);
  }
}
