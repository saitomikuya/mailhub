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

// Session-level locks must not occupy connections needed for the actual queries.
// This also caps provider concurrency across manual sync, refresh and worker jobs.
export async function withAccountLock<T>(
  accountId: string,
  task: () => Promise<T>,
  providerTask = false,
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
  let locked = false;
  let failed = false;
  const onError = () => {
    failed = true;
  };
  client.on("error", onError);
  try {
    if (providerTask) {
      const result = await client.query(
        "select i from generate_series(1,4) i where pg_try_advisory_lock(38117,i) limit 1",
      );
      slot = result.rows[0]?.i;
      if (!slot) return null;
    }
    const { rows } = await client.query(
      "select pg_try_advisory_lock(hashtextextended($1, 0)) as ok",
      ["account:" + accountId],
    );
    locked = rows[0].ok;
    if (!locked) return null;
    return await task();
  } finally {
    if (locked && !failed) {
      await client
        .query("select pg_advisory_unlock(hashtextextended($1, 0))", ["account:" + accountId])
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
