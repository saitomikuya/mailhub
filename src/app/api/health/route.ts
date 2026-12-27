import { NextResponse } from "next/server";
import { getPool } from "@/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const pool = getPool();
    await pool.query("SELECT 1");
    return NextResponse.json({
      ok: true,
      db: "ok",
      uptimeSec: Math.floor(process.uptime()),
    });
  } catch (err) {
    console.error("[health] db check failed:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { ok: false, db: "error" },
      { status: 503 },
    );
  }
}
