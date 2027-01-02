import type { PoolClient } from "pg";
import { getPool } from "@/db";
import { isAccountDueForSync, isPermanentAuthError } from "./backoff";
import { isPassiveProvider } from "./providers";
import { recordUsage } from "./provider-policy";

export type SyncTrigger = "timer" | "all" | "single" | "idle" | "initial" | "public" | "retry";
type Target = {
  id: string;
  provider: string;
  status: string;
  syncIntervalSec: number;
  lastSyncAt: Date | null;
  retryAt: Date | null;
  syncDueAt: Date | null;
  updatedAt: Date;
  authBlocked: boolean;
  lastError: string | null;
  current: "queued" | "running" | null;
};
export type SyncSummary = {
  total: number;
  added: number;
  paused: number;
  passive: number;
  blocked: number;
  cooling: number;
  notDue: number;
  queued: number;
  running: number;
  retryAt: number | null;
  lastSyncAt: number | null;
};
const priorities = { timer: 0, all: 1, public: 2, retry: 2, initial: 3, single: 4, idle: 4 };
const interactive = new Set<SyncTrigger>(["all", "single", "retry"]);

async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    // Serialize short admission/cancellation transactions, never provider I/O.
    await client.query("select pg_advisory_xact_lock(hashtext('mailhub-admission'))");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (e) {
    await client.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

// All aliases for a given collector resolve to one row. A paused alias cannot
// wake up its parent, and a broken parent reference cannot broaden a request.
async function candidates(
  client: PoolClient,
  kind: SyncTrigger,
  ids?: string[],
  preview = false,
  timerBatch = 250,
) {
  const periodic = kind === "timer";
  const where = periodic
    ? `a.provider not in ('cloudflare_domain','forward_virtual') and a.status!='paused'
    and not a.auth_blocked and j.id is null
    and coalesce(a.retry_at,a.sync_due_at,
      case when a.status='error' then a.updated_at+interval '2 minutes'
      else a.last_sync_at + greatest(a.sync_interval_sec,30)*interval '1 second' end, '-infinity') <= now()`
    : ids
      ? `a.id in (select case when s.provider='forward_virtual' and s.status<>'paused' and p.is_catch_all
      then p.id else s.id end from accounts s left join accounts p on p.id=s.parent_catch_all_id
      where s.id=any($1::uuid[]))`
      : "true";
  const query = `select a.id,a.provider,a.status,a.sync_interval_sec as "syncIntervalSec",
    a.last_sync_at as "lastSyncAt",a.last_error as "lastError",a.updated_at as "updatedAt",
    a.retry_at as "retryAt",a.sync_due_at as "syncDueAt",a.auth_blocked as "authBlocked",j.state as current
    from accounts a left join mail_sync_jobs j on j.account_id=a.id and j.state in ('queued','running')
    where ${where}
    ${periodic ? "order by coalesce(a.retry_at,a.sync_due_at,a.last_sync_at,a.created_at),a.id limit $1" : "order by a.id"}
    ${preview ? "" : "for share of a"}`;
  const rows = (await client.query<Target>(query, periodic ? [timerBatch] : ids ? [ids] : [])).rows;
  if (!periodic && !preview) {
    // Acquiring account locks can race with a worker finishing its last page.
    // Re-read and lock the jobs under the fresh READ COMMITTED snapshot so an
    // old "running" observation cannot accidentally start another download.
    const pending = rows.filter((row) => row.current).map((row) => row.id);
    if (pending.length) {
      const active = await client.query<{ account_id: string; state: "queued" | "running" }>(
        "select account_id,state from mail_sync_jobs where account_id=any($1::uuid[]) and state in ('queued','running') order by account_id for update",
        [pending],
      );
      const states = new Map(active.rows.map((row) => [row.account_id, row.state]));
      for (const row of rows) if (row.current) row.current = states.get(row.id) ?? null;
    }
  }
  return rows;
}

export function classifyTargets(rows: Target[], kind: SyncTrigger, now = Date.now()) {
  const summary: SyncSummary = {
    total: 0,
    added: 0,
    paused: 0,
    passive: 0,
    blocked: 0,
    cooling: 0,
    notDue: 0,
    queued: 0,
    running: 0,
    retryAt: null,
    lastSyncAt: null,
  };
  const targets: string[] = [];
  const delays: Date[] = [];
  for (const a of rows) {
    let ready = now;
    const last = a.lastSyncAt?.getTime() ?? 0;
    if (a.status === "paused") {
      summary.paused++;
      continue;
    }
    if (isPassiveProvider(a.provider)) {
      summary.passive++;
      continue;
    }
    if (last) summary.lastSyncAt = Math.max(summary.lastSyncAt ?? 0, last);
    if (a.authBlocked || isPermanentAuthError(a.lastError)) {
      summary.blocked++;
      continue;
    }
    if (a.current) {
      summary[a.current]++;
      if (a.retryAt && a.retryAt.getTime() > now)
        summary.retryAt = Math.min(summary.retryAt ?? Infinity, a.retryAt.getTime());
    } else {
      const retry =
        a.retryAt?.getTime() ?? (a.status === "error" ? a.updatedAt.getTime() + 120000 : 0);
      if (retry > now) {
        summary.retryAt = Math.min(summary.retryAt ?? Infinity, retry);
        if (kind !== "retry") {
          summary.cooling++;
          continue;
        }
        ready = retry;
      } else if ((kind === "all" || kind === "timer") && !isAccountDueForSync(a, now)) {
        summary.notDue++;
        continue;
      } else if ((kind === "public" || kind === "single") && last + 30000 > now) {
        summary.retryAt = Math.min(summary.retryAt ?? Infinity, last + 30000);
        summary.cooling++;
        continue;
      } else if (kind === "idle") ready = Math.max(now, last + 5000);
      summary.added++;
    }
    targets.push(a.id);
    delays.push(new Date(ready));
  }
  summary.total = targets.length;
  return { targets, delays, summary };
}

export async function requestSync(
  kind: SyncTrigger,
  ids?: string[],
  preview = false,
  timerBatch = 250,
) {
  if (preview) {
    // A status read should not queue behind every other visitor's refresh.
    const client = await getPool().connect();
    try {
      const { summary } = classifyTargets(await candidates(client, kind, ids, true), kind);
      return { ...summary, runId: null };
    } finally {
      client.release();
    }
  }
  const outcome = await transaction(async (client) => {
    const rows = await candidates(client, kind, ids, preview, timerBatch);
    const { targets, delays, summary } = classifyTargets(rows, kind);
    let runId: string | null = null;
    if (targets.length) {
      const result = await client.query<{ id: string }>(
        `insert into mail_sync_jobs(account_id,priority,background,ready_at)
        select account, $3, $4, ready from unnest($1::uuid[], $2::timestamptz[]) as q(account,ready)
        order by account
        on conflict (account_id) where state in ('queued','running')
        do update set priority=greatest(mail_sync_jobs.priority,excluded.priority),
          background=mail_sync_jobs.background or excluded.background,
          followup=mail_sync_jobs.followup or (mail_sync_jobs.state='running' and $5)
        returning id`,
        [targets, delays, priorities[kind], !interactive.has(kind), kind === "idle"],
      );
      if (interactive.has(kind)) {
        const jobs = result.rows.map((row) => row.id);
        const reused =
          summary.added === 0
            ? (
                await client.query(
                  `select run_id from mail_sync_targets
          where run_id in (select run_id from mail_sync_targets where job_id=$3 and not cancelled)
          group by run_id having count(*)=$2 and bool_and(not cancelled and job_id=any($1::uuid[])) limit 1`,
                  [jobs, jobs.length, jobs[0]],
                )
              ).rows[0]
            : null;
        if (reused) runId = reused.run_id;
        else {
          const run = await client.query(
            "insert into mail_sync_runs(summary) values($1) returning id",
            [summary],
          );
          runId = run.rows[0].id;
          await client.query(
            "insert into mail_sync_targets(run_id,job_id) select $1,unnest($2::uuid[])",
            [runId, jobs],
          );
        }
      }
      if (kind !== "timer") await client.query("select pg_notify('sync_request','{}')");
    }
    return { ...summary, runId };
  });
  if (outcome.queued || outcome.running)
    void recordUsage("queue", { merged: outcome.queued + outcome.running }).catch(() => {});
  return outcome;
}

export async function getSyncRun(runId: string | null) {
  const { rows } = await getPool().query(
    `with run as (
    select * from mail_sync_runs r where (($1::uuid is not null and r.id=$1)
      or ($1 is null and exists(select 1 from mail_sync_targets t join mail_sync_jobs j on j.id=t.job_id
        where t.run_id=r.id and not t.cancelled and j.state in ('running','queued'))))
      order by created_at desc limit 1
    ), items as (
      select case when t.cancelled then 'cancelled' else j.state end as state, j.ready_at, j.started_at, j.added, j.fetched,
        a.email,a.retry_at,a.auth_blocked,a.status,a.last_sync_at,j.finished_at
      from run r join mail_sync_targets t on r.id=t.run_id join mail_sync_jobs j on j.id=t.job_id
      left join accounts a on a.id=j.account_id
    )
    select r.id as "runId",r.summary,r.created_at as "createdAt",stats.*,
      exists(select 1 from mail_worker where seen_at>now()-interval '55 seconds') as "online"
    from run r cross join (select count(*)::int total,
      count(*) filter(where state='queued')::int queued,
      count(*) filter(where state='running')::int running,
      count(*) filter(where state='queued' and started_at is null)::int cancellable,
      count(*) filter(where state='cancelled')::int cancelled,
      count(*) filter(where state='failed')::int failed,
      count(*) filter(where state='failed' and not auth_blocked and status!='paused' and (last_sync_at is null or last_sync_at<finished_at))::int retryable,
      count(*) filter(where state='done')::int succeeded,
      coalesce(sum(added) filter(where state<>'cancelled'),0)::int inserted,
      coalesce(sum(fetched) filter(where state<>'cancelled'),0)::int fetched,
      min(case when state='queued' then greatest(ready_at,retry_at) else retry_at end)
        filter(where state in ('queued','failed') and greatest(ready_at,retry_at)>now()) as "retryAt",
      (array_agg(email) filter(where state='failed'))[1:5] as errors
      from items) stats`,
    [runId],
  );
  return rows[0] ?? null;
}

export async function cancelQueued(runId: string) {
  await transaction(async (client) => {
    const jobs = await client.query(
      `select j.id from mail_sync_jobs j join mail_sync_targets t on j.id=t.job_id
      where t.run_id=$1 and j.state='queued' and j.started_at is null and not t.cancelled
      order by j.id for update of j`,
      [runId],
    );
    if (!jobs.rowCount) return;
    const ids = jobs.rows.map((r) => r.id);
    await client.query(
      "update mail_sync_targets set cancelled=true where run_id=$1 and job_id=any($2::uuid[])",
      [runId, ids],
    );
    await client.query(
      `update mail_sync_jobs j set state='cancelled',finished_at=now()
      where id=any($1::uuid[]) and not background and not exists(
        select 1 from mail_sync_targets t where t.job_id=j.id and not t.cancelled)`,
      [ids],
    );
  });
  return getSyncRun(runId);
}

export async function retryFailed(runId: string) {
  const { rows } = await getPool().query(
    `select j.account_id as id from mail_sync_jobs j join mail_sync_targets t on t.job_id=j.id
    join accounts a on a.id=j.account_id where t.run_id=$1 and not t.cancelled and j.state='failed'
    and (a.last_sync_at is null or a.last_sync_at < j.finished_at) and not a.auth_blocked and a.status!='paused'`,
    [runId],
  );
  return requestSync(
    "retry",
    rows.map((r) => r.id),
  );
}

export type Claim = { id: string; account_id: string; lease: string; errors: number };
export async function claimSync() {
  const { rows } = await getPool().query<Claim>(`with item as (
    select j.id from mail_sync_jobs j join accounts a on a.id=j.account_id
      where j.state='queued' and j.ready_at<=now() and (a.retry_at is null or a.retry_at<=now())
        and a.status<>'paused' and not a.auth_blocked
      order by j.requested_at - (j.priority * interval '15 seconds'),j.id
      limit 1 for update of j skip locked)
    update mail_sync_jobs j set state='running',lease=gen_random_uuid(),
      lease_until=now()+interval '100 seconds',started_at=coalesce(started_at,now())
    from item where j.id=item.id returning j.id,j.account_id,j.lease,j.errors`);
  return rows[0];
}

export async function renewLease(job: Claim) {
  await getPool().query(
    "update mail_sync_jobs set lease_until=now()+interval '100 seconds' where id=$1 and lease=$2",
    [job.id, job.lease],
  );
}

export async function finishSync(
  job: Claim,
  state: "queued" | "failed" | "cancelled" | "done",
  fresh = 0,
  fetched = 0,
  delayMs = 0,
) {
  await getPool().query(
    `update mail_sync_jobs set state=case when followup and $3='done' then 'queued' else $3 end,
    lease_until=null,lease=null, added=added+$4,fetched=fetched+$5,errors=errors+case when $3='failed' then 1 else 0 end,
    ready_at=now()+case when followup and $3='done' then interval '5 seconds' else $6*interval '1 millisecond' end,
    finished_at=case when $3='queued' or (followup and $3='done') then null else now() end,
    priority=case when $3='queued' then 0 else priority end, followup=false
    where id=$1 and lease=$2`,
    [job.id, job.lease, state, fresh, fetched, delayMs],
  );
}

export async function reconcileQueue() {
  const pool = getPool();
  await pool.query(`update mail_sync_jobs set state='queued',lease_until=null,lease=null
    where state='running' and lease_until<now()`);
  await pool.query(`update mail_sync_jobs j set state='cancelled',finished_at=now()
    where state='queued' and not exists(select 1 from accounts a where a.id=j.account_id
      and a.status!='paused' and not a.auth_blocked)`);
}

export async function pruneSyncHistory() {
  await getPool().query(`
    delete from mail_sync_runs r where created_at<now()-interval '7 days' and not exists(
      select 1 from mail_sync_targets t join mail_sync_jobs j on j.id=t.job_id
        where t.run_id=r.id and j.state in ('queued','running'));
    delete from mail_sync_jobs j where finished_at<now()-interval '6 hours' and not exists(
      select 1 from mail_sync_targets t where t.job_id=j.id);
    delete from mail_traffic where minute<now()-interval '24 hours';
    delete from mail_rate_buckets where available_at<now()-interval '24 hours';
    delete from mail_worker where seen_at<now()-interval '24 hours';
  `);
}
