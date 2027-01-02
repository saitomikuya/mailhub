// Run against a freshly built application. Use a local PostgreSQL instance whose
// user may create databases. The default application DATABASE_URL is never used.
import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { access, cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { imapFixture } from "../tests/imap-fixture.mjs";

const adminUrl = new URL(process.env.MAILHUB_TEST_DATABASE_URL || "http://invalid");
assert(
  ["127.0.0.1", "[::1]"].includes(adminUrl.hostname) &&
    ["postgres:", "postgresql:"].includes(adminUrl.protocol) &&
    !adminUrl.search,
  "MAILHUB_TEST_DATABASE_URL must point to a local test PostgreSQL server on 127.0.0.1 or ::1 with no query parameters",
);
const packaged = process.env.MAILHUB_TEST_STANDALONE_ROOT === "1";
const webEntry = packaged ? "server.js" : ".next/standalone/server.js";
await Promise.all(
  [webEntry, "dist-worker/worker/index.js", "dist-worker/db/migrate.js"].map((path) =>
    access(path),
  ),
);
const withBrowser = process.env.MAILHUB_TEST_BROWSER === "1";
if (withBrowser) {
  assert(
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    "Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH to run the browser flow",
  );
  if (!packaged) await cp(".next/static", ".next/standalone/.next/static", { recursive: true });
}
const random = () => randomBytes(16).toString("hex");
const dbName = "mailhub_qa_" + random();
const dbUrl = new URL(adminUrl);
dbUrl.pathname = "/" + dbName;
const pgAdmin = new pg.Client({ connectionString: adminUrl.href });
const db = new pg.Client({ connectionString: dbUrl.href });
const temp = await mkdtemp(join(tmpdir(), "mailhub-integration-"));
const portCheck = createServer().listen(0, "127.0.0.1");
await once(portCheck, "listening");
const port = portCheck.address().port;
portCheck.close();
const origin = "http://127.0.0.1:" + port;
// Compare requests to the production build, including packaged images.
// Record only route templates and methods, never parameters or credentials.
const manifest = JSON.parse(await readFile(".next/server/app-paths-manifest.json", "utf8"));
const routes = Object.keys(manifest)
  .filter((k) => k.startsWith("/api/") && k.endsWith("/route"))
  .map((k) => k.slice(0, -6))
  .sort((a, b) => a.includes("[") - b.includes("["));
const covered = new Set(),
  methods = new Set();
async function fetch(url, init) {
  const target = new URL(url);
  assert.equal(target.origin, origin);
  const res = await globalThis.fetch(url, init);
  const segments = target.pathname.split("/");
  const route = routes.find((path) => {
    const parts = path.split("/");
    return (
      parts.length === segments.length &&
      parts.every((p, i) => p.startsWith("[") || segments[i] === p)
    );
  });
  if (route && res.status < 500) {
    covered.add(route);
    methods.add((init?.method ?? "GET") + " " + route);
  }
  return res;
}
const imap = await imapFixture();
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
  HOSTNAME: "127.0.0.1",
  PORT: String(port),
  APP_BASE_URL: origin,
  DATABASE_URL: dbUrl.href,
  DATA_DIR: temp,
  ENCRYPTION_KEY: random() + random(),
  INBOUND_WEBHOOK_SECRET: random(),
  ADMIN_USERNAME: "",
  ADMIN_PASSWORD: "",
  WORKER_TICK_MS: "2000",
};
let created = false;
const children = new Set();
function start(entry) {
  const child = spawn(process.execPath, [entry], { env, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  child.once("exit", () => children.delete(child));
  child.stdout.on("data", () => {});
  child.stderr.on("data", (chunk) => {
    const s = chunk.toString();
    if (!s.includes("DeprecationWarning") && !s.includes("trace-deprecation"))
      console.error(s.slice(0, 350));
  });
  return child;
}
async function waitFor(fn, reason, limit = 12000) {
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await delay(140);
  }
  throw new Error("Timed out: " + reason);
}
const sessions = {};
let requests = 0;
async function call(
  path,
  { method = "GET", data, as = "owner", expect = 200, headers = {}, binary = false, raw } = {},
) {
  const res = await fetch(origin + path, {
    method,
    headers: {
      ...(sessions[as] ? { Cookie: sessions[as] } : {}),
      ...(data ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: raw ?? (data ? JSON.stringify(data) : undefined),
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  });
  requests++;
  const cookie = res.headers.get("set-cookie");
  if (cookie && as !== "guest") sessions[as] = cookie.split(";")[0];
  if (res.status !== expect) {
    const detail = await res.json().catch(() => null);
    throw new Error(
      method +
        " " +
        path.split("?")[0] +
        " expected " +
        expect +
        " received " +
        res.status +
        " " +
        (detail?.error || ""),
    );
  }
  return binary ? Buffer.from(await res.arrayBuffer()) : await res.json();
}
const post = (path, data, expect = 200, as = "owner") =>
  call(path, { method: "POST", data, expect, as });
const patch = (path, data, expect = 200) => call(path, { method: "PATCH", data, expect });
const remove = async (path, expect = 200) => {
  const headers = path.startsWith("/api/accounts/")
    ? { "X-MailHub-Confirmation": (await call(path)).proof }
    : {};
  return call(path, { method: "DELETE", expect, headers });
};
const get = (path) => call(path);
const password = random();
const username = "qa-user";
const login = { username, password };
const checkDb = async (sql, args = []) => (await db.query(sql, args)).rows;
async function listen(as, path = "/api/events") {
  const ctrl = new AbortController();
  const stream = await fetch(origin + path, {
    headers: { Cookie: sessions[as] },
    signal: ctrl.signal,
  });
  requests++;
  assert.equal(stream.status, 200);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  const until = async (event) => {
    const timeout = setTimeout(() => ctrl.abort(), 6000);
    try {
      while (!buffer.includes("event: " + event + "\n")) {
        const { value, done } = await reader.read();
        assert(!done, "Stream closed before " + event);
        buffer += value;
      }
      buffer = buffer.slice(buffer.indexOf("event: " + event + "\n") + event.length + 8);
    } finally {
      clearTimeout(timeout);
    }
  };
  await until("connected");
  return { until, close: () => ctrl.abort() };
}
const inbound = "/api/inbound/cloudflare";
const mailbox = "orders@example.invalid";
function deliver(
  to,
  subject,
  body,
  { date = new Date(), uid, extra = [], attachment = false } = {},
) {
  const eml = [
    "From: Test <noreply@example.invalid>",
    "To: " + to,
    "Date: " + date.toUTCString(),
    "Message-Id: <" + (uid || random()) + "@example.invalid>",
    "Subject: " + subject,
    ...extra,
    "MIME-Version: 1.0",
    ...(attachment
      ? [
          'Content-Type: multipart/mixed; boundary="fixture"',
          "",
          "--fixture",
          'Content-Type: multipart/alternative; boundary="choice"',
          "",
          "--choice",
        ]
      : []),
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
    ...(attachment
      ? [
          "--choice",
          'Content-Type: multipart/related; boundary="related"',
          "",
          "--related",
          "Content-Type: text/html; charset=utf-8",
          "",
          "<p>" + body + "</p>",
          '<img src="cid:local" alt="inline-test">',
          '<img src="https://images.example.invalid/receipt.gif" alt="external-test">',
          "--related",
          "Content-Type: image/gif",
          "Content-Transfer-Encoding: base64",
          "Content-ID: <local>",
          "Content-Disposition: inline",
          "",
          "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
          "--related--",
          "--choice--",
          "--fixture",
          'Content-Type: text/plain; name="sample.txt"',
          'Content-Disposition: attachment; filename="sample.txt"',
          "",
          "fixture file",
          "--fixture--",
        ]
      : []),
  ].join("\r\n");
  return () =>
    call(inbound, {
      method: "POST",
      as: "guest",
      raw: eml,
      headers: {
        "content-type": "message/rfc822",
        "x-envelope-to": to,
        "x-webhook-secret": env.INBOUND_WEBHOOK_SECRET,
      },
    });
}

async function run() {
  await pgAdmin.connect();
  await pgAdmin.query("CREATE DATABASE " + dbName);
  created = true;
  await db.connect();
  const migrations = await Promise.all(
    [1, 2].map(async () => once(start("dist-worker/db/migrate.js"), "exit")),
  );
  for (const [status] of migrations) assert.equal(status, 0, "database migrations");
  const web = start(webEntry);
  await waitFor(async () => {
    assert.equal(web.exitCode, null);
    return fetch(origin + "/api/health")
      .then((r) => r.ok)
      .catch(() => false);
  }, "application health");
  console.log("✓ concurrent migrations and production server startup");
  assert.equal((await get("/api/auth/me")).initialized, false);
  for (const path of [
    "/api/accounts",
    "/api/emails",
    "/api/shares",
    "/api/settings",
    "/api/events",
  ]) {
    await call(path, { as: "guest", expect: 401 });
  }
  if (withBrowser && !process.env.MAILHUB_TEST_SCALE) {
    const { checkSetupForm } = await import("../tests/browser-flow.mjs");
    await checkSetupForm({ origin, ...login });
  }
  const setup = await Promise.all(
    ["owner", "contender"].map(async (name) => {
      const res = await fetch(origin + "/api/auth/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(login),
      });
      if (res.ok) sessions.owner = res.headers.get("set-cookie").split(";")[0];
      return res.status;
    }),
  );
  assert.deepEqual(setup.sort(), [201, 403]);
  assert.equal((await checkDb("select id from admin_users")).length, 1);
  if (process.env.MAILHUB_TEST_SCALE) {
    const { scaleSuite } = await import("../tests/scale.mjs");
    return scaleSuite({
      mode: process.env.MAILHUB_TEST_SCALE,
      origin,
      cookie: sessions.owner,
      db,
      env,
      start,
      imap,
      waitFor,
    });
  }
  await post("/api/auth/login", login, 200, "second");
  const next = random();
  const stale = await listen("second");
  try {
    await post("/api/auth/password", { currentPassword: password, newPassword: next });
    await stale.until("session_ended");
  } finally {
    stale.close();
  }
  assert.equal((await get("/api/auth/me")).authenticated, true);
  assert.equal((await call("/api/auth/me", { as: "second" })).authenticated, false);
  await post("/api/auth/login", { username, password: next }, 200, "second");
  const loggedOut = await listen("second");
  try {
    await post("/api/auth/logout", undefined, 200, "second");
    await loggedOut.until("session_ended");
  } finally {
    loggedOut.close();
  }
  assert.equal((await call("/api/auth/me", { as: "second" })).authenticated, false);
  console.log("✓ initialization race, session isolation, password change and logout");

  const put = async (data, expect = 200) => call("/api/settings", { method: "PUT", data, expect });
  await put({ appBaseUrl: origin + "/unexpected" }, 400);
  await put({ googleClientId: "mock-client", googleClientSecret: "sample-application-secret" });
  const settings = await get("/api/settings");
  assert.equal(settings.status.gmailOAuthReady, true);
  assert(!JSON.stringify(settings).includes("sample-application-secret"));
  const oauth = await fetch(origin + "/api/oauth/gmail/start", {
    headers: { Cookie: sessions.owner },
    redirect: "manual",
  });
  assert(oauth.status >= 300 && oauth.status < 400);
  const consent = new URL(oauth.headers.get("location"));
  assert.equal(consent.searchParams.get("redirect_uri"), origin + "/api/oauth/gmail/callback");
  assert(consent.searchParams.get("scope").includes("gmail.modify"));
  await put({ microsoftClientId: "mock-outlook", microsoftClientSecret: "sample-client-secret" });
  const outlook = await fetch(origin + "/api/oauth/outlook/start", {
    headers: { cookie: sessions.owner },
    redirect: "manual",
  });
  assert(outlook.status >= 300 && outlook.status < 400);
  const authorize = new URL(outlook.headers.get("location"));
  assert.equal(authorize.hostname, "login.microsoftonline.com");
  assert.equal(authorize.searchParams.get("redirect_uri"), origin + "/api/oauth/outlook/callback");
  for (const provider of ["gmail", "outlook"]) {
    const result = await fetch(
      origin + "/api/oauth/" + provider + "/callback?error=access_denied",
      {
        headers: { cookie: sessions.owner },
        redirect: "manual",
      },
    );
    assert(result.status >= 300 && result.status < 400);
    const destination = new URL(result.headers.get("location"));
    assert.equal(destination.origin, origin);
    assert.equal(destination.pathname, "/admin/accounts");
    assert(destination.searchParams.get("error").includes("取消"));
  }
  await put({
    clearKeys: [
      "googleClientId",
      "googleClientSecret",
      "microsoftClientId",
      "microsoftClientSecret",
    ],
  });
  const wh = await post("/api/settings/test-webhook");
  assert.equal(wh.ok, true);
  assert.equal((await get("/api/emails")).total, 0);
  console.log("✓ settings, OAuth redirect and dry-run without writing mail");

  const personal = "personal@example.invalid";
  const input = { provider: "forward_virtual", email: mailbox, groupName: "Order group" };
  const createdBox = (await post("/api/accounts", input, 201)).account;
  const box = createdBox.id;
  await post("/api/accounts", input, 409);
  const batch = {
    items: [{ ...input, email: personal }, { ...input, email: personal }, { email: "bad" }, input],
    testConnections: false,
  };
  assert.deepEqual(
    (await post("/api/accounts/import", { ...batch, dryRun: true })).results.map((r) => r.status),
    ["ok", "skipped", "error", "skipped"],
  );
  assert.equal((await get("/api/accounts")).accounts.length, 1);
  assert.deepEqual(
    (await post("/api/accounts/import", batch)).results.map((r) => r.status),
    ["imported", "skipped", "error", "skipped"],
  );
  const addresses = (await get("/api/accounts?compact=1")).accounts;
  const other = addresses.find((a) => a.email === personal).id;
  await patch("/api/accounts/" + other, { parentCatchAllId: box }, 400);
  await patch("/api/accounts/" + box, { displayName: "Orders", notes: "qa" });
  console.log("✓ validation, duplicate handling, account edit and per-row import");

  const receipt = deliver(mailbox, "Order 10%_off", "Invoice total 10%, confidential body", {
    attachment: true,
  });
  const [first, second] = await Promise.all([receipt(), receipt()]);
  assert.equal(Number(first.inserted) + Number(second.inserted), 1);
  assert.equal(first.emailId, second.emailId);
  const mail = first.emailId;
  const sibling = await deliver(mailbox, "Order 20% discount", "Hidden order", {
    date: new Date(Date.now() - 50000),
  })();
  await deliver(personal, "Order 10%_off", "Personal mail")();
  const otp = await deliver(
    personal,
    "Verification code",
    "Your verification code is 712345. Secret prose.",
  )();
  await deliver(personal, "Password reset code", "Reset password code 111111")();
  await deliver(personal, "Verification code", "Your verification code is 111122.", {
    date: new Date(Date.now() - 2 * 3600000),
  })();
  // A repeatable page boundary must preserve the full timestamp, including
  // microseconds. Only the synthetic records are removed after the test.
  await db.query(
    "insert into emails(account_id,remote_id,subject,envelope_to,to_addresses,received_at) select $1,'p:'||i,'cursor-sample',case when i=1 then 'A@example.invalid' else 'ba@example.invalid' end,jsonb_build_array('a@example.invalid'::text),date_trunc('second',now())+i*interval '1 microsecond' from generate_series(1,9) i",
    [box],
  );
  const queryPage = "/api/emails?q=cursor-sample&count=defer&pageSize=3";
  const p1 = await get(queryPage),
    p2 = await get(queryPage + "&page=2&cursor=" + p1.nextCursor);
  const p3 = await get(queryPage + "&page=3&cursor=" + p2.nextCursor);
  assert.equal(new Set([...p1.emails, ...p2.emails, ...p3.emails].map((m) => m.id)).size, 9);
  assert.equal(p1.precise, false);
  assert.equal(p3.hasNext, false);
  assert.deepEqual((await get(queryPage + "&page=2&cursor=" + p3.prevCursor)).emails, p2.emails);
  assert.equal((await get("/api/emails?recipient=a%40example.invalid")).total, 1);
  await db.query("delete from emails where remote_id like 'p:%'");
  const all = await get("/api/emails?page=bad&pageSize=9999");
  assert.equal(all.page, 1);
  assert.equal(all.pageSize, 100);
  assert.equal(all.total, 6);
  assert(!all.emails.some((m) => "htmlBodySanitized" in m || "textBody" in m));
  assert.equal((await get("/api/emails?q=%25_")).total, 2);
  assert.equal((await get("/api/emails?group=Order%20group&hasAttachments=true")).total, 1);
  assert.equal((await get("/api/emails?hasOtp=true")).total, 3);
  // All writes bind to the exact set shown in the short-lived preview.
  const prepare = async (body) => {
    const { proof, affected } = await post("/api/emails/bulk", { ...body, preview: true });
    assert(proof && affected > 0);
    return { ...body, proof };
  };
  const scope = { action: "markAllRead", accountId: box, q: "10%_", hasAttachments: true };
  await post("/api/emails/bulk", { ...scope, expected: 2 }, 409);
  assert.equal((await get("/api/emails")).unread, 6);
  await post(
    "/api/emails/bulk",
    { action: "delete", ids: [mail], accountId: other, preview: true },
    409,
  );
  const guarded = await prepare({ action: "delete", ids: [mail], accountId: box });
  await post("/api/emails/bulk", { ...guarded, accountId: other }, 409);
  await post("/api/emails/bulk", { ...guarded, ids: [sibling.emailId] }, 409);
  await post("/api/emails/bulk", { ...guarded, proof: undefined }, 409);
  await post("/api/emails/bulk", { ...guarded, action: "star" }, 409);
  await db.query("update emails set is_read=true where id=$1", [mail]);
  const sameCount = await prepare({ action: "markAllRead", accountId: box });
  await db.query("update emails set is_read=not is_read where account_id=$1", [box]);
  await post("/api/emails/bulk", sameCount, 409);
  assert.equal((await get("/api/emails")).unread, 5);
  await db.query("update emails set is_read=false where account_id=$1", [box]);
  await post("/api/emails/bulk", guarded, 409);
  assert.equal((await get("/api/emails")).unread, 6);
  const live = await listen("owner");
  try {
    assert.equal(
      (await post("/api/emails/bulk", await prepare({ ...scope, expected: 1 }))).affected,
      1,
    );
    await live.until("revalidate");
    await patch("/api/emails/" + mail, { isStarred: true });
    await live.until("revalidate");
  } finally {
    live.close();
  }
  console.log("✓ live state updates, logout and credential rotation end active streams");
  assert.equal((await get("/api/emails")).unread, 5);
  await post("/api/emails/bulk", { action: "markAllRead", unrecognized: true }, 400);
  for (const action of ["star", "unstar", "markRead", "markUnread"]) {
    const res = await post(
      "/api/emails/bulk",
      await prepare({ action, ids: [mail, mail, otp.emailId] }),
    );
    assert.equal(res.affected, action === "star" || action === "markRead" ? 1 : 2);
    assert.equal(res.queued, 0);
  }
  const detail = (await get("/api/emails/" + mail)).email;
  assert.match(detail.htmlBodySanitized, /src="data:image\/gif;base64,/);
  assert.match(detail.htmlBodySanitized, /src="https:\/\/images\.example\.invalid\/receipt.gif"/);
  const attachment = detail.attachments[0].id;
  assert.equal(detail.attachments.length, 1);
  assert.equal(
    (await call("/api/emails/" + mail + "/attachments/" + attachment, { binary: true })).toString(),
    "fixture file",
  );
  assert(
    (await call("/api/emails/" + mail + "/eml", { binary: true })).includes("confidential body"),
  );
  console.log(
    "✓ MIME ingestion, deduplication, attachments, literal search, atomic filtered updates",
  );

  const domain = (
    await post(
      "/api/accounts",
      { provider: "cloudflare_domain", domain: "mail.example.invalid" },
      201,
    )
  ).account.id;
  const restricted = {
    name: "Scoped sample",
    mode: "OTP",
    accountIds: [domain],
    allowRawBody: false,
  };
  await post("/api/shares", restricted, 400);
  await db.query(
    "insert into emails(account_id,remote_id,subject,envelope_to,to_addresses,received_at) select $1,'domain:'||i,'receipt '||i,case when i=210 then 'one@mail.example.invalid' else 'two@mail.example.invalid' end,jsonb_build_array('one@mail.example.invalid'::text),now()-interval '1 second'*i from generate_series(1,210) i",
    [domain],
  );
  const precise = {
    ...restricted,
    whitelistConfig: { recipientScope: "envelope", recipientEmails: ["one@mail.example.invalid"] },
  };
  const previewed = await post("/api/shares/test", precise);
  const narrow = (await post("/api/shares", precise, 201)).rule;
  const feed = await call("/api/public/" + narrow.token + "?summary=1", { as: "visitor" });
  assert.equal(previewed.matched.length, 1);
  assert.equal(feed.emails[0].subject, "receipt 210");
  assert.deepEqual(
    previewed.matched.map((m) => m.id),
    feed.emails.map((m) => m.id),
  );
  // Older links include To/Cc matches. Their results and order must be
  // preserved, including after a name-only edit. New envelope links stay narrow.
  const byHeader = {
    ...restricted,
    maxItems: 2,
    whitelistConfig: { recipientScope: "headers", recipientEmails: ["one@mail.example.invalid"] },
  };
  const headerPreview = await post("/api/shares/test", byHeader);
  const headerRule = (await post("/api/shares", byHeader, 201)).rule;
  const headerPath = "/api/public/" + headerRule.token + "?summary=1";
  const headerResults = (await call(headerPath, { as: "visitor" })).emails;
  assert.deepEqual(
    headerResults.map((m) => m.subject),
    ["receipt 1", "receipt 2"],
  );
  assert.deepEqual(
    headerPreview.matched.filter((m) => !m.expired && !m.limited).map((m) => m.id),
    headerResults.map((m) => m.id),
  );
  await db.query(
    "update share_rules set whitelist_config=whitelist_config-'recipientScope' where id=$1",
    [headerRule.id],
  );
  await patch("/api/shares/" + headerRule.id, { name: "Renamed legacy rule" });
  assert.deepEqual((await call(headerPath, { as: "visitor" })).emails, headerResults);
  await remove("/api/shares/" + headerRule.id);
  // A restricted head must not hide later valid mail, or expand the 200-row
  // candidate window. Lists, diagnostics and direct body access must agree.
  const masked = {
    ...restricted,
    name: "Filtered head",
    maxItems: 2,
    allowRawBody: true,
    whitelistConfig: { recipientScope: "envelope", recipientEmails: ["two@mail.example.invalid"] },
    blacklistConfig: { keywords: ["excluded from feed"] },
  };
  await db.query(
    "update emails set text_body='excluded from feed' where account_id=$1 and split_part(remote_id,':',2)::int<=24",
    [domain],
  );
  const headPreview = await post("/api/shares/test", masked);
  const maskedRule = (await post("/api/shares", masked, 201)).rule;
  const maskedFeed = "/api/public/" + maskedRule.token;
  const visible = (await call(maskedFeed + "?summary=1", { as: "visitor" })).emails;
  assert.deepEqual(
    visible.map((m) => m.subject),
    ["receipt 25", "receipt 26"],
  );
  assert.deepEqual(
    headPreview.matched.filter((m) => !m.expired && !m.limited).map((m) => m.id),
    visible.map((m) => m.id),
  );
  assert.equal(headPreview.summary.blockedTotal, 24);
  assert.equal(headPreview.summary.scanned, 200);
  const readBody = (id, expect) => call(maskedFeed + "/emails/" + id, { as: "visitor", expect });
  await readBody(visible[0].id, 200);
  await readBody(headPreview.blockedByBlacklist[0].id, 404);
  await readBody(headPreview.matched.find((m) => m.limited).id, 404);
  await db.query(
    "update emails set text_body='excluded from feed' where account_id=$1 and split_part(remote_id,':',2)::int<=200",
    [domain],
  );
  assert.equal((await call(maskedFeed + "?summary=1", { as: "visitor" })).emails.length, 0);
  const [outside] = await checkDb(
    "select id from emails where account_id=$1 and remote_id='domain:201'",
    [domain],
  );
  await readBody(outside.id, 404);
  await remove("/api/shares/" + maskedRule.id);
  console.log("✓ short public reads, blocked head, exact visible set and bounded fallback");
  await patch("/api/shares/" + narrow.id, { whitelistConfig: {} }, 400);
  const domainPath = "/api/accounts/" + domain;
  const delivered = await get(domainPath + "/recipients");
  assert.deepEqual(delivered.recipients, ["two@mail.example.invalid", "one@mail.example.invalid"]);
  await db.query(
    `insert into emails(account_id,remote_id,envelope_to,to_addresses,received_at,is_deleted)
    select $1,'skew:'||i,case when i=1 then '  ' when i=2 then 'zabc@mail.example.invalid'
      when i=3 then 'z_%hidden@mail.example.invalid' else 'TWO@mail.example.invalid' end,
      '["Z_%literal@mail.example.invalid"]'::jsonb,
      now() + i*interval '1 second',i=3 from generate_series(1,265)i`,
    [domain],
  );
  const recent = await get(domainPath + "/recipients");
  assert.deepEqual(recent.recipients, [
    "two@mail.example.invalid",
    "zabc@mail.example.invalid",
    "z_%literal@mail.example.invalid",
    "one@mail.example.invalid",
  ]);
  const suggestions = await get(domainPath + "/recipients?prefix=" + encodeURIComponent(" Z_%"));
  assert.deepEqual(suggestions.recipients, ["z_%literal@mail.example.invalid"]);
  assert.deepEqual((await get(domainPath + "/recipients?prefix=on")).recipients, [
    "one@mail.example.invalid",
  ]);
  const countsOnly = (await get("/api/accounts?links=count")).accounts.find((a) => a.id === domain);
  assert.equal(countsOnly.shareCount, 1);
  assert(!Object.hasOwn(countsOnly, "shareRuleNames"));
  assert.equal(
    (await get("/api/accounts")).accounts.find((a) => a.id === domain).shareRuleNames.length,
    1,
  );
  await db.query("delete from emails where account_id=$1 and remote_id like 'skew:%'", [domain]);
  console.log(
    "✓ exact recent recipients, literal prefix, concentrated addresses and linked rule counts",
  );
  const prior = await get(domainPath);
  assert.equal(prior.links.length, 1);
  assert(prior.links[0].last);
  const narrowPath = "/api/shares/" + narrow.id;
  const originalVersion = { "X-MailHub-Version": narrow.updatedAt };
  await call(narrowPath, {
    method: "PATCH",
    data: { name: "Revised sample" },
    headers: originalVersion,
  });
  await call(narrowPath, {
    method: "PATCH",
    data: { allowRawBody: true },
    headers: originalVersion,
    expect: 409,
  });
  await call(narrowPath + "/rotate", { method: "POST", headers: originalVersion, expect: 409 });
  await call(narrowPath, { method: "DELETE", headers: originalVersion, expect: 409 });
  assert.equal((await get(narrowPath)).rule.allowRawBody, false);
  assert.equal((await get(narrowPath)).rule.token, narrow.token);
  await call(domainPath, {
    method: "DELETE",
    expect: 409,
    headers: { "X-MailHub-Confirmation": prior.proof },
  });
  await remove(domainPath);
  assert((await get("/api/shares?status=removed")).rules.find((r) => r.id === narrow.id)?.removed);
  await call("/api/public/" + narrow.token, { as: "visitor", expect: 404 });
  await remove("/api/shares/" + narrow.id);
  const protectedRule = {
    mode: "OTP",
    name: "Temporary",
    accountIds: [other],
    passcode: "abcde123",
    timeWindowMinutes: 15,
    allowRawBody: false,
    allowDownloadEml: true,
    allowDownloadAttachments: false,
    allowDownloadPdf: true,
    whitelistConfig: { subjectKeywords: ["code"] },
  };
  const simulation = await post("/api/shares/test", protectedRule);
  assert.deepEqual(simulation.summary, {
    scanned: 3,
    matchedTotal: 2,
    matchedWithinWindow: 1,
    blockedTotal: 1,
  });
  const secured = (await post("/api/shares", protectedRule, 201)).rule;
  assert(
    secured.hasPasscode &&
      !secured.passcodeHash &&
      !secured.allowDownloadPdf &&
      !secured.allowDownloadEml,
  );
  assert(!JSON.stringify(await get("/api/shares")).includes("abcde123"));
  assert.deepEqual((await post("/api/shares/" + secured.id + "/test")).summary, simulation.summary);
  const publicRoot = "/api/public/" + secured.token;
  await call(publicRoot, { as: "visitor", expect: 401 });
  await post(publicRoot + "/unlock", { passcode: "abcde123" }, 200, "visitor");
  const [page] = await Promise.all([
    call(publicRoot, { as: "visitor" }),
    call(publicRoot, { as: "guest", expect: 401 }),
    call(publicRoot + "?summary=1", { as: "visitor" }),
    call(publicRoot + "?summary=1", { as: "guest", expect: 401 }),
  ]);
  assert.deepEqual(
    page.emails.map((m) => m.id),
    [otp.emailId],
  );
  assert(!JSON.stringify(page).includes("Secret prose"));
  assert.equal(page.emails[0].extractedData.codes[0].code, "712345");
  await call(publicRoot + "/emails/" + otp.emailId, { as: "visitor", expect: 403 });
  const refreshed = await post(publicRoot + "/refresh?summary=1", undefined, 200, "visitor");
  assert(refreshed.cooldownRemainingSec > 0);
  assert(!(await post(publicRoot + "/refresh", undefined, 200, "visitor")).syncedNow);
  const publicStream = await listen("visitor", publicRoot + "/stream");
  try {
    await patch("/api/shares/" + secured.id, { description: "changed" });
    await publicStream.until("rule_changed");
  } finally {
    publicStream.close();
  }
  await call(publicRoot, { as: "visitor", expect: 401 });
  await post("/api/shares/" + secured.id + "/rotate");
  await call(publicRoot, { as: "visitor", expect: 404 });
  await remove("/api/shares/" + secured.id);
  console.log(
    "✓ preview consistency, limited content, passcode, cooldown, rotation and revocation",
  );

  const single = {
    name: "One receipt",
    mode: "RECEIPT",
    accountIds: [box],
    sourceEmailId: mail,
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  };
  await post("/api/shares", { ...single, accountIds: [other] }, 400);
  await post("/api/shares", { ...single, expiresAt: "2000-01-01T00:00:00.000Z" }, 400);
  const receiptShare = (await post("/api/shares", single, 201)).rule;
  const view = "/api/public/" + receiptShare.token;
  const url = view + "/emails/" + mail;
  const summary = await get(view + "?summary=1");
  assert.equal(summary.emails.length, 1);
  assert(!("textBody" in summary.emails[0]));
  assert((await get(url)).textBody.includes("confidential body"));
  assert.equal(
    (await call(url + "/attachments/" + attachment, { binary: true })).toString(),
    "fixture file",
  );
  assert((await call(url + "/eml", { binary: true })).includes("confidential body"));
  if (env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    const [a, b] = await Promise.all([
      call(url + "/pdf", { binary: true }),
      call("/api/emails/" + mail + "/pdf", { binary: true }),
    ]);
    assert(a.equals(b));
    assert.equal(a.subarray(0, 5).toString(), "%PDF-");
    console.log("✓ parallel public and admin PDF export");
  }
  if (withBrowser) {
    const { browserFlow } = await import("../tests/browser-flow.mjs");
    const limited = (await post("/api/shares", {
      ...single,
      name: "Subject only",
      allowRawBody: false,
      allowDownloadAttachments: false,
    }, 201)).rule;
    assert.equal(limited.allowRawBody, false);
    await browserFlow({
      origin, username, password: next, mail, token: receiptShare.token, limitedToken: limited.token,
    });
    await remove("/api/shares/" + limited.id);
  }
  const logPath = "/api/shares/" + receiptShare.id + "/logs";
  await waitFor(
    async () => (await get(logPath)).logs.some((l) => l.action === "DOWNLOAD_EML"),
    "audit log",
  );
  await call(view + "/emails/" + sibling.emailId, { expect: 404 });
  await patch("/api/shares/" + receiptShare.id, { sourceEmailId: null, maxItems: 1 });
  assert.equal((await get(view + "?q=20%25")).emails.length, 0);
  await call(view + "/emails/" + sibling.emailId + "/eml", { expect: 404 });
  await patch("/api/shares/" + receiptShare.id, { sourceEmailId: mail });
  await patch("/api/emails/" + mail, { isDeleted: true });
  assert.equal((await get(view)).emails.length, 0);
  for (const suffix of ["", "/eml", "/pdf", "/attachments/" + attachment]) {
    await call("/api/emails/" + mail + suffix, { expect: 404 });
  }
  await remove("/api/shares/" + receiptShare.id);
  console.log("✓ single-message visibility, export permissions, audit logs and deletion");

  const imapInput = {
    provider: "imap",
    email: "fixtures@example.invalid",
    username: "fixtures@example.invalid",
    host: "127.0.0.1",
    port: imap.port,
    secure: false,
    authMode: "password",
    password: random(),
    testFirst: true,
    isCatchAll: true,
  };
  const fixtureItems = Array.from({ length: 4 }, (_, i) => ({
    ...imapInput,
    email: "batched" + i + "@example.invalid",
  }));
  const countBefore = imap.logins.length;
  const verified = await post("/api/accounts/import", {
    items: [...fixtureItems, fixtureItems[0]],
    dryRun: true,
  });
  assert.deepEqual(
    verified.results.map((r) => r.status),
    ["ok", "ok", "ok", "ok", "skipped"],
  );
  const proofs = verified.results.slice(0, 4).map((r) => r.proof);
  assert(proofs.every(Boolean));
  assert(!JSON.stringify(verified).includes(imapInput.password));
  const importedBatch = await post("/api/accounts/import", { items: fixtureItems, proofs });
  assert(importedBatch.results.every((r) => r.status === "imported"));
  assert.equal(imap.logins.length - countBefore, 4);
  await db.query("delete from accounts where email like 'batched%@example.invalid'");
  const changedRow = await post("/api/accounts/import", {
    items: [{ ...fixtureItems[0], password: "rejected-credential" }],
    proofs: [proofs[0]],
  });
  assert.equal(changedRow.results[0].status, "error");
  console.log("✓ import preview, duplicate rows, unchanged proofs and changed credentials");
  const imapBox = (await post("/api/accounts", imapInput, 201)).account.id;
  const account = "/api/accounts/" + imapBox;
  await db.query("update accounts set sync_warning='待核对' where id=$1", [imapBox]);
  await patch(account, { acknowledgeWarning: "过期提醒" }, 409);
  await patch(account, { acknowledgeWarning: "待核对" });
  assert.equal(
    (await checkDb("select sync_warning from accounts where id=$1", [imapBox]))[0].sync_warning,
    null,
  );
  await db.query("insert into mail_worker(id,seen_at) values('stale',now()-interval '60 seconds')");
  assert.equal((await get("/api/accounts")).health.online, false);
  await db.query("update mail_worker set seen_at=now() where id='stale'");
  assert.equal((await get("/api/accounts")).health.online, true);
  await db.query("delete from mail_worker where id='stale'");
  const savedCreds = async () =>
    (await checkDb("select credentials_enc from accounts where id=$1", [imapBox]))[0]
      .credentials_enc;
  const previous = await savedCreds();
  await post(account + "/credentials", { secret: "rejected-credential" }, 400);
  assert.equal(await savedCreds(), previous);
  await post(account + "/credentials", { secret: random() });
  assert.notEqual(await savedCreds(), previous);
  assert(!JSON.stringify(await get(account + "/credentials")).includes(imapInput.password));
  await patch("/api/accounts/" + other, { parentCatchAllId: imapBox });
  await patch(account, { isCatchAll: false }, 409);
  await remove(account, 409);

  const syncPath = "/api/accounts/sync-all";
  const preview = await get(syncPath + "?preview=1");
  assert.equal(preview.added, 1);
  assert.equal(preview.passive, 2);
  const unused = await post(syncPath, undefined, 202);
  assert.equal((await get(syncPath + "?run=" + unused.runId)).run.queued, 1);
  const cancel = await patch(syncPath, { runId: unused.runId, action: "cancel" });
  assert.equal(cancel.run.cancelled, 1);
  const two = await Promise.all([
    post(account + "/sync", undefined, 202),
    post("/api/accounts/" + other + "/sync", undefined, 202),
  ]);
  assert.equal(two[0].runId, two[1].runId);
  assert.equal(two[0].added + two[1].added, 1);
  const aliases = await checkDb(
    "insert into accounts(email,provider,parent_catch_all_id) select 'alias-'||i||'@example.invalid','forward_virtual',$1 from generate_series(1,24)i returning id",
    [imapBox],
  );
  const aliasInput = {
    name: "Alias collection",
    mode: "OTP",
    allowRawBody: false,
    accountIds: aliases.map((a) => a.id),
  };
  const paths = [];
  for (let i = 0; i < 3; i++) {
    const rule = (await post("/api/shares", aliasInput, 201)).rule;
    paths.push({ id: rule.id, url: "/api/public/" + rule.token + "/refresh" });
  }
  const before = imap.logins.length;
  for (const p of paths) {
    const result = await post(p.url, undefined, 200, "visitor");
    assert.equal(result.syncState, "queued");
    assert(!result.syncedNow);
  }
  assert.equal((await checkDb("select * from mail_sync_jobs where state='queued'")).length, 1);
  await db.query(
    "update mail_sync_jobs set state='running',lease=gen_random_uuid(),lease_until=now()-interval '1 second' where state='queued'",
  );
  env.IMAP_IDLE_MAX = "0";
  const pullWorker = start("dist-worker/worker/index.js");
  const progress = () => get(syncPath + "?run=" + two[0].runId);
  await waitFor(async () => (await progress()).run.succeeded === 1, "resume expired lease");
  assert.equal((await progress()).run.inserted, 1);
  assert.equal((await post(account + "/sync", undefined, 202)).cooling, 1);
  assert.equal((await post(syncPath, undefined, 202)).notDue, 1);
  assert.equal(imap.logins.length - before, 1);
  pullWorker.kill("SIGTERM");
  await once(pullWorker, "exit");
  // Drive the actual 429 policy into the disposable DB. No external provider
  // is contacted, and a restarted worker sees the same retry deadline.
  const applyThrottle = spawn(
    process.execPath,
    [
      "-e",
      `
    const {providerFailure}=require("./dist-worker/lib/mail/sync.js");
    const {httpError}=require("./dist-worker/lib/mail/provider-policy.js");
    const {getPool,closeDb}=require("./dist-worker/db/index.js");
    (async()=>{
      const id=process.argv[1];
      const {rows:[box]}=await getPool().query("select credentials_enc from accounts where id=$1",[id]);
      const err=httpError(new Response(null,{status:429,headers:{"Retry-After":"300"}}),"模拟限流");
      await providerFailure(id,box.credentials_enc,err,"sync");
      await closeDb();
    })().catch(()=>process.exit(1));
  `,
      imapBox,
    ],
    { env, stdio: "ignore" },
  );
  assert.equal((await once(applyThrottle, "exit"))[0], 0);
  const limited = await post(account + "/sync", undefined, 202);
  assert.equal(limited.cooling, 1);
  assert(limited.retryAt > Date.now() + 290000);
  assert.equal((await post(syncPath, undefined, 202)).cooling, 1);
  assert.equal((await post(paths[0].url, undefined, 200, "visitor")).syncState, "cooling");
  const state = await call(paths[1].url, { as: "visitor" });
  assert.equal(state.syncState, "cooling");
  assert.equal(state.retryAt, limited.retryAt);
  await post(account + "/credentials", { secret: random() }, 429);
  const synthetic = (
    await checkDb("insert into mail_sync_runs(summary) values('{}') returning id")
  )[0].id;
  await db.query(
    `with jobs as (insert into mail_sync_jobs(account_id,state,finished_at)
    values($1,'failed',now()+interval '1 second'),($2,'done',now()),(null,'failed',now())
    returning id) insert into mail_sync_targets(run_id,job_id) select $3,id from jobs`,
    [imapBox, other, synthetic],
  );
  assert.equal((await get(syncPath + "?run=" + synthetic)).run.retryable, 1);
  const retry = await patch(syncPath, { runId: synthetic, action: "retry" }, 202);
  assert.equal(retry.added, 1);
  assert.equal(retry.total, 1);
  assert.equal(
    (await patch(syncPath, { runId: synthetic, action: "retry" }, 202)).runId,
    retry.runId,
  );
  const [{ ready_at }] = await checkDb("select ready_at from mail_sync_jobs where state='queued'");
  assert(ready_at.getTime() >= limited.retryAt);
  const throttleWorker = start("dist-worker/worker/index.js");
  const testItem = (await get("/api/emails?accountId=" + imapBox)).emails[0];
  await patch("/api/emails/" + testItem.id, { isRead: true });
  await delay(3400);
  assert.equal(throttleWorker.exitCode, null);
  assert.equal(imap.logins.length - before, 1);
  assert.equal(imap.changes.length, 0);
  assert.equal((await get(syncPath + "?run=" + retry.runId)).run.queued, 1);
  assert.equal((await patch(syncPath, { runId: retry.runId, action: "cancel" })).run.cancelled, 1);
  throttleWorker.kill("SIGTERM");
  await once(throttleWorker, "exit");
  await db.query("delete from email_flag_jobs where email_id=$1", [testItem.id]);
  await db.query("update emails set is_read=false where id=$1", [testItem.id]);
  await db.query(
    "update accounts set retry_at=null,status='error',auth_blocked=true,last_error='invalid_grant' where id=$1",
    [imapBox],
  );
  await post(account + "/sync", undefined, 409);
  assert.equal((await post(syncPath, undefined, 202)).blocked, 1);
  assert.equal((await call(paths[0].url, { as: "visitor" })).syncState, "paused");
  await db.query(
    "update accounts set retry_at=null,status='active',auth_blocked=false,last_error=null,sync_failures=0 where id=$1",
    [imapBox],
  );
  for (const p of paths) await remove("/api/shares/" + p.id);
  await db.query("delete from accounts where id=any($1::uuid[])", [aliases.map((a) => a.id)]);
  console.log(
    "✓ HTTP 429, 300s Retry-After across worker restart, flags, visitors, manual sync and failed-only retry",
  );
  console.log(
    "✓ queue acceptance, cancellation, restart, 24 aliases, 3 rules, cooldown and one login",
  );
  const loop = (await get("/api/emails?accountId=" + imapBox)).emails[0];
  assert.equal(loop.subject, "Loopback mailbox");
  const pending = async () => checkDb("select * from email_flag_jobs where email_id=$1", [loop.id]);
  const flagPath = "/api/emails/" + loop.id;
  const unchanged = await patch(flagPath, { isStarred: false });
  assert.equal(unchanged.queued, 0);
  assert.equal((await pending()).length, 0);
  await patch(flagPath, { isRead: true });
  const oldJob = (await pending())[0];
  await patch(flagPath, { isStarred: true });
  await patch(flagPath, { isRead: false });
  const job = (await pending())[0];
  assert.notEqual(job.revision, oldJob.revision);
  assert.deepEqual(job.patch, { isRead: false, isStarred: true });
  await db.query("update email_flag_jobs set attempts=4 where email_id=$1", [loop.id]);
  await post(account + "/retry", { expected: 2 }, 409);
  await post(account + "/retry", { expected: 1 });
  await patch(account, { status: "paused" });
  await post(account + "/sync", undefined, 409);
  assert.equal((await post("/api/accounts/sync-all", undefined, 202)).total, 0);
  const worker = start("dist-worker/worker/index.js");
  await delay(3200);
  assert.equal(worker.exitCode, null);
  assert.equal((await pending()).length, 1);
  assert.equal(imap.changes.length, 0);
  await patch(account, { status: "active" });
  await waitFor(async () => !(await pending()).length, "worker delivery");
  assert(imap.changes.some((c) => c.includes("-FLAGS") && c.includes("\\Seen")));
  assert(imap.changes.some((c) => c.includes("+FLAGS") && c.includes("\\Flagged")));
  assert.equal((await get(flagPath)).email.isRead, false);
  await patch(flagPath, { isDeleted: true });
  await waitFor(async () => !(await pending()).length, "worker trash");
  assert(imap.changes.some((c) => c.includes("MOVE") && c.includes("Trash")));
  await patch("/api/accounts/" + other, { parentCatchAllId: null });
  await remove(account);
  await remove("/api/accounts/" + box);
  await remove("/api/accounts/" + other);
  assert.equal((await get("/api/emails")).total, 0);
  assert.equal((await checkDb("select * from attachments")).length, 0);
  assert.equal((await checkDb("select * from email_flag_jobs")).length, 0);
  await post("/api/auth/logout");
  console.log(
    "✓ local IMAP, credential validation, catch-all, worker pause, retry, latest flags and trash",
  );
  if (env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    assert.deepEqual(
      routes.filter((path) => !covered.has(path)),
      [],
      "untested production API routes",
    );
    console.log(
      "✓ API coverage",
      covered.size,
      "of",
      routes.length,
      "routes,",
      methods.size,
      "method/path pairs",
    );
  }
  console.log("✓ integration checks completed (" + requests + " API responses)");
}

try {
  await run();
} finally {
  for (const child of [...children]) {
    const exited = once(child, "exit").catch(() => {});
    const timeout = setTimeout(() => child.kill("SIGKILL"), 4500);
    child.kill("SIGTERM");
    await exited;
    clearTimeout(timeout);
  }
  imap.close();
  await db.end().catch(() => {});
  if (created) await pgAdmin.query("DROP DATABASE " + dbName + " WITH (FORCE)");
  await pgAdmin.end().catch(() => {});
  await rm(temp, { force: true, recursive: true });
}
