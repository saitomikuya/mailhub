import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { shareRules } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";
import { simulateShare } from "@/lib/share-simulation";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的规则 ID", 400);

    const db = getDb();
    const [rule] = await db.select().from(shareRules).where(eq(shareRules.id, id)).limit(1);
    if (!rule) return jsonError("规则不存在", 404);
    return NextResponse.json(await simulateShare(rule));
  } catch (err) {
    return handleApiError(err);
  }
}
