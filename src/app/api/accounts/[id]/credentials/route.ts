import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { NextResponse } from "next/server";
import { getDb, withAccountLock } from "@/db";
import { accounts } from "@/db/schema";
import { publishEvent } from "@/db/pubsub";
import { requireAdmin } from "@/lib/auth";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { handleApiError, isValidUuid, jsonError, RequestError } from "@/lib/http";
import { testImapConnection } from "@/lib/mail/imap";
import type { ImapCredentials } from "@/lib/mail/types";

type Context = { params: Promise<{ id: string }> };

async function getImap(id: string) {
  if (!isValidUuid(id)) throw new RequestError("无效的邮箱");
  const [box] = await getDb()
    .select({
      credentials: accounts.credentialsEnc,
      status: accounts.status,
      retryAt: accounts.retryAt,
    })
    .from(accounts)
    .where(and(eq(accounts.id, id), eq(accounts.provider, "imap")));
  if (!box?.credentials) throw new RequestError("未找到 IMAP 邮箱", 404);
  const creds = decryptJson<ImapCredentials>(box.credentials);
  if (creds.type !== "imap") throw new RequestError("邮箱凭据无效");
  return { creds, encrypted: box.credentials, status: box.status, retryAt: box.retryAt };
}

export async function GET(_request: Request, context: Context) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    const { creds } = await getImap(id);
    const { authMode, username, host, port, secure } = creds;
    return NextResponse.json({ authMode, username, host, port, secure });
  } catch (e) {
    return handleApiError(e);
  }
}

// Keep the mailbox identity, endpoint, cursor and all existing mail intact.
export async function POST(request: Request, context: Context) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的邮箱");
    const body = z
      .object({ secret: z.string().min(1).max(8192) })
      .strict()
      .safeParse(await request.json().catch(() => null));
    if (!body.success) return jsonError("请填写新的授权信息");
    const changed = await withAccountLock(
      id,
      async () => {
        const { creds, encrypted, status, retryAt } = await getImap(id);
        if (retryAt && retryAt.getTime() > Date.now())
          throw new RequestError("邮箱服务正在冷却，请稍后再验证", 429);
        if (creds.authMode === "password") creds.password = body.data.secret;
        else {
          creds.refreshToken = body.data.secret.trim();
          // A cached access token validates the old secret, not the replacement.
          delete creds.accessToken;
          delete creds.expiresAt;
        }
        const test = await testImapConnection(creds);
        if (!test.ok) throw new RequestError("连接验证失败，请检查授权信息。原凭据已保留。");
        const result = await getDb()
          .update(accounts)
          .set({
            credentialsEnc: encryptJson(test.updatedCreds ?? creds),
            status: status === "paused" ? "paused" : "active",
            lastError: null,
            authBlocked: false,
            syncFailures: 0,
            retryAt: null,
            syncDueAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(accounts.id, id),
              eq(accounts.credentialsEnc, encrypted),
              eq(accounts.status, status),
            ),
          );
        if (!result.rowCount) throw new RequestError("邮箱状态已更新，请刷新后重试", 409);
        return { paused: status === "paused" };
      },
      true,
    );
    if (!changed) return jsonError("邮箱正在同步，请稍后重试", 409);
    if (!changed.paused) await publishEvent("sync_request", { accountId: id, force: true });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}
