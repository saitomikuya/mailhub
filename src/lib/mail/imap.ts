import crypto from "node:crypto";
import { ImapFlow } from "imapflow";
import { auth as googleAuth } from "googleapis/build/src/apis/gmail";
import { getRuntimeSettings } from "@/lib/settings";
import { isTransientNetworkError } from "./backoff";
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

  if (creds.oauthProvider === "gmail") {
    const s = await getRuntimeSettings();
    const client = new googleAuth.OAuth2(
      creds.clientId || s.googleClientId,
      creds.clientSecret || s.googleClientSecret,
    );
    client.setCredentials({ refresh_token: creds.refreshToken });
    const { token } = await client.getAccessToken();
    if (!token) throw new Error("Gmail XOAUTH2 access token 获取失败");
    return { auth: { user: creds.username, accessToken: token } };
  }

  // Default to Outlook XOAUTH2
  const refreshed = await refreshOutlookToken({
    refreshToken: creds.refreshToken,
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    tenantId: creds.tenantId,
  });

  return {
    auth: { user: creds.username, accessToken: refreshed.accessToken },
    updatedCreds: {
      ...creds,
      refreshToken: refreshed.refreshToken,
    },
  };
}

function createImapClient(
  creds: ImapCredentials,
  auth: { user: string; pass?: string; accessToken?: string },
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
    socketTimeout: 45_000,
  });
  // Socket errors also arrive as events after an awaited command has failed.
  client.on("error", () => client.close());
  return client;
}

export async function testImapConnection(creds: ImapCredentials): Promise<{
  ok: boolean;
  messageCount?: number;
  updatedCreds?: ImapCredentials;
  error?: string;
}> {
  let client: ImapFlow | undefined;
  try {
    const { auth, updatedCreds } = await resolveImapAuth(creds);
    client = createImapClient(creds, auth);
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
}

function parseCursor(cursor: string | null): ImapCursor | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(cursor) as Partial<ImapCursor>;
    if (typeof parsed.lastUid === "number" && parsed.uidValidity) {
      return { uidValidity: String(parsed.uidValidity), lastUid: parsed.lastUid };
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
): Promise<SyncResult> {
  const { auth, updatedCreds } = await resolveImapAuth(creds);
  let client = createImapClient(creds, auth);

  let fetched = 0;
  let inserted = 0;
  let nextCursor = cursor;

  try {
    try {
      await client.connect();
    } catch (connectErr) {
      const msg = connectErr instanceof Error ? connectErr.message : String(connectErr);
      if (!isTransientNetworkError(msg)) throw connectErr;
      client.close();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      client = createImapClient(creds, auth);
      await client.connect();
    }
    const lock = await client.getMailboxLock("INBOX");
    try {
      const mailbox = client.mailbox;
      const uidValidity = mailbox ? String(mailbox.uidValidity) : "0";
      const totalExists = mailbox ? mailbox.exists : 0;

      const parsedCursor = parseCursor(cursor);
      const validCursor = parsedCursor && parsedCursor.uidValidity === uidValidity ? parsedCursor : null;

      let highestUid = validCursor?.lastUid ?? 0;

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

      if (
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
          if (selectedUids.length > 0) {
            for await (const msg of client.fetch(
              selectedUids.join(","),
              { uid: true, flags: true, internalDate: true, source: true },
              { uid: true },
            )) {
              await ingestFetched(msg);
            }
          }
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
              const cutoff = Date.now() - BACKFILL_RECENT_WINDOW_MS;
              const hasAnyDate = candidates.some((c) => c.dateMs !== null);
              const pool = hasAnyDate
                ? candidates.filter((c) => c.dateMs !== null && c.dateMs >= cutoff)
                : candidates;
              pool.sort((a, b) => {
                const ad = a.dateMs ?? -Infinity;
                const bd = b.dateMs ?? -Infinity;
                if (ad !== bd) return bd - ad;
                return b.uid - a.uid;
              });
              selectedUids = pool.slice(0, INITIAL_FETCH_LIMIT).map((c) => c.uid);
            }

            if (selectedUids.length > 0) {
              for await (const msg of client.fetch(
                selectedUids.join(","),
                { uid: true, flags: true, internalDate: true, source: true },
                { uid: true },
              )) {
                if (msg.uid <= validCursor.lastUid) continue;
                await ingestFetched(msg);
              }
            }
          }
        }
      }

      nextCursor = JSON.stringify({ uidValidity, lastUid: highestUid });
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
  };
}

