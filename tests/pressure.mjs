import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

export async function runPressure({ db, env, imap, start, waitFor }, sample, timed, n) {
  const flags = 4;
  const path = join(env.DATA_DIR, "cpu");
  await writeFile(path, "49.50");
  const fixture = fileURLToPath(new URL("./pressure-fixture.cjs", import.meta.url));
  // Only the first worker sees contention. Both must use the lowest live limit.
  env.NODE_OPTIONS = "--require=" + JSON.stringify(fixture);
  env.MAILHUB_TEST_BUSY = "1";
  env.WORKER_MAX_PARALLEL = "4";
  // Count actual transitions, independent of PostgreSQL statistics flushes.
  await db.query(`create table qa_transitions(state text);
    create function qa_record_transition() returns trigger language plpgsql as $$
      begin insert into qa_transitions values(new.state); return new; end $$;
    create trigger qa_state after update of state on mail_sync_jobs for each row
      when (old.state is distinct from new.state) execute function qa_record_transition()`);
  const begin = Date.now();
  const workers = [start("dist-worker/worker/index.js")];
  const live = async () => {
    for (const worker of workers) assert.equal(worker.exitCode, null);
    return (
      await db.query(
        "select provider_limit as cap,pressure_reason as reason from mail_worker where seen_at>now()-interval '55 seconds' order by 1",
      )
    ).rows;
  };
  await waitFor(async () => (await live())[0]?.cap === 1, "first worker adapts on startup");
  env.MAILHUB_TEST_BUSY = "0";
  workers.push(start("dist-worker/worker/index.js"));
  await waitFor(async () => (await live()).length === 2, "second worker ready");
  assert.deepEqual(
    (await live()).map((r) => r.cap),
    [1, 4],
  );
  const health = async () => (await timed("/api/accounts?links=count")).data.health;
  const status = await health();
  assert.equal(status.providerLimit, 1);
  assert.equal(status.pressureReason, "cpu");
  await db.query(
    `with inserted as (
    insert into emails(account_id,remote_id,is_starred) select id,'101:1',true from accounts order by email limit $1 returning id)
    insert into email_flag_jobs(email_id,patch) select id,'{"isStarred":true}' from inserted`,
    [flags],
  );
  let done = 0;
  let flagsDuringSync = false;
  await waitFor(
    async () => {
      assert.equal((await live())[0]?.cap, 1);
      const {
        rows: [r],
      } = await db.query(`select count(*) filter(where state='done')::int as done,
      count(*) filter(where state='failed')::int as failed,
      (select count(*)::int from email_flag_jobs) as pending from mail_sync_jobs`);
      assert.equal(r.failed, 0);
      assert(r.done >= done);
      done = r.done;
      if (r.pending < flags && done < n) flagsDuringSync = true;
      await delay(160);
      return done === n && r.pending === 0 && !imap.active();
    },
    "drain under shared pressure",
    60000,
  );
  assert(flagsDuringSync, "flag writes must progress alongside sync");
  assert.equal(imap.stats.peak, 1);
  assert.equal(imap.logins.length, n + flags);
  assert.equal(imap.changes.length, flags);
  const transitions = (await db.query("select count(*)::int as total from qa_transitions")).rows[0]
    .total;
  assert.equal(transitions, n * 2, "each sync should be claimed and completed once");
  Object.assign(sample, {
    workers: workers.length,
    synced: done,
    writes: flags,
    logins: imap.logins.length,
    peak: imap.stats.peak,
    transitions,
    drainedMs: Date.now() - begin,
  });
  console.log("Busy host", JSON.stringify(sample));
  await writeFile(path, "0.00");
  const caps = [1];
  await waitFor(
    async () => {
      await delay(400);
      const min = (await live())[0]?.cap;
      if (min !== caps.at(-1)) caps.push(min);
      return min === 4;
    },
    "two better heartbeats before each capacity increase",
    78000,
  );
  assert.deepEqual(caps, [1, 2, 4]);
  const restored = await health();
  assert.equal(restored.providerLimit, 4);
  assert.equal(restored.pressureReason, null);
  assert.equal(imap.logins.length, n + flags);
  Object.assign(sample, { caps, totalMs: Date.now() - begin });
  console.log("Recovery", JSON.stringify(sample));
}
