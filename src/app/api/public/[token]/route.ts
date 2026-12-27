import { NextResponse } from "next/server";
import { getClientIp, handleApiError, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import {
  buildPublicRulePayload,
  getActiveRuleByToken,
  getFilteredPublicEmails,
  logShareAccess,
} from "@/lib/public-share";
import { checkRateLimit, getRefreshCooldown } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await context.params;
    const ip = getClientIp(request);

    const rl = checkRateLimit(`pub:view:${token}:${ip}`, 60, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` },
        { status: 429, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const rule = await getActiveRuleByToken(token);
    if (!rule) {
      return NextResponse.json(
        { error: "分享链接无效或已停用" },
        { status: 404, headers: PUBLIC_NOINDEX_HEADERS },
      );
    }

    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q")?.trim() || undefined;
    const skipLog = searchParams.get("silent") === "1";

    const items = await getFilteredPublicEmails(rule, {
      q,
      summary: searchParams.get("summary") === "1",
    });

    if (!skipLog) {
      void logShareAccess({
        ruleId: rule.id,
        action: "VIEW",
        clientIp: ip,
        userAgent: request.headers.get("user-agent") ?? "",
      });
    }

    const cooldownRemainingSec = getRefreshCooldown().getRemainingCooldownSec(
      `rule:${rule.id}`,
      rule.refreshCooldownSec,
    );

    return NextResponse.json(
      {
        serverTime: Date.now(),
        rule: buildPublicRulePayload(rule, cooldownRemainingSec),
        emails: items,
      },
      { headers: PUBLIC_NOINDEX_HEADERS },
    );
  } catch (err) {
    const res = handleApiError(err);
    for (const [k, v] of Object.entries(PUBLIC_NOINDEX_HEADERS)) {
      res.headers.set(k, v);
    }
    return res;
  }
}
