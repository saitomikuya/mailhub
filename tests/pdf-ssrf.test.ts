import { describe, expect, it } from "vitest";
import { buildEmailPdfHtml, isSafeExternalPdfUrl } from "@/lib/pdf";

describe("isSafeExternalPdfUrl (PDF SSRF guard)", () => {
  it("allows safe external HTTPS/HTTP URLs and inline data/about/blob URLs", () => {
    expect(isSafeExternalPdfUrl("https://cdn.example.com/logo.png")).toBe(true);
    expect(isSafeExternalPdfUrl("http://images.netflix.com/banner.jpg")).toBe(true);
    expect(isSafeExternalPdfUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isSafeExternalPdfUrl("about:blank")).toBe(true);
    expect(isSafeExternalPdfUrl("blob:https://example.com/abc")).toBe(true);
  });

  it("blocks loopback, link-local, metadata, and private IPv4 ranges", () => {
    expect(isSafeExternalPdfUrl("http://127.0.0.1:3000/api/health")).toBe(false);
    expect(isSafeExternalPdfUrl("http://localhost/secret")).toBe(false);
    expect(isSafeExternalPdfUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isSafeExternalPdfUrl("http://10.0.0.1/admin")).toBe(false);
    expect(isSafeExternalPdfUrl("http://192.168.1.1/router")).toBe(false);
    expect(isSafeExternalPdfUrl("http://172.16.0.1/internal")).toBe(false);
    expect(isSafeExternalPdfUrl("http://0.0.0.0:8080/")).toBe(false);
  });

  it("blocks single-label internal docker hostnames and non-http protocols", () => {
    expect(isSafeExternalPdfUrl("http://postgres:5432/")).toBe(false);
    expect(isSafeExternalPdfUrl("http://web:3000/api/settings")).toBe(false);
    expect(isSafeExternalPdfUrl("http://caddy/metrics")).toBe(false);
    expect(isSafeExternalPdfUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalPdfUrl("http://[::1]:3000/")).toBe(false);
    expect(isSafeExternalPdfUrl("http://[fe80::1]/")).toBe(false);
    expect(isSafeExternalPdfUrl("http://[fd00::1]/")).toBe(false);
    expect(isSafeExternalPdfUrl("http://[::ffff:127.0.0.1]/")).toBe(false);
  });
});

describe("buildEmailPdfHtml", () => {
  it("omits remote tracking images, avoids overflow-wrap anywhere on body, and prefers envelopeTo", () => {
    const html = buildEmailPdfHtml({
      subject: "Votre reçu Apple",
      fromName: "Apple",
      fromAddress: "no_reply@email.apple.com",
      envelopeTo: "receipts@moestar.org",
      toAddresses: ["list@example.invalid"],
      receivedAt: "2026-10-08T21:46:22Z",
      htmlBodySanitized:
        '<table><tr><td><img src="https://cdn.apple.com/logo.png" alt="Apple"></td></tr></table>',
    });
    expect(html).not.toContain("https://cdn.apple.com/logo.png");
    expect(html).not.toContain("data-blocked-src");
    expect(html).not.toContain("overflow-wrap: anywhere");
    expect(html).toContain("receipts@moestar.org");
  });
});
