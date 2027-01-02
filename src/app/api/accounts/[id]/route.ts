import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { getDb, withAccountLock } from "@/db";
import { issueIntent, matchesIntent } from "@/lib/intent";
import { accounts, emails, shareRules } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { nextShareVersion } from "@/lib/share-admin";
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
    if (body && Object.hasOwn(body, "acknowledgeWarning")) {
      const ack = z
        .object({ acknowledgeWarning: z.string().min(1).max(1000) })
        .strict()
        .safeParse(body);
      if (!ack.success) return jsonError("请选择要确认的同步提醒");
      const updated = await getDb()
        .update(accounts)
        .set({ syncWarning: null })
        .where(and(eq(accounts.id, id), eq(accounts.syncWarning, ack.data.acknowledgeWarning)));
      if (!updated.rowCount) return jsonError("同步提醒已更新，请刷新后再确认", 409);
      return NextResponse.json({ ok: true });
    }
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
        if (parsed.data.parentCatchAllId)
          throw new RequestError("Cloudflare 域名不支持绑定总收集邮箱");
      } else if (parsed.data.parentCatchAllId)
        throw new RequestError("只有转发地址可以绑定总收集邮箱");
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
          ...(parsed.data.syncIntervalSec ? { syncDueAt: null } : {}),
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

type Impact = {
  id: string;
  email: string;
  total: number;
  digest: string | null;
  links: { id: string; name: string; last: boolean; version: string }[];
};
async function impact(db: Pick<ReturnType<typeof getDb>, "execute">, id: string) {
  const result = await db.execute<Impact>(sql`select a.id,a.email,m.total,m.digest,
    coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'last',
       not exists(select 1 from jsonb_array_elements_text(r.account_ids) key
        join accounts b on b.id=key::uuid where b.id<>a.id),'version',r.xmin::text)
        order by r.name,r.id) from share_rules r where r.account_ids ? a.id::text),'[]'::jsonb) links
    from accounts a cross join lateral (select count(*)::int total,bit_xor(hashtextextended(e.id::text,0))::text digest
      from emails e where e.account_id=a.id) m where a.id=${id}`);
  if (!result.rows[0]) throw new RequestError("邮箱不存在", 404);
  return result.rows[0];
}
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { sessionId } = await requireAdmin();
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的邮箱");
    const snapshot = await impact(getDb(), id);
    const { email, total, links } = snapshot;
    return NextResponse.json({
      email,
      total,
      links: links.map(({ name, last }) => ({ name, last })),
      proof: issueIntent("remove-account", sessionId, snapshot),
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { sessionId } = await requireAdmin();
    const proof = request.headers.get("x-mailhub-confirmation") ?? undefined;
    const { id } = await context.params;
    if (!isValidUuid(id)) return jsonError("无效的账户 ID", 400);

    const db = getDb();
    const deleted = await withAccountLock(id, () =>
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
        // Serialize rule edits for the short removal transaction. An existing
        // public link must never fall back to an unrestricted scope.
        await tx.execute(sql`lock table share_rules in share row exclusive mode`);
        const snapshot = await impact(tx, id);
        if (!matchesIntent("remove-account", sessionId, snapshot, proof))
          throw new RequestError("邮箱内容或关联分享已变化，请重新确认移除范围", 409);
        const files = await tx
          .select({ id: emails.id, rawEmlPath: emails.rawEmlPath })
          .from(emails)
          .where(eq(emails.accountId, id));
        if (snapshot.links.length) {
          const last = snapshot.links.filter((l) => l.last).map((l) => l.id);
          await tx
            .update(shareRules)
            .set({
              accountIds: sql`${shareRules.accountIds} - ${id}::text`,
              isActive: sql`case when ${shareRules.id}=any(${sql.param(last)}::uuid[]) then false else ${shareRules.isActive} end`,
              updatedAt: nextShareVersion,
            })
            .where(sql`${shareRules.accountIds} ? ${id}`);
        }
        await tx.delete(accounts).where(eq(accounts.id, id));
        return { files, links: snapshot.links };
      }),
    );
    if (!deleted) return jsonError("邮箱正在同步，请稍后重试", 409);
    const accountEmails = deleted.files;
    for (let i = 0; i < deleted.links.length; i += 8) {
      await Promise.all(
        deleted.links.slice(i, i + 8).map(({ id }) => publishEvent("rule_changed", { id })),
      );
    }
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
