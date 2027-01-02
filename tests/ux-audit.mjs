import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export async function uxAudit({ origin, db, ids, tokens, cookie, sample, timed }) {
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    headless: true,
  });
  const ctx = await browser.newContext({
    baseURL: origin,
    hasTouch: process.env.MAILHUB_TOUCH === "1",
    locale: "zh-CN",
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: origin }]);
  const errors = [];
  if (process.env.MAILHUB_AXE_PATH) await ctx.addInitScript({ path: process.env.MAILHUB_AXE_PATH });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 120)));
  await ctx.route("**/*", (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  const button = (label, root = page) => root.getByRole("button", { name: label, exact: true });
  const label = (text) => page.getByLabel(text, { exact: true });
  const visit = async (path, sel) => {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await page.locator(sel).first().waitFor();
    await delay(240);
  };
  const screens = process.env.MAILHUB_SCREENSHOTS;
  if (screens) await mkdir(screens, { recursive: true });
  const shot = async (name) => {
    if (screens)
      await page.screenshot({ path: screens + "/" + name + ".png", animations: "disabled" });
  };
  const viewport = async (width) => {
    await page.setViewportSize({ width, height: width <= 430 ? 812 : 900 });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  };
  const failures = [];
  async function check(screen, width) {
    const overflow = await page.evaluate(() => {
      const result = [];
      if (document.documentElement.scrollWidth > innerWidth + 1)
        result.push(["body", document.documentElement.scrollWidth - innerWidth]);
      const regions =
        ".app-header,.list-actions,.reader-tools,.list-head,.page-heading,dialog[open],dialog[open] footer,.page-inner,.quick-folders";
      for (const el of document.querySelectorAll(regions)) {
        if (!el.clientWidth) continue;
        const extra = el.scrollWidth - el.clientWidth;
        if (extra > 1) result.push([el.className || el.tagName, extra]);
        const parent = el.getBoundingClientRect();
        for (const child of el.querySelectorAll("a,button,select,input")) {
          if (!child.offsetWidth || child.closest("dialog") !== el.closest("dialog")) continue;
          const rect = child.getBoundingClientRect();
          if (
            rect.right > Math.min(innerWidth, parent.right) + 1 ||
            rect.left < Math.max(0, parent.left) - 1
          )
            result.push([
              child.getAttribute("aria-label") || child.tagName,
              Math.round(rect.right - parent.right),
            ]);
        }
      }
      return result;
    });
    if (overflow.length) failures.push({ screen, width, overflow: overflow.slice(0, 4) });
  }
  const widths = [320, 360, 375, 390, 414, 640, 768, 820, 1024, 1100, 1152, 1280, 1440];
  async function matrix(screen) {
    for (const w of widths) {
      await viewport(w);
      await check(screen, w);
      if ([320, 375, 1024, 1440].includes(w)) await shot(screen + "-" + w);
      if (process.env.MAILHUB_AXE_PATH && (w === 375 || w === 1440)) {
        const violations = await page.evaluate(async () => {
          const result = await window.axe.run(document, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
            resultTypes: ["violations"],
          });
          return result.violations.map((v) => ({
            id: v.id,
            n: v.nodes.length,
            examples: v.nodes
              .slice(0, 3)
              .map((node) => ({ target: node.target, details: node.failureSummary.slice(0, 220) })),
          }));
        });
        sample.accessibility ??= {};
        sample.accessibility[screen + w] = violations;
        console.log(
          "axe",
          screen,
          w,
          violations.map((v) => v.id + "(" + v.n + ")").join(", ") || "ok",
        );
      }
    }
  }
  try {
    const { data: first } = await timed("/api/emails");
    const target = first.emails.find((e) => !e.isRead && !e.isStarred);
    const row = page.locator('[data-message="' + target.id + '"]');
    const select = label("选择本页");
    await visit("/admin", "[data-message]");
    await matrix("inbox");
    await select.check();
    await matrix("selected");
    await select.uncheck();
    await page.route("**/api/emails?*", async (route) => {
      if (new URL(route.request().url()).searchParams.has("accountId")) await delay(850);
      await route.continue();
    });
    const search = label("查找邮箱").first();
    const lastMailbox = "inbox" + String(ids.length).padStart(4, "0");
    await search.fill(lastMailbox + "@");
    const account = page.locator(".mailbox-row[title^=" + lastMailbox + "]").first();
    await account.click();
    await page.waitForURL("**/admin?accountId=" + ids.at(-1));
    await delay(130);
    assert(await select.isDisabled(), "old page can still be selected");
    assert.equal(await page.locator("[data-message] input:enabled").count(), 0);
    await page.keyboard.press("Delete");
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await page.waitForFunction(
      () => !document.querySelector("input[aria-label='选择本页']")?.disabled,
    );
    await page.unroute("**/api/emails?*");
    await visit("/admin?accountId=" + ids[0], "[aria-label='按收件地址筛选']");
    const domainMail = (await timed("/api/emails?accountId=" + ids[0])).data.emails.find(
      (m) => m.envelopeTo && !m.isRead,
    );
    const address = label("按收件地址筛选");
    await address.fill("client499");
    await page
      .locator('#cf-recipient-list option[value="client499@notify.example.invalid"]')
      .waitFor({ state: "attached" });
    assert.equal(await page.locator("#cf-recipient-list option").count(), 1);
    await address.fill(domainMail.envelopeTo);
    assert(await select.isDisabled(), "bulk action enabled during address debounce");
    await page.waitForFunction(
      () => !document.querySelector("input[aria-label='选择本页']")?.disabled,
    );
    await button("列表操作").first().click();
    await button("将筛选结果标为已读", page.getByRole("group", { name: "列表操作" })).click();
    const dialog = page.locator("dialog[open]").last();
    await dialog.waitFor();
    assert((await dialog.innerText()).includes(domainMail.envelopeTo));
    await shot("mark-scope");
    await button("取消", dialog).click();
    assert.equal(
      (await db.query("select count(*)::int as n from emails where is_deleted")).rows[0].n,
      0,
    );
    sample.staleSelection = "protected";
    await visit("/admin", "[data-message]");
    const writes = [];
    await page.route("**/api/emails/" + target.id, async (route) => {
      const req = route.request();
      if (req.method() === "PATCH") {
        const patch = req.postDataJSON();
        writes.push(patch);
        if (patch.isRead) await delay(1400);
      }
      await route.continue();
    });
    await row.locator(".message-link").click();
    await page.locator(".reader-article").waitFor();
    await button("添加星标", page.locator(".reader")).click();
    await page.waitForFunction(
      () => !document.querySelector("input[aria-label='选择本页']")?.disabled,
    );
    const flags = await db.query("select is_read,is_starred from emails where id=$1", [target.id]);
    assert.deepEqual(flags.rows[0], { is_read: true, is_starred: true });
    sample.writes = writes;
    await matrix("reader");
    await row.locator(".mail-selector").click();
    await page.route("**/api/emails/bulk", (route) =>
      route.request().postDataJSON().proof
        ? route.fulfill({ status: 503, json: { error: "模拟写入失败" } })
        : route.continue(),
    );
    await button("取消星标", page.locator(".list-actions")).click();
    await page.getByText("模拟写入失败", { exact: true }).waitFor();
    await delay(300);
    assert(
      await row.locator('input[type="checkbox"]').isChecked(),
      "failed bulk operation lost selection",
    );
    assert.equal(await button("取消星标", page.locator(".reader")).count(), 1);
    sample.retry = "selection retained";
    await page.unroute("**/api/emails/bulk");
    await visit("/admin/shares?fromEmailId=" + domainMail.id, "dialog[open]");
    await button("同一发件人", dialog).click();
    assert.equal(
      await dialog.locator("textarea[placeholder='输入完整地址']").inputValue(),
      domainMail.envelopeTo,
    );
    await delay(400);
    await matrix("share");
    await page.keyboard.press("Escape");
    await button("继续编辑", dialog).click();
    await page.keyboard.press("Escape");
    await button("放弃修改", dialog).click();
    console.log(
      "✓ stale actions, slow flags, failed bulk rollback, recipient prefill, discard guard",
    );

    await db.query(`update accounts a set group_name=case when b.i<=500 then 't501-t500-t499' when b.i=501 then 't501-t500' else 't501' end
      from inboxes b where b.id=a.id and b.i between 2 and 502`);
    await visit("/admin/shares", "article");
    await button("新建分享").click();
    await dialog.waitFor();
    const picker = dialog.getByLabel("搜索邮箱", { exact: true });
    for (const count of [ids.length, 501, 500, 499]) {
      await picker.fill(count === ids.length ? "" : "t" + count);
      const toggle = button("选中结果 · " + count, dialog);
      await toggle.waitFor();
      assert.equal(await toggle.isDisabled(), count > 500);
      if (count <= 500) {
        await toggle.click();
        await dialog.getByText("已选 " + count, { exact: true }).waitFor();
        await button("清空", dialog).click();
      }
    }
    sample.shareLimits = "499/500/501/" + ids.length;
    await page.keyboard.press("Escape");
    if (await button("放弃修改", dialog).count()) await button("放弃修改", dialog).click();
    await matrix("shares");
    await visit("/admin/accounts", "[aria-label='更多邮箱操作']");
    await matrix("accounts");
    assert.equal(await page.locator("a a").count(), 0);
    const linked = page.locator("a[aria-label*='关联']").first();
    const dest = await linked.getAttribute("href");
    await linked.click();
    await page.waitForFunction(() => document.querySelectorAll("article").length === 1);
    assert(dest.includes("account="));
    await visit("/admin/accounts?add=choose", "dialog");
    await page.getByRole("button", { name: /其他邮箱/ }).click();
    await dialog.locator('input[type="email"]').fill("draft@example.invalid");
    await page.keyboard.press("Escape");
    await button("继续编辑", dialog).click();
    assert.equal(await dialog.locator('input[type="email"]').inputValue(), "draft@example.invalid");
    await page.keyboard.press("Escape");
    await button("放弃修改", dialog).click();
    await button("全部同步").click();
    await dialog.getByText(/本次新增/).waitFor();
    await button("同步 11 个邮箱", dialog).click();
    await dialog.getByText(/已结束/).waitFor();
    await shot("sync");
    await button("取消排队", dialog).click();
    await dialog.getByText(/已取消/).waitFor();
    await button("完成", dialog).click();
    await visit("/admin/settings", "h1");
    await matrix("settings");
    await visit("/s/" + tokens[0], "h1");
    await matrix("guest");
    sample.screens = widths;
    sample.overflow = failures;
    console.log("Layout", JSON.stringify(failures).slice(0, 1300));
    assert.deepEqual(errors, []);
    assert.equal(failures.length, 0);
  } catch (e) {
    console.log("Screen diagnostics", JSON.stringify(failures).slice(0, 700));
    await shot("failure");
    throw e;
  } finally {
    await browser.close();
  }
}
