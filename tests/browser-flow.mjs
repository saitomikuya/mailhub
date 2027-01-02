// This flow receives a private loopback origin and synthetic accounts from
// scripts/integration.mjs. It never navigates to configured provider sites.
import { strict as assert } from "node:assert";
import { chromium } from "playwright-core";

export async function browserFlow({ origin, username, password, mail, token }) {
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  const errors = [];
  const open = async () => {
    const ctx = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1280, height: 800 },
      locale: "zh-CN",
      serviceWorkers: "block",
    });
    await ctx.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.name));
    page.setDefaultTimeout(10000);
    return page;
  };
  const checkWidth = async (p) =>
    assert(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "horizontal overflow",
    );
  const btn = (p, name) => p.getByRole("button", { name, exact: true });
  const row = (p) => p.locator('[data-message="' + mail + '"]');
  const go = (p, path) => p.goto(path, { waitUntil: "domcontentloaded" });
  try {
    const page = await open();
    await go(page, "/login");
    await page.locator("input[autocomplete=username]").fill(username);
    await page.locator("input[autocomplete=current-password]").fill(password);
    await page.locator("button[type=submit]").click();
    await row(page).waitFor();
    await page.getByText("实时接收", { exact: true }).first().waitFor();
    await checkWidth(page);
    const other = await open();
    assert((await other.request.post("/api/auth/login", { data: { username, password } })).ok());
    await go(other, "/admin?mail=" + mail);
    await other.locator(".reader-article").waitFor();
    await other.getByText("实时接收", { exact: true }).first().waitFor();
    await btn(row(page), "添加星标").click();
    await btn(other.locator(".reader"), "取消星标").waitFor();
    await btn(row(page), "取消星标").click();
    await btn(other.locator(".reader"), "添加星标").waitFor();
    await other.request.post("/api/auth/logout");
    await other.waitForURL("**/login");
    await page.getByLabel("搜索邮件", { exact: true }).fill("10%_");
    await page.waitForFunction(() => document.querySelectorAll("[data-message]").length === 2);
    await page.setViewportSize({ width: 375, height: 812 });
    await checkWidth(page);
    await row(page).locator(".message-link").click();
    await page.locator(".reader-article").waitFor();
    await checkWidth(page);
    await page
      .getByRole("region", { name: "阅读邮件" })
      .getByRole("link", { name: "分享", exact: true })
      .click();
    await page.getByRole("dialog").getByText("仅这封邮件", { exact: true }).waitFor();
    await checkWidth(page);
    await page.keyboard.press("Escape");
    await go(page, "/admin/accounts");
    await page.getByLabel("搜索邮箱", { exact: true }).fill("orders@");
    await page.waitForFunction(
      () => document.querySelectorAll('button[aria-label="更多邮箱操作"]').length === 1,
    );
    await btn(page, "更多邮箱操作").click();
    await btn(page, "编辑邮箱").click();
    await page.getByRole("dialog").getByLabel("备注").waitFor();
    await checkWidth(page);
    await page.keyboard.press("Escape");
    await go(page, "/admin/settings#webhook");
    await btn(page, "测试连接").click();
    await page.getByText(/连接正常/).waitFor();
    await checkWidth(page);
    await page.request.post("/api/auth/logout");
    const guest = await open();
    await guest.setViewportSize({ width: 320, height: 680 });
    await go(guest, "/s/" + token);
    await guest.getByText("单封分享", { exact: true }).waitFor();
    await guest.getByText("Order 10%_off", { exact: true }).first().waitFor();
    assert.equal(await guest.getByText("Order 20% discount", { exact: true }).count(), 0);
    await checkWidth(guest);
    assert.deepEqual(errors, []);
    console.log(
      "✓ browser login, multi-session updates, mobile inbox, single share, account menu, settings and guest view",
    );
  } finally {
    await browser.close();
  }
}
