// Optional release benchmark, only called by the isolated integration harness.
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { get as requestStream } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { once } from "node:events";
import { createRequire } from "node:module";
const unique = () => randomBytes(12).toString("hex");
const rounds = 20;
// Synthetic release fixture. Each scenario exercises a different bottleneck.
const large = 1500;
const fmt = (n) => +n.toFixed(2);
function stats(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const at = (p) => fmt(ordered[Math.ceil(p * ordered.length) - 1]);
  return { n: ordered.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}
async function seed(db, n, m, r, domain = false) {
  await db.query("truncate accounts,share_rules cascade");
  await db.query("drop table if exists pg_temp.inboxes");
  await db.query(
    `create temporary table inboxes as select i,gen_random_uuid() id from generate_series(1,$1::int)i`,
    [n],
  );
  await db.query(`insert into accounts(id,email,display_name,group_name,provider)
    select id,case when i=1 then '*@notify.example.invalid' else 'inbox'||lpad(i::text,4,'0')||'@example.invalid' end,
    case when i=1 then '通知域名' else '工作邮箱 '||i end,'业务组 '||(i%4+1),
    case when i=1 then 'cloudflare_domain' when i<=9 then 'gmail_oauth' when i<=11 then 'outlook_oauth'
      when i=12 then 'imap' else 'forward_virtual' end from inboxes`);
  const stamp = new Date();
  for (let lo = 1; lo <= m; lo += 5000) {
    await db.query(
      `with batch as (select x, b.id as box,
      case when b.i=1 then 'client'||(x%$5)||'@notify.example.invalid' else 'inbox'||lpad(b.i::text,4,'0')||'@example.invalid' end as recipient
      from generate_series($1::int,$2::int)x join inboxes b on b.i=case when x%11=0 then 1 else 1+((x-1)%$3) end)
      insert into emails(account_id,remote_id,from_address,from_name,to_addresses,envelope_to,subject,snippet,text_body,
        html_body_sanitized,received_at,is_read,is_starred,has_attachments,extracted_data)
      select box, 'scale:'||x, 'from'||(x%47)||'@example.invalid','订单服务 '||(x%47),
      jsonb_build_array(recipient),recipient,
      case when x%7777=0 then 'rarematch ' when x%7=1 then '登录验证码 ' when x%7=2 then '订单凭证 ' else '业务通知 ' end||x,
      '测试邮件，订单编号 '||x,repeat('Synthetic mailbox body for local measurement. ',case when $4 then 68 else 23 end)||x,
      case when $4 then repeat('<p>Test message</p>',980) else '' end,
      $6::timestamptz-(x*interval '1 second'*(case when $4 then 1 else 5 end)), x%5=0,x%31=0,x%19=0,
      case when x%7=1 then '{"codes":[{"code":"318405","label":"验证码","confidence":1,"source":"heuristic"}],"actionLinks":[]}'::jsonb
      when x%7=2 then '{"codes":[],"actionLinks":[],"receiptSummary":{"amount":"$29.50"}}'::jsonb
      else '{"codes":[],"actionLinks":[]}'::jsonb end from batch`,
      [lo, Math.min(m, lo + 4999), n, domain, domain ? r : 523, stamp],
    );
  }
  const tokens = Array.from({ length: r }, unique);
  await db.query(
    `insert into share_rules(token,name,mode,account_ids,max_items,allow_raw_body,allow_download_eml,
    allow_download_pdf,allow_download_attachments,whitelist_config,created_at)
    select t.token,'接收规则 '||t.i,case when $3 or t.i%2=1 then 'OTP' else 'RECEIPT' end,jsonb_build_array(b.id),
      case when $3 or t.i%2=1 then 10 else 50 end,false,false,false,false,case when $3 then
        jsonb_build_object('recipientScope','envelope','recipientEmails',jsonb_build_array('client'||(t.i-1)||'@notify.example.invalid'))
        else '{}'::jsonb end,now()-t.i*interval '1 second'
      from unnest($1::text[]) with ordinality t(token,i) join inboxes b on b.i=1+((t.i-1)%$2)`,
    [tokens, n, domain],
  );
  await db.query("vacuum analyze emails");
  await db.query("analyze accounts; analyze share_rules");
  return {
    tokens,
    ids: (await db.query("select id from inboxes order by i")).rows.map((r) => r.id),
  };
}

async function benchmarkPages(origin, cookie, n, output) {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    headless: true,
  });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const [name, value] = cookie.split("=");
    await ctx.addCookies([{ name, value, url: origin }]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message.slice(0, 120)));
    await page.route("**/*", (rt) =>
      rt
        .request()
        .url()
        .startsWith(origin + "/")
        ? rt.continue()
        : rt.abort(),
    );
    for (const [path, sel] of [
      ["/admin", ".mailbox-row,.folder-row"],
      ["/admin/accounts", "[aria-label='更多邮箱操作']"],
      ["/admin/shares", "article"],
    ]) {
      const dom = [];
      for (let i = 0; i < 3; i++) {
        await page.goto(origin + path, { waitUntil: "domcontentloaded" });
        await page.locator(sel).first().waitFor();
        await page.waitForTimeout(150);
        dom.push(await page.locator("*").count());
      }
      output[path] = { elements: stats(dom) };
      if (path === "/admin" && n > 30) {
        const input = page.locator("input[aria-label='查找邮箱']").first();
        await input.fill("inbox" + String(n).padStart(4, "0") + "@");
        const target = page
          .locator(".mailbox-row[title^='inbox" + String(n).padStart(4, "0") + "@']")
          .first();
        await target.click();
        await page.locator(".account-chip").first().waitFor();
      }
      if (path === "/admin/accounts" && n > 50) {
        await page.getByLabel("下一页", { exact: true }).first().click();
        await page.waitForFunction(
          () => document.querySelector("select[aria-label='跳到第几页']")?.value === "2",
        );
        assert((await page.locator(sel).count()) <= 50);
      }
    }
    const input = page.getByLabel("搜索分享", { exact: true });
    const times = [];
    for (let i = 0; i < rounds; i++) {
      await input.fill(i % 2 ? "inbox0002" : "zz-none");
      await page.waitForFunction(
        (matches) =>
          document.querySelectorAll("article").length === matches &&
          !document.querySelector("[aria-busy=true]"),
        i % 2 ? 1 : 0,
      );
      const elapsed = await input.evaluate(async (input) => {
        const start = performance.now();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return performance.now() - start;
      });
      times.push(elapsed);
      await page.waitForFunction(
        (count) =>
          document.querySelectorAll("article").length === count &&
          !document.querySelector("[aria-busy=true]"),
        Math.min(50, n === 12 ? 2 : n),
      );
    }
    output.clearSearch = stats(times);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

