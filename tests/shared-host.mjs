// Loaded only by the disposable PostgreSQL integration suite. Every request
// is loopback. An optional neighbour is confined to this test's temp directory.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";

export async function runSharedHost(ctx, tools) {
  const { db, origin, env, waitFor } = ctx;
  const { seed, timed, measure, stats, connectStream, sample } = tools;
  const n = 720;
  const { tokens, ids } = await seed(db, 1, 60000, n, true);
  // Many independent mailboxes and a large shared domain occupy the same database.
  await db.query(`with boxes as (
    insert into accounts(email,provider,group_name)
    select 'sample-'||i||'@example.invalid','forward_virtual','g'||i%12
    from generate_series(1,480)i returning id,email)
    insert into emails(account_id,remote_id,from_address,subject,received_at,envelope_to,is_read)
    select id,'mail-'||s,'shop@example.invalid','message '||s,now()-s*interval '1 minute',email,s%3=0
    from boxes cross join generate_series(1,80)s`);
  await db.query("vacuum analyze emails");
  await db.query("analyze accounts; analyze share_rules");
  const address = (i) => "client" + i + "@notify.example.invalid";
  const expected = Array.from({ length: 50 }, (_, i) => address(i + 1));
  const recent = "/api/accounts/" + ids[0] + "/recipients";
  const boxes = "/api/accounts?links=count&q=notify.example.invalid";
  const first = "/api/emails?pageSize=30";
  const search = first + "&q=rarematch&count=defer";
  const guest = (i) => "/api/public/" + tokens[i] + "?summary=1&silent=1";
  const feed = await timed(guest(0));
  assert.equal(feed.data.emails.length, 10);
  assert.deepEqual((await timed(recent)).data.recipients, expected);
  const box = (await timed(boxes)).data.accounts.find((a) => a.id === ids[0]);
  assert.equal(box.shareCount ?? box.shareRuleNames.length, n);
  const countBefore = await db.query("select count(*)::int n from emails");
  sample.data = { mailboxes: 481, rules: n, domainAddresses: n, emails: countBefore.rows[0].n };
  const streams = [];
  let neighbor;
  try {
    if (process.env.MAILHUB_TEST_NEIGHBOR === "1") {
      neighbor = new Worker(new URL("./test-neighbor.mjs", import.meta.url), {
        workerData: env.DATA_DIR,
      });
      const [status] = await once(neighbor, "message");
      assert.equal(status, "ready");
    }
    sample.neighbor = !!neighbor;
    sample.recent = await measure(recent);
    sample.accounts = await measure(boxes);
    sample.inbox = await measure(first);
    for (let i = 0; i < 256; i += 16)
      await Promise.all(tokens.slice(i, i + 16).map((t) => connectStream(origin, streams, t)));
    await Promise.all(Array.from({ length: 11 }, () => connectStream(origin, streams, tokens[0])));
    sample.connections = streams.length;
    // Optional observer for an isolated PostgreSQL with pg_stat_statements.
    // Do not reset server-wide counters. Never retain query parameters.
    const observe = process.env.MAILHUB_TEST_SQL_STATS === "1";
    if (observe) await db.query("create extension if not exists pg_stat_statements");
    const calls = async () => {
      if (!observe) return null;
      const {
        rows: [usage],
      } = await db.query(`select
        coalesce(sum(calls) filter(where query like '%from "share_rules"%'),0)::int rules,
        coalesce(sum(calls) filter(where query like '%from "emails"%'),0)::int messages
        from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database())
        and query not like '%pg_stat_statements%'`);
      return usage;
    };
    const before = await calls();
    const burst = [];
    for (let k = 0; k < 10; k++) {
      const reads = await Promise.all(Array.from({ length: 24 }, () => timed(guest(400 + k))));
      for (const r of reads) {
        assert.equal(r.data.emails.length, 10);
        assert.deepEqual(r.data.emails, reads[0].data.emails);
        burst.push(r.ms);
      }
    }
    sample.hot = stats(burst);
    const after = await calls();
    if (after)
      sample.hotQueries = {
        rules: after.rules - before.rules,
        messages: after.messages - before.messages,
      };
    const durations = { guests: [], sameLink: [], searches: [], admin: [], recent: [], health: [] };
    const record = async (label, path) => {
      const r = await timed(path);
      durations[label].push(r.ms);
      if (label === "recent") assert.deepEqual(r.data.recipients, expected);
      if (label === "guests" || label === "sameLink") {
        assert.equal(r.data.emails.length, 10);
        assert(
          r.data.emails.every(
            (e) => !Object.hasOwn(e, "textBody") && !Object.hasOwn(e, "htmlBodySanitized"),
          ),
        );
      }
    };
    // 12 requests to one rule stay below the existing IP/visitor rate limit:
    // use a different rule in each round.
    for (let i = 0; i < 12; i++) {
      await Promise.all([
        ...Array.from({ length: 6 }, () => record("searches", search)),
        record("recent", recent),
        record("admin", first),
        record("health", "/api/health"),
        ...Array.from({ length: 12 }, () => record("sameLink", guest(1 + i))),
        ...Array.from({ length: 24 }, (_, j) => record("guests", guest(16 + 24 * i + j))),
      ]);
    }
    sample.mixed = Object.fromEntries(Object.entries(durations).map(([k, v]) => [k, stats(v)]));
    const mail = feed.data.emails[0];
    const delivery = createHash("sha256").update(address(0)).digest("hex");
    const evt = { emailId: mail.id, accountId: ids[0], receivedAt: mail.receivedAt, delivery };
    const start = performance.now();
    // Consecutive arrivals for other addresses must never leak to live viewers.
    await db.query("select pg_notify('new_email',payload) from unnest($1::text[]) x(payload)", [
      Array.from({ length: 180 }, (_, i) =>
        JSON.stringify({
          ...evt,
          delivery: createHash("sha256")
            .update(address(360 + i))
            .digest("hex"),
        }),
      ).concat(JSON.stringify(evt)),
    ]);
    const target = streams.filter((s) => s.token === tokens[0]);
    const others = streams.filter((s) => s.token !== tokens[0]);
    const until = Date.now() + 8000;
    while (Date.now() < until && !target.every((s) => s.updates === 1)) await delay(2);
    sample.dispatchMs = +(performance.now() - start).toFixed(2);
    assert(target.every((s) => s.updates === 1));
    const remove = async (extra) => {
      const response = await fetch(origin + "/api/emails/bulk", {
        method: "POST",
        headers: { cookie: ctx.cookie, "content-type": "application/json" },
        body: JSON.stringify({ action: "delete", ids: [mail.id], ...extra }),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const preview = await remove({ preview: true });
    assert.equal(preview.affected, 1);
    assert.equal((await remove({ proof: preview.proof })).queued, 0);
    assert(!(await timed(guest(0))).data.emails.some((e) => e.id === mail.id));
    await waitFor(() => target.every((s) => s.rechecks === 1), "delivery-specific deletion");
    await delay(150);
    sample.targeted = target.length;
    sample.unrelatedMessages = others.filter(
      (s) => s.updates || s.revoked || s.error || s.ended,
    ).length;
    sample.unrelatedRemovals = others.filter((s) => s.rechecks).length;
    assert.equal(sample.unrelatedMessages, 0);
    if (process.env.MAILHUB_TEST_BUDGETS === "1") {
      assert.equal(sample.unrelatedRemovals, 0);
      assert(sample.dispatchMs < 2000);
    }
    const {
      rows: [row],
    } = await db.query("select id from share_rules where token=$1", [tokens[0]]);
    await db.query(
      "update share_rules set is_active=false,updated_at=clock_timestamp() where id=$1",
      [row.id],
    );
    await db.query("select pg_notify('rule_changed',$1)", [JSON.stringify({ id: row.id })]);
    await waitFor(() => target.every((s) => s.revoked === 1 && s.ended), "revoke busy rule");
    const forbidden = await fetch(origin + guest(0));
    assert.equal(forbidden.status, 404);
    await forbidden.text();
    assert(others.every((s) => !s.ended && !s.revoked && !s.error));
    sample.revoked = target.length;
    console.log("Shared host", JSON.stringify(sample));
  } finally {
    for (const s of streams) s.req?.destroy();
    if (neighbor) await neighbor.terminate();
  }
}
