import { readFile } from "node:fs/promises";

export type PressureReason =
  | "memory"
  | "disk"
  | "io"
  | "cpu"
  | "database"
  | "provider"
  | "recovering"
  | "configured";
export type Capacity = { limit: number; reason: PressureReason | null };

type Probe = (path: string) => Promise<string>;
const read: Probe = (path) => readFile(path, "utf8");
const mib = 1024 * 1024;

export function stallPercent(data: string) {
  const match = /^some\s+avg10=(\d+(?:\.\d+)?)(?:\s|$)/m.exec(data);
  return match && Number(match[1]) <= 100 ? Number(match[1]) : 0;
}

// PSI describes time spent waiting, not how much CPU or RAM is in use.
// Look at both the host and this container. Missing Linux files are optional.
export async function sampleHost(probe: Probe = read) {
  const get = (path: string) => probe(path).catch(() => "");
  const pressure = async (resource: string) => {
    const files = await Promise.all([
      get("/proc/pressure/" + resource),
      get("/sys/fs/cgroup/" + resource + ".pressure"),
    ]);
    return Math.max(...files.map(stallPercent));
  };
  const [cpu, io, memory, meminfo, max, current, stat] = await Promise.all([
    pressure("cpu"),
    pressure("io"),
    pressure("memory"),
    get("/proc/meminfo"),
    get("/sys/fs/cgroup/memory.max"),
    get("/sys/fs/cgroup/memory.current"),
    get("/sys/fs/cgroup/memory.stat"),
  ]);
  const total = Number(/^MemTotal:\s+(\d+) kB/m.exec(meminfo)?.[1]) * 1024;
  const available = Number(/^MemAvailable:\s+(\d+) kB/m.exec(meminfo)?.[1]) * 1024;
  const maxBytes = Number(max);
  const inactive = Number(/^inactive_file\s+(\d+)$/m.exec(stat)?.[1] ?? 0);
  const used = Math.max(0, Number(current) - inactive);
  const ratio =
    Number.isFinite(maxBytes) && maxBytes > 0 && Number.isFinite(used) ? used / maxBytes : 0;
  const low = (fraction: number, mb: number) =>
    total > 0 && available < Math.min(total * fraction, mb * mib);
  const severe = memory >= 5 || ratio >= 0.93 || low(0.05, 192);
  const tight = memory >= 1 || ratio >= 0.84 || low(0.1, 384);
  return { cpu, io, memory: severe ? 2 : tight ? 1 : 0 };
}

type Metrics = Awaited<ReturnType<typeof sampleHost>> & {
  dbWait?: number;
  limited?: number;
  freeBytes?: number | null;
};
export function capacityFor(m: Metrics): Capacity {
  if (m.freeBytes != null && m.freeBytes < 512 * mib) return { limit: 1, reason: "disk" };
  if (m.memory >= 2) return { limit: 1, reason: "memory" };
  if (m.io >= 20) return { limit: 1, reason: "io" };
  if (m.cpu >= 35) return { limit: 1, reason: "cpu" };
  if ((m.dbWait ?? 0) >= 6) return { limit: 1, reason: "database" };
  if (m.memory) return { limit: 2, reason: "memory" };
  if (m.io >= 8) return { limit: 2, reason: "io" };
  if (m.cpu >= 15) return { limit: 2, reason: "cpu" };
  if ((m.dbWait ?? 0) > 2) return { limit: 2, reason: "database" };
  if ((m.limited ?? 0) >= 3) return { limit: 2, reason: "provider" };
  return { limit: 4, reason: null };
}

export function configuredLimit(value = process.env.WORKER_MAX_PARALLEL) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : 4;
}

// Slow admission immediately, but require two consecutive better samples
// before raising capacity. In-flight operations always finish normally.
export class CapacityControl {
  private improved = 0;
  private limit = 4;
  update(metrics: Metrics, max = configuredLimit()): Capacity {
    const target = capacityFor(metrics);
    if (target.limit > max) {
      target.limit = max;
      target.reason = "configured";
    }
    if (target.limit <= this.limit) {
      this.improved = 0;
      this.limit = target.limit;
      return target;
    }
    if (++this.improved >= 2) {
      this.improved = 0;
      this.limit = Math.min(this.limit * 2, target.limit);
    }
    return this.limit < target.limit ? { limit: this.limit, reason: "recovering" } : target;
  }
}
