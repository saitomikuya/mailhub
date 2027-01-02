import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { getDb, getPool } from "@/db";
import {
  accounts,
  emails,
  emailFlagJobs,
  shareRules,
  shareAccessLogs,
  type AccountProvider,
} from "@/db/schema";
import { PROVIDER_LABELS } from "./utils";
import { adminRule } from "./share-admin";
import { isValidUuid } from "./http";

const limit = 50;
export function listPage(params: URLSearchParams) {
  const page = Number(params.get("page"));
  return Number.isSafeInteger(page) && page > 0 ? Math.min(page, 100000) : 1;
}
function terms(params: URLSearchParams) {
  const value = params.get("q")?.trim().slice(0, 200) || "";
  return { value, pattern: "%" + value.replace(/[\\%_]/g, "\\$&") + "%" };
}

export async function workerHealth() {
  const { rows } = await getPool().query(`with live as (
    select * from mail_worker where seen_at>now()-interval '55 seconds'
  ) select
    exists(select 1 from live) online,
    (select max(seen_at) from mail_worker) as "seenAt",
    (select sum(idle)::int from live) as idle,
    (select min(free_bytes)::float8 from live) as "freeBytes",
    (select min(provider_limit)::int from live) as "providerLimit",
    (select pressure_reason from live order by provider_limit,
      case pressure_reason when 'configured' then 2 when 'recovering' then 1 else 0 end,seen_at desc limit 1) as "pressureReason",
    (select max(db_wait)::int from live) as "dbWait", queues.*,traffic.*
    from (select count(*) filter(where state='queued')::int as queued,
      count(*) filter(where state='running')::int as running,
      coalesce(extract(epoch from now()-min(requested_at) filter(where state='queued'))::int,0) as "ageSec"
      from mail_sync_jobs where state in ('queued','running')) queues
    cross join (select coalesce(sum(requests),0)::int as requests,
      coalesce(sum(units) filter(where provider='gmail'),0)::int as units,
      coalesce(sum(logins),0)::int as logins, coalesce(sum(throttled),0)::int as limited,
      coalesce(sum(retries),0)::int as retries,coalesce(sum(merged),0)::int as merged
      from mail_traffic where minute=date_trunc('minute',now())) traffic`);
  return { ...rows[0], dbWait: Math.max(rows[0].dbWait || 0, getPool().waitingCount) };
}

export async function adminAccounts(params: URLSearchParams) {
  const db = getDb();
  const { value, pattern } = terms(params);
  const group = params.get("group");
  const status = params.get("status");
  const problem = sql<boolean>`(${accounts.status}='error' or ${accounts.authBlocked} or ${accounts.syncWarning} is not null or exists
    (select 1 from email_flag_jobs j join emails e on e.id=j.email_id where j.attempts>=4 and e.account_id=accounts.id))`;
  const providers = Object.entries(PROVIDER_LABELS)
    .filter(([, label]) => label.toLowerCase().includes(value.toLowerCase()))
    .map(([k]) => k as AccountProvider);
  const where = and(
    group ? eq(accounts.groupName, group) : undefined,
    status === "error"
      ? problem
      : status === "active"
        ? and(eq(accounts.status, "active"), sql`not ${problem}`)
        : status === "paused"
          ? eq(accounts.status, "paused")
          : undefined,
    value
      ? or(
          ...[accounts.email, accounts.displayName, accounts.groupName, accounts.notes].map((c) =>
            ilike(c, pattern),
          ),
          providers.length ? inArray(accounts.provider, providers) : undefined,
        )
      : undefined,
  );
  const [counts, [total], health] = await Promise.all([
    db
      .select({
        name: accounts.groupName,
        n: sql<number>`count(*)::int`,
        issues: sql<number>`count(*) filter(where ${problem})::int`,
        active: sql<number>`count(*) filter(where ${accounts.status}<>'paused' and ${accounts.provider} not in ('forward_virtual','cloudflare_domain'))::int`,
      })
      .from(accounts)
      .groupBy(accounts.groupName)
      .orderBy(asc(accounts.groupName)),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(accounts)
      .where(where),
    workerHealth(),
  ]);
  const page = Math.max(1, Math.min(listPage(params), Math.ceil(total.n / limit)));
  const rows = await db
    .select({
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
      lastSyncAt: accounts.lastSyncAt,
      lastError: accounts.lastError,
      createdAt: accounts.createdAt,
      retryAt: accounts.retryAt,
      authBlocked: accounts.authBlocked,
      syncWarning: accounts.syncWarning,
      childCount: sql<number>`(select count(*)::int from accounts c where c.parent_catch_all_id=accounts.id)`,
      ...(params.get("links") === "count"
        ? {
            shareCount: sql<number>`(select count(*)::int from share_rules r where r.account_ids ? accounts.id::text)`,
          }
        : {
            shareRuleNames: sql<
              string[]
            >`array(select r.name from share_rules r where r.account_ids ? accounts.id::text order by r.created_at desc)`,
          }),
    })
    .from(accounts)
    .where(where)
    .orderBy(asc(accounts.groupName), asc(accounts.email), asc(accounts.id))
    .limit(limit)
    .offset((page - 1) * limit);
  const ids = rows.map((r) => r.id);
  const [emailsById, jobsById] = await Promise.all([
    db
      .select({
        id: emails.accountId,
        unread: sql<number>`count(*) filter(where not ${emails.isRead})::int`,
        total: sql<number>`count(*)::int`,
      })
      .from(emails)
      .where(and(inArray(emails.accountId, ids), eq(emails.isDeleted, false)))
      .groupBy(emails.accountId),
    db
      .select({
        id: emails.accountId,
        pending: sql<number>`count(*) filter(where ${emailFlagJobs.attempts}<4)::int`,
        failed: sql<number>`count(*) filter(where ${emailFlagJobs.attempts}>=4)::int`,
      })
      .from(emailFlagJobs)
      .innerJoin(emails, eq(emails.id, emailFlagJobs.emailId))
      .where(inArray(emails.accountId, ids))
      .groupBy(emails.accountId),
  ]);
  const stats = new Map(emailsById.map((a) => [a.id, a]));
  const jobs = new Map(jobsById.map((a) => [a.id, a]));
  return {
    page,
    pageSize: limit,
    matched: total.n,
    health,
    groups: counts.map((g) => g.name).filter(Boolean),
    total: counts.reduce((n, g) => n + g.n, 0),
    issues: counts.reduce((n, g) => n + g.issues, 0),
    active: counts.reduce((n, g) => n + g.active, 0),
    accounts: rows.map((r) => ({
      ...r,
      pendingChanges: jobs.get(r.id)?.pending ?? 0,
      failedChanges: jobs.get(r.id)?.failed ?? 0,
      unreadCount: stats.get(r.id)?.unread ?? 0,
      totalCount: stats.get(r.id)?.total ?? 0,
    })),
  };
}

