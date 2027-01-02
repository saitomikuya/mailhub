import { NextResponse } from "next/server";
import { z } from "zod";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts } from "@/db/schema";
import { adminAccounts } from "@/lib/admin-lists";
import { publishEvent } from "@/db/pubsub";
import { requireAdmin } from "@/lib/auth";
import { encryptJson } from "@/lib/crypto";
import { getAppBaseUrl, handleApiError, jsonError } from "@/lib/http";
import { listPage } from "@/lib/admin-lists";
import { isValidUuid } from "@/lib/http";
import { getInboxAccounts, getFolderRows } from "@/lib/inbox-data";
import { insertMailbox } from "@/lib/mail/accounts";
import { testImapConnection } from "@/lib/mail/imap";
import {
  cloudflareDomainEmail,
  isValidDomainName,
  normalizeCloudflareDomain,
} from "@/lib/mail/providers";
import { getRuntimeSettings } from "@/lib/settings";
import type { ImapCredentials } from "@/lib/mail/types";

export const dynamic = "force-dynamic";

const createAccountSchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("imap"),
    email: z.string().trim().email("邮箱地址格式不正确"),
    displayName: z.string().max(80).optional(),
    groupName: z.string().max(60).optional(),
    notes: z.string().max(300).optional(),
    isCatchAll: z.boolean().optional(),
    syncIntervalSec: z.number().int().min(30).max(3600).optional(),
    testFirst: z.boolean().optional(),
    host: z.string().trim().min(1, "请填写 IMAP 服务器").max(253),
    port: z.number().int().min(1).max(65535).default(993),
    secure: z.boolean().default(true),
    username: z.string().trim().min(1, "请填写登录用户名"),
    authMode: z.enum(["password", "xoauth2"]).default("password"),
    password: z.string().optional(),
    oauthProvider: z.enum(["outlook", "gmail"]).optional(),
    clientId: z.string().optional(),
    clientSecret: z.string().optional(),
    tenantId: z.string().optional(),
    refreshToken: z.string().optional(),
  }),
  z.object({
    provider: z.literal("forward_virtual"),
    email: z.string().trim().email("邮箱地址格式不正确"),
    displayName: z.string().max(80).optional(),
    groupName: z.string().max(60).optional(),
    notes: z.string().max(300).optional(),
    parentCatchAllId: z.string().uuid().nullable().optional(),
  }),
  z.object({
    provider: z.literal("cloudflare_domain"),
    domain: z.string().trim().min(1, "请填写域名").max(253),
    displayName: z.string().max(80).optional(),
    groupName: z.string().max(60).optional(),
    notes: z.string().max(300).optional(),
  }),
]);

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const db = getDb();

    const params = new URL(request.url).searchParams;
    if (params.get("inbox") === "1") {
      const selected = params.get("selected") ?? "";
      return NextResponse.json(await getInboxAccounts(isValidUuid(selected) ? selected : ""));
    }
    if (params.get("folders") === "1") {
      return NextResponse.json(
        await getFolderRows({
          q: params.get("q") || undefined,
          group: params.get("group") ?? undefined,
          ids: params.has("ids")
            ? params.get("ids")!.split(",").filter(isValidUuid).slice(0, 20)
            : undefined,
          page: listPage(params),
        }),
      );
    }
    if (new URL(request.url).searchParams.get("compact") === "1") {
      const list = await db
        .select({
          id: accounts.id,
          email: accounts.email,
          displayName: accounts.displayName,
          groupName: accounts.groupName,
          provider: accounts.provider,
          isCatchAll: accounts.isCatchAll,
          status: accounts.status,
        })
        .from(accounts)
        .orderBy(asc(accounts.groupName), asc(accounts.email));
      return NextResponse.json({ accounts: list });
    }
    const [list, runtimeSettings] = await Promise.all([
      adminAccounts(new URL(request.url).searchParams),
      getRuntimeSettings(),
    ]);
    const effectiveBaseUrl = (runtimeSettings.appBaseUrl || getAppBaseUrl(request)).replace(
      /\/+$/,
      "",
    );

    return NextResponse.json({
      ...list,
      oauthConfigured: {
        gmail: Boolean(runtimeSettings.googleClientId && runtimeSettings.googleClientSecret),
        outlook: Boolean(
          runtimeSettings.microsoftClientId && runtimeSettings.microsoftClientSecret,
        ),
      },
      webhookConfigured: Boolean(runtimeSettings.inboundWebhookSecret),
      appBaseUrl: effectiveBaseUrl,
      cloudflareWebhookUrl: `${effectiveBaseUrl}/api/inbound/cloudflare`,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireAdmin();
    const body = await request.json().catch(() => null);
    const parsed = createAccountSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "参数错误", 400);
    }

    const data = parsed.data;

    if (data.provider === "cloudflare_domain") {
      const domain = normalizeCloudflareDomain(data.domain);
      if (!isValidDomainName(domain)) {
        return jsonError("域名格式不正确，例如 moestar.org", 400);
      }
      const input = {
        email: cloudflareDomainEmail(domain),
        displayName: data.displayName?.trim() || domain,
        groupName: data.groupName?.trim() || "Cloudflare 域名",
        notes: data.notes?.trim() ?? "",
        provider: data.provider,
        isCatchAll: false,
        status: "active" as const,
      };
      const result = await insertMailbox(input);
      if (!result.created) return jsonError("该 Cloudflare 域名已存在", 409);
      return NextResponse.json({ account: { ...input, id: result.id } }, { status: 201 });
    }

    const emailLower = data.email.toLowerCase().trim();

    if (data.provider === "forward_virtual") {
      const input = {
        email: emailLower,
        displayName: data.displayName?.trim() || emailLower.split("@")[0],
        groupName: data.groupName?.trim() || "自动转发",
        notes: data.notes?.trim() ?? "",
        provider: data.provider,
        parentCatchAllId: data.parentCatchAllId ?? null,
        status: "active" as const,
      };
      const result = await insertMailbox(input);
      if (!result.created) return jsonError("该转发邮箱已存在", 409);
      return NextResponse.json({ account: { ...input, id: result.id } }, { status: 201 });
    }

    // IMAP account
    const creds: ImapCredentials = {
      type: "imap",
      host: data.host.trim(),
      port: data.port,
      secure: data.secure,
      username: data.username.trim(),
      authMode: data.authMode,
      password: data.password,
      oauthProvider: data.oauthProvider,
      clientId: data.clientId?.trim(),
      clientSecret: data.clientSecret?.trim(),
      tenantId: data.tenantId?.trim(),
      refreshToken: data.refreshToken?.trim(),
    };

    if (data.authMode === "password" && !creds.password) {
      return jsonError("密码模式请填写 IMAP 密码或应用专用密码", 400);
    }
    if (data.authMode === "xoauth2" && !creds.refreshToken) {
      return jsonError("XOAUTH2 模式请填写 refreshToken", 400);
    }

    if (creds.authMode === "password") {
      delete creds.refreshToken;
      delete creds.clientSecret;
    } else delete creds.password;
    if (data.testFirst) {
      const testRes = await testImapConnection(creds);
      if (testRes.updatedCreds) Object.assign(creds, testRes.updatedCreds);
      if (!testRes.ok) {
        return jsonError(`IMAP 连接测试失败: ${testRes.error}`, 400);
      }
    }

    const input = {
      email: emailLower,
      displayName: data.displayName?.trim() || emailLower.split("@")[0],
      groupName: data.groupName?.trim() || "IMAP",
      notes: data.notes?.trim() ?? "",
      provider: data.provider,
      isCatchAll: data.isCatchAll ?? false,
      syncIntervalSec: data.syncIntervalSec ?? 120,
      status: "active" as const,
    };
    const result = await insertMailbox({ ...input, credentialsEnc: encryptJson(creds) });
    if (!result.created) return jsonError("该 IMAP 邮箱已存在", 409);
    await publishEvent("sync_request", { accountId: result.id, force: true });
    return NextResponse.json({ account: { ...input, id: result.id } }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
