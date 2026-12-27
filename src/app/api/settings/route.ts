import { NextResponse } from "next/server";
import { z } from "zod";
import { analyzeBaseUrl } from "@/lib/settings-validation";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, jsonError } from "@/lib/http";
import { getSettingsOverview, saveRuntimeSettings, SETTING_KEYS } from "@/lib/settings";

export const dynamic = "force-dynamic";

const settingKeyEnum = z.enum(SETTING_KEYS);

const putSettingsSchema = z.object({
  appBaseUrl: z
    .string()
    .trim()
    .max(512)
    .transform((value, ctx) => {
      const result = analyzeBaseUrl(value);
      if (!result.valid) ctx.addIssue({ code: z.ZodIssueCode.custom, message: result.error });
      return result.normalized;
    })
    .optional(),
  googleClientId: z.string().trim().max(300).optional(),
  googleClientSecret: z.string().trim().max(500).optional(),
  microsoftClientId: z.string().trim().max(300).optional(),
  microsoftClientSecret: z.string().trim().max(500).optional(),
  microsoftTenantId: z
    .string()
    .trim()
    .max(120)
    .regex(/^[\w.-]*$/, "租户 ID 格式错误")
    .optional(),
  inboundWebhookSecret: z
    .string()
    .trim()
    .min(16, "Webhook 密钥至少 16 位")
    .max(300)
    .regex(/^[!-~]+$/, "密钥不能包含空白或非 ASCII 字符")
    .optional(),
  clearKeys: z.array(settingKeyEnum).optional(),
  generateWebhookSecret: z.boolean().optional(),
});

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const overview = await getSettingsOverview(request);
    return NextResponse.json(overview);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PUT(request: Request) {
  try {
    await requireAdmin();
    const body = await request.json().catch(() => null);
    const parsed = putSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "参数错误", 400);
    }

    const { clearKeys, generateWebhookSecret, ...values } = parsed.data;
    const result = await saveRuntimeSettings({
      values,
      clearKeys,
      generateWebhookSecret,
    });
    const overview = await getSettingsOverview(request);

    return NextResponse.json({
      ok: true,
      ...overview,
      generatedWebhookSecret: result.generatedWebhookSecret ?? null,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
