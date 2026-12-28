import { NextResponse } from "next/server";
import { and, ne, notInArray } from "drizzle-orm";
import { getDb } from "@/db";
import { accounts } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError } from "@/lib/http";
import { syncAccount } from "@/lib/mail/sync";
import { PASSIVE_PROVIDERS } from "@/lib/mail/providers";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    await requireAdmin();
    const db = getDb();

    const rows = await db
      .select({
        id: accounts.id,
        email: accounts.email,
      })
      .from(accounts)
      .where(and(ne(accounts.status, "paused"), notInArray(accounts.provider, [...PASSIVE_PROVIDERS])));

    if (rows.length === 0) {
      return NextResponse.json({
        ok: true,
        total: 0,
        succeeded: 0,
        failed: 0,
        fetched: 0,
        inserted: 0,
        errors: [],
      });
    }

    let busy = 0;
    let succeeded = 0;
    let failed = 0;
    let fetched = 0;
    let inserted = 0;
    const errors: Array<{ email: string; error: string }> = [];

    const CONCURRENCY = 6;
    const PER_ACCOUNT_TIMEOUT_MS = 25_000;
    let idx = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, rows.length) }, async () => {
      while (idx < rows.length) {
        const current = idx;
        idx += 1;
        const acc = rows[current];
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        try {
          const res = await Promise.race([
            syncAccount(acc.id),
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(() => reject(new Error("同步超时")), PER_ACCOUNT_TIMEOUT_MS);
            }),
          ]);
          if (res.busy || res.paused) {
            busy += 1;
            continue;
          }
          succeeded += 1;
          fetched += res.fetched;
          inserted += res.inserted;
        } catch (err) {
          failed += 1;
          errors.push({
            email: acc.email,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          if (timeoutHandle) clearTimeout(timeoutHandle);
        }
      }
    });

    await Promise.allSettled(workers);

    return NextResponse.json({
      ok: true,
      total: rows.length,
      busy,
      succeeded,
      failed,
      fetched,
      inserted,
      errors,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