export async function scaleSuite(ctx) {
  const { mode, db, origin, cookie } = ctx;
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  assert.match(
    (await db.query("select current_database() n")).rows[0].n,
    /^mailhub_qa_[a-f0-9]{32}$/,
  );
  const sample = {};
  const out = process.env.MAILHUB_TEST_REPORT || "reports/scale.json";
  await mkdir(dirname(out), { recursive: true });
  const save = async () => writeFile(out, JSON.stringify(sample, null, 2) + "\n");
  const timed = async (path, method = "GET") => {
    const start = performance.now();
    const res = await fetch(origin + path, {
      method,
      headers: path.startsWith("/api/public/") ? {} : { cookie },
    });
    const text = await res.text();
    const ms = performance.now() - start;
    assert(res.ok, path.slice(0, 18) + " status " + res.status);
    return {
      ms,
      size: Buffer.byteLength(text),
      data: text.startsWith("{") ? JSON.parse(text) : null,
    };
  };
  async function measure(path, method) {
    const values = [];
    await timed(path, method);
    let last;
    for (let i = 0; i < rounds; i++) {
      last = await timed(path, method);
      values.push(last.ms);
    }
    return { ...stats(values), kb: fmt(last.size / 1024) };
  }
  if (mode === "shared") {
    const { runSharedHost } = await import("./shared-host.mjs");
    await runSharedHost(ctx, { seed, timed, measure, stats, connectStream, sample });
    await save();
    return;
  }
  const publicUrl = (t) => "/api/public/" + t + "?summary=1";
  if (["sync", "idle", "queue", "pressure"].includes(mode)) {
    await syncLoad(ctx, sample, timed, measure);
    await save();
    return;
  }
  if (mode === "streams") {
    const independent = await seed(db, large, large * 100, large);
    sample.independent = await testStreams(ctx, independent, timed);
    await save();
    const domain = await seed(db, 1, large * 100, large, true);
    sample.domain = await testStreams(ctx, domain, timed, true);
    await save();
    return;
  }
  if (mode === "ux") {
    const { ids, tokens } = await seed(db, large, large * 10, large);
    const { uxAudit } = await import("./ux-audit.mjs");
    await uxAudit({ ...ctx, ids, tokens, sample, timed });
    await save();
    return;
  }
  const sizes = [
    [12, 528, 2],
    [100, 10000, 100],
    [500, 50000, 500],
    [large, large * 100, large],
  ];
  for (const [n, m, r] of sizes) {
    if (mode !== "all" && mode !== String(n)) continue;
    console.log("Fixture", n, m, r);
    const { tokens, ids } = await seed(db, n, m, r);
    const base = "/api/emails?pageSize=30&";
    const deep = Math.max(1, Math.floor((m * 0.9) / 30));
    const boundary = (await timed(base + "page=" + (deep - 1))).data.nextCursor;
    const paths = {
      first: base + "page=1",
      deep: base + "page=" + deep,
      seek: base + "page=" + deep + "&cursor=" + boundary,
      rare: base + "q=rarematch&count=defer",
      rareCount: base + "q=rarematch",
      miss: base + "q=zz-nonmatching-qa-t9&count=defer",
      otp: base + "hasOtp=true",
      unread: base + "unreadOnly=true",
      one: base + "accountId=" + ids[1],
      recipient: base + "accountId=" + ids[0] + "&recipient=client1@notify.example.invalid",
      recent: "/api/accounts/" + ids[0] + "/recipients",
      folders: "/api/accounts?inbox=1",
      accounts: "/api/accounts",
      compact: "/api/accounts?compact=1",
      shares: "/api/shares",
      html: "/admin",
      public: publicUrl(tokens[0]),
    };
    const result = (sample[n] = {});
    assert.equal((await timed(paths.rareCount)).data.total, Math.floor(m / 7777));
    assert.equal((await timed(paths.first)).data.total, m);
    assert.deepEqual(
      (await timed(paths.deep)).data.emails.map((e) => e.id),
      (await timed(paths.seek)).data.emails.map((e) => e.id),
    );
    for (const [label, path] of Object.entries(paths)) result[label] = await measure(path);
    console.log(
      "API",
      n,
      Object.entries(result)
        .map(([k, v]) => k + "=" + v.p95)
        .join(" "),
    );
    await save();
    if (n === large) {
      for (const d of [0, 2, 4, 6]) {
        const guests = [],
          admin = [],
          search = [];
        for (let round = 0; round < 8; round++) {
          const queries = Promise.all(Array.from({ length: d }, () => timed(paths.rare)));
          if (d) await delay(17);
          const [list, ...feeds] = await Promise.all([
            timed(paths.first),
            ...Array.from({ length: 12 }, (_, i) =>
              timed(publicUrl(tokens[1 + i + round * 12 + d * 100])),
            ),
          ]);
          guests.push(...feeds.map((v) => v.ms));
          admin.push(list.ms);
          search.push(...(await queries).map((v) => v.ms));
        }
        result["mixed" + d] = {
          guests: stats(guests),
          admin: stats(admin),
          search: d ? stats(search) : null,
        };
        console.log("Mixed", d, result["mixed" + d].guests);
      }
      await save();
    }
    if (process.env.MAILHUB_TEST_BROWSER === "1") {
      await benchmarkPages(origin, cookie, n, result);
      console.log(
        "DOM",
        n,
        result["/admin"].elements.p50,
        result["/admin/accounts"].elements.p50,
        result["/admin/shares"].elements.p50,
        "clear",
        result.clearSearch.p95,
      );
      await save();
    }
    if (n === large && process.env.MAILHUB_TEST_BUDGETS === "1") {
      assert(result.first.p95 <= 10, "inbox p95 exceeded 10ms");
      assert(result.rare.p95 <= 50, "first search page p95 exceeded 50ms");
      assert(result.mixed6.guests.p95 <= 100, "mixed visitor p95 exceeded 100ms");
      if (result.clearSearch) {
        assert(result.clearSearch.p95 <= 100, "input-to-paint p95 exceeded 100ms");
        for (const path of ["/admin/accounts", "/admin/shares"])
          assert(result[path].elements.p50 <= 5000, "large initial DOM on " + path);
      }
    }
  }
  if (mode === "all" || mode === "domain") {
    console.log("Shared domain", large, large * 100);
    const { tokens } = await seed(db, 1, large * 100, large, true);
    const result = (sample.domain = {});
    for (const key of ["all", "window", "legacy"]) {
      if (key === "window") await db.query("update share_rules set time_window_minutes=15");
      if (key === "legacy")
        await db.query(
          "update share_rules set time_window_minutes=null, whitelist_config=whitelist_config-'recipientScope'",
        );
      const values = [];
      for (let i = 0; i < 4; i++) {
        const feeds = await Promise.all(
          tokens.slice(1 + i * 12, 13 + i * 12).map((t) => timed(publicUrl(t))),
        );
        assert(feeds.every((f) => f.data.emails.length > 0));
        values.push(...feeds.map((f) => f.ms));
      }
      result[key] = stats(values);
      console.log("domain", key, result[key]);
      await save();
    }
  }
}