export async function adminShares(params: URLSearchParams) {
  const db = getDb();
  const status = params.get("status");
  const account = params.get("account") ?? "";
  const { value, pattern } = terms(params);
  const removed = sql<boolean>`((share_rules.source_email_id is not null and not exists(
    select 1 from emails e where e.id=share_rules.source_email_id and not e.is_deleted))
    or not exists (select 1 from jsonb_array_elements_text(share_rules.account_ids) a
      join accounts b on b.id=a::uuid))`;
  const active = sql<boolean>`(share_rules.is_active and (share_rules.expires_at is null or share_rules.expires_at>now()))`;
  const review = sql<boolean>`(${active} and (
    (share_rules.expires_at is null and share_rules.passcode_hash is null) or
    share_rules.allow_download_eml or share_rules.allow_download_attachments or
    (share_rules.source_email_id is null and coalesce(share_rules.whitelist_config->>'recipientScope','') <> 'envelope'
      and exists(select 1 from jsonb_array_elements_text(share_rules.account_ids) a join accounts b on b.id=a::uuid
        where b.provider='cloudflare_domain'))))`;
  const where = and(
    account
      ? isValidUuid(account)
        ? sql`share_rules.account_ids ? ${account}`
        : sql`false`
      : undefined,
    status === "enabled"
      ? sql`${active} and not ${removed}`
      : status === "paused"
        ? eq(shareRules.isActive, false)
        : status === "expired"
          ? sql`share_rules.expires_at<=now()`
          : status === "removed"
            ? removed
            : status === "review"
              ? review
              : undefined,
    value
      ? or(
          ilike(shareRules.name, pattern),
          ilike(shareRules.description, pattern),
          sql`exists (select 1 from jsonb_array_elements_text(share_rules.account_ids) a join accounts b on b.id=a::uuid where b.email ilike ${pattern} or b.display_name ilike ${pattern})`,
          sql`share_rules.whitelist_config->>'recipientEmails' ilike ${pattern}`,
        )
      : undefined,
  );
  const [[totals], [filtered]] = await Promise.all([
    db
      .select({
        n: sql<number>`count(*)::int`,
        accounts: sql<number>`(select count(*)::int from accounts)`,
        review: sql<number>`count(*) filter(where ${review})::int`,
      })
      .from(shareRules),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(shareRules)
      .where(where),
  ]);
  const page = Math.max(1, Math.min(listPage(params), Math.ceil(filtered.n / limit)));
  const rows = await db
    .select({
      rule: shareRules,
      removed,
      review,
      firstEmail: sql<
        string | null
      >`(select b.email from accounts b where b.id=(share_rules.account_ids->>0)::uuid)`,
      liveCount: sql<number>`(select count(*)::int from jsonb_array_elements_text(share_rules.account_ids) a join accounts b on b.id=a::uuid)`,
    })
    .from(shareRules)
    .where(where)
    .orderBy(desc(shareRules.createdAt), desc(shareRules.id))
    .limit(limit)
    .offset((page - 1) * limit);
  const stats = await db
    .select({
      ruleId: shareAccessLogs.ruleId,
      totalEvents: sql<number>`count(*)::int`,
      lastAccessAt: sql<string | null>`max(${shareAccessLogs.createdAt})`,
    })
    .from(shareAccessLogs)
    .where(
      inArray(
        shareAccessLogs.ruleId,
        rows.map((r) => r.rule.id),
      ),
    )
    .groupBy(shareAccessLogs.ruleId);
  const statsMap = new Map(stats.map((s) => [s.ruleId, s]));
  return {
    page,
    pageSize: limit,
    total: totals.n,
    matched: filtered.n,
    accountCount: totals.accounts,
    reviewCount: totals.review,
    rules: rows.map(({ rule, removed, review, firstEmail, liveCount }) => ({
      ...adminRule(rule),
      removed,
      review,
      firstEmail,
      liveCount,
      accessCount: statsMap.get(rule.id)?.totalEvents ?? 0,
      lastAccessAt: statsMap.get(rule.id)?.lastAccessAt ?? null,
    })),
  };
}
