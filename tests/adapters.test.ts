import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failurePolicy, retryAfter, withProvider } from "@/lib/mail/provider-policy";
import { formatGmailError, syncGmailAccount, updateGmailFlags } from "@/lib/mail/gmail";
import { syncOutlookAccount, updateOutlookFlags } from "@/lib/mail/outlook";
import { syncImapAccount, updateImapFlags, testImapConnection } from "@/lib/mail/imap";
import type {
  GmailOAuthCredentials,
  ImapCredentials,
  OutlookOAuthCredentials,
} from "@/lib/mail/types";

const mock = vi.hoisted(() => ({
  ingest: vi.fn(),
  stored: vi.fn(),
  http: vi.fn(),
  gmail: {
    history: { list: vi.fn() },
    messages: {
      batchModify: vi.fn(),
      list: vi.fn(),
      get: vi.fn(),
      modify: vi.fn(),
      trash: vi.fn(),
    },
    getProfile: vi.fn(),
  },
  imap: {
    mailbox: { uidValidity: 41n, uidNext: 51, exists: 50 },
    usable: true,
    connect: vi.fn(),
    close: vi.fn(),
    getMailboxLock: vi.fn(),
    fetch: vi.fn(),
    logout: vi.fn(),
    messageMove: vi.fn(),
    messageFlagsAdd: vi.fn(),
    messageFlagsRemove: vi.fn(),
    on: vi.fn(),
    list: vi.fn(),
  },
  release: vi.fn(),
}));
vi.mock("@/db", () => ({ getPool: () => ({ query: async () => ({ rows: [{ ms: 0 }] }) }) }));
vi.mock("@/lib/mail/ingest", () => ({ ingestRawEmail: mock.ingest, storedRemoteIds: mock.stored }));
vi.mock("@/lib/settings", () => ({
  getRuntimeSettings: async () => ({
    googleClientId: "app",
    googleClientSecret: "example",
    microsoftClientId: "app",
    microsoftClientSecret: "example",
  }),
}));
vi.mock("googleapis/build/src/apis/gmail", () => ({
  gmail: () => ({ users: mock.gmail }),
  auth: {
    OAuth2: class {
      credentials = { access_token: "next" };
      setCredentials() {}
      async getAccessToken() {
        return { token: "next" };
      }
    },
  },
}));
vi.mock("googleapis/build/src/apis/oauth2", () => ({ oauth2: vi.fn() }));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    constructor() {
      return mock.imap;
    }
  },
}));
const address = "fixture@example.invalid";
const gmail: GmailOAuthCredentials = {
  type: "gmail_oauth",
  email: address,
  refreshToken: "refresh",
};
const outlook: OutlookOAuthCredentials = {
  type: "outlook_oauth",
  email: address,
  refreshToken: "refresh",
  accessToken: "token",
  expiresAt: Date.now() + 3_600_000,
};
const imap: ImapCredentials = {
  type: "imap",
  host: "imap.example.invalid",
  port: 993,
  secure: true,
  username: address,
  password: "fixture",
  authMode: "password",
};
const graph = "https://graph.microsoft.com/v1.0/";
const raw = Buffer.from("From: nobody@example.invalid\r\n\r\ntest");
const message = { data: { raw: raw.toString("base64url"), labelIds: ["UNREAD", "STARRED"] } };
function history(ids: string[], id = "52", next?: string) {
  return {
    data: {
      historyId: id,
      nextPageToken: next,
      history: [{ messagesAdded: ids.map((id) => ({ message: { id } })) }],
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mock.http);
  mock.ingest.mockResolvedValue({ inserted: true });
  mock.stored.mockResolvedValue(new Set());
  mock.imap.getMailboxLock.mockResolvedValue({ release: mock.release });
  mock.imap.logout.mockResolvedValue(undefined);
  mock.imap.connect.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllGlobals());

describe("Gmail history and labels", () => {
  it("pages through history and deduplicates existing and repeated IDs before MIME fetch", async () => {
    mock.gmail.history.list
      .mockResolvedValueOnce(history(["one", "stored"], "51", "next"))
      .mockResolvedValueOnce(history(["one", "two"]));
    mock.stored.mockResolvedValue(new Set(["stored"]));
    mock.gmail.messages.get.mockResolvedValue(message);
    const result = await syncGmailAccount("box", gmail, "50", false);
    expect(result).toMatchObject({ inserted: 2, fetched: 2, nextCursor: "52" });
    expect(mock.gmail.history.list.mock.calls[1][0]).toMatchObject({
      startHistoryId: "50",
      pageToken: "next",
    });
    expect(mock.gmail.messages.get).toHaveBeenCalledTimes(2);
    expect(mock.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "box", rawBuffer: raw, isRead: false, isStarred: true }),
    );
  });
  it("recovers expired history using a checkpoint taken before listing messages", async () => {
    mock.gmail.history.list.mockRejectedValueOnce({ code: 404 });
    mock.gmail.getProfile.mockResolvedValue({ data: { historyId: "100" } });
    mock.gmail.messages.list.mockResolvedValue({
      data: { messages: [{ id: "gone" }, { id: "new" }] },
    });
    mock.gmail.messages.get.mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce(message);
    expect(await syncGmailAccount("box", gmail, "7", false)).toMatchObject({
      nextCursor: "100",
      inserted: 1,
    });
    expect(mock.gmail.getProfile.mock.invocationCallOrder[0]).toBeLessThan(
      mock.gmail.messages.list.mock.invocationCallOrder[0],
    );
  });
  it("retries storage failures instead of committing a cursor past missing mail", async () => {
    mock.gmail.history.list.mockResolvedValue(history(["x"]));
    mock.gmail.messages.get.mockResolvedValue(message);
    mock.ingest.mockRejectedValue(new Error("disk unavailable"));
    await expect(syncGmailAccount("box", gmail, "7", false)).rejects.toThrow("disk unavailable");
  });
  it("translates flags, prefers trash, and returns rotated access credentials", async () => {
    const changed = await updateGmailFlags(gmail, "x", { isRead: true, isStarred: true });
    expect(changed.accessToken).toBe("next");
    expect(mock.gmail.messages.modify).toHaveBeenCalledWith({
      userId: "me",
      id: "x",
      requestBody: { addLabelIds: ["STARRED"], removeLabelIds: ["UNREAD"] },
    });
    await updateGmailFlags(gmail, "x", { isDeleted: true, isStarred: false });
    expect(mock.gmail.messages.trash).toHaveBeenCalledTimes(1);
    expect(mock.gmail.messages.modify).toHaveBeenCalledTimes(1);
  });
  it("saves a refresh before a later Gmail API failure", async () => {
    const saved = vi.fn().mockResolvedValue(undefined);
    mock.gmail.history.list.mockRejectedValueOnce({
      response: { status: 403, data: { error: { errors: [{ reason: "userRateLimitExceeded" }] } } },
    });
    const error = await withProvider({ account: "box", onRefresh: saved }, () =>
      syncGmailAccount("box", gmail, "52", false),
    ).catch((e) => e);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "next" }));
    expect(failurePolicy(error, 0)).toMatchObject({ blocked: false, throttled: true });
  });
  it("does not treat quota exhaustion as a revoked grant", () => {
    expect(formatGmailError({ code: 403, errors: [{ reason: "rateLimitExceeded" }] })).toContain(
      "频繁",
    );
    expect(formatGmailError({ code: 403, message: "forbidden" })).toContain("权限不足");
  });
});

