import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { insertMailbox } from "@/lib/mail/accounts";
import { getDb } from "@/db";
import { accounts } from "@/db/schema";
import { timingSafeEqualStr } from "@/lib/crypto";
import { handleApiError, jsonError } from "@/lib/http";
import { ingestRawEmail } from "@/lib/mail/ingest";
import { getRuntimeSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const settings = await getRuntimeSettings();
    const configuredSecret = settings.inboundWebhookSecret;
    if (!configuredSecret) {
      return jsonError("服务端未配置 INBOUND_WEBHOOK_SECRET（可在后台“系统设置”中生成）", 503);
    }

    const providedSecret = request.headers.get("x-webhook-secret")?.trim() ?? "";
    if (!providedSecret || !timingSafeEqualStr(providedSecret, configuredSecret)) {
      return jsonError("Invalid webhook secret", 401);
    }

    if (request.headers.get("x-webhook-dry-run") === "1") {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        message: "Webhook 密钥校验通过，服务端接收正常",
      });
    }

    const maxBytes = 30 * 1024 * 1024;
    if (Number(request.headers.get("content-length")) > maxBytes)
      return jsonError("邮件超过 30 MB", 413);
    const reader = request.body?.getReader();
    if (!reader) return jsonError("邮件内容为空");
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return jsonError("邮件超过 30 MB", 413);
      }
      chunks.push(value);
    }
    if (!size) return jsonError("邮件内容为空");
    const rawBuffer = Buffer.concat(chunks, size);
    const envelopeTo = (request.headers.get("x-envelope-to") ?? "").toLowerCase().trim();
    if (envelopeTo && !z.string().email().safeParse(envelopeTo).success)
      return jsonError("收件地址格式无效");
    const db = getDb();

    // Locate target account by envelope recipient or fall back to catch-all account
    let targetAccount = envelopeTo
      ? (
          await db
            .select({ id: accounts.id, isCatchAll: accounts.isCatchAll })
            .from(accounts)
            .where(eq(accounts.email, envelopeTo))
            .orderBy(desc(sql`${accounts.provider} = 'forward_virtual'`), asc(accounts.createdAt))
            .limit(1)
        )[0]
      : undefined;

    if (!targetAccount) {
      const [catchAll] = await db
        .select({ id: accounts.id, isCatchAll: accounts.isCatchAll })
        .from(accounts)
        .where(eq(accounts.isCatchAll, true))
        .orderBy(asc(accounts.createdAt))
        .limit(1);
      targetAccount = catchAll;
    }

    if (!targetAccount) {
      // Auto-register virtual forwarding account for new Cloudflare routed address
      const emailAddr = envelopeTo || "inbound@cloudflare.local";
      const { id } = await insertMailbox({
        email: emailAddr,
        displayName: emailAddr.split("@")[0],
        groupName: "Cloudflare 转发",
        provider: "forward_virtual",
        status: "active",
      });
      targetAccount = { id, isCatchAll: false };
    }

    const remoteId = `cf:${crypto.createHash("sha256").update(rawBuffer).digest("hex").slice(0, 32)}`;
    const result = await ingestRawEmail({
      accountId: targetAccount.id,
      remoteId,
      rawBuffer,
      envelopeTo: envelopeTo || undefined,
      isCatchAll: targetAccount.isCatchAll,
    });

    await db
      .update(accounts)
      .set({ lastSyncAt: new Date() })
      .where(
        sql`${accounts.id} = ${result.assignedAccountId} and ${accounts.provider} = 'forward_virtual'`,
      );

    return NextResponse.json({
      ok: true,
      inserted: result.inserted,
      emailId: result.emailId,
      accountId: result.assignedAccountId,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
