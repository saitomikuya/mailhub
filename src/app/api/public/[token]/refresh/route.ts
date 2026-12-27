import { NextResponse } from "next/server";
import { getClientIp, handleApiError, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { syncAccount } from "@/lib/mail/sync";
import { getActiveRuleByToken, getFilteredPublicEmails, logShareAccess } from "@/lib/public-share";
import { checkRateLimit, getRefreshCooldown } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await context.params;
    const ip = getClientIp(request);

    const rl = checkRateLimit(`pub:refresh:${token}:${ip}`, 15, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `查新过于频繁，请 ${rl.retryAfterSec} 秒后重试` },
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

    let syncFailed = false;
    const cooldown = getRefreshCooldown();
    const syncOutcome = await cooldown.run(`rule:${rule.id}`, rule.refreshCooldownSec, async () => {
      if (rule.sourceEmailId) return;
      const remaining = [...rule.accountIds];
      const run = async () => {
        while (remaining.length)
          await syncAccount(remaining.shift()!).catch(() => {
            syncFailed = true;
          });
      };
      await Promise.all([run(), run()]);
    });

    void logShareAccess({
      ruleId: rule.id,
      action: "REFRESH",
      clientIp: ip,
      userAgent: request.headers.get("user-agent") ?? "",
    });

    const active = await getActiveRuleByToken(token);
    if (!active)
      return NextResponse.json(
        { error: "分享链接已失效" },
        { status: 404, headers: PUBLIC_NOINDEX_HEADERS },
      );
    const params = new URL(request.url).searchParams;
    const items = await getFilteredPublicEmails(active, {
      q: params.get("q") ?? "",
      summary: params.get("summary") === "1",
    });

    return NextResponse.json(
      {
        ok: true,
        serverTime: Date.now(),
        version: active.updatedAt,
        syncFailed,
        syncedNow: syncOutcome.executed && !syncFailed && !rule.sourceEmailId,
        sharedSync: syncOutcome.shared,
        cooldownRemainingSec: syncOutcome.cooldownRemainingSec,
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
