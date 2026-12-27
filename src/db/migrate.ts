import fs from "node:fs";
import path from "node:path";
import { getPool, closeDb } from "./index";

export async function runMigrations(): Promise<void> {
  const pool = getPool();
  const candidates = [
    path.resolve(process.cwd(), "drizzle", "0000_initial.sql"),
    path.resolve(__dirname, "..", "..", "drizzle", "0000_initial.sql"),
  ];
  const sqlPath = candidates.find((p) => fs.existsSync(p));
  if (!sqlPath) {
    throw new Error(`Migration SQL file not found. Checked: ${candidates.join(", ")}`);
  }
  const sql = fs.readFileSync(sqlPath, "utf8");
  // Web and worker may start at the same time on a fresh installation.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('mailhub-migration'))");
    await client.query(sql);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  console.log("[migrate] database schema ensured successfully");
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
