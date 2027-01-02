import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { shareRules } from "@/db/schema";
import { publishEvent } from "@/db/pubsub";
import { hashPassword } from "@/lib/crypto";
import { adminRule, checkShareScope } from "@/lib/share-admin";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";
import { shareRulePatchSchema } from "@/lib/share-schema";

export const dynamic = "force-dynamic";

const patchRuleSchema = shareRulePatchSchema;

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的规则 ID", 400);

    const db = getDb();
    const [rule] = await db.select().from(shareRules).where(eq(shareRules.id, id)).limit(1);

    if (!rule) return jsonError("规则不存在", 404);
    return NextResponse.json({ rule: adminRule(rule) });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的规则 ID", 400);

    const body = await request.json().catch(() => null);
    const parsed = patchRuleSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "参数错误", 400);
    }

    const db = getDb();
    const [previous] = await db.select().from(shareRules).where(eq(shareRules.id, id)).limit(1);
    if (!previous) return jsonError("规则不存在", 404);
    const { passcode, ...changes } = parsed.data;
    const merged = { ...previous, ...changes };
    if (merged.isActive || changes.accountIds || changes.sourceEmailId) await checkShareScope(merged, previous);
    if (merged.isActive && merged.expiresAt && merged.expiresAt.getTime() <= Date.now()) {
      return jsonError("链接已过期，请更新到期时间");
    }
    const [updated] = await db
      .update(shareRules)
      .set({
        ...changes,
        ...(!merged.allowRawBody ? { allowDownloadEml: false, allowDownloadPdf: false } : {}),
        ...(passcode !== undefined
          ? { passcodeHash: passcode ? await hashPassword(passcode) : null }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(shareRules.id, id))
      .returning();

    if (!updated) return jsonError("规则不存在", 404);
    await publishEvent("rule_changed", { id });
    return NextResponse.json({ rule: adminRule(updated) });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的规则 ID", 400);

    const db = getDb();
    const [deleted] = await db
      .delete(shareRules)
      .where(eq(shareRules.id, id))
      .returning({ id: shareRules.id });

    if (!deleted) return jsonError("规则不存在", 404);
    await publishEvent("rule_changed", { id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
}
