// Preload only in disposable worker processes. Keep the actual heartbeat,
// queue, provider policy, advisory locks and IMAP client unchanged.
const fs = require("node:fs/promises");
const { join, basename } = require("node:path");
const { syncBuiltinESMExports } = require("node:module");
const url = new URL(process.env.DATABASE_URL);
if (
  !["127.0.0.1", "[::1]"].includes(url.hostname) ||
  !/^\/mailhub_qa_[a-f0-9]{32}$/.test(url.pathname) ||
  !/^mailhub-integration-[\w-]+$/.test(basename(process.env.DATA_DIR))
) {
  throw new Error("Isolated database and temp directory required");
}
const read = fs.readFile;
fs.readFile = async (path, ...args) => {
  if (path === "/proc/pressure/cpu" && process.env.MAILHUB_TEST_BUSY === "1") {
    const pressure = await read(join(process.env.DATA_DIR, "cpu"), "utf8");
    return "some avg10=" + pressure + " avg60=0.00 avg300=0.00 total=1\n";
  }
  if (
    typeof path === "string" &&
    (/^\/proc\/(?:pressure\/|meminfo)/.test(path) ||
      /^\/sys\/fs\/cgroup\/(?:cpu|io|memory)\./.test(path))
  )
    return "";
  return read(path, ...args);
};
syncBuiltinESMExports();
