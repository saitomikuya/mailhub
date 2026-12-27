import { getAppBaseUrl } from "@/lib/http";
import { getRuntimeSettings } from "@/lib/settings";
import { ingestRawEmail, storedRemoteIds } from "./ingest";
import type { EmailFlagPatch, OutlookOAuthCredentials, SyncResult } from "./types";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
const MS_SCOPES = "offline_access User.Read Mail.ReadWrite";

export async function isOutlookOAuthConfigured(): Promise<boolean> {
  const s = await getRuntimeSettings();
  return Boolean(s.microsoftClientId && s.microsoftClientSecret);
}

export async function getOutlookRedirectUri(request?: Request): Promise<string> {
  const s = await getRuntimeSettings();
  const base = (s.appBaseUrl || getAppBaseUrl(request)).replace(/\/+$/, "");
  return `${base}/api/oauth/outlook/callback`;
}

export async function getOutlookAuthUrl(
  state: string,
  request?: Request,
  loginHint?: string,
): Promise<string> {
  const s = await getRuntimeSettings();
  if (!s.microsoftClientId) {
    throw new Error("未配置 Microsoft Client ID（请在“系统设置”中填写）");
  }
  const tenantId = (s.microsoftTenantId || "common").trim();
  const params = new URLSearchParams({
    client_id: s.microsoftClientId,
    response_type: "code",
    redirect_uri: await getOutlookRedirectUri(request),
    response_mode: "query",
    scope: MS_SCOPES,
    state,
    prompt: "select_account",
  });
  if (loginHint) params.set("login_hint", loginHint);
  return `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize?${params.toString()}`;
}

interface MsTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  error?: string;
  error_description?: string;
}

export async function exchangeOutlookCode(
  code: string,
  request?: Request,
): Promise<OutlookOAuthCredentials> {
  const s = await getRuntimeSettings();
  if (!s.microsoftClientId || !s.microsoftClientSecret) {
    throw new Error("未配置 Microsoft Client ID / Client Secret（请在“系统设置”中填写）");
  }
  const tenantId = (s.microsoftTenantId || "common").trim();
  const body = new URLSearchParams({
    client_id: s.microsoftClientId,
    client_secret: s.microsoftClientSecret,
    grant_type: "authorization_code",
    code,
    redirect_uri: await getOutlookRedirectUri(request),
    scope: MS_SCOPES,
  });

  const tokenRes = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await tokenRes.json()) as MsTokenResponse;
  if (!tokenRes.ok || !data.access_token || !data.refresh_token) {
    throw new Error(data.error_description || data.error || "Outlook OAuth 授权失败");
  }

  const meRes = await fetch(`${GRAPH_BASE}/me?$select=mail,userPrincipalName`, {
    headers: { Authorization: `Bearer ${data.access_token}` },
    signal: AbortSignal.timeout(20_000),
  });
  const me = (await meRes.json()) as { mail?: string; userPrincipalName?: string };
  const email = (me.mail || me.userPrincipalName || "").toLowerCase();
  if (!email) {
    throw new Error("无法获取授权 Outlook 邮箱地址");
  }

  return {
    type: "outlook_oauth",
    email,
    refreshToken: data.refresh_token,
    accessToken: data.access_token,
    expiresAt: Date.now() + (data.expires_in - 60) * 1000,
    tenantId,
  };
}

export async function refreshOutlookToken(
  creds: Pick<
    OutlookOAuthCredentials,
    "refreshToken" | "accessToken" | "expiresAt" | "clientId" | "clientSecret" | "tenantId"
  >,
): Promise<{ accessToken: string; refreshToken: string; expiresAt: number }> {
  if (creds.accessToken && creds.expiresAt && creds.expiresAt > Date.now() + 60_000) {
    return {
      accessToken: creds.accessToken,
      refreshToken: creds.refreshToken,
      expiresAt: creds.expiresAt,
    };
  }

  const s = await getRuntimeSettings();
  const clientId = creds.clientId || s.microsoftClientId;
  const clientSecret = creds.clientSecret || s.microsoftClientSecret;
  const tenantId = (creds.tenantId || s.microsoftTenantId || "common").trim();

  if (!clientId) {
    throw new Error("缺少 Microsoft Client ID（请在账户或“系统设置”中填写）");
  }

  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: "refresh_token",
    refresh_token: creds.refreshToken,
  });
  if (clientSecret) {
    body.set("client_secret", clientSecret);
  }

  const res = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json()) as MsTokenResponse;
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Outlook token 刷新失败");
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || creds.refreshToken,
    expiresAt: Date.now() + (data.expires_in - 60) * 1000,
  };
}

interface GraphDeltaResponse {
  value?: Array<{
    id: string;
    isRead?: boolean;
    flag?: { flagStatus?: string };
    "@removed"?: unknown;
  }>;
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
}

