import { beforeEach, describe, expect, it, vi } from "vitest";
import { setImmediate as tick } from "node:timers/promises";
import { findActiveRule, getActiveRuleByToken } from "@/lib/share-access";
import { encryptJson } from "@/lib/crypto";

const { sqlRead, cookie } = vi.hoisted(() => ({ sqlRead: vi.fn(), cookie: vi.fn() }));
vi.mock("@/db", () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: sqlRead }) }) }) }),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: cookie }) }));
const token = (i: number) => "qa-batch-" + String(i).padStart(10, "0");
const rule = (i: number) => ({
  id: String(i),
  token: token(i),
  expiresAt: null,
  updatedAt: new Date(500),
});
beforeEach(() => {
  sqlRead.mockReset();
  cookie.mockReset();
});
describe("public rule lookups", () => {
  it("matches by token, bounds batches and ignores invalid results", async () => {
    const entries = Array.from({ length: 65 }, (_, i) => rule(i));
    sqlRead
      .mockResolvedValueOnce([
        ...entries.slice(0, 63).reverse(),
        { ...rule(63), expiresAt: new Date(0) },
      ])
      .mockResolvedValueOnce([rule(64)]);
    const results = await Promise.all([
      ...entries.map((r) => findActiveRule(r.token)),
      findActiveRule(token(0)),
      findActiveRule(token(200)),
      findActiveRule("short"),
    ]);
    expect(sqlRead.mock.calls).toEqual([[64], [2]]);
    expect(results).toEqual([...entries.slice(0, 63), null, rule(64), rule(0), null, null]);
  });
  it("does not join an in-flight database snapshot after revocation", async () => {
    const slow = Promise.withResolvers<unknown[]>();
    sqlRead.mockReturnValueOnce(slow.promise).mockResolvedValueOnce([]);
    const before = findActiveRule(token(1));
    await tick();
    await expect(findActiveRule(token(1))).resolves.toBeNull();
    slow.resolve([rule(1)]);
    await expect(before).resolves.toEqual(rule(1));
    expect(sqlRead).toHaveBeenCalledTimes(2);
  });
  it("rechecks each reader's own ticket on a shared result", async () => {
    vi.stubEnv("ENCRYPTION_KEY", "ab".repeat(32));
    try {
      const row = { ...rule(1), passcodeHash: "test-only" };
      const ticket = {
        id: row.id,
        token: row.token,
        expires: Date.now() + 5000,
        version: row.updatedAt.valueOf(),
      };
      sqlRead.mockResolvedValueOnce([row]);
      cookie
        .mockReturnValueOnce({ value: encryptJson(ticket) })
        .mockReturnValueOnce(undefined)
        .mockReturnValueOnce({ value: encryptJson({ ...ticket, version: 0 }) });
      const results = await Promise.allSettled(
        Array.from({ length: 3 }, () => getActiveRuleByToken(row.token)),
      );
      expect(results[0]).toMatchObject({ status: "fulfilled", value: row });
      for (const result of results.slice(1))
        expect(result).toMatchObject({ status: "rejected", reason: { status: 401 } });
      expect(sqlRead).toHaveBeenCalledOnce();
      expect(cookie).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("fails a broken batch without poisoning the next lookup", async () => {
    sqlRead.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce([rule(1)]);
    const results = await Promise.allSettled([findActiveRule(token(1)), findActiveRule(token(2))]);
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    await expect(findActiveRule(token(1))).resolves.toEqual(rule(1));
  });
});
