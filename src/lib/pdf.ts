import type { Browser } from "playwright-core";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { attachments, emails } from "@/db/schema";
import { readAttachment, readCachedPdf, saveCachedPdf } from "./storage";
import { escapeHtml, sanitizeEmailHtml } from "./sanitizer";

const IDLE_CLOSE_MS = 90 * 1000;

function isPrivateIpv4(hostname: string): boolean {
  const m = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (a > 255 || b > 255 || c > 255 || d > 255) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function isSafeExternalPdfUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return false;
  if (/^(data|about|blob):/i.test(trimmed)) return true;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;

  // Reject loopback, unspecified, and IPv6 private/link-local addresses
  if (
    host === "localhost" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }

  if (host.includes(":")) {
    // Reject IPv6 loopback, link-local (fe80::), ULA (fc00::/7), or mapped IPv4 loopback/private
    if (/^(::1|::|fe[89ab]|fc|fd)/i.test(host)) return false;
    const mapped = host.match(/^::ffff:(.+)$/i);
    if (mapped) {
      if (isPrivateIpv4(mapped[1])) return false;
    }
    return true;
  }

  // Reject single-label internal hostnames (e.g. postgres, web, worker, caddy)
  if (!host.includes(".")) return false;

  if (isPrivateIpv4(host)) return false;
  return true;
}

class PdfExporter {
  private browser: Browser | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  private async getBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      this.resetIdleTimer();
      return this.browser;
    }
    const { chromium } = await import("playwright-core");
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined;
    this.browser = await chromium.launch({
      headless: true,
      executablePath,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-extensions",
        "--disable-background-networking",
      ],
    });
    this.browser.on("disconnected", () => {
      this.browser = null;
    });
    this.resetIdleTimer();
    return this.browser;
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      void this.closeBrowser();
    }, IDLE_CLOSE_MS);
    this.idleTimer.unref?.();
  }

  private async closeBrowser(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.browser) {
      const b = this.browser;
      this.browser = null;
      await b.close().catch(() => undefined);
    }
  }

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async renderHtmlToPdf(html: string): Promise<Buffer> {
    const browser = await this.getBrowser();
    const context = await browser.newContext({
      javaScriptEnabled: false,
      offline: true,
      serviceWorkers: "block",
      viewport: { width: 900, height: 1200 },
    });
    try {
      await context.route("**/*", (route) => {
        const u = route.request().url();
        if (!/^(data|about|blob):/i.test(u) || !isSafeExternalPdfUrl(u)) {
          return route.abort("blockedbyclient");
        }
        return route.continue();
      });
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: "load", timeout: 10_000 });
      const pdf = await page.pdf({
        format: "A4",
        printBackground: true,
        margin: { top: "14mm", right: "12mm", bottom: "14mm", left: "12mm" },
      });
      this.resetIdleTimer();
      return Buffer.from(pdf);
    } finally {
      await context.close().catch(() => undefined);
    }
  }
}

const globalPdf = globalThis as unknown as { __mailhubPdfExporter?: PdfExporter };

function getExporter(): PdfExporter {
  if (!globalPdf.__mailhubPdfExporter) {
    globalPdf.__mailhubPdfExporter = new PdfExporter();
  }
  return globalPdf.__mailhubPdfExporter;
}

export async function generateEmailPdf(emailId: string): Promise<Buffer> {
  const cached = await readCachedPdf(emailId);
  if (cached) return cached;

  return getExporter().enqueue(async () => {
    const cachedAgain = await readCachedPdf(emailId);
    if (cachedAgain) return cachedAgain;

    const db = getDb();
    const [email] = await db.select().from(emails).where(eq(emails.id, emailId)).limit(1);
    if (!email) {
      throw new Error("Email not found");
    }

    const emailAtts = await db.select().from(attachments).where(eq(attachments.emailId, emailId));

    const cidMap: Record<string, string> = {};
    for (const att of emailAtts) {
      if (att.cid && att.contentType.startsWith("image/")) {
        try {
          const buf = await readAttachment(att.storagePath);
          cidMap[att.cid] = `data:${att.contentType};base64,${buf.toString("base64")}`;
        } catch {
          // skip unreadable inline asset
        }
      }
    }

    const bodyHtml = email.htmlBodySanitized
      ? sanitizeEmailHtml(email.htmlBodySanitized, { cidMap, blockRemoteImages: true })
      : `<pre style="white-space:pre-wrap;font-family:inherit;">${escapeHtml(
          email.textBody || "(无正文内容)",
        )}</pre>`;

    const formattedDate = new Date(email.receivedAt).toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour12: false,
    });
    const fromDisplay = email.fromName ? `${email.fromName} <${email.fromAddress}>` : email.fromAddress;
    const toDisplay = (email.toAddresses ?? []).join(", ");

    const doc = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>
    body {
      margin: 0;
      padding: 0;
      font-family: "Noto Sans CJK SC", "PingFang SC", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      font-size: 13px;
      line-height: 1.55;
      background: #fff;
    }
    .mail-header {
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 12px;
      margin-bottom: 18px;
    }
    .mail-subject {
      font-size: 18px;
      font-weight: 700;
      margin: 0 0 10px 0;
      color: #0f172a;
    }
    .mail-meta {
      font-size: 12px;
      color: #475569;
      line-height: 1.6;
    }
    .mail-meta strong {
      color: #1e293b;
      display: inline-block;
      min-width: 56px;
    }
    .mail-body, .mail-meta, .mail-subject { overflow-wrap: anywhere; }
    .mail-body img[data-blocked-src] { display: none; }
    .mail-body img { max-width: 100%; height: auto; }
    .mail-body table { max-width: 100%; }
  </style>
</head>
<body>
  <div class="mail-header">
    <h1 class="mail-subject">${escapeHtml(email.subject || "(无主题)")}</h1>
    <div class="mail-meta">
      <div><strong>发件人：</strong>${escapeHtml(fromDisplay)}</div>
      <div><strong>收件人：</strong>${escapeHtml(toDisplay)}</div>
      <div><strong>时间：</strong>${escapeHtml(formattedDate)}</div>
    </div>
  </div>
  <div class="mail-body">${bodyHtml}</div>
</body>
</html>`;

    const pdfBuffer = await getExporter().renderHtmlToPdf(doc);
    await saveCachedPdf(emailId, pdfBuffer);
    return pdfBuffer;
  });
}
