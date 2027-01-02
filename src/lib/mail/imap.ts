import crypto from "node:crypto";
import { ImapFlow } from "imapflow";
import { auth as googleAuth } from "googleapis/build/src/apis/gmail";
import { getRuntimeSettings } from "@/lib/settings";
import { beforeRequest, persistToken, withProvider, fingerprint } from "./provider-policy";
import { ingestRawEmail } from "./ingest";
import { refreshOutlookToken } from "./outlook";
import type { EmailFlagPatch, ImapCredentials, SyncResult } from "./types";

async function resolveImapAuth(creds: ImapCredentials): Promise<{
  auth: { user: string; pass?: string; accessToken?: string };
  updatedCreds?: ImapCredentials;
}> {
  if (creds.authMode === "password") {
    return { auth: { user: creds.username, pass: creds.password ?? "" } };
  }

  // XOAUTH2 flow (Outlook / Gmail refresh token batch import)
  if (!creds.refreshToken) {
    throw new Error("XOAUTH2 模式缺少 refreshToken");
  }

  if (creds.accessToken && creds.expiresAt && creds.expiresAt > Date.now() + 60000)
    return { auth: { user: creds.username, accessToken: creds.accessToken } };
  if (creds.oauthProvider === "gmail") {
    const s = await getRuntimeSettings();
    const client = new googleAuth.OAuth2(
      creds.clientId || s.googleClientId,
      creds.clientSecret || s.googleClientSecret,
    );
    client.setCredentials({ refresh_token: creds.refreshToken });
    await beforeRequest("oauth");
    const { token } = await client.getAccessToken();
    if (!token) throw new Error("Gmail XOAUTH2 access token 获取失败");
    const updatedCreds = {
      ...creds,
      accessToken: token,
      expiresAt: client.credentials.expiry_date ?? undefined,
    };
    await persistToken(updatedCreds);
    return { auth: { user: creds.username, accessToken: token }, updatedCreds };
  }

  // Default to Outlook XOAUTH2
  const refreshed = await refreshOutlookToken({
    refreshToken: creds.refreshToken,
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    tenantId: creds.tenantId,
  });

  const updatedCreds = { ...creds, ...refreshed };
  await persistToken(updatedCreds);
  return { auth: { user: creds.username, accessToken: refreshed.accessToken }, updatedCreds };
}

function createImapClient(
  creds: ImapCredentials,
  auth: { user: string; pass?: string; accessToken?: string },
  idle = false,
): ImapFlow {
  const client = new ImapFlow({
    host: creds.host,
    port: creds.port,
    secure: creds.secure,
    auth: auth.accessToken
      ? { user: auth.user, accessToken: auth.accessToken }
      : { user: auth.user, pass: auth.pass ?? "" },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: idle ? 300_000 : 45_000,
  });
  // Socket errors also arrive as events after an awaited command has failed.
  client.on("error", () => client.close());
  return client;
}

export function testImapConnection(creds: ImapCredentials) {
  return withProvider({ account: fingerprint(creds.username) }, () => testConnection(creds));
}
async function testConnection(creds: ImapCredentials): Promise<{
  ok: boolean;
  messageCount?: number;
  updatedCreds?: ImapCredentials;
  error?: string;
}> {
  let client: ImapFlow | undefined;
  try {
    const { auth, updatedCreds } = await resolveImapAuth(creds);
    client = createImapClient(creds, auth);
    await beforeRequest("imap", 1, creds.host);
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    let messageCount = 0;
    try {
      messageCount = client.mailbox ? client.mailbox.exists : 0;
    } finally {
      lock.release();
    }
    return { ok: true, messageCount, updatedCreds };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "IMAP 连接失败",
    };
  } finally {
    if (client?.usable) await client.logout().catch(() => client?.close());
    else client?.close();
  }
}

interface ImapCursor {
  uidValidity: string;
  lastUid: number;
  through?: number;
  pending?: number[];
}

function parseCursor(cursor: string | null): ImapCursor | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(cursor) as Partial<ImapCursor>;
    if (typeof parsed.lastUid === "number" && parsed.uidValidity) {
      return {
        uidValidity: String(parsed.uidValidity),
        lastUid: parsed.lastUid,
        through: parsed.through,
        pending: parsed.pending,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

const INITIAL_FETCH_LIMIT = 50;
const BACKFILL_GUARD_THRESHOLD = 50;
const BACKFILL_RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

function toValidDate(value: unknown): Date | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }
  return undefined;
}

