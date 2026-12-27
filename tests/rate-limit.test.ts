import { describe, expect, it } from "vitest";
import { checkRateLimit, SingleFlightCooldown } from "@/lib/rate-limit";

describe("rate limiter & single-flight cooldown", () => {
  it("enforces sliding window request limits", () => {
    const key = `test-rl-${Date.now()}`;
    const t0 = 100_000;
    expect(checkRateLimit(key, 2, 10_000, t0).allowed).toBe(true);
    expect(checkRateLimit(key, 2, 10_000, t0 + 1000).allowed).toBe(true);
    const blocked = checkRateLimit(key, 2, 10_000, t0 + 2000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    // After window slides past t0
    expect(checkRateLimit(key, 2, 10_000, t0 + 10_500).allowed).toBe(true);
  });

  it("deduplicates concurrent sync calls and enforces cooldown", async () => {
    const sf = new SingleFlightCooldown();
    let calls = 0;
    const task = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
    };

    const [r1, r2, r3] = await Promise.all([
      sf.run("acc-1", 15, task),
      sf.run("acc-1", 15, task),
      sf.run("acc-1", 15, task),
    ]);

    expect(calls).toBe(1);
    expect([r1, r2, r3].filter((r) => r.executed).length).toBe(1);
    expect([r1, r2, r3].filter((r) => r.shared).length).toBe(2);

    // Subsequent immediate call hits cooldown
    const after = await sf.run("acc-1", 15, task);
    expect(calls).toBe(1);
    expect(after.executed).toBe(false);
    expect(after.cooldownRemainingSec).toBeGreaterThan(0);
  });

  it("bounds memory by evicting overflow rate limit buckets", () => {
    const base = Date.now() + 60_000;
    for (let i = 0; i < 10_050; i++) {
      checkRateLimit(`overflow-test-${i}`, 5, 1000, base);
    }
    // Check that we remain functional after eviction
    expect(checkRateLimit("overflow-test-final", 2, 10_000, base).allowed).toBe(true);
  });
});
