import { expect, test } from "@playwright/test";
import { choosePayNow, createRecord, wavFile } from "./helpers";

test("home: staggered wall of real record sections drifts, pauses on hover, and any card opens /showcase/<slug>/", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("錄音進來，紀錄出去");
  await expect(page.getByTestId("drop-pill")).toBeVisible();
  const cards = page.getByTestId("wall-card");
  await expect(cards).toHaveCount(20);
  const hrefs = await cards.evaluateAll((els) => els.map((e) => e.getAttribute("href")));
  expect([...new Set(hrefs)].sort()).toEqual(["/showcase/ai-capital/", "/showcase/inner-wealth/", "/showcase/naval/", "/showcase/threshold-happiness/"]);
  await expect(page.locator(".wall-col:visible")).toHaveCount(3);

  const rate = () => page.locator(".wall-track-1").evaluate((e) => e.getAnimations()[0]!.playbackRate);
  expect(await rate()).toBe(1);
  // a click on whatever card is under the pointer in the middle of the wall (copies included)
  await page.locator(".wall-col").nth(1).hover();
  await expect.poll(rate).toBe(0);
  await page.locator(".wall-col").nth(1).click();
  await page.waitForURL(/\/showcase\/[a-z-]+\/$/);
  await expect(page.locator("article.ink-record h1")).toBeVisible();
  await expect(page.locator(".ink-showcase-bar")).toContainText("做一份自己的");
});

test("home wall: keyboard focus brings an off-screen card into view; each loop is taller than the wall", async ({ page }) => {
  await page.goto("/");
  const loops = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".wall-track")].map((t) => t.scrollHeight / 2 - t.closest(".wall")!.clientHeight));
  for (const spare of loops) expect(spare).toBeGreaterThan(0);
  await page.getByTestId("drop-pill").focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
  await page.waitForTimeout(500);
  const [card, wall] = await page.evaluate(() => [document.activeElement!, document.querySelector(".wall")!].map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
  expect(await page.evaluate(() => document.activeElement!.className)).toContain("wall-card");
  const mid = card!.top + card!.height / 2;
  expect(mid).toBeGreaterThan(wall!.top);
  expect(mid).toBeLessThan(wall!.bottom);
});

test("home with prefers-reduced-motion: a static wall, one copy of each card", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator(".wall-card:visible")).toHaveCount(20);
  expect(await page.locator(".wall-track-0").evaluate((e) => e.getAnimations().length)).toBe(0);
  await page.getByTestId("wall-card").first().click();
  await page.waitForURL(/\/showcase\/[a-z-]+\/$/);
});

test("guest: upload → mode → mock pipeline → preview → download HTML → share link", async ({ page, context }) => {
  await page.goto("/");
  // Phase 17 §2.4: after the drop only the files, one note line, 樸素/精緻, the quote and one CTA
  await page.setInputFiles('[data-testid="file-input"]', wavFile(3));
  await expect(page.getByTestId("studio-note")).toBeVisible();
  await expect(page.locator(".mode-card")).toHaveCount(0);
  await expect(page.getByTestId("craft-crafted")).toBeVisible();
  await page.getByTestId("alt-toggle").click();
  await expect(page.getByTestId("alt-byoai")).toBeVisible();
  await expect(page.getByTestId("alt-transcript")).toBeVisible();
  await page.getByTestId("alt-toggle").click();
  await page.getByTestId("studio-note").fill("講者是方方和念誠");
  await expect(page.locator(".file-row.is-done")).toHaveCount(1, { timeout: 60_000 });
  await expect(page.locator(".ledger")).toContainText("雜支");
  await choosePayNow(page);
  await page.getByTestId("start-job").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await page.getByTestId("mock-pay").click();
  await expect(page.getByTestId("open-record")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("audio-deleted")).toContainText("原始音檔已刪除");
  await expect(page.locator(".receipt")).toContainText("實際費用");
  await page.getByTestId("open-record").click();

  const frame = page.frameLocator('[data-testid="record-frame"]');
  await expect(frame.locator("article.ink-record h1")).toBeVisible();

  await page.getByTestId("download-menu").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: /HTML 離線檔/ }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.html$/);

  await page.getByTestId("share-btn").click();
  const slug = `E2E-Share-${Date.now().toString(36)}`;
  await page.getByTestId("slug-input").fill(slug);
  await page.getByTestId("publish").click();
  await expect(page.getByText("已發布")).toBeVisible();

  // public page: sandboxed, no cookie access, no network, cannot be framed
  // public page: a trusted Inkspool wrapper that frames the sandboxed user HTML
  const pub = await context.newPage();
  const contentRes = pub.waitForResponse((r) => r.url().endsWith(`/s/${slug}/content`) && r.status() === 200);
  const res = await pub.goto(`/s/${slug}`);
  expect(res!.headers()["content-security-policy"]).toContain("frame-src 'self'");
  expect(res!.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect((await contentRes).headers()["content-security-policy"]).toMatch(/^sandbox allow-scripts/);
  await expect(pub.frameLocator("iframe").locator("article.ink-record")).toBeVisible();
  const pubFrame = pub.frames().find((f) => f.url().endsWith("/content"))!;
  const probe = await pubFrame.evaluate(async () => {
    let cookie: string;
    try {
      cookie = document.cookie;
    } catch (e) {
      cookie = `blocked:${(e as Error).name}`;
    }
    let fetched: string;
    try {
      await fetch("/api/me", { credentials: "include" });
      fetched = "yes";
    } catch {
      fetched = "blocked";
    }
    let storage = "ok";
    try {
      localStorage.setItem("x", "1");
    } catch {
      storage = "blocked";
    }
    return { cookie, fetched, storage, origin: window.origin };
  });
  expect(probe.cookie === "" || probe.cookie.startsWith("blocked")).toBe(true);
  expect(probe.fetched).toBe("blocked");
  expect(probe.storage).toBe("blocked");
  expect(probe.origin).toBe("null");
  // the framed page cannot navigate itself to another site (wrapper frame-src 'self') …
  await pubFrame.evaluate(() => {
    location.href = "https://example.com/?code=123456";
  }).catch(() => undefined);
  await pub.waitForTimeout(800);
  expect(pub.frames().some((f) => f.url().startsWith("https://example.com"))).toBe(false);
  expect(pub.url()).toContain(`/s/${slug}`);
  // … and opening the content URL as a top-level page lands on the wrapper
  await pub.goto(`/s/${slug}/content`);
  await expect(pub).toHaveURL(new RegExp(`/s/${slug}$`));
  await pub.close();
});