describe("Outlook deltas", () => {
  it("takes the initial checkpoint first, ignoring removed, stored and duplicate IDs", async () => {
    mock.http
      .mockResolvedValueOnce(Response.json({ "@odata.deltaLink": graph + "checkpoint" }))
      .mockResolvedValueOnce(
        Response.json({
          value: [
            { id: "gone", "@removed": {} },
            { id: "skip" },
            { id: "a/b", flag: { flagStatus: "flagged" } },
            { id: "a/b" },
          ],
        }),
      )
      .mockResolvedValueOnce(new Response(raw));
    mock.stored.mockResolvedValue(new Set(["skip"]));
    expect(await syncOutlookAccount("box", outlook, null, false)).toMatchObject({
      fetched: 1,
      inserted: 1,
      nextCursor: graph + "checkpoint",
    });
    expect(mock.http.mock.calls[0][0]).toContain("/delta?");
    expect(mock.http.mock.calls[2][0]).toContain("/a%2Fb/$value");
    expect(mock.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ rawBuffer: raw, isStarred: true }),
    );
  });
  it("persists the next page on a bounded sync", async () => {
    for (let i = 1; i <= 10; i++)
      mock.http.mockResolvedValueOnce(
        Response.json({ value: [], "@odata.nextLink": graph + "page" + i }),
      );
    const result = await syncOutlookAccount("box", outlook, graph + "0", false);
    expect(result.nextCursor).toBe(graph + "page10");
    expect(mock.http).toHaveBeenCalledTimes(10);
  });
  it("stops if a provider yields a link outside the Graph origin", async () => {
    mock.http.mockResolvedValueOnce(
      Response.json({ "@odata.nextLink": "https://example.invalid/next" }),
    );
    await expect(syncOutlookAccount("box", outlook, graph + "0", false)).rejects.toThrow(
      "同步链接",
    );
    expect(mock.http).toHaveBeenCalledTimes(1);
  });
  it("skips a deleted message, but retries a transient MIME failure", async () => {
    mock.http
      .mockResolvedValueOnce(
        Response.json({ value: [{ id: "a" }, { id: "b" }], "@odata.deltaLink": graph + "new" }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(syncOutlookAccount("box", outlook, graph + "0", true)).rejects.toThrow("503");
    expect(mock.ingest).not.toHaveBeenCalled();
  });
  it("recovers an expired delta without reusing the invalid cursor", async () => {
    mock.http
      .mockResolvedValueOnce(new Response(null, { status: 410 }))
      .mockResolvedValueOnce(Response.json({ "@odata.deltaLink": graph + "fresh" }))
      .mockResolvedValueOnce(Response.json({ value: [] }));
    const result = await syncOutlookAccount("box", outlook, graph + "expired", true);
    expect(result.nextCursor).toBe(graph + "fresh");
  });
  it("retains refreshed tokens from a flag update", async () => {
    mock.http
      .mockResolvedValueOnce(
        Response.json({ access_token: "new", refresh_token: "rotated", expires_in: 3600 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await updateOutlookFlags({ ...outlook, expiresAt: 0 }, "x", {
      isRead: false,
      isStarred: true,
    });
    expect(result).toMatchObject({ accessToken: "new", refreshToken: "rotated" });
    expect(JSON.parse(mock.http.mock.calls[1][1].body)).toEqual({
      isRead: false,
      flag: { flagStatus: "flagged" },
    });
  });
});

describe("IMAP UID and cleanup", () => {
  const cursor = JSON.stringify({ uidValidity: "41", lastUid: 50 });
  it("avoids the reverse range trap when there is no new UID", async () => {
    expect(await syncImapAccount("box", imap, cursor, false)).toMatchObject({
      nextCursor: cursor,
      fetched: 0,
    });
    expect(mock.imap.fetch).not.toHaveBeenCalled();
    expect(mock.release).toHaveBeenCalledOnce();
  });
  it("falls back to sequence numbers after UIDVALIDITY changes", async () => {
    mock.imap.fetch.mockReturnValue([{ uid: 50, source: raw, flags: new Set(["\\Seen"]) }]);
    expect(
      await syncImapAccount(
        "box",
        imap,
        JSON.stringify({ uidValidity: "40", lastUid: 100 }),
        false,
      ),
    ).toMatchObject({ inserted: 1, nextCursor: cursor });
    expect(mock.imap.fetch.mock.calls[0][2]).toEqual({ uid: false });
    expect(mock.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ remoteId: "41:50", isRead: true }),
    );
  });
  it("never modifies a UID in a different mailbox generation", async () => {
    await expect(updateImapFlags(imap, "40:50", { isDeleted: true })).rejects.toThrow("标识已变化");
    expect(mock.imap.messageMove).not.toHaveBeenCalled();
    expect(mock.release).toHaveBeenCalledOnce();
  });
  it("moves mail to the provider trash or fails without permanent deletion", async () => {
    mock.imap.list
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ specialUse: "\\Trash", path: "Deleted Items" }]);
    await expect(updateImapFlags(imap, "41:42", { isDeleted: true })).rejects.toThrow("回收站");
    mock.imap.messageMove.mockResolvedValue(true);
    await updateImapFlags(imap, "41:42", { isDeleted: true });
    expect(mock.imap.messageMove).toHaveBeenCalledWith("42", "Deleted Items", { uid: true });
  });
  it("uses UID commands for seen and flagged states", async () => {
    await updateImapFlags(imap, "41:50", { isRead: false, isStarred: true });
    expect(mock.imap.messageFlagsAdd).toHaveBeenCalledWith("50", ["\\Flagged"], { uid: true });
    expect(mock.imap.messageFlagsRemove).toHaveBeenCalledWith("50", ["\\Seen"], { uid: true });
  });
  it("returns a usable connection result and always logs out", async () => {
    expect(await testImapConnection(imap)).toMatchObject({ ok: true, messageCount: 50 });
    expect(mock.imap.logout).toHaveBeenCalledOnce();
  });
  it("ranks large initial IMAP sync by INTERNALDATE instead of UID", async () => {
    const prevMailbox = mock.imap.mailbox;
    mock.imap.mailbox = { uidValidity: 41n, uidNext: 200, exists: 60 };
    try {
      const metadata: Array<{ uid: number; internalDate: Date }> = [];
      for (let i = 1; i <= 55; i++) {
        // Newer 2026 emails have lower UIDs (1..55)
        metadata.push({ uid: i, internalDate: new Date(Date.UTC(2026, 11, 1, 0, i)) });
      }
      for (let i = 56; i <= 60; i++) {
        // Backfilled 2020 emails have higher UIDs (56..60)
        metadata.push({ uid: i, internalDate: new Date(Date.UTC(2020, 0, i - 55)) });
      }
      mock.imap.fetch.mockReturnValueOnce(metadata).mockImplementationOnce((range: string) => {
        const ids = range.split(",").map(Number);
        return ids.map((uid) => ({
          uid,
          internalDate: metadata.find((m) => m.uid === uid)?.internalDate,
          source: raw,
          flags: new Set<string>(),
        }));
      });
      const result = await syncImapAccount("box", imap, null, false);
      expect(result.fetched).toBe(50);
      expect(result.inserted).toBe(50);
      expect(result.nextCursor).toBe(JSON.stringify({ uidValidity: "41", lastUid: 60 }));
      const selected = String(mock.imap.fetch.mock.calls[1][0]).split(",").map(Number);
      expect(selected).not.toContain(60);
      expect(selected).not.toContain(56);
      expect(selected).toContain(55);
      expect(selected).toContain(6);
      expect(mock.ingest).toHaveBeenCalledWith(
        expect.objectContaining({ fallbackDate: new Date(Date.UTC(2026, 11, 1, 0, 55)) }),
      );
    } finally {
      mock.imap.mailbox = prevMailbox;
    }
  });
  it("skips ancient historical backfill bursts during incremental IMAP sync", async () => {
    const prevMailbox = mock.imap.mailbox;
    mock.imap.mailbox = { uidValidity: 41n, uidNext: 120, exists: 111 };
    try {
      const freshDate = new Date();
      const metadata: Array<{ uid: number; internalDate: Date }> = [];
      for (let uid = 51; uid <= 110; uid++) {
        metadata.push({ uid, internalDate: new Date("2020-05-01T00:00:00.000Z") });
      }
      metadata.push({ uid: 111, internalDate: freshDate });
      mock.imap.fetch
        .mockReturnValueOnce(metadata)
        .mockReturnValueOnce([
          { uid: 111, internalDate: freshDate, source: raw, flags: new Set() },
        ]);
      const result = await syncImapAccount("box", imap, cursor, false);
      expect(result.fetched).toBe(1);
      expect(result.inserted).toBe(1);
      expect(result.nextCursor).toBe(JSON.stringify({ uidValidity: "41", lastUid: 111 }));
      expect(mock.imap.fetch.mock.calls[1][0]).toBe("111");
      expect(mock.ingest).toHaveBeenCalledWith(
        expect.objectContaining({ remoteId: "41:111", fallbackDate: freshDate }),
      );
    } finally {
      mock.imap.mailbox = prevMailbox;
    }
  });
});

