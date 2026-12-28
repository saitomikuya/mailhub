import fs from "node:fs";
import path from "node:path";
import { getPool, closeDb } from "./index";
import { ensureDerivedEmailDataFresh } from "./refresh-derived";

export async function runMigrations(): Promise<void> {
  const pool = getPool();
  const candidates = [
    path.resolve(process.cwd(), "drizzle"),
    path.resolve(__dirname, "..", "..", "drizzle"),
  ];
  const drizzleDir = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isDirectory());
  if (!drizzleDir) {
    throw new Error(`Migration directory not found. Checked: ${candidates.join(", ")}`);
  }
  const files = fs
    .readdirSync(drizzleDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
  if (!files.length) {
    throw new Error(`No migration SQL files found in: ${drizzleDir}`);
  }
  // Web and worker may start at the same time on a fresh installation.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('mailhub-migration'))");
    for (const file of files) {
      const sql = fs.readFileSync(path.join(drizzleDir, file), "utf8");
      await client.query(sql);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  console.log("[migrate] database schema ensured successfully");
  // Backfill derived snippet / sanitized extractedData once per version under an advisory lock.
  const backfillClient = await pool.connect();
  try {
    await backfillClient.query("SELECT pg_advisory_lock(hashtext('mailhub-derived-refresh'))");
    await ensureDerivedEmailDataFresh();
  } finally {
    await backfillClient
      .query("SELECT pg_advisory_unlock(hashtext('mailhub-derived-refresh'))")
      .catch(() => undefined);
    backfillClient.release();
  }
}

if (typeof require !== "undefined" && require.main === module) {
  runMigrations()
    .then(async () => {
      await closeDb();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("[migrate] failed:", err);
      await closeDb();
      process.exit(1);
    });
}
