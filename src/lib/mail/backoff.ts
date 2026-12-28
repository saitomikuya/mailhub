export interface SyncSchedulableAccount {
  status: string;
  syncIntervalSec: number;
  lastSyncAt: Date | null;
  updatedAt: Date | null;
  lastError: string | null;
}

const TRANSIENT_ERROR_BACKOFF_MS = 2 * 60_000;
const AUTH_ERROR_BACKOFF_MS = 15 * 60_000;

const PERMANENT_AUTH_ERROR_RE =
  /insufficient permission|权限不足|invalid_grant|unauthorized_client|aadsts|token.*过期|已失效/i;

const TRANSIENT_NETWORK_ERROR_RE =
  /Failed to establish connection|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|socket hang up|Greeting never received|connection timed out|network timeout/i;

export function isPermanentAuthError(lastError?: string | null): boolean {
  if (!lastError) return false;
  return PERMANENT_AUTH_ERROR_RE.test(lastError);
}

export function isTransientNetworkError(message?: string | null): boolean {
  if (!message) return false;
  if (isPermanentAuthError(message)) return false;
  return TRANSIENT_NETWORK_ERROR_RE.test(message);
}

export function isAccountDueForSync(
  acc: SyncSchedulableAccount,
  nowMs = Date.now(),
): boolean {
  if (acc.status === "paused") return false;

  if (acc.status === "error") {
    const lastAttemptMs = Math.max(
      acc.updatedAt ? acc.updatedAt.getTime() : 0,
      acc.lastSyncAt ? acc.lastSyncAt.getTime() : 0,
    );
    const backoffMs = isPermanentAuthError(acc.lastError)
      ? AUTH_ERROR_BACKOFF_MS
      : TRANSIENT_ERROR_BACKOFF_MS;
    return nowMs - lastAttemptMs >= backoffMs;
  }

  const intervalMs = Math.max(30, acc.syncIntervalSec) * 1000;
  const lastMs = acc.lastSyncAt ? acc.lastSyncAt.getTime() : 0;
  return nowMs - lastMs >= intervalMs;
}
