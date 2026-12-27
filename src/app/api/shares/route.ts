import { NextResponse } from "next/server";
import { shareRuleBodySchema } from "@/lib/share-schema";
import { adminRule, checkShareScope } from "@/lib/share-admin";
import { desc, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { shareAccessLogs, shareRules } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { generateSecureToken, hashPassword } from "@/lib/crypto";
import { getAppBaseUrl, handleApiError, jsonError } from "@/lib/http";
import { SHARE_RULE_PRESETS } from "@/lib/rules";
import { getRuntimeSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const db = getDb();

    const [rules, stats, runtimeSettings] = await Promise.all([
      db.select().from(shareRules).orderBy(desc(shareRules.createdAt)),
      db
        .select({
          ruleId: shareAccessLogs.ruleId,
          totalEvents: sql<number>`count(*)::int`,
          lastAccessAt: sql<string | null>`max(${shareAccessLogs.createdAt})`,
        })
        .from(shareAccessLogs)
        .groupBy(shareAccessLogs.ruleId),
      getRuntimeSettings(),
    ]);

    const statsMap = new Map(stats.map((s) => [s.ruleId, s]));
    const appBaseUrl = (runtimeSettings.appBaseUrl || getAppBaseUrl(request)).replace(/\/+$/, "");

    return NextResponse.json({
      rules: rules.map((r) => ({
        ...adminRule(r),
        accessCount: statsMap.get(r.id)?.totalEvents ?? 0,
        lastAccessAt: statsMap.get(r.id)?.lastAccessAt ?? null,
      })),
      presets: SHARE_RULE_PRESETS,
      appBaseUrl,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireAdmin();
    const body = await request.json().catch(() => null);
    const parsed = shareRuleBodySchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "参数错误", 400);
    }

    const d = parsed.data;
    await checkShareScope(d);
    if (d.expiresAt && d.expiresAt.getTime() <= Date.now()) return jsonError("请设置未来的到期时间");
    const token = generateSecureToken(24);
    const db = getDb();

    const [created] = await db
      .insert(shareRules)
      .values({
        token,
        sourceEmailId: d.sourceEmailId ?? null,
        expiresAt: d.expiresAt ?? null,
        passcodeHash: d.passcode ? await hashPassword(d.passcode) : null,
        name: d.name,
        description: d.description?.trim() ?? "",
        mode: d.mode,
        isActive: d.isActive ?? true,
        accountIds: d.accountIds,
        whitelistConfig: d.whitelistConfig ?? {},
        blacklistConfig: d.blacklistConfig ?? { useDefaultSensitivePreset: true },
        timeWindowMinutes: d.timeWindowMinutes ?? null,
        maxItems: d.maxItems ?? (d.mode === "OTP" ? 10 : 50),
        allowRawBody: d.allowRawBody ?? d.mode === "RECEIPT",
        allowActionLinks: d.allowActionLinks ?? false,
        actionLinkConfig: d.actionLinkConfig ?? {},
        allowDownloadEml:
          (d.allowRawBody ?? d.mode === "RECEIPT") && (d.allowDownloadEml ?? d.mode === "RECEIPT"),
        allowDownloadPdf:
          (d.allowRawBody ?? d.mode === "RECEIPT") && (d.allowDownloadPdf ?? d.mode === "RECEIPT"),
        allowDownloadAttachments: d.allowDownloadAttachments ?? d.mode === "RECEIPT",
        refreshCooldownSec: d.refreshCooldownSec ?? 15,
        customExtractRegex: d.customExtractRegex?.trim() || null,
      })
      .returning();

    return NextResponse.json({ rule: adminRule(created) }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
