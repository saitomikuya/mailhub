import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImapIdleManager } from "@/lib/mail/imap";
import type { ImapCredentials } from "@/lib/mail/types";

const account = {
  id: "fixture",
  credentials: {
    type: "imap",
    host: "127.0.0.1",
    port: 1143,
    secure: false,
    username: "synthetic",
    authMode: "password",
  } satisfies ImapCredentials,
};

describe("local admission of IDLE handshakes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("preserves a waiting entry without duplicating it on reconciliation", async () => {
    const admit = vi
      .fn(async (): Promise<"busy" | void> => undefined)
      .mockResolvedValueOnce("busy")
      .mockResolvedValueOnce("busy");
    const idle = new ImapIdleManager(() => {}, admit);
    idle.reconcile([account]);
    await vi.advanceTimersByTimeAsync(1000);
    idle.reconcile([account]);
    await vi.advanceTimersByTimeAsync(1499);
    expect(admit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(admit).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60000);
    expect(admit).toHaveBeenCalledTimes(3);
  });

  it("stops locally queued attempts on pause, change of leader or shutdown", async () => {
    for (const shutdown of [false, true]) {
      const admit = vi.fn(async () => "busy" as const);
      const idle = new ImapIdleManager(() => {}, admit);
      idle.reconcile([account]);
      await vi.advanceTimersByTimeAsync(1000);
      if (shutdown) idle.stopAll();
      else idle.reconcile([]);
      await vi.advanceTimersByTimeAsync(60000);
      expect(admit).toHaveBeenCalledTimes(1);
      expect(idle.connected).toBe(0);
    }
  });

  it("bounds local contention and never retries a provider error or skipped account", async () => {
    for (const state of ["busy", "paused", "provider"]) {
      const admit = vi.fn(async () => {
        if (state === "provider") throw new Error("provider response");
        if (state === "busy") return "busy" as const;
      });
      const idle = new ImapIdleManager(() => {}, admit);
      idle.reconcile([account]);
      await vi.advanceTimersByTimeAsync(60000);
      expect(admit).toHaveBeenCalledTimes(state === "busy" ? 6 : 1);
      expect(idle.connected).toBe(0);
    }
  });
});
