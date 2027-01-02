import { sql } from "drizzle-orm";
import { getDb, getPool } from "@/db";
import { RequestError } from "./http";

// Leave room in the pool for readers, public pages and health checks.
// A disconnected client is removed from the waiting list immediately.
const slots = Math.min(2, Math.max(1, Math.floor((Number(process.env.PG_POOL_MAX) || 10) / 4)));
let active = 0;
const queue = new Set<() => void>();
const expired = () => new RequestError("搜索已取消", 408);
const busy = () => new RequestError("搜索较多，请稍后重试", 503);

async function acquire(signal?: AbortSignal) {
  if (signal?.aborted) throw expired();
  if (active < slots) {
    active++;
    return;
  }
  if (queue.size >= 24) throw busy();
  await new Promise<void>((resolve, reject) => {
    const finish = (reason?: RequestError) => {
      clearTimeout(timer);
      queue.delete(resume);
      signal?.removeEventListener("abort", cancel);
      if (reason) reject(reason);
      else resolve();
    };
    const cancel = () => finish(expired());
    const resume = () => finish();
    const timer = setTimeout(() => finish(busy()), 5000);
    signal?.addEventListener("abort", cancel, { once: true });
    queue.add(resume);
  });
}

type Reader = Pick<ReturnType<typeof getDb>, "select" | "selectDistinct">;

export async function withSearchSlot<T>(run: (db: Reader) => Promise<T>, signal?: AbortSignal) {
  await acquire(signal);
  try {
    if (signal?.aborted) throw expired();
    return await getDb().transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '4s'`);
        if (!signal || slots === 1) return run(tx);
        const processId = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
        const pid = processId.rows[0].pid;
        let stopping: Promise<unknown> | undefined;
        const cancel = () => {
          // Keep the transaction's connection checked out until cancellation
          // has completed, so another request can never inherit this signal.
          const pool = getPool();
          if (pool.idleCount > 0 || pool.totalCount < (pool.options.max ?? 10))
            stopping = pool
              .query("SELECT pg_cancel_backend($1) WHERE $1 <> pg_backend_pid()", [pid])
              .catch(() => null);
        };
        if (signal.aborted) throw expired();
        signal.addEventListener("abort", cancel, { once: true });
        try {
          return await run(tx);
        } finally {
          signal.removeEventListener("abort", cancel);
          await stopping;
        }
      },
      { accessMode: "read only" },
    );
  } finally {
    const next = queue.values().next().value;
    if (next) next();
    else active--;
  }
}
