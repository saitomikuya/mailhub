import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  deleteEmailFiles,
  readAttachment,
  readCachedPdf,
  readRawEml,
  saveAttachment,
  saveCachedPdf,
  saveRawEml,
} from "@/lib/storage";

let tmpDir: string;
let prevDataDir: string | undefined;

beforeAll(async () => {
  prevDataDir = process.env.DATA_DIR;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "mailhub-storage-test-"));
  process.env.DATA_DIR = tmpDir;
});

afterAll(async () => {
  if (prevDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = prevDataDir;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("storage utilities & cleanup", () => {
  it("saves, reads, and deletes raw EML, attachments, and cached PDFs", async () => {
    const emailId = "test-email-cleanup-001";
    const receivedAt = new Date("2026-12-27T10:00:00Z");

    const emlRel = await saveRawEml(emailId, receivedAt, Buffer.from("From: a@b.com\r\n\r\nhello"));
    const attRel = await saveAttachment(emailId, "receipt.txt", Buffer.from("pdf-receipt-bytes"));
    const pdfRel = await saveCachedPdf(emailId, Buffer.from("%PDF-1.4 fake"));

    expect((await readRawEml(emlRel)).toString("utf8")).toContain("hello");
    expect((await readAttachment(attRel)).toString("utf8")).toBe("pdf-receipt-bytes");
    expect((await readCachedPdf(emailId))?.toString("utf8")).toBe("%PDF-1.4 fake");

    await deleteEmailFiles(emailId, emlRel);

    await expect(fs.access(path.join(tmpDir, emlRel))).rejects.toThrow();
    await expect(fs.access(path.join(tmpDir, "attachments", emailId))).rejects.toThrow();
    await expect(fs.access(path.join(tmpDir, pdfRel))).rejects.toThrow();
    expect(await readCachedPdf(emailId)).toBeNull();
  });
});
