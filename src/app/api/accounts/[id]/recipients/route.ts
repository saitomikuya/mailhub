import { NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { emails } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { deliveryAddress } from "@/lib/email-filters";
import { handleApiError, isValidUuid, jsonError } from "@/lib/http";
import { withSearchSlot } from "@/lib/mail-search";

export const dynamic = "force-dynamic";

const size = 50;
const probe = 256;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的账户 ID", 400);
    const prefix = new URL(request.url).searchParams.get("prefix")?.trim().toLowerCase() || "";
    if (prefix.length > 254) return jsonError("地址过长", 400);
    const scope = and(eq(emails.accountId, id), eq(emails.isDeleted, false));
    const addr = deliveryAddress();

    if (prefix.length >= 2) {
      // Suggestions can search beyond the 50 most recent addresses. Exact
      // selection and bulk actions still use the normal email filter.
      const literal = prefix.replace(/[\\%_]/g, "\\$&") + "%";
      const items = await withSearchSlot(
        (db) =>
          db
            .selectDistinct({ recipient: addr })
            .from(emails)
            .where(and(scope, sql`${addr} like ${literal}`))
            .orderBy(addr)
            .limit(size),
        request.signal,
      );
      return NextResponse.json({ recipients: items.map((r) => r.recipient) });
    }

    // Stop after the newest index entries when they already yield 50
    // addresses. A concentrated mailbox may need a full, fresh snapshot.
    const db = getDb();
    const recent = await db
      .select({ recipient: addr })
      .from(emails)
      .where(scope)
      .orderBy(desc(emails.receivedAt), desc(emails.id))
      .limit(probe);
    const distinct = [...new Set(recent.map((r) => r.recipient).filter(Boolean))];
    if (recent.length < probe || distinct.length >= size)
      return NextResponse.json({ recipients: distinct.slice(0, size) });

    const latest = db
      .selectDistinctOn([addr], {
        recipient: addr.as("recipient"),
        at: emails.receivedAt,
        id: emails.id,
      })
      .from(emails)
      .where(and(scope, sql`${addr} <> ''`))
      .orderBy(addr, desc(emails.receivedAt), desc(emails.id))
      .as("latest");
    const rows = await db
      .select({ recipient: latest.recipient })
      .from(latest)
      .orderBy(desc(latest.at), desc(latest.id))
      .limit(size);
    return NextResponse.json({ recipients: rows.map((r) => r.recipient) });
  } catch (err) {
    return handleApiError(err);
  }
}
