import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb, withAccountLock } from "@/db";
import { accounts, emails } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { validateParent } from "@/lib/mail/accounts";
import { handleApiError, isValidUuid, jsonError, RequestError } from "@/lib/http";
import { publishEvent } from "@/db/pubsub";
import { deleteEmailFiles } from "@/lib/storage";

export const dynamic = "force-dynamic";

const patchAccountSchema = z.object({
  displayName: z.string().max(80).optional(),
  groupName: z.string().max(60).optional(),
  notes: z.string().max(300).optional(),
  isCatchAll: z.boolean().optional(),
  parentCatchAllId: z.string().uuid().nullable().optional(),
  syncIntervalSec: z.number().int().min(30).max(3600).optional(),
  status: z.enum(["active", "paused"]).optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的账户 ID", 400);

    const body = await request.json().catch(() => null);
    const parsed = patchAccountSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? "参数错误", 400);
    }

    const db = getDb();
    const [updated] = await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ provider: accounts.provider, isCatchAll: accounts.isCatchAll })
        .from(accounts)
        .where(eq(accounts.id, id))
        .for("update");
      if (!current) throw new RequestError("邮箱不存在", 404);
      if (current.provider === "forward_virtual") {
        if (parsed.data.isCatchAll) throw new RequestError("转发地址无法作为总收集邮箱");
        if (parsed.data.parentCatchAllId) await validateParent(tx, parsed.data.parentCatchAllId);
      } else if (current.provider === "cloudflare_domain") {
        if (parsed.data.isCatchAll) throw new RequestError("Cloudflare 域名不支持设为总收集邮箱");
        if (parsed.data.parentCatchAllId) throw new RequestError("Cloudflare 域名不支持绑定总收集邮箱");
      } else if (parsed.data.parentCatchAllId) throw new RequestError("只有转发地址可以绑定总收集邮箱");
      if (current.isCatchAll && parsed.data.isCatchAll === false) {
        const [child] = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.parentCatchAllId, id))
          .limit(1);
        if (child) throw new RequestError("请先解除关联的转发地址", 409);
      }
      return tx
        .update(accounts)
        .set({
          ...parsed.data,
          ...(parsed.data.syncIntervalSec ? {syncDueAt:null} : {}),
          updatedAt: new Date(),
        })
        .where(eq(accounts.id, id))
        .returning({
          id: accounts.id,
          email: accounts.email,
          displayName: accounts.displayName,
          groupName: accounts.groupName,
          notes: accounts.notes,
          provider: accounts.provider,
          isCatchAll: accounts.isCatchAll,
          parentCatchAllId: accounts.parentCatchAllId,
          syncIntervalSec: accounts.syncIntervalSec,
          status: accounts.status,
        });
    });

    if (!updated) return jsonError("账户不存在", 404);
    return NextResponse.json({ account: updated });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的账户 ID", 400);

    const db = getDb();
    const accountEmails = await withAccountLock(id, () =>
      db.transaction(async (tx) => {
        const [box] = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.id, id))
          .for("update");
        if (!box) throw new RequestError("邮箱不存在", 404);
        const [child] = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.parentCatchAllId, id))
          .limit(1);
        if (child) throw new RequestError("请先解除关联的转发地址", 409);
        const files = await tx
          .select({ id: emails.id, rawEmlPath: emails.rawEmlPath })
          .from(emails)
          .where(eq(emails.accountId, id));
        await tx.delete(accounts).where(eq(accounts.id, id));
        return files;
      }),
    );
    if (!accountEmails) return jsonError("邮箱正在同步，请稍后重试", 409);
    await publishEvent("flags_changed", { accountIds: [id], removed: true });

    if (accountEmails.length > 0) {
      const BATCH_SIZE = 20;
      for (let i = 0; i < accountEmails.length; i += BATCH_SIZE) {
        const slice = accountEmails.slice(i, i + BATCH_SIZE);
        await Promise.allSettled(slice.map((row) => deleteEmailFiles(row.id, row.rawEmlPath)));
      }
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
}
