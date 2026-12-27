import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, jsonError } from "@/lib/http";
import { simulateRuleSchema } from "@/lib/share-schema";
import { simulateShare } from "@/lib/share-simulation";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await requireAdmin();
    const parsed = simulateRuleSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "规则格式错误");
    const data = parsed.data;
    return NextResponse.json(
      await simulateShare({
        ...data,
        whitelistConfig: data.whitelistConfig ?? {},
        blacklistConfig: data.blacklistConfig ?? { useDefaultSensitivePreset: true },
        maxItems: data.maxItems ?? (data.mode === "RECEIPT" ? 50 : 10),
      }),
    );
  } catch (err) {
    return handleApiError(err);
  }
}
