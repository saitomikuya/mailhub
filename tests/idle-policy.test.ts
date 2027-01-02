import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "@/lib/mail/provider-policy";
import { admitIdle } from "@/worker/admit-idle";

const mock = vi.hoisted(() => ({
  read: vi.fn(),
  lock: vi.fn(),
  failure: vi.fn(),
  credentials: vi.fn(),
}));
vi.mock("@/db", () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: mock.read }) }) }),
  withAccountLock: mock.lock,
}));
vi.mock("@/lib/mail/sync", () => ({
  credentialGuard: () => ({ context: { account: "fixture" }, credentials: () => "current" }),
  decodeCredentials: mock.credentials,
  providerFailure: mock.failure,
}));

const target = {
  id: "fixture",
  credentials: {
    type: "imap",
    host: "127.0.0.1",
    port: 1143,
    secure: false,
    username: "local",
    authMode: "password",
  },
} as const;
const box = { status: "active", pending: false, credentialsEnc: "current" };

describe("IDLE admission and provider cooldown", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.lock.mockImplementation((_, task) => task());
    mock.read.mockResolvedValue([box]);
    mock.credentials.mockReturnValue(target.credentials);
  });

  it("waits for a free lock and the pending poll, then connects once", async () => {
    const connect = vi.fn();
    mock.lock.mockResolvedValueOnce(null);
    mock.read.mockResolvedValueOnce([{ ...box, pending: true }]);
    expect(await admitIdle(target, connect)).toBe("busy");
    expect(await admitIdle(target, connect)).toBe("busy");
    expect(connect).not.toHaveBeenCalled();
    expect(await admitIdle(target, connect)).toBeUndefined();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(mock.lock).toHaveBeenCalledWith(target.id, expect.any(Function), true);
  });

  it("never changes the polling schedule for a local budget deferral", async () => {
    const defer = new ProviderError("budget", undefined, new Date(Date.now() + 500), false, true);
    expect(await admitIdle(target, vi.fn().mockRejectedValue(defer))).toBe("busy");
    expect(mock.failure).not.toHaveBeenCalled();
  });

  it("persists a real provider rejection and leaves retries to the provider policy", async () => {
    const error = new ProviderError("too many requests", 429, new Date(Date.now() + 300000));
    const connect = vi.fn().mockRejectedValue(error);
    await expect(admitIdle(target, connect)).rejects.toBe(error);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(mock.failure).toHaveBeenCalledWith(target.id, "current", error, "idle");
  });

  it("checks status, credentials and cooldown again before logging in", async () => {
    const connect = vi.fn();
    for (const update of [
      { status: "paused", pending: true },
      { authBlocked: true },
      { lastError: "AUTHENTICATIONFAILED" },
      { retryAt: new Date(Date.now() + 300000) },
    ]) {
      mock.read.mockResolvedValueOnce([{ ...box, ...update }]);
      expect(await admitIdle(target, connect)).toBeUndefined();
    }
    mock.credentials.mockReturnValueOnce({ ...target.credentials, username: "changed" });
    expect(await admitIdle(target, connect)).toBeUndefined();
    expect(connect).not.toHaveBeenCalled();
    expect(mock.failure).not.toHaveBeenCalled();
  });
});
