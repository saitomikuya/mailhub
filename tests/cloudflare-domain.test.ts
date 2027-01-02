import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  cloudflareDomainEmail,
  extractDomainFromWildcard,
  isCloudflareDomainProvider,
  isPassiveProvider,
  isSyncableProvider,
  isValidDomainName,
  normalizeCloudflareDomain,
  resolveRecipientAddress,
} from "@/lib/mail/providers";
import { emailWhere } from "@/lib/email-filters";

const mock = vi.hoisted(() => ({
  selectRowsQueue: [] as Array<Array<Record<string, unknown>>>,
  insertMailbox: vi.fn(),
  ingestRawEmail: vi.fn(),
  updateCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/settings", () => ({
  getRuntimeSettings: async () => ({
    inboundWebhookSecret: "test-webhook-secret-12345",
  }),
}));

vi.mock("@/lib/mail/accounts", () => ({
  insertMailbox: mock.insertMailbox,
}));

vi.mock("@/lib/mail/ingest", () => ({
  ingestRawEmail: mock.ingestRawEmail,
}));

vi.mock("@/db", () => ({
  getDb: () => ({
    select: () => {
      const rows = mock.selectRowsQueue.shift() ?? [];
      const chain = {
        from: () => chain,
        where: () => chain,
        orderBy: () => chain,
        limit: async () => rows,
      };
      return chain;
    },
    update: () => ({
      set: (values: Record<string, unknown>) => {
        mock.updateCalls.push(values);
        return {
          where: async () => undefined,
        };
      },
    }),
  }),
}));

import { POST } from "@/app/api/inbound/cloudflare/route";

function makeWebhookRequest(
  envelopeTo: string,
  body = "From: a@b.com\r\nSubject: Hi\r\n\r\nHello",
) {
  return new Request("https://mail.example.com/api/inbound/cloudflare", {
    method: "POST",
    headers: {
      "Content-Type": "message/rfc822",
      "X-Webhook-Secret": "test-webhook-secret-12345",
      "X-Envelope-To": envelopeTo,
    },
    body,
  });
}

describe("Cloudflare domain provider helpers", () => {
  it("normalizes and validates domains cleanly", () => {
    expect(normalizeCloudflareDomain("  https://*.Moestar.ORG/path ")).toBe("moestar.org");
    expect(normalizeCloudflareDomain("*@Example.COM.")).toBe("example.com");
    expect(normalizeCloudflareDomain("@sub.example.com")).toBe("sub.example.com");
    expect(isValidDomainName("moestar.org")).toBe(true);
    expect(isValidDomainName("mail-in.example.co.uk")).toBe(true);
    expect(isValidDomainName("localhost")).toBe(false);
    expect(isValidDomainName("-bad.com")).toBe(false);
    expect(isValidDomainName("a.b")).toBe(false);
    expect(cloudflareDomainEmail("*@Moestar.org")).toBe("*@moestar.org");
    expect(extractDomainFromWildcard("*@moestar.org")).toBe("moestar.org");
  });

  it("classifies passive vs syncable providers and resolves recipient fallback", () => {
    expect(isPassiveProvider("forward_virtual")).toBe(true);
    expect(isPassiveProvider("cloudflare_domain")).toBe(true);
    expect(isPassiveProvider("imap")).toBe(false);
    expect(isSyncableProvider("gmail_oauth")).toBe(true);
    expect(isSyncableProvider("outlook_oauth")).toBe(true);
    expect(isSyncableProvider("cloudflare_domain")).toBe(false);
    expect(isCloudflareDomainProvider("cloudflare_domain")).toBe(true);
    expect(isCloudflareDomainProvider("forward_virtual")).toBe(false);
    expect(resolveRecipientAddress("bcc@moestar.org", ["list@example.com"])).toBe(
      "bcc@moestar.org",
    );
    expect(resolveRecipientAddress(null, ["fallback@moestar.org"])).toBe("fallback@moestar.org");
    expect(resolveRecipientAddress("", [])).toBe("");
  });
});