export async function syncImapAccount(
  accountId: string,
  creds: ImapCredentials,
  cursor: string | null,
  isCatchAll: boolean,
  lastSuccess?: Date | null,
): Promise<SyncResult> {
  const { auth, updatedCreds } = await resolveImapAuth(creds);
  const client = createImapClient(creds, auth);

  let fetched = 0;
  let inserted = 0;
  let nextCursor = cursor;
  let hasMore = false;
  let warning: string | undefined;

  try {
    await beforeRequest("imap", 1, creds.host);
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      const mailbox = client.mailbox;
      const uidValidity = mailbox ? String(mailbox.uidValidity) : "0";
      const totalExists = mailbox ? mailbox.exists : 0;

      const parsedCursor = parseCursor(cursor);
      const validCursor =
        parsedCursor && parsedCursor.uidValidity === uidValidity ? parsedCursor : null;

      let highestUid = validCursor?.lastUid ?? 0;
      if (cursor && !validCursor)
        warning = "收件箱标识已变化，已按首次接入读取最近 50 封。请核对较早的邮件。";
      let pending: number[] = [];
      const loadUids = async (ids: number[]) => {
        if (!ids.length) return;
        const missing = new Set(ids);
        for await (const msg of client.fetch(
          ids.join(","),
          { uid: true, flags: true, internalDate: true, source: true },
          { uid: true },
        )) {
          if (!missing.delete(msg.uid)) continue;
          await ingestFetched(msg);
        }
        if (missing.size) {
          const remaining = await client.search({ uid: [...missing].join(",") }, { uid: true });
          if (!remaining || remaining.length)
            throw new Error("IMAP 未完整返回所选邮件，将从上次进度重试");
        }
      };

      const ingestFetched = async (msg: {
        uid: number;
        flags?: Set<string>;
        source?: Buffer;
        internalDate?: unknown;
      }) => {
        if (!msg.source) throw new Error("IMAP 未返回邮件内容，稍后将重试");
        fetched += 1;
        if (msg.uid > highestUid) highestUid = msg.uid;

        const flags = msg.flags ?? new Set<string>();
        const remoteId = `${uidValidity}:${msg.uid}`;
        const ingested = await ingestRawEmail({
          accountId,
          remoteId,
          rawBuffer: Buffer.from(msg.source),
          isRead: flags.has("\\Seen"),
          isStarred: flags.has("\\Flagged"),
          isCatchAll,
          fallbackDate: toValidDate(msg.internalDate),
        });
        if (ingested.inserted) inserted += 1;
      };

      if (validCursor?.pending?.length && validCursor.through) {
        highestUid = validCursor.through;
        pending = validCursor.pending.slice(INITIAL_FETCH_LIMIT);
        await loadUids(validCursor.pending.slice(0, INITIAL_FETCH_LIMIT));
        // Include mail arriving during a multi-page recovery on the next pass.
        hasMore = !!(mailbox && mailbox.uidNext > highestUid + 1);
      } else if (
        totalExists > 0 &&
        !(validCursor && mailbox && mailbox.uidNext && mailbox.uidNext <= validCursor.lastUid + 1)
      ) {
        if (!validCursor && totalExists <= INITIAL_FETCH_LIMIT) {
          for await (const msg of client.fetch(
            `1:${totalExists}`,
            { uid: true, flags: true, internalDate: true, source: true },
            { uid: false },
          )) {
            await ingestFetched(msg);
          }
        } else if (!validCursor) {
          // Large mailbox initial sync: rank by INTERNALDATE instead of UID,
          // because providers like QQ Mail may backfill older mail with higher UIDs.
          const candidates: Array<{ uid: number; dateMs: number | null }> = [];
          for await (const msg of client.fetch(
            `1:${totalExists}`,
            { uid: true, internalDate: true },
            { uid: false },
          )) {
            if (msg.uid > highestUid) highestUid = msg.uid;
            const d = toValidDate(msg.internalDate);
            candidates.push({ uid: msg.uid, dateMs: d ? d.getTime() : null });
          }
          candidates.sort((a, b) => {
            const ad = a.dateMs ?? -Infinity;
            const bd = b.dateMs ?? -Infinity;
            if (ad !== bd) return bd - ad;
            return b.uid - a.uid;
          });
          const selectedUids = candidates.slice(0, INITIAL_FETCH_LIMIT).map((c) => c.uid);
          await loadUids(selectedUids);
        } else {
          const estimatedGap =
            mailbox && mailbox.uidNext
              ? mailbox.uidNext - (validCursor.lastUid + 1)
              : Number.POSITIVE_INFINITY;
          if (estimatedGap <= BACKFILL_GUARD_THRESHOLD) {
            for await (const msg of client.fetch(
              `${validCursor.lastUid + 1}:*`,
              { uid: true, flags: true, internalDate: true, source: true },
              { uid: true },
            )) {
              if (msg.uid <= validCursor.lastUid) continue;
              await ingestFetched(msg);
            }
          } else {
            // Large UID jump: guard against historical backfills (e.g. QQ Mail).
            const candidates: Array<{ uid: number; dateMs: number | null }> = [];
            for await (const msg of client.fetch(
              `${validCursor.lastUid + 1}:*`,
              { uid: true, internalDate: true },
              { uid: true },
            )) {
              if (msg.uid <= validCursor.lastUid) continue;
              if (msg.uid > highestUid) highestUid = msg.uid;
              const d = toValidDate(msg.internalDate);
              candidates.push({ uid: msg.uid, dateMs: d ? d.getTime() : null });
            }

            let selectedUids: number[];
            if (candidates.length <= BACKFILL_GUARD_THRESHOLD) {
              selectedUids = candidates.map((c) => c.uid);
            } else {
              const cutoff = Math.min(
                Date.now() - BACKFILL_RECENT_WINDOW_MS,
                lastSuccess ? lastSuccess.getTime() - 3600_000 : Infinity,
              );
              const pool = candidates.filter((c) => c.dateMs === null || c.dateMs >= cutoff);
              if (pool.length < candidates.length)
                warning = "已跳过服务商批量回填的较早邮件，请在原邮箱核对历史记录。";
              pool.sort((a, b) => {
                const ad = a.dateMs ?? -Infinity;
                const bd = b.dateMs ?? -Infinity;
                if (ad !== bd) return bd - ad;
                return b.uid - a.uid;
              });
              selectedUids = pool.slice(0, INITIAL_FETCH_LIMIT).map((c) => c.uid);
              pending = pool.slice(INITIAL_FETCH_LIMIT).map((c) => c.uid);
            }
            await loadUids(selectedUids);
          }
        }
      }

      hasMore ||= pending.length > 0;
      nextCursor = JSON.stringify(
        pending.length
          ? { uidValidity, lastUid: validCursor!.lastUid, through: highestUid, pending }
          : { uidValidity, lastUid: highestUid },
      );
    } finally {
      lock.release();
    }
  } finally {
    if (client.usable) await client.logout().catch(() => client.close());
    else client.close();
  }

  return {
    fetched,
    inserted,
    nextCursor,
    updatedCredentials: updatedCreds ?? creds,
    hasMore,
    warning,
  };
}

