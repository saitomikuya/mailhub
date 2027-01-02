import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

let poolInstance: Pool | null = null;
let lockPool: Pool | null = null;
let dbInstance: NodePgDatabase<typeof schema> | null = null;

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL environment variable is not set");
  }
  return url;
}

export function getPool(): Pool {
  if (!poolInstance) {
    poolInstance = new Pool({
      connectionString: getDatabaseUrl(),
      max: Number(process.env.PG_POOL_MAX ?? 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
    poolInstance.on("error", (err) => {
      console.error("[pg-pool] unexpected error on idle client:", err.message);
    });
  }
  return poolInstance;
}

export function getDb(): NodePgDatabase<typeof schema> {
  if (!dbInstance) {
    dbInstance = drizzle(getPool(), { schema });
  }
  return dbInstance;
}

export type AccountLock = <T>(id: string, action: () => Promise<T>) => Promise<T | null>;

export async function withAccountLock<T>(
  accountId: string,
  task: () => Promise<T>,
  providerTask = false,
): Promise<T | null> {
  return withLockSession(providerTask ? "provider" : "account", (lock) => lock(accountId, task));
}

// Reserve provider capacity BEFORE claiming a job. Otherwise idle peers
// continuously claim, fail to acquire capacity, and reschedule the whole queue.
export function withSyncSlot<T>(task: (lock: AccountLock) => Promise<T>) {
  return withLockSession("sync", task);
}

// Use one dedicated connection for both locks so provider work never holds
// connections needed for application queries or waits for a second lock client.
async function withLockSession<T>(
  kind: "account" | "provider" | "sync",
  task: (lock: AccountLock) => Promise<T>,
): Promise<T | null> {
  if (!lockPool) {
    lockPool = new Pool({
      connectionString: getDatabaseUrl(),
      max: 4,
      idleTimeoutMillis: 15_000,
      connectionTimeoutMillis: 60_000,
      allowExitOnIdle: true,
    });
    lockPool.on("error", (err) => console.error("[pg-lock]", err.message));
  }
  const client = await lockPool.connect();
  let slot: number | undefined;
  let locked: string | undefined;
  let failed = false;
  const onError = () => {
    failed = true;
  };
  client.on("error", onError);
  try {
    if (kind !== "account") {
      // All workers, IDLE handshakes and flag writes compete for the same
      // numbered slots. Expired heartbeats cannot pin a reduced budget.
      const result = await client.query(
        `select i from generate_series(1,case when $1::boolean or exists (
            select 1 from mail_sync_jobs where state='queued' and ready_at<=now()
          ) then (select least(4,greatest(1,coalesce(min(provider_limit),4)))::int
          from mail_worker where seen_at>now()-interval '55 seconds') else 0 end) i
          where pg_try_advisory_lock(38117,i) limit 1`,
        [kind === "provider"],
      );
      slot = result.rows[0]?.i;
      if (!slot) return null;
    }
    let attempted = false;
    return await task(async (id, action) => {
      if (attempted || failed) return null;
      attempted = true;
      const key = "account:" + id;
      const { rows } = await client.query(
        "select pg_try_advisory_lock(hashtextextended($1, 0)) as ok",
        [key],
      );
      if (!rows[0].ok) return null;
      locked = key;
      return action();
    });
  } finally {
    if (locked && !failed) {
      await client
        .query("select pg_advisory_unlock(hashtextextended($1, 0))", [locked])
        .catch(() => {
          failed = true;
        });
    }
    if (slot && !failed)
      await client.query("select pg_advisory_unlock(38117,$1)", [slot]).catch(() => {
        failed = true;
      });
    client.off("error", onError);
    client.release(failed);
  }
}

export async function closeDb(): Promise<void> {
  if (lockPool) {
    const pool = lockPool;
    lockPool = null;
    await pool.end();
  }
  if (poolInstance) {
    const p = poolInstance;
    poolInstance = null;
    dbInstance = null;
    await p.end();
  }
}
