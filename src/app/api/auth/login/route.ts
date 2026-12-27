import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { adminUsers } from "@/db/schema";
import { createSession, ensureEnvAdminSeed, setSessionCookie } from "@/lib/auth";
import { verifyPassword } from "@/lib/crypto";
import { getClientIp, handleApiError, jsonError } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const loginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
});

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const rl = checkRateLimit(`login:${ip}`, 15, 60_000);
    if (!rl.allowed) {
      return jsonError(`登录尝试过于频繁，请在 ${rl.retryAfterSec} 秒后重试`, 429);
    }

    await ensureEnvAdminSeed();

    const body = await request.json().catch(() => null);
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("请输入用户名和密码", 400);
    }

    const db = getDb();
    const [user] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.username, parsed.data.username))
      .limit(1);

    if (!user) {
      return jsonError("用户名或密码错误", 401);
    }

    const ok = await verifyPassword(parsed.data.password, user.passwordHash);
    if (!ok) {
      return jsonError("用户名或密码错误", 401);
    }

    // Do not grant a new session if the password changed during verification.
    const session = await db.transaction(async (tx) => {
      const [same] = await tx
        .select({ id: adminUsers.id })
        .from(adminUsers)
        .where(and(eq(adminUsers.id, user.id), eq(adminUsers.passwordHash, user.passwordHash)))
        .for("share");
      return same ? createSession(user.id, tx) : null;
    });
    if (!session) return jsonError("密码刚刚发生变更，请重新登录", 401);
    await setSessionCookie(session.token, session.expiresAt, request);

    return NextResponse.json({ user: { id: user.id, username: user.username } });
  } catch (err) {
    return handleApiError(err);
  }
}
