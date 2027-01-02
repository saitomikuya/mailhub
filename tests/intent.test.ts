import { describe, expect, it, vi } from "vitest";
import { issueIntent, matchesIntent } from "@/lib/intent";

describe("short-lived confirmations", () => {
  it("binds the action, selection and session", () => {
    const snapshot = { scope: "work", action: "delete", ids: ["a", "c"] };
    const proof = issueIntent("bulk", "owner", snapshot);
    expect(matchesIntent("bulk", "owner", snapshot, proof)).toBe(true);
    expect(matchesIntent("bulk", "owner", { ...snapshot, ids: ["b", "c"] }, proof)).toBe(false);
    expect(matchesIntent("bulk", "owner", { ...snapshot, action: "star" }, proof)).toBe(false);
    expect(matchesIntent("import", "owner", snapshot, proof)).toBe(false);
    expect(matchesIntent("bulk", "other", snapshot, proof)).toBe(false);
    expect(matchesIntent("bulk", "owner", snapshot, proof + "x")).toBe(false);
  });

  it("expires even if no rows have changed", () => {
    vi.useFakeTimers();
    try {
      const proof = issueIntent("bulk", "owner", 7);
      vi.advanceTimersByTime(120_001);
      expect(matchesIntent("bulk", "owner", 7, proof)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
