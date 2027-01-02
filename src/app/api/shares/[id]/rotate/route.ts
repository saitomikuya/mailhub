import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { shareRules } from "@/db/schema";
import { publishEvent } from "@/db/pubsub";
import { adminRule, unchangedRule, nextShareVersion } from "@/lib/share-admin";
import { requireAdmin } from "@/lib/auth";
import { generateSecureToken } from "@/lib/crypto";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的规则 ID", 400);

    const db = getDb();
    const newToken = generateSecureToken(24);
    const [updated] = await db
      .update(shareRules)
      .set({ token: newToken, updatedAt: nextShareVersion })
      .where(unchangedRule(_request, id))
      .returning();

    if (!updated)
      return _request.headers.has("x-mailhub-version")
        ? jsonError("规则已更新，请刷新后重新核对", 409)
        : jsonError("规则不存在", 404);
    await publishEvent("rule_changed", { id });
    return NextResponse.json({ rule: adminRule(updated) });
  } catch (err) {
    return handleApiError(err);
  }
}
