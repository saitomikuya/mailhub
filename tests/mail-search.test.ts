import { afterEach, describe, expect, it, vi } from "vitest";
import { setImmediate as tick } from "node:timers/promises";

const { probe } = vi.hoisted(() => ({ probe: vi.fn() }));
vi.mock("@/lib/mail/host-pressure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mail/host-pressure")>()),
  sampleHost: probe,
}));
vi.mock("@/db", () => ({
  getDb: () => ({
    transaction: (work: (tx: object) => unknown) =>
      work({ execute: async () => ({ rows: [{ pid: 1 }] }) }),
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  probe.mockReset();
  vi.resetModules();
});
const low = { cpu: 0, memory: 0, io: 0 };
const high = { ...low, io: 18 };

describe("search admission", () => {
  it("shares host samples and drains in order when capacity changes", async () => {
    vi.stubEnv("PG_POOL_MAX", "10");
    const { withSearchSlot } = await import("@/lib/mail-search");
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    probe.mockResolvedValueOnce(low).mockResolvedValueOnce(high).mockResolvedValueOnce(low);
    const started: number[] = [];
    const gates = Array.from({ length: 5 }, () => Promise.withResolvers<void>());
    const launch = (i: number) =>
      withSearchSlot(async () => {
        started.push(i);
        await gates[i].promise;
      });
    const pending = [launch(0), launch(1)];
    await tick();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(started).toEqual([0, 1]);
    now.mockReturnValue(17000);
    pending.push(launch(2), launch(3));
    await tick();
    gates[0].resolve();
    await tick();
    expect(started).toEqual([0, 1]);
    gates[1].resolve();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    now.mockReturnValue(33000);
    pending.push(launch(4));
    await tick();
    expect(started).toEqual([0, 1, 2, 3]);
    gates.forEach((g) => g.resolve());
    await Promise.all(pending);
    expect(started).toEqual([0, 1, 2, 3, 4]);
    expect(probe).toHaveBeenCalledTimes(3);
  });
  it("removes aborted waiters and releases capacity on error with a small pool", async () => {
    vi.stubEnv("PG_POOL_MAX", "4");
    const { withSearchSlot } = await import("@/lib/mail-search");
    const gate = Promise.withResolvers<void>();
    const wait = withSearchSlot(() => gate.promise);
    const action = vi.fn(async () => 1);
    const abort = new AbortController();
    const cancelled = withSearchSlot(action, abort.signal);
    await tick();
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({ status: 408 });
    expect(action).not.toHaveBeenCalled();
    gate.resolve();
    await wait;
    await expect(
      withSearchSlot(async () => {
        throw new Error("test");
      }),
    ).rejects.toThrow("test");
    await expect(withSearchSlot(action)).resolves.toBe(1);
    expect(probe).not.toHaveBeenCalled();
  });
});
