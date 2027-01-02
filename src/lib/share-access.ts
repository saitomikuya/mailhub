import { cookies } from "next/headers";
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { getDb } from "@/db";
import { shareRules, type ShareRule } from "@/db/schema";
import { decryptJson, encryptJson } from "./crypto";
import { isRequestHttps, RequestError } from "./http";

const COOKIE = "mailhub_share";
const SESSION_DURATION = 12 * 60 * 60 * 1000;
type Ticket = { id: string; token: string; version: number; expires: number };

type Lookup = ReturnType<typeof Promise.withResolvers<ShareRule | null>>;
const lookups = new Map<string, Lookup>();

// Coalesce the same tick's lookups, including distinct links. The map is
// cleared before issuing SQL, so requests after an edit cannot join an old
// read. Only the rule is shared. Each caller still checks its own ticket.
function flushLookups() {
  const keys = [...lookups.keys()];
  const batch = new Map(lookups);
  lookups.clear();
  for (let i = 0; i < keys.length; i += 64) {
    const tokens = keys.slice(i, i + 64);
    void readRules(tokens)
      .then((rows) => {
        const index = new Map(rows.map((r) => [r.token, r]));
        const now = Date.now();
        for (const token of tokens) {
          const rule = index.get(token);
          batch
            .get(token)!
            .resolve(rule && (!rule.expiresAt || rule.expiresAt.getTime() > now) ? rule : null);
        }
      })
      .catch((e) => {
        for (const token of tokens) batch.get(token)!.reject(e);
      });
  }
}

async function readRules(tokens: string[]) {
  return getDb()
    .select()
    .from(shareRules)
    .where(
      and(
        inArray(shareRules.token, tokens),
        eq(shareRules.isActive, true),
        or(isNull(shareRules.expiresAt), gt(shareRules.expiresAt, new Date())),
      ),
    )
    .limit(tokens.length);
}

export async function findActiveRule(token: string): Promise<ShareRule | null> {
  if (!/^[\w-]{16,128}$/.test(token)) return null;
  if (!lookups.size) setImmediate(flushLookups);
  let pending = lookups.get(token);
  if (!pending) {
    pending = Promise.withResolvers<ShareRule | null>();
    lookups.set(token, pending);
  }
  return pending.promise;
}

export async function unlockRule(rule: ShareRule, request: Request) {
  const expires = Math.min(Date.now() + SESSION_DURATION, rule.expiresAt?.valueOf() ?? Infinity);
  const ticket: Ticket = {
    id: rule.id,
    token: rule.token,
    version: rule.updatedAt.valueOf(),
    expires,
  };
  (await cookies()).set(COOKIE, encryptJson(ticket), {
    path: "/api/public/" + rule.token,
    httpOnly: true,
    sameSite: "lax",
    secure: isRequestHttps(request),
    expires: new Date(expires),
  });
}

export async function accessDeadline(rule: ShareRule) {
  const { token } = rule;
  if (!rule.passcodeHash) return rule.expiresAt?.valueOf() ?? Infinity;
  const raw = (await cookies()).get(COOKIE)?.value;
  if (raw) {
    try {
      const ticket = decryptJson<Ticket>(raw);
      if (
        ticket.id === rule.id &&
        ticket.token === token &&
        ticket.version === rule.updatedAt.valueOf() &&
        ticket.expires > Date.now()
      )
        return Math.min(ticket.expires, rule.expiresAt?.valueOf() ?? Infinity);
    } catch {
      /* Invalid tickets prompt for the passcode again. */
    }
  }
  throw new RequestError("请输入访问口令", 401);
}

export async function getActiveRuleByToken(token: string) {
  const rule = await findActiveRule(token);
  if (rule) await accessDeadline(rule);
  return rule;
}
