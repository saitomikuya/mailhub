export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

const MAX_RATE_LIMIT_BUCKETS = 10_000;
const MAX_COOLDOWN_ENTRIES = 2_000;

class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private lastCleanup = Date.now();

  check(key: string, limit: number, windowMs: number, now = Date.now()): RateLimitResult {
    this.maybeCleanup(now, windowMs);
    const cutoff = now - windowMs;
    const prev = this.buckets.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= limit) {
      const oldest = active[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      this.buckets.set(key, active);
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    active.push(now);
    this.buckets.set(key, active);
    if (this.buckets.size > MAX_RATE_LIMIT_BUCKETS) {
      this.evictOverflow(now, windowMs);
    }
    return {
      allowed: true,
      remaining: Math.max(0, limit - active.length),
      retryAfterSec: 0,
    };
  }

  getBucketCount(): number {
    return this.buckets.size;
  }

  private evictOverflow(now: number, maxAgeMs: number): void {
    this.forceCleanup(now, maxAgeMs);
    if (this.buckets.size <= MAX_RATE_LIMIT_BUCKETS) return;
    const excess = this.buckets.size - MAX_RATE_LIMIT_BUCKETS;
    let removed = 0;
    for (const k of this.buckets.keys()) {
      this.buckets.delete(k);
      removed += 1;
      if (removed >= excess) break;
    }
  }

  private forceCleanup(now: number, maxAgeMs: number): void {
    this.lastCleanup = now;
    const expiry = Math.max(maxAgeMs, 5 * 60_000);
    for (const [k, arr] of this.buckets.entries()) {
      const latest = arr[arr.length - 1] ?? 0;
      if (now - latest > expiry) {
        this.buckets.delete(k);
      }
    }
  }

  private maybeCleanup(now: number, maxAgeMs: number): void {
    if (now - this.lastCleanup < 60_000 && this.buckets.size <= MAX_RATE_LIMIT_BUCKETS) return;
    this.forceCleanup(now, maxAgeMs);
  }
}

const globalRate = globalThis as unknown as {
  __mailhubRateLimiter?: SlidingWindowRateLimiter;
};

function getLimiter(): SlidingWindowRateLimiter {
  if (!globalRate.__mailhubRateLimiter) {
    globalRate.__mailhubRateLimiter = new SlidingWindowRateLimiter();
  }
  return globalRate.__mailhubRateLimiter;
}

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now?: number,
): RateLimitResult {
  return getLimiter().check(key, limit, windowMs, now);
}

/**
 * Deduplicates concurrent sync invocations per key and enforces a cooldown period.
 */
export class SingleFlightCooldown {
  private inflight = new Map<string, Promise<void>>();
  private lastFinished = new Map<string, number>();

  getRemainingCooldownSec(key: string, cooldownSec: number, now = Date.now()): number {
    const last = this.lastFinished.get(key) ?? 0;
    const elapsed = (now - last) / 1000;
    if (elapsed >= cooldownSec) return 0;
    return Math.ceil(cooldownSec - elapsed);
  }

  async run(
    key: string,
    cooldownSec: number,
    fn: () => Promise<void>,
    now = Date.now(),
  ): Promise<{ executed: boolean; shared: boolean; cooldownRemainingSec: number }> {
    const existing = this.inflight.get(key);
    if (existing) {
      await existing;
      return {
        executed: false,
        shared: true,
        cooldownRemainingSec: this.getRemainingCooldownSec(key, cooldownSec),
      };
    }

    const remaining = this.getRemainingCooldownSec(key, cooldownSec, now);
    if (remaining > 0) {
      return { executed: false, shared: false, cooldownRemainingSec: remaining };
    }

    const promise = (async () => {
      try {
        await fn();
      } finally {
        const finishedAt = Date.now();
        this.lastFinished.set(key, finishedAt);
        if (this.lastFinished.size > MAX_COOLDOWN_ENTRIES) {
          this.pruneFinished(finishedAt);
        }
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, promise);
    await promise;
    return {
      executed: true,
      shared: false,
      cooldownRemainingSec: cooldownSec,
    };
  }

  private pruneFinished(now: number): void {
    const oneHourMs = 60 * 60_000;
    for (const [k, ts] of this.lastFinished.entries()) {
      if (now - ts > oneHourMs) {
        this.lastFinished.delete(k);
      }
    }
    if (this.lastFinished.size > MAX_COOLDOWN_ENTRIES) {
      const excess = this.lastFinished.size - MAX_COOLDOWN_ENTRIES;
      let removed = 0;
      for (const k of this.lastFinished.keys()) {
        this.lastFinished.delete(k);
        removed += 1;
        if (removed >= excess) break;
      }
    }
  }
}

const globalCooldown = globalThis as unknown as {
  __mailhubRefreshCooldown?: SingleFlightCooldown;
};

export function getRefreshCooldown(): SingleFlightCooldown {
  if (!globalCooldown.__mailhubRefreshCooldown) {
    globalCooldown.__mailhubRefreshCooldown = new SingleFlightCooldown();
  }
  return globalCooldown.__mailhubRefreshCooldown;
}