describe("durable provider progress", () => {
  it.each([51, 75, 120])(
    "resumes a %i message IMAP burst after restarting between pages",
    async (count) => {
      const mailbox = mock.imap.mailbox;
      const rows = Array.from({ length: count }, (_, i) => ({
        uid: i + 51,
        internalDate: i === 17 ? undefined : new Date(),
        source: raw,
      }));
      mock.imap.mailbox = { uidValidity: 41n, uidNext: 51 + count, exists: 50 + count };
      mock.imap.fetch.mockImplementation((range: string, options: { source?: boolean }) =>
        options.source ? rows.filter((r) => range.split(",").map(Number).includes(r.uid)) : rows,
      );
      try {
        let cursor = JSON.stringify({ uidValidity: "41", lastUid: 50 });
        for (let i = 0; i < Math.ceil(count / 50); i++) {
          const result = await syncImapAccount("box", imap, cursor, false);
          cursor = result.nextCursor!;
          expect(result.hasMore).toBe(i < Math.ceil(count / 50) - 1);
          expect(JSON.parse(cursor).lastUid).toBe(result.hasMore ? 50 : 50 + count);
        }
        expect((await syncImapAccount("box", imap, cursor, false)).fetched).toBe(0);
        expect(mock.ingest).toHaveBeenCalledTimes(count);
        expect(new Set(mock.ingest.mock.calls.map(([x]) => x.remoteId)).size).toBe(count);
      } finally {
        mock.imap.mailbox = mailbox;
      }
    },
  );
  it("keeps the original Gmail checkpoint and overlap while resuming a recovery", async () => {
    mock.gmail.history.list.mockRejectedValueOnce({ code: 404 });
    mock.gmail.getProfile.mockResolvedValue({ data: { historyId: "100" } });
    mock.gmail.messages.list
      .mockResolvedValueOnce({
        data: {
          messages: Array.from({ length: 50 }, (_, id) => ({ id: String(id) })),
          nextPageToken: "p2",
        },
      })
      .mockResolvedValueOnce({ data: { messages: [{ id: "last" }] } });
    mock.gmail.messages.get.mockResolvedValue(message);
    const result = await syncGmailAccount("box", gmail, "7", false, new Date(1730000000000));
    expect(result.hasMore).toBe(true);
    expect(result.fetched).toBe(50);
    const resumed = await syncGmailAccount("box", gmail, result.nextCursor!, false);
    expect(resumed.nextCursor).toBe("100");
    expect(resumed.fetched).toBe(1);
    expect(mock.gmail.messages.list.mock.calls[1][0]).toMatchObject({
      pageToken: "p2",
      q: "in:anywhere after:1729996400",
    });
    expect(mock.gmail.getProfile).toHaveBeenCalledTimes(1);
  });
  it("stores oversized history entries without advancing the baseline", async () => {
    mock.gmail.history.list.mockResolvedValue(
      history(Array.from({ length: 120 }, (_, id) => String(id))),
    );
    mock.gmail.messages.get.mockResolvedValue(message);
    let cursor = "50";
    for (const n of [50, 50, 20]) {
      const result = await syncGmailAccount("box", gmail, cursor, false);
      cursor = result.nextCursor!;
      expect(result.fetched).toBe(n);
    }
    expect(cursor).toBe("52");
    expect(mock.gmail.history.list).toHaveBeenCalledOnce();
  });
  it("sends identical Gmail flag changes as one batch", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => String(i));
    await updateGmailFlags(gmail, ids, { isRead: true });
    expect(mock.gmail.messages.batchModify).toHaveBeenCalledWith({
      userId: "me",
      requestBody: { ids, addLabelIds: [], removeLabelIds: ["UNREAD"] },
    });
    expect(mock.gmail.messages.modify).not.toHaveBeenCalled();
  });
  it("does not discard the first pages of an expired Graph delta", async () => {
    mock.http
      .mockResolvedValueOnce(new Response(null, { status: 410 }))
      .mockResolvedValueOnce(
        Response.json({
          value: [
            { id: "new", receivedDateTime: new Date().toISOString() },
            { id: "old", receivedDateTime: "2010-01-01" },
          ],
          "@odata.nextLink": graph + "p2",
        }),
      )
      .mockResolvedValueOnce(new Response(raw))
      .mockResolvedValueOnce(
        Response.json({ value: [{ id: "more" }], "@odata.deltaLink": graph + "next" }),
      )
      .mockResolvedValueOnce(new Response(raw));
    const state = await syncOutlookAccount("box", outlook, graph + "expired", false, new Date());
    expect(state.hasMore).toBe(true);
    const result = await syncOutlookAccount("box", outlook, state.nextCursor!, false);
    expect(result.nextCursor).toBe(graph + "next");
    expect(mock.ingest.mock.calls.map(([x]) => x.remoteId)).toEqual(["new", "more"]);
  });
  it("shares Retry-After seconds and HTTP dates with flag and sync scheduling", async () => {
    const now = Date.now();
    const date = new Date(Math.ceil(now / 1000) * 1000 + 450000);
    expect(retryAfter(date.toUTCString(), now)).toEqual(date);
    mock.http.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "Retry-After": "300" } }),
    );
    const err = await syncOutlookAccount("box", outlook, graph + "page", false).catch((e) => e);
    expect(failurePolicy(err, 0, now).retryAt!.getTime()).toBeGreaterThanOrEqual(now + 300000);
    mock.gmail.messages.modify.mockRejectedValueOnce({
      code: 403,
      errors: [{ reason: "userRateLimitExceeded" }],
      response: { headers: new Headers({ "Retry-After": date.toUTCString() }) },
    });
    const e = await updateGmailFlags(gmail, "x", { isRead: true }).catch((e) => e);
    expect(failurePolicy(e, 0, now, 0)).toMatchObject({
      blocked: false,
      retryAt: date,
      throttled: true,
    });
    expect(
      failurePolicy(Object.assign(new Error("Command failed"), { authenticationFailed: true }), 0),
    ).toMatchObject({ blocked: true, retryAt: null });
    expect(
      failurePolicy(
        Object.assign(new Error("Please try again later"), { authenticationFailed: true }),
        0,
      ).blocked,
    ).toBe(false);
    expect(failurePolicy(new Error("invalid_grant"), 0)).toMatchObject({
      blocked: true,
      retryAt: null,
    });
  });
});
