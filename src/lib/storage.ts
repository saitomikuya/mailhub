import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import crypto from "node:crypto";

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

export function getDataDir(): string {
  return path.resolve(process.env.DATA_DIR ?? path.join(process.cwd(), "data"));
}

function resolveSafePath(relativePath: string): string {
  const base = getDataDir();
  const normalized = path.normalize(relativePath).replace(/^(\.\.(\/|\\|$))+/, "");
  const resolved = path.resolve(base, normalized);
  if (!resolved.startsWith(base + path.sep) && resolved !== base) {
    throw new Error("Path traversal detected");
  }
  return resolved;
}

function sanitizeFilename(filename: string): string {
  const base = path.basename(filename || "attachment");
  const cleaned = base.replace(/[^\w.\-\u4e00-\u9fff() ]+/g, "_").trim();
  // Storage paths have a byte limit, so leave space for the random prefix.
  return Array.from(cleaned).slice(0, 76).join("") || "attachment";
}

function formatYearMonth(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export async function saveRawEml(emailId: string, receivedAt: Date, rawBuffer: Buffer): Promise<string> {
  const ym = formatYearMonth(receivedAt);
  const relPath = path.posix.join("eml", ym, `${emailId}.eml.gz`);
  const fullPath = resolveSafePath(relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  const compressed = await gzip(rawBuffer);
  await fs.writeFile(fullPath, compressed);
  return relPath;
}

export async function readRawEml(relativePath: string): Promise<Buffer> {
  const fullPath = resolveSafePath(relativePath);
  const compressed = await fs.readFile(fullPath);
  return gunzip(compressed);
}

export async function saveAttachment(
  emailId: string,
  filename: string,
  content: Buffer,
): Promise<string> {
  const safeName = sanitizeFilename(filename);
  const uniq = crypto.randomBytes(6).toString("hex");
  const relPath = path.posix.join("attachments", emailId, `${uniq}-${safeName}`);
  const fullPath = resolveSafePath(relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, content);
  return relPath;
}

export async function readAttachment(relativePath: string): Promise<Buffer> {
  const fullPath = resolveSafePath(relativePath);
  return fs.readFile(fullPath);
}

export function getCachedPdfRelPath(emailId: string): string {
  return path.posix.join("pdf-cache", `${emailId}.pdf`);
}

export async function readCachedPdf(emailId: string): Promise<Buffer | null> {
  const fullPath = resolveSafePath(getCachedPdfRelPath(emailId));
  try {
    return await fs.readFile(fullPath);
  } catch {
    return null;
  }
}

export async function saveCachedPdf(emailId: string, pdfBuffer: Buffer): Promise<string> {
  const relPath = getCachedPdfRelPath(emailId);
  const fullPath = resolveSafePath(relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  const temp = fullPath + "." + crypto.randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, pdfBuffer);
    await fs.rename(temp, fullPath);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => undefined);
  }
  return relPath;
}

export function safeDownloadName(name: string, fallback = "file"): string {
  const cleaned = path
    .basename(name || fallback)
    .replace(/[\r\n"\\/<>:|?*]+/g, "_")
    .trim();
  return Array.from(cleaned).slice(0, 140).join("") || fallback;
}

export async function deleteEmailFiles(emailId: string, rawEmlPath?: string | null): Promise<void> {
  const tasks: Array<Promise<unknown>> = [];
  if (rawEmlPath) {
    try {
      const emlFull = resolveSafePath(rawEmlPath);
      tasks.push(fs.rm(emlFull, { force: true }).catch(() => undefined));
    } catch {
      // ignore invalid path
    }
  }
  try {
    const attDir = resolveSafePath(path.posix.join("attachments", emailId));
    tasks.push(fs.rm(attDir, { recursive: true, force: true }).catch(() => undefined));
  } catch {
    // ignore invalid path
  }
  try {
    const pdfFull = resolveSafePath(getCachedPdfRelPath(emailId));
    tasks.push(fs.rm(pdfFull, { force: true }).catch(() => undefined));
  } catch {
    // ignore invalid path
  }
  await Promise.allSettled(tasks);
}
