import { NextResponse } from "next/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { emailFilters, emailWhere } from "@/lib/email-filters";
import { getDb } from "@/db";
import { publishEvent } from "@/db/pubsub";
import { accounts, emails } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, inboxView, jsonError, RequestError } from "@/lib/http";
import { issueIntent, matchesIntent } from "@/lib/intent";
import { saveEmailFlags } from "@/lib/mail/flags";
import type { EmailFlagPatch } from "@/lib/mail/types";

export const dynamic = "force-dynamic";

const bulkSchema = emailFilters
  .extend({
    action: z.enum(["markRead", "markUnread", "star", "unstar", "delete", "markAllRead"]),
    expected: z.number().int().nonnegative().optional(),
    ids: z.array(z.string().uuid()).min(1).max(200).optional(),
    revisions: z
      .array(z.string().regex(/^\d{1,12}$/))
      .max(200)
      .optional(),
    preview: z.boolean().optional(),
    proof: z.string().max(1024).optional(),
  })
  .strict();

const conflict = () => new RequestError("邮件或范围已变化，请刷新后重新确认", 409);

export async function POST(request: Request) {
  try {
    const { sessionId } = await requireAdmin();
    const parsed = bulkSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError("请选择有效的邮件和操作");
    const { action, ids, revisions, expected, preview, proof, ...filters } = parsed.data;
    const all = action === "markAllRead";
    if (all ? ids || revisions : !ids) return jsonError("请核对操作范围");
    if (revisions && revisions.length !== ids?.length) throw conflict();
    const selected = [...new Set(ids)];
    const where = all
      ? emailWhere({ ...filters, unreadOnly: true })
      : and(emailWhere(filters), inArray(emails.id, selected))!;
    const db = getDb();

    // The confirmation and the update use the same repeatable-read snapshot.
    // Include the tuple version and remote-write eligibility, not just a count.
    const snapshot = async (tx: Pick<typeof db, "select">) => {
      const [row] = await tx
        .select({
          affected: sql<number>`count(*)::int`,
          fingerprint: sql<string>`encode(sha256(convert_to(string_agg(
          concat_ws('/', emails.id, emails.xmin, emails.account_id, accounts.status, accounts.provider),
          ',' order by emails.id), 'UTF8')), 'hex')`,
          remote: sql<number>`count(*) filter (where accounts.status <> 'paused'
          and accounts.provider not in ('cloudflare_domain','forward_virtual')
          and emails.remote_id not like 'cf:%')::int`,
          versions: revisions
            ? sql<Record<string, string>>`jsonb_object_agg(emails.id, emails.xmin::text)`
            : sql<null>`null`,
        })
        .from(emails)
        .innerJoin(accounts, eq(accounts.id, emails.accountId))
        .where(where);
      if (
        !row.affected ||
        (!all && row.affected !== selected.length) ||
        (expected != null && expected !== row.affected) ||
        revisions?.some((revision, i) => row.versions?.[ids![i]] !== revision)
      )
        throw conflict();
      return {
        affected: row.affected,
        remote: all ? 0 : row.remote,
        identity: [action, filters, row.affected, row.fingerprint],
      };
    };

    if (preview) {
      const { affected, remote, identity } = await snapshot(db);
      return NextResponse.json({
        affected,
        remote,
        proof: issueIntent("bulk", sessionId, identity),
      });
    }
    if (!proof) throw conflict();
    const verify = async (tx: Pick<typeof db, "select">) => {
      if (!matchesIntent("bulk", sessionId, (await snapshot(tx)).identity, proof)) throw conflict();
    };
    if (all) {
      const affected = await db.transaction(
        async (tx) => {
          await verify(tx);
          const result = await tx.update(emails).set({ isRead: true }).where(where);
          return result.rowCount ?? 0;
        },
        { isolationLevel: "repeatable read" },
      );
      if (affected) await publishEvent("flags_changed", { view: inboxView(request) });
      return NextResponse.json({ ok: true, affected, localOnly: true, queued: 0 });
    }
    const patch: EmailFlagPatch =
      action === "delete"
        ? { isDeleted: true }
        : action === "star" || action === "unstar"
          ? { isStarred: action === "star" }
          : { isRead: action === "markRead" };
    const result = await saveEmailFlags(selected, patch, inboxView(request), verify);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleApiError(err);
  }
}
