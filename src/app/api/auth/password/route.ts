import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { publishEvent } from "@/db/pubsub";
import { adminSessions, adminUsers } from "@/db/schema";
import { createSession, requireAdmin, setSessionCookie } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/crypto";
import { getClientIp, handleApiError, jsonError } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "请输入当前密码"),
  newPassword: z.string().min(8, "新密码至少 8 位").max(128, "新密码过长"),
});

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = checkRateLimit(`password:${ip}`, 10, 60_000);
    if (!rl.allowed) {
      return jsonError(`操作过于频繁，请在 ${rl.retryAfterSec} 秒后重试`, 429);
    }

    const session = await requireAdmin();
    const body = await request.json().catch(() => null);
    const parsed = changePasswordSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "参数错误", 400);
    }

    const { currentPassword, newPassword } = parsed.data;
    if (newPassword === currentPassword) {
      return jsonError("新密码不能与当前密码相同", 400);
    }

    const db = getDb();
    const [user] = await db.select().from(adminUsers).where(eq(adminUsers.id, session.user.id)).limit(1);

    if (!user) {
      return jsonError("管理员账号不存在", 404);
    }

    const valid = await verifyPassword(currentPassword, user.passwordHash);
    if (!valid) {
      return jsonError("当前密码不正确", 400);
    }

    const passwordHash = await hashPassword(newPassword);
    const next = await db.transaction(async (tx) => {
      const [changed] = await tx
        .update(adminUsers)
        .set({ passwordHash })
        .where(and(eq(adminUsers.id, user.id), eq(adminUsers.passwordHash, user.passwordHash)))
        .returning({ id: adminUsers.id });
      if (!changed) return null;
      await tx.delete(adminSessions).where(eq(adminSessions.userId, user.id));
      return createSession(user.id, tx);
    });
    if (!next) return jsonError("密码刚刚发生变更，请重新登录", 409);
    await setSessionCookie(next.token, next.expiresAt, request);
    await publishEvent("session_changed", {});

    return NextResponse.json({
      ok: true,
      message: "密码已更新，其他设备会话已自动注销",
    });
  } catch (err) {
    return handleApiError(err);
  }
}