async function syncLoad({ mode, db, env, imap, start, waitFor, cookie }, sample, timed) {
  const n = mode === "pressure" ? 28 : mode === "idle" ? 48 : large;
  const { encryptJson } = createRequire(import.meta.url)("../dist-worker/lib/crypto.js");
  process.env.ENCRYPTION_KEY = env.ENCRYPTION_KEY;
  const credentials = Array.from({ length: n }, (_, i) =>
    encryptJson({
      type: "imap",
      host: "127.0.0.1",
      port: imap.port,
      secure: false,
      username: "user" + i + "@example.invalid",
      password: "test-only",
      authMode: "password",
    }),
  );
  await db.query(
    `insert into accounts(email,provider,credentials_enc,sync_interval_sec)
    select 'imap-'||i||'@example.invalid','imap',v,3600 from unnest($1::text[]) with ordinality q(v,i)`,
    [credentials],
  );
  imap.stats.empty = true;
  imap.stats.greetingDelay = mode === "idle" ? 80 : 420;
  env.IMAP_IDLE_MAX = mode === "idle" ? "6" : "0";
  env.IMAP_IDLE_PER_HOST = "3";
  if (mode === "pressure") {
    const { runPressure } = await import("./pressure.mjs");
    return runPressure({ db, env, imap, start, waitFor }, sample, timed, n);
  }
  const path = "/api/accounts/sync-all";
  const submit = async () => timed(path, "POST");
  const unique = [];
  const cancel = async (id) => {
    const res = await fetch(env.APP_BASE_URL + path, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ action: "cancel", runId: id }),
    });
    assert(res.ok);
    assert.equal((await res.json()).run.cancelled, n);
  };
  if (mode !== "idle") {
    for (let i = 0; i < rounds; i++) {
      const round = await submit();
      assert.equal(round.data.added, n);
      unique.push(round.ms);
      await cancel(round.data.runId);
    }
    sample.admission = stats(unique);
    assert(sample.admission.p95 <= 500);
  } else {
    await db.query("update accounts set status='paused' where email='imap-1@example.invalid'");
    await db.query(
      "update accounts set status='error',retry_at=now()+interval '300 seconds' where email in ('imap-2@example.invalid','imap-3@example.invalid')",
    );
  }
  const first = await submit();
  const target = mode === "idle" ? n - 3 : n;
  assert.equal(first.data.added, target);
  const key = first.data.runId;
  const shared = [];
  for (let i = 0; i < rounds; i++) {
    const r = await submit();
    assert.equal(r.data.runId, key);
    assert.equal(r.data.added, 0);
    shared.push(r.ms);
  }
  sample.dedup = stats(shared);
  console.log("Acceptance", sample);
  if (mode === "queue") return;
  const begin = Date.now();
  const workers = [start("dist-worker/worker/index.js")];
  if (mode === "idle") workers.push(start("dist-worker/worker/index.js"));
  const progress = async () => (await timed(path + "?run=" + key)).data.run;
  let last = 0;
  let next = Date.now() + 30000;
  await waitFor(
    async () => {
      await delay(850);
      const p = await progress();
      if (p.failed) throw new Error("Unexpected failed jobs: " + p.failed);
      assert(p.succeeded >= last);
      last = p.succeeded;
      if (Date.now() >= next) {
        console.log(
          "Progress",
          last,
          "/",
          target,
          "logins",
          imap.logins.length,
          "peak",
          imap.stats.peak,
        );
        next += 30000;
      }
      return last === target;
    },
    "all scheduled sync jobs",
    n * 850 + 30000,
  );
  // Count established IDLE subscriptions, not sockets still logging in.
  // The bounded local retries must recover before the next 60 s reconcile.
  if (mode === "idle")
    await waitFor(() => imap.idling() === 3, "all three IDLE subscriptions", 12000);
  const arrivals = imap.arrivals;
  const rate = Math.max(
    ...arrivals.map((t) => arrivals.filter((v) => v >= t && v < t + 1000).length),
  );
  const {
    rows: [statsRow],
  } = await db.query(
    "select count(*) filter(where last_sync_at is not null)::int as synced from accounts",
  );
  sample.completion = {
    seconds: fmt((Date.now() - begin) / 1000),
    logins: imap.logins.length,
    connections: arrivals.length,
    peak: imap.stats.peak,
    active: imap.active(),
    peakPerSec: rate,
    ...statsRow,
  };
  console.log("Completed", sample.completion);
  assert.equal(statsRow.synced, target);
  assert(rate <= 8);
  if (mode === "idle") {
    assert.equal(imap.active(), 3);
    assert.equal(imap.idling(), 3);
    assert(imap.stats.peak <= 7);
    assert.equal(imap.logins.length, target + 3);
    // imap-1 through imap-3 map to the zero-based fixture users 0 to 2.
    assert.equal(imap.syntheticLogins.size, target);
    for (let index = 0; index < n; index++) {
      const count = imap.syntheticLogins.get(index) ?? 0;
      assert(index < 3 ? count === 0 : count === 1 || count === 2);
    }
    assert.equal(
      (
        await db.query(
          "select 1 from accounts where status in ('paused','error') and last_sync_at is not null",
        )
      ).rowCount,
      0,
    );
  } else {
    assert(imap.stats.peak <= 4);
    assert.equal(imap.logins.length, n);
  }
  await Promise.all(
    workers.map(async (child) => {
      child.kill("SIGTERM");
      await once(child, "exit");
    }),
  );
}