describe("Cloudflare inbound webhook routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.selectRowsQueue.length = 0;
    mock.updateCalls.length = 0;
    mock.ingestRawEmail.mockResolvedValue({
      inserted: true,
      emailId: "email-1",
      assignedAccountId: "acc-1",
    });
  });

  it("routes exact forward_virtual match before domain wildcard", async () => {
    mock.selectRowsQueue.push([
      { id: "fv-1", provider: "forward_virtual", isCatchAll: false, status: "active" },
    ]);
    mock.ingestRawEmail.mockResolvedValueOnce({
      inserted: true,
      emailId: "e-fv",
      assignedAccountId: "fv-1",
    });

    const res = await POST(makeWebhookRequest("legacy@moestar.org"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, accountId: "fv-1" });
    expect(mock.insertMailbox).not.toHaveBeenCalled();
    expect(mock.ingestRawEmail).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "fv-1", envelopeTo: "legacy@moestar.org" }),
    );
  });

  it("routes to active cloudflare_domain mailbox", async () => {
    mock.selectRowsQueue.push([]); // no exact account
    mock.selectRowsQueue.push([
      { id: "cf-1", provider: "cloudflare_domain", isCatchAll: false, status: "active" },
    ]);
    mock.ingestRawEmail.mockResolvedValueOnce({
      inserted: true,
      emailId: "e-cf",
      assignedAccountId: "cf-1",
    });

    const res = await POST(makeWebhookRequest("netflix@moestar.org"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, accountId: "cf-1" });
    expect(mock.insertMailbox).not.toHaveBeenCalled();
    expect(mock.updateCalls.length).toBe(1);
  });

  it("ignores mail with 200 when cloudflare_domain is paused", async () => {
    mock.selectRowsQueue.push([]); // no exact account
    mock.selectRowsQueue.push([
      { id: "cf-paused", provider: "cloudflare_domain", isCatchAll: false, status: "paused" },
    ]);

    const res = await POST(makeWebhookRequest("paused@moestar.org"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: true, reason: "domain_paused" });
    expect(mock.ingestRawEmail).not.toHaveBeenCalled();
  });

  it("auto-registers unregistered domain as cloudflare_domain", async () => {
    mock.selectRowsQueue.push([]); // no exact account
    mock.selectRowsQueue.push([]); // no domain account
    mock.insertMailbox.mockResolvedValueOnce({ id: "cf-new", created: true });
    mock.ingestRawEmail.mockResolvedValueOnce({
      inserted: true,
      emailId: "e-new",
      assignedAccountId: "cf-new",
    });

    const res = await POST(makeWebhookRequest("hello@newdomain.org"));
    expect(res.status).toBe(200);
    expect(mock.insertMailbox).toHaveBeenCalledWith({
      email: "*@newdomain.org",
      displayName: "newdomain.org",
      groupName: "Cloudflare 域名",
      provider: "cloudflare_domain",
      isCatchAll: false,
      status: "active",
    });
    expect(mock.ingestRawEmail).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "cf-new", envelopeTo: "hello@newdomain.org" }),
    );
  });

  it("uses distinct remoteId hashes for identical raw email delivered to two recipients in same domain", async () => {
    const raw = "From: svc@example.com\r\nSubject: Multi\r\n\r\nBody";
    mock.selectRowsQueue.push(
      [],
      [{ id: "cf-1", provider: "cloudflare_domain", isCatchAll: false, status: "active" }],
    );
    await POST(makeWebhookRequest("a@moestar.org", raw));
    mock.selectRowsQueue.push(
      [],
      [{ id: "cf-1", provider: "cloudflare_domain", isCatchAll: false, status: "active" }],
    );
    await POST(makeWebhookRequest("b@moestar.org", raw));

    const r1 = mock.ingestRawEmail.mock.calls[0][0].remoteId;
    const r2 = mock.ingestRawEmail.mock.calls[1][0].remoteId;
    expect(r1).toMatch(/^cf:[0-9a-f]{32}$/);
    expect(r2).toMatch(/^cf:[0-9a-f]{32}$/);
    expect(r1).not.toBe(r2);
  });
});

describe("emailWhere recipient and keyword filters", () => {
  const dialect = new PgDialect();

  it("selects exact envelope recipient with only the first address as fallback", () => {
    const q = dialect.sqlToQuery(emailWhere({ recipient: "netflix@moestar.org" }));
    expect(q.sql).toContain("envelope_to");
    expect(q.sql).toContain("to_addresses");
    expect(q.params).toContain("netflix@moestar.org");
    expect(q.sql.toLowerCase()).not.toContain("ilike");
  });

  it("includes envelope_to and to_addresses in keyword search q", () => {
    const q = dialect.sqlToQuery(emailWhere({ q: "netflix_vip" }));
    expect(q.sql).toContain("envelope_to");
    expect(q.sql).toContain("to_addresses");
    expect(q.params).toContain("%netflix\\_vip%");
  });
});
