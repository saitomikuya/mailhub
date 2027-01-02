import { z } from "zod";
import { validateRegexPattern } from "./rules";

const shareRuleBaseObject = z.object({
  name: z.string().trim().min(1, "请填写规则名称").max(100),
  description: z.string().max(300).optional(),
  mode: z.enum(["OTP", "RECEIPT"]),
  isActive: z.boolean().optional(),
  accountIds: z
    .array(z.string().uuid())
    .min(1, "请选择邮箱")
    .max(500, "每条规则最多选择 500 个邮箱，请先按分组或地址筛选")
    .transform((ids) => [...new Set(ids)]),
  sourceEmailId: z.string().uuid().nullable().optional(),
  expiresAt: z
    .string()
    .datetime()
    .transform((s) => new Date(s))
    .nullable()
    .optional(),
  passcode: z
    .string()
    .trim()
    .min(4, "访问口令至少 4 位")
    .max(128, "访问口令最多 128 位")
    .nullable()
    .optional(),
  whitelistConfig: z
    .object({
      senderDomains: z.array(z.string().max(250)).max(100).optional(),
      senderEmails: z.array(z.string().max(250)).max(100).optional(),
      recipientEmails: z
        .array(z.string().trim().max(254))
        .max(200, "最多填写 200 个收件地址")
        .optional(),
      recipientScope: z.enum(["envelope", "headers", "domain"]).optional(),
      subjectKeywords: z.array(z.string().max(250)).max(100).optional(),
      subjectRegex: z.string().optional(),
      bodyKeywords: z.array(z.string().max(250)).max(100).optional(),
    })
    .optional(),
  blacklistConfig: z
    .object({
      useDefaultSensitivePreset: z.boolean().default(true),
      disabledDefaultKeywords: z.array(z.string().max(250)).max(150).optional(),
      keywords: z.array(z.string().max(250)).max(200).optional(),
      regex: z.string().optional(),
    })
    .optional(),
  timeWindowMinutes: z.number().int().min(1).max(525_600).nullable().optional(),
  maxItems: z.number().int().min(1).max(200).optional(),
  allowRawBody: z.boolean().optional(),
  allowActionLinks: z.boolean().optional(),
  actionLinkConfig: z
    .object({
      labelKeywords: z.array(z.string().max(250)).max(50).optional(),
      urlKeywords: z.array(z.string().max(250)).max(50).optional(),
      allowRegex: z.string().max(200).optional(),
      excludeKeywords: z.array(z.string().max(250)).max(50).optional(),
      blockSensitiveLinks: z.boolean().default(true).optional(),
      maxLinks: z.number().int().min(1).max(5).optional(),
    })
    .optional(),
  allowDownloadEml: z.boolean().optional(),
  allowDownloadPdf: z.boolean().optional(),
  allowDownloadAttachments: z.boolean().optional(),
  refreshCooldownSec: z.number().int().min(5).max(300).optional(),
  customExtractRegex: z.string().max(300).nullable().optional(),
});

function refineShareRuleRegex(
  data: {
    whitelistConfig?: { subjectRegex?: string };
    blacklistConfig?: { regex?: string };
    actionLinkConfig?: { allowRegex?: string };
    customExtractRegex?: string | null;
  },
  ctx: z.RefinementCtx,
) {
  const checks: Array<{ val?: string | null; path: (string | number)[]; label: string }> = [
    {
      val: data.whitelistConfig?.subjectRegex,
      path: ["whitelistConfig", "subjectRegex"],
      label: "主题白名单正则",
    },
    { val: data.blacklistConfig?.regex, path: ["blacklistConfig", "regex"], label: "黑名单正则" },
    {
      val: data.actionLinkConfig?.allowRegex,
      path: ["actionLinkConfig", "allowRegex"],
      label: "操作按钮匹配正则",
    },
    { val: data.customExtractRegex, path: ["customExtractRegex"], label: "自定义提取正则" },
  ];
  for (const c of checks) {
    if (!c.val) continue;
    const res = validateRegexPattern(c.val);
    if (!res.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: c.path,
        message: `${c.label}无效：${res.error}`,
      });
    }
  }
}

export const shareRuleBodySchema = shareRuleBaseObject.superRefine(refineShareRuleRegex);
export const shareRulePatchSchema = shareRuleBaseObject.partial().superRefine(refineShareRuleRegex);

export const simulateRuleSchema = shareRuleBaseObject
  .partial()
  .required({ accountIds: true })
  .omit({ passcode: true, name: true, description: true, expiresAt: true })
  .superRefine(refineShareRuleRegex);
