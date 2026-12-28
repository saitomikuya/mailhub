import dns from "node:dns/promises";
import os from "node:os";
import type { Browser } from "playwright-core";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { attachments, emails } from "@/db/schema";
import { resolveRecipientAddress } from "./mail/providers";
import { readAttachment, readCachedPdf, saveCachedPdf } from "./storage";
import { escapeHtml, sanitizeEmailHtml } from "./sanitizer";

const IDLE_CLOSE_MS = 10 * 60 * 1000;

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

function isPrivateIpAddress(address: string): boolean {
  const host = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host.includes(":")) {
    if (/^(::1|::|fe[89ab]|fc|fd)/i.test(host)) return true;
    const mapped = host.match(/^::ffff:(.+)$/i);
    if (mapped) return isPrivateIpv4(mapped[1]);
    return false;
  }
  return isPrivateIpv4(host);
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
    return !isPrivateIpAddress(host);
  }

  // Reject single-label internal hostnames (e.g. postgres, web, worker, caddy)
  if (!host.includes(".")) return false;

  if (isPrivateIpv4(host)) return false;
  return true;
}

export async function isSafeExternalPdfRequest(rawUrl: string): Promise<boolean> {
  if (!isSafeExternalPdfUrl(rawUrl)) return false;
  if (/^(data|about|blob):/i.test((rawUrl || "").trim())) return true;
  let host: string;
  try {
    host = new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  // Literal IP already validated by isSafeExternalPdfUrl.
  if (host.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length) return false;
    return records.every((rec) => !isPrivateIpAddress(rec.address));
  } catch {
    return false;
  }
}

export function buildEmailPdfHtml(input: {
  subject: string;
  fromName: string;
  fromAddress: string;
  envelopeTo?: string | null;
  toAddresses?: string[] | null;
  receivedAt: Date | string;
  htmlBodySanitized?: string | null;
  textBody?: string | null;
  cidMap?: Record<string, string>;
}): string {
  const cidMap = input.cidMap ?? {};
  const hasCidMap = Object.keys(cidMap).length > 0;
  const rawHtml = (input.htmlBodySanitized ?? "").trim();

  const bodyHtml = rawHtml
    ? hasCidMap
      ? sanitizeEmailHtml(rawHtml, { cidMap, blockRemoteImages: false })
      : rawHtml
    : `<pre style="white-space:pre-wrap;font-family:inherit;margin:0;">${escapeHtml(
        input.textBody || "(无正文内容)",
      )}</pre>`;

  const formattedDate = new Date(input.receivedAt).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
  const fromDisplay = input.fromName
    ? `${input.fromName} <${input.fromAddress}>`
    : input.fromAddress;
  const toDisplay =
    input.envelopeTo?.trim() ||
    (input.toAddresses ?? []).filter(Boolean).join(", ") ||
    resolveRecipientAddress(input.envelopeTo, input.toAddresses);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 14px;
      line-height: 1.65;
    }
    .mail-header {
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 12px;
      margin-bottom: 18px;
      overflow-wrap: break-word;
    }
    .mail-subject {
      font-size: 18px;
      font-weight: 700;
      margin: 0 0 8px 0;
      color: #0f172a;
      line-height: 1.35;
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
    .mail-body {
      overflow-wrap: break-word;
      word-break: break-word;
    }
    .mail-body img { max-width: 100%; border-radius: 4px; }
    .mail-body img:not([height]) { height: auto; }
    .mail-body img[height]:not([width]) { width: auto; }
    .mail-body table { max-width: 100% !important; }
    .mail-body pre { max-width: 100%; white-space: pre-wrap; }
    .mail-body a { color: #2563eb; text-decoration: none; }
    .mail-body blockquote {
      margin: 12px 0;
      padding: 4px 12px;
      border-left: 3px solid #cbd5e1;
      color: #475569;
    }
  </style>
</head>
<body>
  <div class="mail-header">
    <h1 class="mail-subject">${escapeHtml(input.subject || "(无主题)")}</h1>
    <div class="mail-meta">
      <div><strong>发件人：</strong>${escapeHtml(fromDisplay)}</div>
      <div><strong>收件人：</strong>${escapeHtml(toDisplay)}</div>
      <div><strong>时间：</strong>${escapeHtml(formattedDate)}</div>
    </div>
  </div>
  <div class="mail-body">${bodyHtml}</div>
</body>
</html>`;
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
    const isNonRoot = typeof process.getuid === "function" && process.getuid() !== 0;
    const safeHome =
      isNonRoot && (!process.env.HOME || process.env.HOME === "/root")
        ? os.tmpdir()
        : process.env.HOME || os.tmpdir();
    this.browser = await chromium.launch({
      headless: true,
      executablePath,
      env: { ...process.env, HOME: safeHome },
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-crash-reporter",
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
      serviceWorkers: "block",
      viewport: { width: 820, height: 1160 },
      deviceScaleFactor: 1,
    });
    try {
      await context.route("**/*", async (route) => {
        const u = route.request().url();
        if (/^(data|about|blob):/i.test(u)) {
          return route.continue();
        }
        if (route.request().resourceType() !== "image") {
          return route.abort("blockedbyclient");
        }
        if (!(await isSafeExternalPdfRequest(u))) {
          return route.abort("blockedbyclient");
        }
        return route.continue();
      });
      const page = await context.newPage();
      await page.emulateMedia({ media: "screen" });
      await page.setContent(html, { waitUntil: "domcontentloaded", timeout: 10_000 });
      await page.waitForLoadState("load", { timeout: 1_800 }).catch(() => undefined);
      const pdf = await page.pdf({
        format: "A4",
        printBackground: true,
        preferCSSPageSize: false,
        margin: { top: "10mm", right: "10mm", bottom: "10mm", left: "10mm" },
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

    const doc = buildEmailPdfHtml({
      subject: email.subject,
      fromName: email.fromName,
      fromAddress: email.fromAddress,
      envelopeTo: email.envelopeTo,
      toAddresses: email.toAddresses,
      receivedAt: email.receivedAt,
      htmlBodySanitized: email.htmlBodySanitized,
      textBody: email.textBody,
      cidMap,
    });

    const pdfBuffer = await getExporter().renderHtmlToPdf(doc);
    await saveCachedPdf(emailId, pdfBuffer);
    return pdfBuffer;
  });
}
