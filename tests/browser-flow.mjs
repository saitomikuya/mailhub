// This flow receives a private loopback origin and synthetic accounts from
// scripts/integration.mjs. It never navigates to configured provider sites.
import { strict as assert } from "node:assert";
import { chromium } from "playwright-core";

// Keep scripts pending until real fields have been filled. A native form GET
// would refresh the page, expose the username in the URL and discard autofill.
async function fillBeforeHydration(page, origin, username, password, setup = false) {
  const path = setup ? "/setup" : "/login";
  const field = page.locator(
    setup ? "[autocomplete=new-password]" : "[autocomplete=current-password]",
  );
  const user = page.locator("input[autocomplete=username]");
  const submit = page.locator("button[type=submit]");
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  const pattern = /\/_next\/static\/.*\.js(?:\?.*)?$/;
  let held = 0;
  const hold = async (route) => {
    if (new URL(route.request().url()).origin !== origin) return route.abort();
    held++;
    await gate;
    await route.continue();
  };
  await page.route(pattern, hold);
  const navigations = [];
  const watch = (r) => {
    if (r.isNavigationRequest() || r.method() === "POST") navigations.push(r.method());
  };
  page.on("request", watch);
  try {
    await page.goto(path, { waitUntil: "commit" });
    await user.fill(username);
    await field.first().fill(password);
    if (setup) await field.last().fill(password + "x");
    assert.equal(await submit.isDisabled(), true);
    assert.equal(await page.locator("form").getAttribute("method"), "post");
    await user.press("Enter");
    assert.equal(new URL(page.url()).search, "");
    assert.deepEqual(navigations, ["GET"]);
  } finally {
    release();
    page.off("request", watch);
  }
  await page.waitForFunction(
    () => document.querySelector("button[type=submit]")?.disabled === false,
  );
  await page.unroute(pattern, hold);
  assert(held > 0);
  assert.equal(await user.inputValue(), username);
  assert((await field.first().inputValue()) === password, "prefilled secret was lost");
  if (setup) assert((await field.last().inputValue()) === password + "x");
  return submit;
}

export async function checkSetupForm({ origin, username, password }) {
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  try {
    const page = await browser.newPage({
      baseURL: origin,
      serviceWorkers: "block",
      viewport: { width: 320, height: 740 },
    });
    page.setDefaultTimeout(10000);
    let posts = 0;
    await page.route("**/*", (route) => {
      const req = route.request();
      if (new URL(req.url()).origin !== origin) return route.abort();
      if (req.method() === "POST") {
        posts++;
        return route.fulfill({ status: 400, json: { error: "模拟设置检查" } });
      }
      return route.continue();
    });
    const submit = await fillBeforeHydration(page, origin, username, password, true);
    await submit.click();
    await page.getByText("两次输入的密码不一致").waitFor();
    assert.equal(posts, 0);
    await page.locator("[autocomplete=new-password]").last().fill(password);
    await submit.click();
    await page.getByText("模拟设置检查").waitFor();
    assert.equal(posts, 1);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log("✓ setup holds early submission, keeps autofill and confirms the password");
  } finally {
    await browser.close();
  }
}

