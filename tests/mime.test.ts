import { describe, expect, it } from "vitest";
import { matchVirtualAccountByCandidates, parseRawMime } from "@/lib/mail/mime";

describe("MIME parser & catch-all attribution", () => {
  it("parses raw MIME with HTML, inline CID image, attachment, and forwarding headers", async () => {
    const raw = [
      "From: Apple <no_reply@email.apple.com>",
      "To: catchall@gmail.com",
      "X-Original-To: apple-us@example.com",
      "Subject: Your Apple Receipt",
      "Date: Sun, 27 Dec 2026 08:00:00 +0000",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="MIXED"',
      "",
      "--MIXED",
      'Content-Type: multipart/related; boundary="REL"',
      "",
      "--REL",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<html><body><img src="cid:logo1"><p>Total: $9.99</p></body></html>',
      "",
      "--REL",
      "Content-Type: image/png; name=logo.png",
      "Content-Transfer-Encoding: base64",
      "Content-ID: <logo1>",
      "Content-Disposition: inline; filename=logo.png",
      "",
      "iVBORw0KGgo=",
      "--REL--",
      "--MIXED",
      "Content-Type: application/pdf; name=receipt.pdf",
      "Content-Transfer-Encoding: base64",
      "Content-Disposition: attachment; filename=receipt.pdf",
      "",
      "JVBERi0xLjQK",
      "--MIXED--",
    ].join("\r\n");

    const parsed = await parseRawMime(Buffer.from(raw, "utf8"));
    expect(parsed.fromAddress).toBe("no_reply@email.apple.com");
    expect(parsed.subject).toBe("Your Apple Receipt");
    expect(parsed.attachments).toHaveLength(2);
    expect(parsed.attachments.some((a) => a.cid === "logo1" && a.isInline)).toBe(true);
    expect(parsed.attachments.some((a) => a.filename === "receipt.pdf" && !a.isInline)).toBe(true);
    expect(parsed.forwardingCandidates).toContain("apple-us@example.com");

    const matched = matchVirtualAccountByCandidates(
      parsed.forwardingCandidates,
      [
        { id: "catch", email: "catchall@gmail.com", provider: "gmail_oauth" },
        { id: "virt1", email: "apple-us@example.com", provider: "forward_virtual" },
      ],
      "catch",
    );
    expect(matched).toBe("virt1");
  });

  it("uses fallbackDate when Date header is missing", async () => {
    const raw = [
      "From: System <noreply@example.invalid>",
      "To: user@example.invalid",
      "Subject: No Date Header",
      "",
      "Hello",
    ].join("\r\n");
    const fallback = new Date("2020-07-08T03:30:37.000Z");
    const parsed = await parseRawMime(Buffer.from(raw, "utf8"), undefined, fallback);
    expect(parsed.date.toISOString()).toBe(fallback.toISOString());
  });

  it("parses X-QQ-mid unix timestamp when Date and fallbackDate are missing", async () => {
    const raw = [
      "X-QQ-mid: mb4t1594179037t6127668",
      "From: Team <team@example.invalid>",
      "To: user@example.invalid",
      "Subject: Legacy QQ notice",
      "",
      "Body",
    ].join("\r\n");
    const parsed = await parseRawMime(Buffer.from(raw, "utf8"));
    expect(parsed.date.getTime()).toBe(1594179037 * 1000);
  });
});
