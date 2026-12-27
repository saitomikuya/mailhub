import { auth, gmail } from "googleapis/build/src/apis/gmail";
import { oauth2 as userInfoApi } from "googleapis/build/src/apis/oauth2";
import { getAppBaseUrl } from "@/lib/http";
import { getRuntimeSettings } from "@/lib/settings";
import { ingestRawEmail, storedRemoteIds } from "./ingest";
import type { EmailFlagPatch, GmailOAuthCredentials, SyncResult } from "./types";

const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/userinfo.email",
];

const ACCEPTED_GMAIL_MAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://mail.google.com/",
];

export function hasGmailMailScope(scopeString?: string | null, scopesArray?: string[]): boolean {
  const scopes = new Set<string>();
  if (typeof scopeString === "string") {
    for (const s of scopeString.split(/\s+/)) {
      const clean = s.trim();
      if (clean) scopes.add(clean);
    }
  }
  if (Array.isArray(scopesArray)) {
    for (const s of scopesArray) {
      const clean = s.trim();
      if (clean) scopes.add(clean);
    }
  }
  return ACCEPTED_GMAIL_MAIL_SCOPES.some((allowed) => scopes.has(allowed));
}

export function formatGmailError(err: unknown): string {
  const errObj = err as {
    code?: number;
    status?: number;
    message?: string;
    errors?: Array<{ reason?: string; message?: string }>;
    response?: {
      data?: { error?: string | { message?: string; status?: string }; error_description?: string };
    };
  };
  const code = errObj?.code ?? errObj?.status;
  const rawMsg = errObj?.message ?? (err instanceof Error ? err.message : String(err));
  const reasons = (errObj?.errors ?? []).map((e) => e.reason ?? "").join(" ");
  const respError =
    typeof errObj?.response?.data?.error === "string"
      ? errObj.response.data.error
      : (errObj?.response?.data?.error?.message ?? "");
  const combined = `${rawMsg} ${reasons} ${respError}`.toLowerCase();

  if (code === 429 || /rate.?limit|quota.?exceeded/i.test(combined))
    return "Gmail 请求过于频繁，稍后会自动重试";
  if (
    code === 403 ||
    combined.includes("insufficient permission") ||
    combined.includes("insufficientpermissions") ||
    combined.includes("insufficient authentication scopes")
  ) {
    return "Gmail 权限不足（未授予邮件读取/管理权限）。请点击「重新授权」，并在 Google 授权页务必勾选 Gmail 邮件权限复选框；若未显示该勾选框，请检查 Google Cloud 控制台「数据访问」是否已添加 gmail.modify 权限范围。";
  }
  if (combined.includes("invalid_grant")) {
    return "Gmail 授权已失效或被撤销（invalid_grant），请点击「重新授权」重新登录。";
  }
  return rawMsg;
}

export async function isGmailOAuthConfigured(): Promise<boolean> {
  const s = await getRuntimeSettings();
  return Boolean(s.googleClientId && s.googleClientSecret);
}

export async function createGmailOAuthClient(redirectUri?: string) {
  const s = await getRuntimeSettings();
  if (!s.googleClientId || !s.googleClientSecret) {
    throw new Error("未配置 Gmail OAuth Client ID / Client Secret（请在“系统设置”中填写）");
  }
  return new auth.OAuth2(s.googleClientId, s.googleClientSecret, redirectUri);
}

export async function getGmailRedirectUri(request?: Request): Promise<string> {
  const s = await getRuntimeSettings();
  const base = (s.appBaseUrl || getAppBaseUrl(request)).replace(/\/+$/, "");
  return `${base}/api/oauth/gmail/callback`;
}