test("library: folders, move, search, export all", async ({ page }) => {
  await createRecord(page, { title: "科技讀書會第三次" });
  await page.goto("/library");
  await page.getByTestId("new-folder").click();
  await page.getByTestId("folder-name").fill("科技讀書會");
  await page.getByRole("button", { name: "建立" }).click();
  await expect(page.locator(".folder-name", { hasText: "科技讀書會" })).toBeVisible();

  await page.getByTestId("record-row").first().click();
  await page.getByTestId("more-menu").click();
  await page.getByRole("menuitemradio", { name: /科技讀書會/ }).click();
  await expect(page.getByText("已移到「科技讀書會」")).toBeVisible();

  await page.goto("/library");
  await page.locator(".folder-name", { hasText: "科技讀書會" }).click();
  await expect(page.getByTestId("record-row")).toHaveCount(1);
  await page.goto("/library");
  await page.getByTestId("library-search").fill("讀書會第三");
  await expect(page.getByTestId("record-row")).toHaveCount(1);
  await page.getByTestId("library-search").fill("找不到的關鍵字");
  await expect(page.getByText("找不到符合的紀錄")).toBeVisible();

  const [zip] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "匯出全部" }).click()]);
  expect(zip.suggestedFilename()).toMatch(/^inkspool-export-.*\.zip$/);
});

test("account: OTP login claims guest work, wallet top-up, wallet-paid job", async ({ page, request }) => {
  await createRecord(page, { title: "登入前的記錄" });
  const email = `e2e-${Date.now()}@example.edu`;
  await page.goto("/login?redirect=/library");
  await page.getByTestId("login-email").fill(email);
  await page.getByRole("button", { name: "寄送登入連結" }).click();
  await expect(page.getByRole("heading", { name: "看一下信箱" })).toBeVisible();
  const mail = await (await request.get(`/api/dev/outbox?email=${encodeURIComponent(email)}`)).json();
  const code = /驗證碼：(\d{6})/.exec(mail.mail.body_text)![1]!;
  await page.getByTestId("login-code").fill(code);
  await page.getByRole("button", { name: "登入", exact: true }).click();
  await page.waitForURL(/\/library/);
  // the guest record (made with only the optional note line) is claimed into the new account
  await expect(page.getByTestId("record-row")).toHaveCount(1);

  await page.goto("/wallet");
  await page.getByTestId("topup-300").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await page.getByTestId("mock-pay").click();
  await page.waitForURL(/\/wallet/);
  // NT$300 at the configured rate (≈ US$9.38) plus the guest job's overpayment credited at sign-in
  await expect(page.getByTestId("wallet-balance")).toHaveText(/^US\$\d/);
  const balance = Number((await page.getByTestId("wallet-balance").innerText()).replace(/[^\d.]/g, ""));
  expect(balance).toBeGreaterThanOrEqual(9.375);
  await expect(page.locator(".ledger-table")).toContainText("儲值 NT$300");

  await page.goto("/");
  await page.setInputFiles('[data-testid="file-input"]', wavFile(2));
  await expect(page.locator(".file-row.is-done")).toHaveCount(1, { timeout: 60_000 });
  // the free preview is the default whenever this browser/IP is eligible; this test pays from the wallet
  await page.getByTestId("pay-wallet").click(); // signed-in users always get the wallet option once the quote loads
  await expect(page.getByTestId("start-job")).toHaveText(/從錢包預留並開始/);
  await page.getByTestId("start-job").click();
  await page.waitForURL(/\/jobs\//);
  await expect(page.getByTestId("open-record")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".receipt")).toContainText("已從錢包扣除實際金額");
  await page.goto("/wallet");
  await expect(page.locator(".ledger-table")).toContainText("扣款");
  await expect(page.locator(".ledger-table")).toContainText("釋放預留");
});