function connectStream(origin, streams, token) {
  const state = { token, pings: 0, updates: 0, rechecks: 0, revoked: 0, ended: false };
  streams.push(state);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Missing welcome event")), 15000);
    state.req = requestStream(
      origin + "/api/public/" + token + "/stream",
      { agent: false },
      (res) => {
        if (res.statusCode !== 200) {
          clearTimeout(timer);
          res.resume();
          return reject(new Error("Stream HTTP " + res.statusCode));
        }
        let buffer = "";
        res.setEncoding("utf8");
        res.on("data", (part) => {
          buffer += part;
          const messages = buffer.split("\n\n");
          buffer = messages.pop();
          for (const msg of messages) {
            if (msg.startsWith("event: connected")) {
              clearTimeout(timer);
              resolve(state);
            }
            if (msg.startsWith(": ping")) state.pings++;
            if (msg.startsWith("event: new_email")) state.updates++;
            if (msg.startsWith("event: revalidate")) state.rechecks++;
            if (msg.startsWith("event: rule_changed")) state.revoked++;
          }
        });
        res.on("end", () => (state.ended = true));
        res.on("error", () => (state.error = true));
      },
    );
    state.req.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

// One browser connection per visitor, all against the disposable local server.
async function testStreams(
  { db, origin, cookie, waitFor },
  { tokens, ids },
  timed,
  domain = false,
) {
  const streams = [];
  const result = {};
  const read = (token) => timed("/api/public/" + token + "?summary=1");
  async function batches(items, size, work) {
    const values = [];
    for (let i = 0; i < items.length; i += size) {
      values.push(...(await Promise.all(items.slice(i, i + size).map(work))));
    }
    return values;
  }
  async function measure(items, size) {
    const feeds = await batches(items, size, read);
    return stats(feeds.map((t) => t.ms));
  }
  const connect = (token) => connectStream(origin, streams, token);
  const active = domain ? tokens.slice(0, 24) : tokens;
  try {
    if (!domain) {
      result.direct = await measure(tokens, 24);
      for (const size of [10, 30, 60])
        result["burst" + size] = await measure(tokens.slice(0, size * 4), size);
      console.log("Public responses", result);
    }
    await batches(active, 24, connect);
    result.connected = streams.length;
    if (!domain) result.connectedReads = await measure(tokens, 24);
    await batches(Array(15).fill(tokens[0]), 5, connect);
    const mail = (await read(tokens[0])).data.emails[0];
    const {
      rows: [m],
    } = await db.query("select envelope_to,received_at from emails where id=$1 and account_id=$2", [
      mail.id,
      ids[0],
    ]);
    const start = performance.now();
    await db.query("select pg_notify('new_email',$1)", [
      JSON.stringify({
        emailId: mail.id,
        accountId: ids[0],
        receivedAt: m.received_at,
        delivery: createHash("sha256").update(m.envelope_to.toLowerCase().trim()).digest("hex"),
      }),
    ]);
    const target = streams.filter((s) => s.token === tokens[0]);
    const rest = streams.filter((s) => s.token !== tokens[0]);
    const deadline = Date.now() + 5000;
    while (!target.every((s) => s.updates === 1) && Date.now() < deadline) await delay(3);
    result.notifyMs = fmt(performance.now() - start);
    assert.equal(target.filter((s) => s.updates === 1).length, 16);
    const {
      rows: [rule],
    } = await db.query("select id from share_rules where token=$1", [tokens[0]]);
    const changed = await fetch(origin + "/api/shares/" + rule.id, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(changed.status, 200);
    await changed.text();
    await waitFor(
      () => target.every((s) => s.ended && s.revoked === 1),
      "close all revoked connections",
    );
    result.revoked = target.length;
    const blocked = await fetch(origin + "/api/public/" + tokens[0] + "?summary=1");
    assert.equal(blocked.status, 404);
    await blocked.text();
    console.log("Streams", result);
    await waitFor(() => rest.every((s) => s.pings > 0), "non-target heartbeats", 33000);
    result.heartbeats = rest.filter((s) => s.pings > 0).length;
    result.unexpected = rest.filter((s) => s.revoked || s.updates || s.error || s.ended).length;
    assert.equal(result.unexpected, 0);
    console.log("Heartbeat", result.heartbeats, "unrelated events", result.unexpected);
    return result;
  } finally {
    for (const state of streams) state.req?.destroy();
  }
}
