import { NextResponse } from "next/server";
import { z } from "zod";
import { createSession, hasAdminUser, initializeAdmin, setSessionCookie } from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";
import { handleApiError, jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

const setupSchema = z.object({
  username: z.string().trim().min(2, "用户名至少 2 位").max(64),
  password: z.string().min(8, "密码至少 8 位").max(128),
});

export async function POST(request: Request) {
  try {
    if (await hasAdminUser()) {
      return jsonError("管理员已初始化，请直接登录", 403);
    }

    const body = await request.json().catch(() => null);
    const parsed = setupSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "参数错误", 400);
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const user = await initializeAdmin(parsed.data.username, passwordHash);
    if (!user) return jsonError("管理员已初始化，请直接登录", 403);

    const session = await createSession(user.id);
    await setSessionCookie(session.token, session.expiresAt, request);

    return NextResponse.json({ user }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
