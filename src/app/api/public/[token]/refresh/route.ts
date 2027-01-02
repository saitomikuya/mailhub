import { NextResponse } from "next/server";
import { getClientIp, handleApiError, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { requestSync, type SyncSummary } from "@/lib/mail/queue";
import { getPool } from "@/db";
import { reserve } from "@/lib/mail/provider-policy";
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

    let summary: SyncSummary | undefined;
    let wait = 0;
    const cooldown = getRefreshCooldown();
    const syncOutcome = await cooldown.run("rule:" + rule.id, rule.refreshCooldownSec, async () => {
      if (rule.sourceEmailId) return;
      const ms = rule.refreshCooldownSec * 1000;
      wait = await reserve([["public:" + rule.id, ms, ms]]);
      summary = await requestSync("public", rule.accountIds, wait > 0);
    });
    const state =
      summary ??
      (rule.sourceEmailId ? undefined : await requestSync("public", rule.accountIds, true));
    const status = !state
      ? "local"
      : state.running
        ? "running"
        : state.queued || (!wait && summary?.added)
          ? "queued"
          : state.cooling
            ? "cooling"
            : state.blocked || state.paused
              ? "paused"
              : wait || !syncOutcome.executed
                ? "cooling"
                : "local";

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
        syncFailed: false,
        syncedNow: false,
        syncState: status,
        lastSyncAt: state?.lastSyncAt ?? null,
        sharedSync: syncOutcome.shared || Boolean(state?.queued || state?.running),
        cooldownRemainingSec: Math.max(
          syncOutcome.cooldownRemainingSec,
          Math.ceil(wait / 1000),
          status === "cooling" && state?.retryAt
            ? Math.ceil((state.retryAt - Date.now()) / 1000)
            : 0,
        ),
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

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await context.params;
    const rl = checkRateLimit("pub:progress:" + token + ":" + getClientIp(request), 24, 60000);
    if (!rl.allowed)
      return NextResponse.json(
        { error: "请稍后查看进度" },
        { status: 429, headers: PUBLIC_NOINDEX_HEADERS },
      );
    const rule = await getActiveRuleByToken(token);
    if (!rule)
      return NextResponse.json(
        { error: "分享已失效" },
        { status: 404, headers: PUBLIC_NOINDEX_HEADERS },
      );
    const state = rule.sourceEmailId
      ? undefined
      : await requestSync("public", rule.accountIds, true);
    const ready =
      !state?.queued ||
      Boolean(
        (
          await getPool().query(
            "select 1 from mail_worker where seen_at>now()-interval '55 seconds' limit 1",
          )
        ).rowCount,
      );
    return NextResponse.json(
      {
        version: rule.updatedAt,
        waitingForWorker: !ready,
        serverTime: Date.now(),
        syncState: !state
          ? "local"
          : state.running
            ? "running"
            : state.queued
              ? "queued"
              : state.blocked || state.paused
                ? "paused"
                : state.cooling && (state.retryAt ?? 0) > Date.now() + 30000
                  ? "cooling"
                  : state.lastSyncAt
                    ? "done"
                    : "local",
        retryAt: state?.retryAt,
        lastSyncAt: state?.lastSyncAt ?? null,
      },
      { headers: PUBLIC_NOINDEX_HEADERS },
    );
  } catch (err) {
    return handleApiError(err);
  }
}
