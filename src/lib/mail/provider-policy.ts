import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { getPool } from "@/db";
import { isPermanentAuthError } from "./backoff";
import type { AccountCredentials } from "./types";

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryAt?: Date,
    readonly quota = status === 429,
    readonly deferred = false,
  ) {
    super(message);
  }
}

export function retryAfter(value?: string | null, now = Date.now()) {
  if (!value?.trim()) return;
  const date = new Date(
    /^\d+(\.\d+)?$/.test(value.trim()) ? now + Number(value) * 1000 : Date.parse(value),
  );
  return date.getTime() > now ? date : undefined;
}

export function httpError(res: Response, action: string) {
  const message =
    res.status === 429
      ? "请求过于频繁，将自动重试"
      : res.status === 403
        ? "权限不足，请重新授权"
        : action;
  return new ProviderError(
    "Outlook " + message + "（" + res.status + "）",
    res.status,
    retryAfter(res.headers.get("retry-after")),
  );
}

export function failurePolicy(
  error: unknown,
  previous: number,
  now = Date.now(),
  jitter = Math.random(),
) {
  const e = error instanceof ProviderError ? error : undefined;
  const message = error instanceof Error ? error.message : String(error);
  const imap = error as { authenticationFailed?: boolean; serverResponseCode?: string };
  const imapRejected =
    imap?.serverResponseCode?.toUpperCase?.() === "AUTHENTICATIONFAILED" ||
    (imap?.authenticationFailed === true &&
      !/unavailable|temporary|rate.?limit|too many|busy|try again/i.test(
        (imap.serverResponseCode ?? "") + " " + message,
      ));
  const blocked = !e?.quota && (imapRejected || isPermanentAuthError(message));
  const delay = Math.min(3600000, (e?.quota ? 120000 : 60000) * 2 ** Math.min(6, previous));
  const retryTime = e?.deferred
    ? e.retryAt!.getTime()
    : Math.max(now + delay, e?.retryAt?.getTime() ?? 0) +
      Math.floor(jitter * Math.min(delay * 0.25, 30_000));
  return {
    blocked,
    retryAt: blocked ? null : new Date(retryTime),
    deferred: !!e?.deferred,
    throttled: !!e?.quota,
    message: imapRejected ? "IMAP 授权已失效，请更新授权信息" : message.slice(0, 500),
  };
}

type Gate = [key: string, costMs: number, burstMs: number];
export async function reserve(gates: Gate[]) {
  const { rows } = await getPool().query("select mail_budget($1, $2, $3) as ms", [
    gates.map((g) => g[0]),
    gates.map((g) => g[1]),
    gates.map((g) => g[2]),
  ]);
  return Number(rows[0].ms);
}

type Usage = {
  requests?: number;
  units?: number;
  logins?: number;
  throttled?: number;
  retries?: number;
  merged?: number;
};
export async function recordUsage(provider: string, delta: Usage) {
  await getPool().query(
    `insert into mail_traffic(minute,provider,requests,units,logins,throttled,retries,merged)
    values(date_trunc('minute',now()),$1,$2,$3,$4,$5,$6,$7)
    on conflict(minute,provider) do update set requests=mail_traffic.requests+excluded.requests,
      units=mail_traffic.units+excluded.units,logins=mail_traffic.logins+excluded.logins,
      throttled=mail_traffic.throttled+excluded.throttled,retries=mail_traffic.retries+excluded.retries,
      merged=mail_traffic.merged+excluded.merged`,
    [
      provider,
      delta.requests ?? 0,
      delta.units ?? 0,
      delta.logins ?? 0,
      delta.throttled ?? 0,
      delta.retries ?? 0,
      delta.merged ?? 0,
    ],
  );
}

type Context = {
  account: string;
  onRefresh?: (credentials: AccountCredentials) => Promise<void>;
};
const scope = new AsyncLocalStorage<Context>();
export function withProvider<T>(context: Context, fn: () => Promise<T>) {
  return scope.run(context, fn);
}
export async function persistToken(credentials: AccountCredentials) {
  await scope.getStore()?.onRefresh?.(credentials);
}

export function fingerprint(value: string) {
  return createHash("sha256").update(value.toLowerCase().trim()).digest("hex").slice(0, 32);
}

// Deliberately conservative defaults below service limits. Account, app and
// host budgets survive a rolling restart and are shared by web and worker.
export async function beforeRequest(
  provider: "gmail" | "graph" | "imap" | "oauth",
  units = 1,
  host = "",
) {
  const ctx = scope.getStore();
  if (!ctx) return;
  const gates: Gate[] =
    provider === "gmail"
      ? [
          ["gmail", units * 0.5, 4000],
          ["gmail:" + ctx.account, units * 22, 68000],
        ]
      : provider === "graph"
        ? [
            ["graph", 25, 500],
            ["graph:" + ctx.account, 125, 1000],
          ]
        : provider === "imap"
          ? [
              ["imap", 125, 500],
              ["imap-host:" + fingerprint(host), 250, 1000],
            ]
          : [
              ["oauth", 125, 500],
              ["oauth:" + ctx.account, 1000, 2000],
            ];
  // Allow small bursts without occupying a worker lane during long waits.
  for (let attempt = 0; ; attempt++) {
    const wait = await reserve(gates);
    if (!wait) break;
    if (wait > 1200 || attempt >= 2)
      throw new ProviderError(
        "正在等待服务商请求额度",
        undefined,
        new Date(Date.now() + wait + Math.ceil(Math.random() * 500)),
        false,
        true,
      );
    await new Promise((resolve) => setTimeout(resolve, wait + Math.ceil(Math.random() * 50)));
  }
  await recordUsage(provider, { requests: 1, units, logins: provider === "imap" ? 1 : 0 });
}