export async function getGmailAuthUrl(
  state: string,
  request?: Request,
  loginHint?: string,
): Promise<string> {
  const redirectUri = await getGmailRedirectUri(request);
  const client = await createGmailOAuthClient(redirectUri);
  return client.generateAuthUrl({
    access_type: "offline",
    include_granted_scopes: true,
    prompt: "consent",
    scope: GMAIL_SCOPES,
    state,
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
}

export async function exchangeGmailCode(
  code: string,
  request?: Request,
): Promise<GmailOAuthCredentials> {
  const redirectUri = await getGmailRedirectUri(request);
  const client = await createGmailOAuthClient(redirectUri);
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    throw new Error("Google 未返回 refresh_token，请在授权页重新同意并确保 prompt=consent");
  }

  let hasMailPermission = hasGmailMailScope(tokens.scope);
  if (!hasMailPermission && tokens.access_token) {
    try {
      const info = await client.getTokenInfo(tokens.access_token);
      hasMailPermission = hasGmailMailScope(null, info.scopes);
    } catch {
      // Fall through to explicit scope error below
    }
  }
  if (!hasMailPermission) {
    throw new Error(
      "Google 授权未勾选「Gmail 邮件读取/管理」权限（当前仅授予了邮箱地址权限）。请重新授权并在 Google 确认页务必勾选 Gmail 权限复选框后再点继续。",
    );
  }

  client.setCredentials(tokens);

  const oauth2 = userInfoApi({ version: "v2", auth: client, timeout: 20_000 });
  const { data } = await oauth2.userinfo.get();
  if (!data.email) {
    throw new Error("无法获取授权 Gmail 地址");
  }

  return {
    type: "gmail_oauth",
    email: data.email.toLowerCase(),
    refreshToken: tokens.refresh_token,
    accessToken: tokens.access_token ?? undefined,
    expiryDate: tokens.expiry_date ?? undefined,
  };
}

async function getAuthedGmail(creds: GmailOAuthCredentials) {
  const client = await createGmailOAuthClient();
  client.setCredentials({
    refresh_token: creds.refreshToken,
    access_token: creds.accessToken,
    expiry_date: creds.expiryDate,
  });
  return { client, gmail: gmail({ version: "v1", auth: client, timeout: 20_000 }) };
}

export async function syncGmailAccount(
  accountId: string,
  creds: GmailOAuthCredentials,
  cursor: string | null,
  isCatchAll: boolean,
): Promise<SyncResult> {
  const { client, gmail } = await getAuthedGmail(creds);
  let fetched = 0;
  let inserted = 0;
  let nextCursor = cursor;

  const messageIds = new Set<string>();

  try {
    if (cursor) {
      try {
        let pageToken: string | undefined;
        do {
          const res = await gmail.users.history.list({
            userId: "me",
            startHistoryId: cursor,
            historyTypes: ["messageAdded"],
            pageToken,
          });
          if (res.data.historyId) {
            nextCursor = res.data.historyId;
          }
          for (const h of res.data.history ?? []) {
            for (const added of h.messagesAdded ?? []) {
              if (added.message?.id) messageIds.add(added.message.id);
            }
          }
          pageToken = res.data.nextPageToken ?? undefined;
        } while (pageToken);
      } catch (err: unknown) {
        const code =
          (err as { code?: number; status?: number })?.code ?? (err as { status?: number })?.status;
        if (code === 404) {
          nextCursor = null;
        } else {
          throw err;
        }
      }
    }

    if (!cursor || nextCursor === null) {
      const profile = await gmail.users.getProfile({ userId: "me" });
      const listRes = await gmail.users.messages.list({
        userId: "me",
        maxResults: 50,
        q: "in:inbox OR in:anywhere",
      });
      for (const m of listRes.data.messages ?? []) {
        if (m.id) messageIds.add(m.id);
      }
      nextCursor = profile.data.historyId ?? cursor;
    }
  } catch (err) {
    throw new Error(formatGmailError(err));
  }

  const stored = await storedRemoteIds(accountId, [...messageIds], isCatchAll);
  for (const msgId of messageIds) {
    if (stored.has(msgId)) continue;
    try {
      const msg = await gmail.users.messages.get({
        userId: "me",
        id: msgId,
        format: "raw",
      });
      if (!msg.data.raw) throw new Error("Gmail 未返回邮件内容，稍后将重试");
      fetched += 1;
      const rawBuffer = Buffer.from(msg.data.raw, "base64url");
      const labels = new Set(msg.data.labelIds ?? []);
      const res = await ingestRawEmail({
        accountId,
        remoteId: msgId,
        rawBuffer,
        isRead: !labels.has("UNREAD"),
        isStarred: labels.has("STARRED"),
        isCatchAll,
      });
      if (res.inserted) inserted += 1;
    } catch (err: unknown) {
      const code = (err as { code?: number })?.code ?? (err as { status?: number })?.status;
      if (code === 404) continue;
      // Do not advance history past a transient download or storage failure.
      throw new Error(formatGmailError(err));
    }
  }

  const refreshed = client.credentials;
  const updatedCredentials: GmailOAuthCredentials = {
    ...creds,
    accessToken: refreshed.access_token ?? creds.accessToken,
    expiryDate: refreshed.expiry_date ?? creds.expiryDate,
  };

  return { fetched, inserted, nextCursor, updatedCredentials };
}

export async function updateGmailFlags(
  creds: GmailOAuthCredentials,
  remoteId: string,
  patch: EmailFlagPatch,
): Promise<GmailOAuthCredentials> {
  try {
    const { client, gmail } = await getAuthedGmail(creds);
    const next = () => ({
      ...creds,
      accessToken: client.credentials.access_token ?? creds.accessToken,
      expiryDate: client.credentials.expiry_date ?? creds.expiryDate,
    });
    if (patch.isDeleted) {
      await gmail.users.messages.trash({ userId: "me", id: remoteId });
      return next();
    }
    const addLabelIds: string[] = [];
    const removeLabelIds: string[] = [];
    if (patch.isRead !== undefined) {
      if (patch.isRead) removeLabelIds.push("UNREAD");
      else addLabelIds.push("UNREAD");
    }
    if (patch.isStarred !== undefined) {
      if (patch.isStarred) addLabelIds.push("STARRED");
      else removeLabelIds.push("STARRED");
    }
    if (addLabelIds.length > 0 || removeLabelIds.length > 0) {
      await gmail.users.messages.modify({
        userId: "me",
        id: remoteId,
        requestBody: { addLabelIds, removeLabelIds },
      });
    }
    return next();
  } catch (err) {
    throw new Error(formatGmailError(err));
  }
}