export async function updateImapFlags(
  creds: ImapCredentials,
  remoteId: string | string[],
  patch: EmailFlagPatch,
): Promise<ImapCredentials | undefined> {
  const ids = Array.isArray(remoteId) ? remoteId : [remoteId];
  const parts = ids[0]?.split(":") ?? [];
  const numbers = ids.map((id) => id.split(":"));
  if (
    !ids.length ||
    numbers.some(
      (p) =>
        p.length !== 2 ||
        p[0] !== parts[0] ||
        !/^\d+$/.test(p[1]) ||
        !Number.isSafeInteger(Number(p[1])) ||
        Number(p[1]) <= 0,
    )
  )
    throw new Error("无效的 IMAP 邮件标识");
  if (ids.length > 1 && patch.isDeleted) throw new Error("请逐封移入回收站");
  const uid = numbers.map((p) => p[1]).join(",");

  const { auth, updatedCreds } = await resolveImapAuth(creds);
  const client = createImapClient(creds, auth);
  try {
    await beforeRequest("imap", 1, creds.host);
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      if (
        parts.length !== 2 ||
        !client.mailbox ||
        String(client.mailbox.uidValidity) !== parts[0]
      ) {
        throw new Error("IMAP 收件箱标识已变化，已取消远端操作");
      }
      if (patch.isDeleted) {
        const trash = (await client.list()).find((box) => box.specialUse === "\\Trash");
        if (!trash || !(await client.messageMove(String(uid), trash.path, { uid: true }))) {
          throw new Error("无法移入 IMAP 回收站，仅在 MailHub 删除");
        }
        return updatedCreds;
      }
      if (patch.isRead !== undefined) {
        if (patch.isRead) {
          await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
        } else {
          await client.messageFlagsRemove(String(uid), ["\\Seen"], { uid: true });
        }
      }
      if (patch.isStarred !== undefined) {
        if (patch.isStarred) {
          await client.messageFlagsAdd(String(uid), ["\\Flagged"], { uid: true });
        } else {
          await client.messageFlagsRemove(String(uid), ["\\Flagged"], { uid: true });
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    if (client.usable) await client.logout().catch(() => client.close());
    else client.close();
  }
  return updatedCreds;
}

interface IdleEntry {
  client?: ImapFlow;
  stopped: boolean;
  credHash: string;
  timer?: ReturnType<typeof setTimeout>;
}
export type IdleTarget = { id: string; credentials: ImapCredentials };
function hashCredentials(creds: ImapCredentials) {
  return crypto.createHash("sha256").update(JSON.stringify(creds)).digest("hex");
}

export class ImapIdleManager {
  private entries = new Map<string, IdleEntry>();
  private unsupported = new Map<string, number>();
  constructor(
    private readonly onNewMessage: (accountId: string) => void,
    // Only the login occupies a provider slot. The persistent connection has
    // its own per-host and global limit and must not starve regular polling.
    private readonly admit: (
      account: IdleTarget,
      connect: () => Promise<void>,
    ) => Promise<void | "busy">,
  ) {}
  get connected() {
    return [...this.entries.values()].filter((e) => e.client?.usable).length;
  }
  reconcile(rows: IdleTarget[], limit = 16, perHost = 4) {
    const hosts = new Map<string, number>();
    const desired = new Map<string, IdleTarget>();
    for (const [key, until] of this.unsupported)
      if (until <= Date.now()) this.unsupported.delete(key);
    for (const row of rows) {
      if (desired.size >= limit) break;
      const key = row.credentials.host.toLowerCase();
      if (this.unsupported.has(row.id)) continue;
      const n = hosts.get(key) ?? 0;
      if (n >= perHost) continue;
      hosts.set(key, n + 1);
      desired.set(row.id, row);
    }
    for (const [id, entry] of this.entries) {
      const target = desired.get(id);
      if (!target || entry.credHash !== hashCredentials(target.credentials)) this.stop(id, entry);
    }
    let offset = 0;
    for (const row of desired.values()) {
      if (this.entries.has(row.id)) continue;
      const entry: IdleEntry = { stopped: false, credHash: hashCredentials(row.credentials) };
      this.entries.set(row.id, entry);
      entry.timer = setTimeout(
        () => void this.start(row, entry),
        1000 * ++offset + Math.random() * 1000,
      );
      entry.timer.unref();
    }
  }
  private async start(row: IdleTarget, entry: IdleEntry, waits = 0) {
    if (entry.stopped) return;
    entry.timer = undefined;
    const { id, credentials } = row;
    let release: (() => void) | undefined;
    try {
      const result = await this.admit(row, async () => {
        if (entry.stopped) return;
        const { auth, updatedCreds } = await resolveImapAuth(credentials);
        if (updatedCreds) entry.credHash = hashCredentials(updatedCreds);
        await beforeRequest("imap", 1, credentials.host);
        if (entry.stopped) return;
        const client = createImapClient(credentials, auth, true);
        entry.client = client;
        await client.connect();
        if (entry.stopped) return;
        if (!client.capabilities.has("IDLE")) {
          // Continue normal polling. Do not re-probe a non-IDLE server every minute.
          this.unsupported.set(id, Date.now() + 86400000);
          return;
        }
        const lock = await client.getMailboxLock("INBOX");
        release = () => lock.release();
        client.on("exists", (evt) => {
          if (!entry.stopped && evt.count > evt.prevCount) this.onNewMessage(id);
        });
      });
      if (result === "busy" && !entry.stopped && !entry.client && waits < 5) {
        // Give scheduled syncs priority when capacity or the local login
        // budget is exhausted. Never retry a rejected provider login here.
        // Each successful admission rechecks credentials, status and quotas.
        entry.timer = setTimeout(
          () => void this.start(row, entry, waits + 1),
          1500 + waits * 1000 + Math.random() * 250,
        );
        entry.timer.unref();
        return;
      }
      const client = entry.client;
      if (!client || !release) return;
      while (!entry.stopped && client.usable) if (!(await client.idle())) break;
    } catch {
      // Login failures are persisted by admit(). Connection loss is reconciled
      // after the next cooldown check, never by an unbounded reconnect loop.
    } finally {
      release?.();
      if (!entry.timer) this.stop(id, entry);
    }
  }
  private stop(id: string, entry: IdleEntry) {
    entry.stopped = true;
    clearTimeout(entry.timer);
    entry.client?.close();
    if (this.entries.get(id) === entry) this.entries.delete(id);
  }
  stopAll() {
    for (const [id, e] of this.entries) this.stop(id, e);
  }
}