export async function syncOutlookAccount(
  accountId: string,
  creds: OutlookOAuthCredentials,
  cursor: string | null,
  isCatchAll: boolean,
): Promise<SyncResult> {
  const token = await refreshOutlookToken(creds);
  const updatedCredentials: OutlookOAuthCredentials = {
    ...creds,
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    expiresAt: token.expiresAt,
  };

  let fetched = 0;
  let inserted = 0;
  let nextCursor = cursor;

  const ingestGraphItems = async (
    items: Array<{
      id: string;
      isRead?: boolean;
      flag?: { flagStatus?: string };
      "@removed"?: unknown;
    }>,
  ) => {
    const available = items.filter((item) => item.id && !item["@removed"]);
    const seen = await storedRemoteIds(
      accountId,
      available.map((item) => item.id),
      isCatchAll,
    );
    for (const item of available) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);

      const mimeRes = await fetch(`${GRAPH_BASE}/me/messages/${encodeURIComponent(item.id)}/$value`, {
        headers: { Authorization: `Bearer ${token.accessToken}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (mimeRes.status === 404) continue;
      if (!mimeRes.ok) throw new Error(`Outlook 邮件下载失败（${mimeRes.status}）`);
      const rawBuffer = Buffer.from(await mimeRes.arrayBuffer());
      fetched += 1;
      const ingested = await ingestRawEmail({
        accountId,
        remoteId: item.id,
        rawBuffer,
        isRead: Boolean(item.isRead),
        isStarred: item.flag?.flagStatus === "flagged",
        isCatchAll,
      });
      if (ingested.inserted) inserted += 1;
    }
  };

  // Establish a checkpoint before downloading the first batch. Messages received
  // while that batch is in flight are then covered by the next incremental pass.
  if (!cursor) {
    // Obtain a fresh deltaLink starting from "latest"
    let deltaUrl: string | undefined =
      `${GRAPH_BASE}/me/mailFolders/inbox/messages/delta?$deltaToken=latest`;
    let deltaPages = 0;
    while (deltaUrl && deltaPages < 3) {
      deltaPages += 1;
      if (new URL(deltaUrl).origin !== "https://graph.microsoft.com")
        throw new Error("无效的 Outlook 同步链接");
      const dRes = await fetch(deltaUrl, {
        headers: { Authorization: `Bearer ${token.accessToken}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!dRes.ok) throw new Error(`Outlook 增量同步初始化失败（${dRes.status}）`);
      const dData = (await dRes.json()) as GraphDeltaResponse;
      if (dData["@odata.deltaLink"]) {
        nextCursor = dData["@odata.deltaLink"];
        break;
      }
      deltaUrl = dData["@odata.nextLink"];
      if (deltaUrl) nextCursor = deltaUrl;
    }

    const listRes = await fetch(
      `${GRAPH_BASE}/me/mailFolders/inbox/messages?$select=id,isRead,flag&$orderby=receivedDateTime desc&$top=50`,
      {
        headers: { Authorization: `Bearer ${token.accessToken}` },
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!listRes.ok) {
      const text = await listRes.text().catch(() => "");
      throw new Error(`Graph messages list failed (${listRes.status}): ${text.slice(0, 200)}`);
    }
    const listData = (await listRes.json()) as GraphDeltaResponse;
    await ingestGraphItems(listData.value ?? []);

    return { fetched, inserted, nextCursor, updatedCredentials };
  }

  let url: string | undefined = cursor;
  let pages = 0;

  while (url && pages < 10) {
    pages += 1;
    if (new URL(url).origin !== "https://graph.microsoft.com")
      throw new Error("无效的 Outlook 同步链接");
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token.accessToken}` },
      signal: AbortSignal.timeout(20_000),
    });

    if (res.status === 410 && cursor) {
      return syncOutlookAccount(accountId, updatedCredentials, null, isCatchAll);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Graph delta failed (${res.status}): ${text.slice(0, 200)}`);
    }

    const data = (await res.json()) as GraphDeltaResponse;
    await ingestGraphItems(data.value ?? []);

    if (data["@odata.deltaLink"]) {
      nextCursor = data["@odata.deltaLink"];
    }
    url = data["@odata.nextLink"];
    if (url) nextCursor = url;
  }

  return { fetched, inserted, nextCursor, updatedCredentials };
}

export async function updateOutlookFlags(
  creds: OutlookOAuthCredentials,
  remoteId: string,
  patch: EmailFlagPatch,
): Promise<OutlookOAuthCredentials> {
  const token = await refreshOutlookToken(creds);
  const updated: OutlookOAuthCredentials = {
    ...creds,
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    expiresAt: token.expiresAt,
  };

  if (patch.isDeleted) {
    const res = await fetch(`${GRAPH_BASE}/me/messages/${encodeURIComponent(remoteId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token.accessToken}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok && res.status !== 404) {
      const text = await res.text().catch(() => "");
      throw new Error(`Graph DELETE failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return updated;
  }

  const body: Record<string, unknown> = {};
  if (patch.isRead !== undefined) body.isRead = patch.isRead;
  if (patch.isStarred !== undefined) {
    body.flag = { flagStatus: patch.isStarred ? "flagged" : "notFlagged" };
  }

  if (Object.keys(body).length > 0) {
    const res = await fetch(`${GRAPH_BASE}/me/messages/${encodeURIComponent(remoteId)}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Graph PATCH failed (${res.status}): ${text.slice(0, 200)}`);
    }
  }

  return updated;
}