export async function updateImapFlags(
  creds: ImapCredentials,
  remoteId: string,
  patch: EmailFlagPatch,
): Promise<ImapCredentials | undefined> {
  const parts = remoteId.split(":");
  const uid = Number(parts.length === 2 ? parts[1] : parts[0]);
  if (!Number.isSafeInteger(uid) || uid <= 0) throw new Error("无效的 IMAP 邮件标识");

  const { auth, updatedCreds } = await resolveImapAuth(creds);
  const client = createImapClient(creds, auth);
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      if (parts.length !== 2 || !client.mailbox || String(client.mailbox.uidValidity) !== parts[0]) {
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
  client: ImapFlow | null;
  stopped: boolean;
  backoffMs: number;
  credHash: string;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
}

function hashCredentials(creds: ImapCredentials): string {
  return crypto.createHash("sha256").update(JSON.stringify(creds)).digest("hex");
}

export class ImapIdleManager {
  private entries = new Map<string, IdleEntry>();

  constructor(
    private readonly onNewMessage: (accountId: string) => void,
    private readonly onCredentialsUpdated?: (
      accountId: string,
      updated: ImapCredentials,
      previous: ImapCredentials,
    ) => Promise<void> | void,
  ) {}

  reconcile(activeImapAccounts: Array<{ id: string; credentials: ImapCredentials }>): void {
    const desiredMap = new Map(activeImapAccounts.map((a) => [a.id, a]));

    for (const [id, entry] of this.entries.entries()) {
      const desired = desiredMap.get(id);
      if (!desired) {
        this.stopEntry(id, entry);
        this.entries.delete(id);
        continue;
      }
      const nextHash = hashCredentials(desired.credentials);
      if (entry.credHash !== nextHash) {
        this.stopEntry(id, entry);
        this.entries.delete(id);
      }
    }

    for (const acc of activeImapAccounts) {
      if (!this.entries.has(acc.id)) {
        const entry: IdleEntry = {
          client: null,
          stopped: false,
          backoffMs: 5_000,
          credHash: hashCredentials(acc.credentials),
          reconnectTimer: null,
        };
        this.entries.set(acc.id, entry);
        void this.startIdleLoop(acc.id, acc.credentials, entry);
      }
    }
  }

  private async startIdleLoop(
    accountId: string,
    creds: ImapCredentials,
    entry: IdleEntry,
  ): Promise<void> {
    if (entry.stopped) return;
    let currentCreds = creds;
    try {
      const { auth, updatedCreds } = await resolveImapAuth(currentCreds);
      if (entry.stopped) return;
      if (updatedCreds && updatedCreds.refreshToken !== currentCreds.refreshToken) {
        currentCreds = updatedCreds;
        entry.credHash = hashCredentials(updatedCreds);
        if (this.onCredentialsUpdated) {
          await Promise.resolve(this.onCredentialsUpdated(accountId, updatedCreds, creds)).catch(
            (err) => {
              console.error(
                `[imap-idle] failed persisting updated credentials for ${accountId}:`,
                err instanceof Error ? err.message : err,
              );
            },
          );
        }
      }
      if (entry.stopped) return;
      const client = createImapClient(currentCreds, auth);
      entry.client = client;

      client.on("exists", () => {
        this.onNewMessage(accountId);
      });
      client.on("error", (err) => {
        console.error(`[imap-idle] error on ${accountId}:`, err.message);
      });
      client.on("close", () => {
        if (!entry.stopped) {
          this.scheduleReconnect(accountId, currentCreds, entry);
        }
      });

      await client.connect();
      entry.backoffMs = 5_000;
      const lock = await client.getMailboxLock("INBOX");
      try {
        while (!entry.stopped && client.usable) {
          if (!(await client.idle())) break;
        }
      } finally {
        lock.release();
        if (!entry.stopped) client.close();
      }
    } catch (err) {
      entry.client?.close();
      console.error(
        `[imap-idle] connection failed for ${accountId}:`,
        err instanceof Error ? err.message : err,
      );
      if (!entry.stopped) {
        this.scheduleReconnect(accountId, currentCreds, entry);
      }
    }
  }

  private scheduleReconnect(accountId: string, creds: ImapCredentials, entry: IdleEntry): void {
    if (entry.stopped || entry.reconnectTimer) return;
    const delay = entry.backoffMs;
    entry.backoffMs = Math.min(entry.backoffMs * 2, 5 * 60_000);
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = null;
      void this.startIdleLoop(accountId, creds, entry);
    }, delay);
    entry.reconnectTimer.unref?.();
  }

  private stopEntry(_id: string, entry: IdleEntry): void {
    entry.stopped = true;
    if (entry.reconnectTimer) {
      clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = null;
    }
    if (entry.client) {
      const client = entry.client;
      entry.client = null;
      let closed = false;
      const fallbackClose = setTimeout(() => {
        if (!closed) {
          try {
            client.close();
          } catch {
            // ignore
          }
        }
      }, 3_000);
      fallbackClose.unref?.();
      void client
        .logout()
        .catch(() => {
          try {
            client.close();
          } catch {
            // ignore
          }
        })
        .finally(() => {
          closed = true;
          clearTimeout(fallbackClose);
        });
    }
  }

  stopAll(): void {
    for (const [id, entry] of this.entries.entries()) {
      this.stopEntry(id, entry);
    }
    this.entries.clear();
  }
}
