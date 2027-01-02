import { NextResponse } from "next/server";
import { z } from "zod";
import { inArray } from "drizzle-orm";
import { inferProvider, IMAP_PRESETS } from "@/lib/import";
import { insertMailbox } from "@/lib/mail/accounts";
import { isPassiveProvider } from "@/lib/mail/providers";
import { getDb } from "@/db";
import { accounts } from "@/db/schema";
import { publishEvent } from "@/db/pubsub";
import { requireAdmin } from "@/lib/auth";
import { issueIntent, matchesIntent } from "@/lib/intent";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { handleApiError, jsonError, RequestError } from "@/lib/http";
import { testImapConnection } from "@/lib/mail/imap";
import type { ImapCredentials } from "@/lib/mail/types";

export const dynamic = "force-dynamic";

// A rotated OAuth token never leaves the server. If a worker restarts or the
// short-lived cache is evicted, a new connection test is required.
const rotations = new Map<string, string>();
function rememberRotation(ticket: string, creds: ImapCredentials) {
  if (rotations.size >= 512) rotations.delete(rotations.keys().next().value!);
  rotations.set(ticket, encryptJson(creds));
  setTimeout(() => rotations.delete(ticket), 120000).unref();
}

const importItemSchema = z.object({
  email: z.string().trim().email("邮箱地址格式不正确"),
  displayName: z.string().max(80).optional(),
  groupName: z.string().max(60).optional(),
  provider: z.enum(["imap", "forward_virtual"]).default("imap"),
  host: z.string().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.boolean().optional(),
  username: z.string().optional(),
  authMode: z.enum(["password", "xoauth2"]).optional(),
  password: z.string().optional(),
  oauthProvider: z.enum(["outlook", "gmail"]).optional(),
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  tenantId: z.string().optional(),
  refreshToken: z.string().optional(),
  parentCatchAllId: z.string().uuid().nullable().optional(),
});

const batchSchema = z.object({
  dryRun: z.boolean().default(false),
  testConnections: z.boolean().default(true),
  proofs: z.array(z.string().max(1024).nullable()).max(100).optional(),
  items: z.array(z.unknown()).min(1, "请填写邮箱数据").max(100, "每次最多导入 100 个邮箱"),
});

export async function POST(request: Request) {
  try {
    const { sessionId } = await requireAdmin();
    const body = await request.json().catch(() => null);
    const parsed = batchSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "导入数据格式错误", 400);
    }

    const db = getDb();
    const { dryRun, testConnections, items, proofs } = parsed.data;
    const parsedItems = items.map((item) => importItemSchema.safeParse(item));
    const existing = await db
      .select({
        email: accounts.email,
        provider: accounts.provider,
        id: accounts.id,
        isCatchAll: accounts.isCatchAll,
      })
      .from(accounts)
      .where(
        inArray(
          accounts.email,
          parsedItems.flatMap((v) => (v.success ? [v.data.email.toLowerCase()] : [])),
        ),
      );
    const seen = new Set(existing.map((a) => a.provider + ":" + a.email));
    type Result = {
      proof?: string;
      email: string;
      status: "ok" | "imported" | "skipped" | "error";
      message: string;
    };
    const results: Result[] = [];
    let cursor = 0;
    async function one(index: number): Promise<Result> {
      const valid = parsedItems[index];
      if (!valid.success)
        return {
          email: `第 ${index + 1} 行`,
          status: "error",
          message:
            valid.error.issues[0]?.path[0] === "email"
              ? "邮箱地址格式不正确"
              : "请检查字段名称和类型",
        };
      const item = valid.data;
      const email = item.email.toLowerCase();
      const key = item.provider + ":" + email;
      const skipped: Result = { email, status: "skipped", message: "邮箱已存在或重复" };
      if (seen.has(key)) return skipped;
      seen.add(key);
      const error = (message: string): Result => ({ email, status: "error", message });
      const common = {
        email,
        provider: item.provider,
        displayName: item.displayName?.trim() || email.split("@")[0],
      };
      try {
        if (item.provider === "forward_virtual") {
          if (item.parentCatchAllId && dryRun) {
            const [parent] = await db
              .select({ isCatchAll: accounts.isCatchAll, provider: accounts.provider })
              .from(accounts)
              .where(inArray(accounts.id, [item.parentCatchAllId]));
            if (!parent?.isCatchAll || isPassiveProvider(parent.provider))
              return error("总收集邮箱无效");
          }
          if (dryRun) return { email, status: "ok", message: "格式正确" };
          const res = await insertMailbox({
            ...common,
            groupName: item.groupName?.trim() || "自动转发",
            parentCatchAllId: item.parentCatchAllId ?? null,
          });
          return res.created ? { email, status: "imported", message: "已添加转发地址" } : skipped;
        }
        const preset = inferProvider(email);
        const host = item.host?.trim() || (preset && IMAP_PRESETS[preset].host);
        if (!host) return error("请填写 IMAP 服务器");
        const authMode = item.authMode ?? (item.refreshToken ? "xoauth2" : "password");
        if (authMode === "password" && !item.password?.trim()) return error("请填写密码或授权码");
        if (authMode === "xoauth2" && !item.refreshToken?.trim())
          return error("请填写 Refresh Token");
        const creds: ImapCredentials = {
          type: "imap",
          host,
          port: item.port ?? 993,
          secure: item.secure ?? true,
          username: item.username?.trim() || email,
          authMode,
          ...(authMode === "password"
            ? { password: item.password }
            : {
                oauthProvider: item.oauthProvider ?? (preset === "gmail" ? "gmail" : "outlook"),
                clientId: item.clientId?.trim(),
                clientSecret: item.clientSecret?.trim(),
                tenantId: item.tenantId?.trim(),
                refreshToken: item.refreshToken?.trim(),
              }),
        };
        const proof = proofs?.[index] ?? undefined;
        const identity = [item, creds];
        if (testConnections) {
          const direct = !dryRun && matchesIntent("imap-import", sessionId, identity, proof);
          const cached =
            !dryRun && proof && matchesIntent("imap-rotated", sessionId, identity, proof)
              ? rotations.get(proof)
              : undefined;
          if (cached) Object.assign(creds, decryptJson<ImapCredentials>(cached));
          else if (!direct) {
            const test = await testImapConnection(creds);
            if (!test.ok) return error(test.error || "连接失败");
            if (dryRun) {
              const rotated = Boolean(test.updatedCreds);
              const ticket = issueIntent(
                rotated ? "imap-rotated" : "imap-import",
                sessionId,
                identity,
              );
              if (rotated) rememberRotation(ticket, test.updatedCreds!);
              return { email, status: "ok", message: "连接成功", proof: ticket };
            }
            if (test.updatedCreds) Object.assign(creds, test.updatedCreds);
          }
        }
        if (dryRun) return { email, status: "ok", message: "格式正确" };
        const result = await insertMailbox({
          ...common,
          groupName: item.groupName?.trim() || "批量导入",
          credentialsEnc: encryptJson(creds),
        });
        if (proof) rotations.delete(proof);
        if (!result.created) return skipped;
        await publishEvent("sync_request", { accountId: result.id, force: true });
        return { email, status: "imported", message: "已导入，等待同步" };
      } catch (err) {
        return error(err instanceof RequestError ? err.message : "导入失败，请重试");
      }
    }
    const run = async () => {
      while (cursor < parsedItems.length && !request.signal.aborted) {
        const index = cursor++;
        results[index] = await one(index);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, run));
    return NextResponse.json({ results });
  } catch (err) {
    return handleApiError(err);
  }
}
