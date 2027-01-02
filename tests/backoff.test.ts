import { describe, expect, it } from "vitest";
import {
  isAccountDueForSync,
  isPermanentAuthError,
  isTransientNetworkError,
} from "@/lib/mail/backoff";

describe("worker sync scheduling & error backoff", () => {
  const baseNow = new Date("2026-12-27T12:00:00Z").getTime();

  it("never schedules paused accounts", () => {
    expect(
      isAccountDueForSync(
        {
          status: "paused",
          syncIntervalSec: 60,
          lastSyncAt: null,
          updatedAt: null,
          lastError: null,
        },
        baseNow,
      ),
    ).toBe(false);
  });

  it("schedules active accounts based on syncIntervalSec and lastSyncAt", () => {
    expect(
      isAccountDueForSync(
        {
          status: "active",
          syncIntervalSec: 120,
          lastSyncAt: new Date(baseNow - 60_000),
          updatedAt: new Date(baseNow - 60_000),
          lastError: null,
        },
        baseNow,
      ),
    ).toBe(false);

    expect(
      isAccountDueForSync(
        {
          status: "active",
          syncIntervalSec: 120,
          lastSyncAt: new Date(baseNow - 125_000),
          updatedAt: new Date(baseNow - 125_000),
          lastError: null,
        },
        baseNow,
      ),
    ).toBe(true);
  });

  it("backs off transient errors for 2 minutes using updatedAt even when lastSyncAt is null", () => {
    expect(
      isAccountDueForSync(
        {
          status: "error",
          syncIntervalSec: 60,
          lastSyncAt: null,
          updatedAt: new Date(baseNow - 30_000),
          lastError: "ETIMEDOUT connecting to host",
        },
        baseNow,
      ),
    ).toBe(false);

    expect(
      isAccountDueForSync(
        {
          status: "error",
          syncIntervalSec: 60,
          lastSyncAt: null,
          updatedAt: new Date(baseNow - 130_000),
          lastError: "ETIMEDOUT connecting to host",
        },
        baseNow,
      ),
    ).toBe(true);
  });

  it("holds permanent auth/permission errors until reauthorization", () => {
    expect(isPermanentAuthError("Insufficient Permission")).toBe(true);
    expect(isPermanentAuthError("Gmail 权限不足（未授予邮件读取/管理权限）")).toBe(true);
    expect(isPermanentAuthError("invalid_grant")).toBe(true);
    expect(isPermanentAuthError("ETIMEDOUT")).toBe(false);

    expect(
      isAccountDueForSync(
        {
          status: "error",
          syncIntervalSec: 60,
          lastSyncAt: null,
          updatedAt: new Date(baseNow - 5 * 60_000),
          lastError: "Insufficient Permission",
        },
        baseNow,
      ),
    ).toBe(false);

    expect(
      isAccountDueForSync(
        {
          status: "error",
          syncIntervalSec: 60,
          lastSyncAt: null,
          updatedAt: new Date(baseNow - 16 * 60_000),
          lastError: "Insufficient Permission",
        },
        baseNow,
      ),
    ).toBe(false);
  });

  it("classifies transient network errors without confusing auth errors", () => {
    expect(isTransientNetworkError("Failed to establish connection in required time")).toBe(true);
    expect(isTransientNetworkError("read ECONNRESET")).toBe(true);
    expect(isTransientNetworkError("ETIMEDOUT")).toBe(true);
    expect(isTransientNetworkError("invalid_grant")).toBe(false);
    expect(isTransientNetworkError("Insufficient Permission")).toBe(false);
    expect(isTransientNetworkError(null)).toBe(false);
  });
});
