import { auth, gmail } from "googleapis/build/src/apis/gmail";
import { oauth2 as userInfoApi } from "googleapis/build/src/apis/oauth2";
import { getAppBaseUrl } from "@/lib/http";
import { getRuntimeSettings } from "@/lib/settings";
import { ingestRawEmail, storedRemoteIds } from "./ingest";
import { beforeRequest, persistToken, ProviderError, retryAfter } from "./provider-policy";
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
      status?: number;
      data?: {
        error?: string | { message?: string; status?: string; errors?: Array<{ reason?: string }> };
        error_description?: string;
      };
    };
  };
  const code = errObj?.response?.status ?? errObj?.code ?? errObj?.status;
  const rawMsg = errObj?.message ?? (err instanceof Error ? err.message : String(err));
  const nested = errObj?.response?.data?.error;
  const reasons = [
    ...(errObj?.errors ?? []),
    ...(typeof nested === "object" ? (nested?.errors ?? []) : []),
  ]
    .map((e) => e.reason ?? "")
    .join(" ");
  const respError =
    typeof errObj?.response?.data?.error === "string"
      ? errObj.response.data.error
      : (errObj?.response?.data?.error?.message ?? "");
  const combined = `${rawMsg} ${reasons} ${respError}`.toLowerCase();

  if (
    code === 429 ||
    /rate.?limit|quota.?exceeded|daily.?limit|resource.?exhausted/i.test(combined)
  )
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
  // Account for OAuth separately and save a refreshed token even if the
  // subsequent history page or MIME download fails.
  if (!creds.accessToken || !creds.expiryDate || creds.expiryDate <= Date.now() + 300000) {
    try {
      await beforeRequest("oauth");
      const { token } = await client.getAccessToken();
      if (!token) throw new Error("Gmail 授权已失效，请重新授权");
      await persistToken({
        ...creds,
        accessToken: token,
        expiryDate: client.credentials.expiry_date ?? creds.expiryDate,
      });
    } catch (err) {
      throw gmailFailure(err);
    }
  }
  return { client, gmail: gmail({ version: "v1", auth: client, timeout: 20_000, retry: false }) };
}

function gmailStatus(err: unknown) {
  const e = err as { code?: number; status?: number; response?: { status?: number } };
  return e?.response?.status ?? e?.code ?? e?.status;
}

function gmailFailure(err: unknown): Error {
  if (err instanceof ProviderError) return err;
  const e = err as {
    code?: number;
    status?: number;
    response?: { status?: number; headers?: Headers & Record<string, string> };
  };
  const headers = e?.response?.headers;
  const message = formatGmailError(err);
  return new ProviderError(
    message,
    gmailStatus(err),
    retryAfter(headers?.get?.("retry-after") ?? headers?.["retry-after"]),
    message.includes("请求过于频繁"),
  );
}

interface GmailCursor {
  base: string;
  page?: string;
  recovery?: string;
  pending?: string[];
  afterPage?: string;
}
function resume(cursor: string | null): GmailCursor {
  if (cursor?.startsWith("{")) return JSON.parse(cursor) as GmailCursor;
  return { base: cursor || "" };
}

