// Bounded CPU, resident memory and scratch-file competition for the local
// integration harness. No external connections and no paths outside the lab.
import { workerData, parentPort } from "node:worker_threads";
import { basename, join } from "node:path";
import { openSync, writeSync, fdatasyncSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

if (!parentPort || !/^mailhub-integration-[\w-]+$/.test(basename(workerData))) {
  throw new Error("Isolated integration directory required");
}
const pages = Buffer.alloc(48 * 1024 * 1024, 1);
const fd = openSync(join(workerData, "synthetic-load"), "wx", 0o600);
parentPort.postMessage("ready");
let i = 0;
for (;;) {
  // About half a core, at most 4 MiB on disk with a 128 KiB write per tick.
  const until = performance.now() + 42;
  do {
    const off = (i++ % 12288) * 4096;
    pages[off] = (pages[off] + pages[(off + 4096) % pages.length]) & 255;
  } while (performance.now() < until);
  writeSync(fd, pages, 0, 131072, (i % 32) * 131072);
  fdatasyncSync(fd);
  await delay(48);
}
