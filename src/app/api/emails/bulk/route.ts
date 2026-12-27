import { NextResponse } from "next/server";
import { z } from "zod";
import { emailFilters, emailWhere } from "@/lib/email-filters";
import { getDb } from "@/db";
import { publishEvent } from "@/db/pubsub";
import { emails } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, inboxView, jsonError, RequestError } from "@/lib/http";
import { saveEmailFlags } from "@/lib/mail/flags";
import type { EmailFlagPatch } from "@/lib/mail/types";

export const dynamic = "force-dynamic";

const bulkSchema = emailFilters
  .extend({
    action: z.enum(["markRead", "markUnread", "star", "unstar", "delete", "markAllRead"]),
    expected: z.number().int().nonnegative().optional(),
    ids: z.array(z.string().uuid()).max(200).optional(),
  })
  .strict();

export async function POST(request: Request) {
  try {
    await requireAdmin();
    const body = await request.json().catch(() => null);
    const parsed = bulkSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "参数错误", 400);
    }

    const { action, ids, expected, ...filters } = parsed.data;
    const db = getDb();

    if (action === "markAllRead") {
      if (ids) return jsonError("批量标记指定邮件请使用 markRead");
      // Keep the existing local-only behavior for this potentially large operation.
      const affected = await db.transaction(async (tx) => {
        const result = await tx
          .update(emails)
          .set({ isRead: true })
          .where(emailWhere({ ...filters, unreadOnly: true }));
        const changed = result.rowCount ?? 0;
        if (expected != null && expected !== changed) {
          throw new RequestError("未读数量发生变化，请重新确认", 409);
        }
        return changed;
      });
      if (affected) await publishEvent("flags_changed", { view: inboxView(request) });
      return NextResponse.json({ ok: true, affected, localOnly: true });
    }

    if (!ids || ids.length === 0) {
      return jsonError("请选择至少一封邮件", 400);
    }

    const uniqueIds = Array.from(new Set(ids));
    const patch: EmailFlagPatch =
      action === "markRead"
        ? { isRead: true }
        : action === "markUnread"
          ? { isRead: false }
          : action === "star"
            ? { isStarred: true }
            : action === "unstar"
              ? { isStarred: false }
              : { isDeleted: true };

    const result = await saveEmailFlags(uniqueIds, patch, inboxView(request));
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleApiError(err);
  }
}
