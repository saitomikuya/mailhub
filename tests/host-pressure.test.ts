import { describe, expect, it } from "vitest";
import {
  CapacityControl,
  capacityFor,
  configuredLimit,
  sampleHost,
  stallPercent,
} from "@/lib/mail/host-pressure";

const ok = { cpu: 0, io: 0, memory: 0 };
const probe = (files: Record<string, string>) => async (path: string) => {
  if (Object.hasOwn(files, path)) return files[path];
  throw new Error("unavailable");
};
const psi = (n: number) =>
  "some avg10=" + n + " avg60=50 avg300=20 total=123\nfull avg10=6.1 avg60=4\n";
describe("adaptive background capacity", () => {
  it("uses avg10 some, accepts missing host metrics and rejects malformed input", async () => {
    expect(stallPercent(psi(34.7))).toBe(34.7);
    for (const data of ["", psi(104), psi(-1), "full avg10=5.3", "some avg10=15ms"])
      expect(stallPercent(data)).toBe(0);
    expect(await sampleHost(probe({}))).toEqual(ok);
  });
  it("uses the higher stall reading of this cgroup and the host", async () => {
    expect(
      await sampleHost(
        probe({
          "/proc/pressure/cpu": psi(21),
          "/sys/fs/cgroup/cpu.pressure": psi(8),
          "/proc/pressure/io": psi(0),
          "/sys/fs/cgroup/io.pressure": psi(14),
          "/sys/fs/cgroup/memory.pressure": psi(1.1),
        }),
      ),
    ).toEqual({ cpu: 21, io: 14, memory: 1 });
  });
  it("respects low available RAM and discounts inactive file pages", async () => {
    const host = (kb: number) =>
      probe({ "/proc/meminfo": "MemTotal: 4000000 kB\nMemAvailable: " + kb + " kB" });
    expect((await sampleHost(host(170000))).memory).toBe(2);
    expect((await sampleHost(host(320000))).memory).toBe(1);
    const limit = (inactive: number, max = "100000") =>
      probe({
        "/sys/fs/cgroup/memory.max": max,
        "/sys/fs/cgroup/memory.current": "98000",
        "/sys/fs/cgroup/memory.stat": "anon 321\ninactive_file " + inactive + "\nfile 542",
      });
    expect((await sampleHost(limit(0))).memory).toBe(2);
    expect((await sampleHost(limit(9000))).memory).toBe(1);
    expect((await sampleHost(limit(19000))).memory).toBe(0);
    expect((await sampleHost(limit(0, "max"))).memory).toBe(0);
  });
  it("chooses the most restrictive host, provider or pool signal", () => {
    expect(capacityFor(ok)).toEqual({ limit: 4, reason: null });
    for (const [key, mild, severe, reason] of [
      ["cpu", 15, 35, "cpu"],
      ["io", 8, 20, "io"],
      ["memory", 1, 2, "memory"],
      ["dbWait", 3, 6, "database"],
    ] as const) {
      expect(capacityFor({ ...ok, [key]: mild })).toEqual({ limit: 2, reason });
      expect(capacityFor({ ...ok, [key]: severe, limited: 3 })).toEqual({ limit: 1, reason });
    }
    expect(capacityFor({ ...ok, freeBytes: 511 * 1024 * 1024 })).toEqual({
      limit: 1,
      reason: "disk",
    });
    expect(capacityFor({ ...ok, limited: 3 })).toEqual({ limit: 2, reason: "provider" });
    expect(capacityFor({ ...ok, limited: 2, freeBytes: null }).limit).toBe(4);
  });
  it("cuts immediately and requires consecutive improvements per step", () => {
    const ctl = new CapacityControl();
    const busy = { ...ok, cpu: 46 };
    const caps = [ok, busy, ok, busy, ok, ok, ok, ok].map((m) => ctl.update(m, 4).limit);
    expect(caps).toEqual([4, 1, 1, 1, 1, 2, 2, 4]);
    expect(ctl.update(ok, 1)).toEqual({ limit: 1, reason: "configured" });
    expect(ctl.update(ok, 3)).toEqual({ limit: 1, reason: "recovering" });
    expect(ctl.update(ok, 3).limit).toBe(2);
    expect(ctl.update(ok, 3).limit).toBe(2);
    expect(ctl.update(ok, 3)).toEqual({ limit: 3, reason: "configured" });
    for (const s of ["-1", "0", "5", "2.5", "", "NaN", "invalid"])
      expect(configuredLimit(s)).toBe(4);
    expect(configuredLimit("2")).toBe(2);
  });
});