export async function browserFlow({ origin, username, password, mail, token, limitedToken }) {
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  const errors = [];
  const pictures = new Map();
  const open = async () => {
    const ctx = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1280, height: 800 },
      locale: "zh-CN",
      serviceWorkers: "block",
    });
    const page = await ctx.newPage();
    pictures.set(page, []);
    await ctx.route("**/*", (route) => {
      const req = route.request();
      if (req.url() === "https://images.example.invalid/receipt.gif") {
        pictures.get(page).push(req.headers().referer);
        return route.fulfill({
          contentType: "image/gif",
          body: Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"),
        });
      }
      return new URL(req.url()).origin === origin ? route.continue() : route.abort();
    });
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
  const images = async (p, external, expected) => {
    const frame = p.locator('iframe[title="邮件正文预览"]');
    await frame.waitFor();
    assert(!(await frame.getAttribute("sandbox")).includes("allow-scripts"));
    const content = frame.contentFrame();
    await content
      .locator("img[alt=external-test]" + (external ? '[src^="https:"]' : ":not([src])"))
      .waitFor({ state: "attached" });
    for (const kind of external ? ["inline", "external"] : ["inline"]) {
      const img = content.locator("img[alt=" + kind + "-test]");
      await img.evaluate((el) => el.decode());
      assert.equal(await img.evaluate((el) => el.naturalWidth), 1);
    }
    assert.deepEqual(pictures.get(p), Array(expected).fill(undefined));
  };
  const toggleImages = async (p, label) => {
    await btn(p.locator(".reader"), "更多邮件操作").click();
    await p.getByText(label, { exact: true }).click();
  };
  const row = (p) => p.locator('[data-message="' + mail + '"]');
  const go = (p, path) => p.goto(path, { waitUntil: "domcontentloaded" });
  try {
    const page = await open();
    const submit = await fillBeforeHydration(page, origin, username, password);
    let loginPosts = 0;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/auth/login" && r.method() === "POST") loginPosts++;
    });
    await submit.click();
    await row(page).waitFor();
    assert.equal(loginPosts, 1);
    console.log("✓ login preserves early input and submits once after hydration");
    await page.getByText("实时接收", { exact: true }).first().waitFor();
    await checkWidth(page);
    const other = await open();
    assert((await other.request.post("/api/auth/login", { data: { username, password } })).ok());
    await go(other, "/admin?mail=" + mail);
    await other.locator(".reader-article").waitFor();
    await other.getByText("实时接收", { exact: true }).first().waitFor();
    await images(other, true, 1);
    await toggleImages(other, "隐藏外部图片");
    await images(other, false, 1);
    await other.reload({ waitUntil: "domcontentloaded" });
    await other.getByText("实时接收", { exact: true }).first().waitFor();
    await images(other, false, 1);
    await toggleImages(other, "自动显示外部图片");
    await images(other, true, 2);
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
    await images(page, true, 1);
    await checkWidth(page);
    await page
      .getByRole("region", { name: "阅读邮件" })
      .getByRole("link", { name: "分享", exact: true })
      .click();
    await page.getByRole("dialog").getByText("仅这封邮件", { exact: true }).waitFor();
    await checkWidth(page);
    await page.keyboard.press("Escape");
    const accounts = page.getByRole("link", { name: "邮箱管理", exact: true });
    const listReads = [];
    const watchList = (r) => {
      const url = new URL(r.url());
      if (url.pathname === "/api/accounts" && !url.searchParams.has("inbox"))
        listReads.push(url.search);
    };
    page.on("request", watchList);
    await accounts.focus();
    await accounts.click();
    await page.locator('button[aria-label="更多邮箱操作"]').first().waitFor();
    page.off("request", watchList);
    assert.deepEqual(listReads, ["?links=count"]);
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
    await go(page, "/admin");
    // The live indicator is hidden on compact screens, but must be connected.
    await page.getByText("实时接收", { exact: true }).first().waitFor({ state: "attached" });
    let logoutPosts = 0;
    let loginNavigations = 0;
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (r.method() === "POST" && path === "/api/auth/logout") logoutPosts++;
      if (r.isNavigationRequest() && path === "/login") loginNavigations++;
    });
    await page.locator(".profile-btn").click();
    await page.getByText("退出登录", { exact: true }).click();
    await page.locator("input[autocomplete=current-password]").waitFor();
    assert.equal((await page.request.get("/api/accounts")).status(), 401);
    assert.equal(logoutPosts, 1);
    assert.equal(loginNavigations, 1);
    console.log("✓ account navigation preloads counts, logout with active stream navigates once");
    const guest = await open();
    await guest.setViewportSize({ width: 320, height: 680 });
    await go(guest, "/s/" + token);
    await guest.getByText("单封分享", { exact: true }).waitFor();
    await guest.getByText("Order 10%_off", { exact: true }).first().waitFor();
    assert.equal(await guest.getByText("Order 20% discount", { exact: true }).count(), 0);
    await images(guest, true, 1);
    await btn(guest, "隐藏外部图片").click();
    await images(guest, false, 1);
    await guest.reload({ waitUntil: "domcontentloaded" });
    await btn(guest, "自动显示外部图片").waitFor();
    await images(guest, false, 1);
    await btn(guest, "自动显示外部图片").click();
    await images(guest, true, 2);
    await checkWidth(guest);
    const limited = await go(guest, "/s/" + limitedToken);
    assert(!(await limited.text()).includes("https://images.example.invalid/receipt.gif"));
    await guest.getByText("Order 10%_off", { exact: true }).first().waitFor();
    assert.equal(await guest.locator('iframe[title="邮件正文预览"]').count(), 0);
    assert.equal(await btn(guest, "隐藏外部图片").count(), 0);
    assert.equal(pictures.get(guest).length, 2);
    console.log(
      "✓ MIME images, default remote loading without referrer, opt-out across reload and restore",
    );
    await checkWidth(guest);
    assert.deepEqual(errors, []);
    console.log(
      "✓ browser login, multi-session updates, mobile inbox, single share, account menu, settings and guest view",
    );
  } finally {
    await browser.close();
  }
}
