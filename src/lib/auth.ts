import { cookies } from "next/headers";
import { eq, gt, and, count, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { publishEvent } from "@/db/pubsub";
import { adminSessions, adminUsers, type AdminUser } from "@/db/schema";
import { generateSecureToken, hashPassword, sha256Hex } from "./crypto";
import { isRequestHttps } from "./http";

export const SESSION_COOKIE_NAME = "mailhub_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function ensureEnvAdminSeed(): Promise<void> {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password || password.length < 8) {
    return;
  }
  const db = getDb();
  const [{ value }] = await db.select({ value: count() }).from(adminUsers);
  if (value > 0) return;

  const passwordHash = await hashPassword(password);
  await initializeAdmin(username, passwordHash);
}

export async function initializeAdmin(username: string, passwordHash: string) {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('mailhub-first-admin'))`);
    const [existing] = await tx.select({ id: adminUsers.id }).from(adminUsers).limit(1);
    if (existing) return null;
    const [created] = await tx
      .insert(adminUsers)
      .values({ username, passwordHash })
      .returning({ id: adminUsers.id, username: adminUsers.username });
    return created;
  });
}

export async function hasAdminUser(): Promise<boolean> {
  await ensureEnvAdminSeed();
  const db = getDb();
  const [{ value }] = await db.select({ value: count() }).from(adminUsers);
  return value > 0;
}

type SessionWriter = Pick<ReturnType<typeof getDb>, "insert">;
export async function createSession(
  userId: string,
  db: SessionWriter = getDb(),
): Promise<{
  token: string;
  expiresAt: Date;
}> {
  const token = generateSecureToken(32);
  const id = sha256Hex(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(adminSessions).values({ id, userId, expiresAt });
  return { token, expiresAt };
}

export async function setSessionCookie(
  token: string,
  expiresAt: Date,
  request?: Request,
): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isRequestHttps(request),
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(request?: Request): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE_NAME)?.value;
  if (token) {
    try {
      const db = getDb();
      await db.delete(adminSessions).where(eq(adminSessions.id, sha256Hex(token)));
      await publishEvent("session_changed", {});
    } catch {
      // Still remove the browser cookie during a temporary database outage.
    }
  }
  store.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isRequestHttps(request),
    path: "/",
    maxAge: 0,
  });
}

// Validate existing streams without sliding their expiration on each heartbeat.
export async function isSessionActive(sessionId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: adminSessions.id })
    .from(adminSessions)
    .where(and(eq(adminSessions.id, sessionId), gt(adminSessions.expiresAt, new Date())))
    .limit(1);
  return Boolean(row);
}

export async function getAdminSession(): Promise<{
  user: Pick<AdminUser, "id" | "username" | "createdAt">;
  sessionId: string;
} | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const sessionId = sha256Hex(token);
  const now = new Date();
  const db = getDb();

  const rows = await db
    .select({
      sessionId: adminSessions.id,
      expiresAt: adminSessions.expiresAt,
      id: adminUsers.id,
      username: adminUsers.username,
      createdAt: adminUsers.createdAt,
    })
    .from(adminSessions)
    .innerJoin(adminUsers, eq(adminSessions.userId, adminUsers.id))
    .where(and(eq(adminSessions.id, sessionId), gt(adminSessions.expiresAt, now)))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  // Sliding TTL refresh if less than 3 days remaining
  if (row.expiresAt.getTime() - now.getTime() < 3 * 24 * 60 * 60 * 1000) {
    const newExpires = new Date(Date.now() + SESSION_TTL_MS);
    await db
      .update(adminSessions)
      .set({ expiresAt: newExpires })
      .where(eq(adminSessions.id, sessionId))
      .catch(() => undefined);
  }

  return {
    sessionId: row.sessionId,
    user: { id: row.id, username: row.username, createdAt: row.createdAt },
  };
}

export async function requireAdmin(): Promise<{
  user: Pick<AdminUser, "id" | "username" | "createdAt">;
  sessionId: string;
}> {
  const session = await getAdminSession();
  if (!session) {
    throw new AuthError("Unauthorized");
  }
  return session;
}

export class AuthError extends Error {
  status = 401;
  constructor(message = "Unauthorized") {
    super(message);
    this.name = "AuthError";
  }
}
