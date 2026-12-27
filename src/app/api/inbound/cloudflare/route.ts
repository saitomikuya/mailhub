import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { insertMailbox } from "@/lib/mail/accounts";
import { getDb } from "@/db";
import { accounts } from "@/db/schema";
import { timingSafeEqualStr } from "@/lib/crypto";
import { handleApiError, jsonError } from "@/lib/http";
import { ingestRawEmail } from "@/lib/mail/ingest";
import { cloudflareDomainEmail, normalizeCloudflareDomain } from "@/lib/mail/providers";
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

    let targetAccount:
      | { id: string; provider: string; isCatchAll: boolean; status: string }
      | undefined;

    // 1. Exact match existing forward_virtual (or direct) account for backwards compatibility.
    if (envelopeTo) {
      targetAccount = (
        await db
          .select({
            id: accounts.id,
            provider: accounts.provider,
            isCatchAll: accounts.isCatchAll,
            status: accounts.status,
          })
          .from(accounts)
          .where(sql`lower(${accounts.email}) = ${envelopeTo}`)
          .orderBy(desc(sql`${accounts.provider} = 'forward_virtual'`), asc(accounts.createdAt))
          .limit(1)
      )[0];

      if (targetAccount?.provider === "forward_virtual" && targetAccount.status === "paused") {
        return NextResponse.json({ ok: true, ignored: true, reason: "account_paused" });
      }
    }

    // 2. Match unified Cloudflare domain inbox (*@domain).
    if (!targetAccount) {
      const rawDomain = envelopeTo.includes("@") ? envelopeTo.split("@")[1] : "cloudflare.local";
      const domain = normalizeCloudflareDomain(rawDomain) || "cloudflare.local";
      const wildcard = cloudflareDomainEmail(domain);

      const existingDomain = (
        await db
          .select({
            id: accounts.id,
            provider: accounts.provider,
            isCatchAll: accounts.isCatchAll,
            status: accounts.status,
          })
          .from(accounts)
          .where(and(eq(accounts.provider, "cloudflare_domain"), sql`lower(${accounts.email}) = ${wildcard}`))
          .limit(1)
      )[0];

      if (existingDomain) {
        if (existingDomain.status === "paused") {
          return NextResponse.json({ ok: true, ignored: true, reason: "domain_paused" });
        }
        targetAccount = existingDomain;
      } else {
        // 3. Auto-register the Cloudflare domain inbox (never let unrelated Gmail/Outlook catch-all steal CF mail).
        const { id, created } = await insertMailbox({
          email: wildcard,
          displayName: domain,
          groupName: "Cloudflare 域名",
          provider: "cloudflare_domain",
          isCatchAll: false,
          status: "active",
        });
        if (!created) {
          const [concurrent] = await db
            .select({ status: accounts.status })
            .from(accounts)
            .where(eq(accounts.id, id))
            .limit(1);
          if (concurrent?.status === "paused") {
            return NextResponse.json({ ok: true, ignored: true, reason: "domain_paused" });
          }
        }
        targetAccount = { id, provider: "cloudflare_domain", isCatchAll: false, status: "active" };
      }
    }

    const remoteId = `cf:${crypto
      .createHash("sha256")
      .update(envelopeTo)
      .update("\0")
      .update(rawBuffer)
      .digest("hex")
      .slice(0, 32)}`;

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
        and(
          eq(accounts.id, result.assignedAccountId),
          inArray(accounts.provider, ["forward_virtual", "cloudflare_domain"]),
        ),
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