export async function syncGmailAccount(
  accountId: string,
  creds: GmailOAuthCredentials,
  cursor: string | null,
  isCatchAll: boolean,
  lastSuccess?: Date | null,
): Promise<SyncResult> {
  const { client, gmail } = await getAuthedGmail(creds);
  let fetched = 0;
  let inserted = 0;
  let nextCursor = cursor;

  const state = resume(cursor);
  const messageIds = new Set<string>(state.pending);
  let warning: string | undefined;
  try {
    if (!state.pending && state.base && !state.recovery) {
      try {
        // Bound the round. A single history entry can itself contain many messages.
        for (let pages = 0; pages < 5; pages++) {
          await beforeRequest("gmail", 2);
          const res = await gmail.users.history.list({
            userId: "me",
            startHistoryId: state.base,
            historyTypes: ["messageAdded"],
            pageToken: state.page,
            maxResults: 50,
          });
          for (const h of res.data.history ?? [])
            for (const added of h.messagesAdded ?? [])
              if (added.message?.id) messageIds.add(added.message.id);
          state.page = res.data.nextPageToken || undefined;
          if (!state.page) {
            if (!res.data.historyId) throw new Error("Gmail 未返回同步进度，将稍后重试");
            nextCursor = res.data.historyId;
            break;
          }
          nextCursor = JSON.stringify(state);
          if (messageIds.size >= 50) break;
        }
      } catch (err: unknown) {
        const code = gmailStatus(err);
        if (code !== 404 && !(code === 400 && state.page)) throw err;
        state.page = undefined;
        state.base = "";
        messageIds.clear();
      }
    }
    if (!state.pending && (!state.base || state.recovery)) {
      const initial = !cursor;
      if (!state.base) {
        await beforeRequest("gmail", 1);
        const profile = await gmail.users.getProfile({ userId: "me" });
        if (!profile.data.historyId) throw new Error("Gmail 未返回同步进度，将稍后重试");
        state.base = profile.data.historyId;
        if (!initial) {
          const since = (lastSuccess?.getTime() ?? Date.now() - 30 * 86400000) - 3600_000;
          state.recovery = "after:" + Math.max(0, Math.floor(since / 1000));
          if (!lastSuccess)
            warning = "Gmail 进度已失效，上次成功时间未知。已从最近 30 天开始补收。";
        }
      }
      await beforeRequest("gmail", 5);
      let listRes;
      try {
        listRes = await gmail.users.messages.list({
          userId: "me",
          maxResults: 50,
          q: state.recovery ? "in:anywhere " + state.recovery : "in:anywhere",
          pageToken: state.page,
        });
      } catch (err) {
        if (!state.page || gmailStatus(err) !== 400) throw err;
        // Restart an expired listing at the original overlap boundary.
        state.page = undefined;
        return { fetched, inserted, nextCursor: JSON.stringify(state), hasMore: true };
      }
      for (const m of listRes.data.messages ?? []) if (m.id) messageIds.add(m.id);
      state.page = listRes.data.nextPageToken || undefined;
      nextCursor = state.page && !initial ? JSON.stringify(state) : state.base;
    }
  } catch (err) {
    throw gmailFailure(err);
  }

  if (state.pending) nextCursor = state.afterPage!;
  const ids = [...messageIds];
  if (ids.length > 50) {
    nextCursor = JSON.stringify({
      base: state.base,
      pending: ids.slice(50),
      afterPage: nextCursor,
    });
    messageIds.clear();
    for (const id of ids.slice(0, 50)) messageIds.add(id);
  }
  const stored = await storedRemoteIds(accountId, [...messageIds], isCatchAll);
  for (const msgId of messageIds) {
    if (stored.has(msgId)) continue;
    try {
      await beforeRequest("gmail", 60);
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
      const code = gmailStatus(err);
      if (code === 404) continue;
      // Do not advance history past a transient download or storage failure.
      throw gmailFailure(err);
    }
  }

  const refreshed = client.credentials;
  const updatedCredentials: GmailOAuthCredentials = {
    ...creds,
    accessToken: refreshed.access_token ?? creds.accessToken,
    expiryDate: refreshed.expiry_date ?? creds.expiryDate,
  };

  return {
    fetched,
    inserted,
    nextCursor,
    updatedCredentials,
    hasMore: nextCursor?.startsWith("{"),
  };
}

export async function updateGmailFlags(
  creds: GmailOAuthCredentials,
  remoteId: string | string[],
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
      if (Array.isArray(remoteId)) throw new Error("请逐封移入回收站");
      await beforeRequest("gmail", 5);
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
      if (Array.isArray(remoteId)) {
        await beforeRequest("gmail", 50);
        await gmail.users.messages.batchModify({
          userId: "me",
          requestBody: { ids: remoteId, addLabelIds, removeLabelIds },
        });
        return next();
      }
      await beforeRequest("gmail", 5);
      await gmail.users.messages.modify({
        userId: "me",
        id: remoteId,
        requestBody: { addLabelIds, removeLabelIds },
      });
    }
    return next();
  } catch (err) {
    throw gmailFailure(err);
  }
}
