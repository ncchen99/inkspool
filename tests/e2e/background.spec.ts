import { expect, test, type Page } from "@playwright/test";
import { choosePayNow, createRecord, wavFile } from "./helpers";

/** Start a paid job in mock mode and land on its job page; returns the job id. */
async function startPaidJob(page: Page): Promise<string> {
  await page.goto("/");
  await page.setInputFiles('[data-testid="file-input"]', wavFile(2));
  await expect(page.locator(".file-row.is-done")).toHaveCount(1, { timeout: 60_000 });
  await choosePayNow(page);
  await page.getByTestId("start-job").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await page.getByTestId("mock-pay").click();
  // "commit": a routed, long-lived event stream can hold back the load event
  await page.waitForURL(/\/jobs\//, { waitUntil: "commit" });
  return new URL(page.url()).pathname.split("/").pop()!.split("?")[0]!;
}

test.describe("Phase 23: mobile wake recovery and background jobs", () => {
  test("a dropped event stream heals by itself: no dead end, and the job still finishes on the page", async ({ page }) => {
    let dropped = 0;
    let loads = 0;
    await page.route(/\/api\/jobs\/[^/]+\/events$/, async (route) => (dropped++ < 2 ? route.abort("connectionreset") : route.fallback()));
    // the first look says "still running", so the page opens the stream (which then drops twice)
    await page.route(/\/api\/jobs\/job_[a-z0-9]+$/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = await res.json();
      // two: React StrictMode runs the page effect twice in dev
      if (loads++ < 2 && body.status === "completed") body.status = "generating";
      await route.fulfill({ response: res, json: body });
    });
    await startPaidJob(page);
    // healed on its own: the record opens (or the finished page shows its button), never a dead end
    await expect.poll(async () => /\/records\//.test(page.url()) || (await page.getByTestId("open-record").count()) > 0, { timeout: 60_000 }).toBe(true);
    expect(dropped).toBeGreaterThanOrEqual(1);
    await expect(page.getByText("連線中斷")).toHaveCount(0);
  });

  test("finished while the phone was locked: waking the page opens the record", async ({ page }) => {
    // the stream never connects (as on a locked phone), so the page only learns the result on wake
    await page.route(/\/api\/jobs\/[^/]+\/events$/, (route) => route.abort("connectionreset"));
    await page.route(/\/api\/jobs\/job_[a-z0-9]+$/, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      // hide completion from the first loads so the page sees the job as running before it "sleeps"
      if (body.status === "completed" && !(globalThis as { woke?: boolean }).woke) body.status = "generating";
      await route.fulfill({ response: res, json: body });
    });
    await startPaidJob(page);
    await expect(page.getByTestId("job-background")).toBeVisible();
    await page.waitForTimeout(4_000); // the pipeline finishes in mock mode meanwhile
    await page.unroute(/\/api\/jobs\/job_[a-z0-9]+$/);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForURL(/\/records\//, { timeout: 20_000 });
  });

  test("the background pill and the library's running section", async ({ page }) => {
    const active = [{ id: "job_bgpilltestaaaaaaaaaaa", title: "讀書會", status: "transcribing", createdAt: Date.now() }];
    await page.route("**/api/me", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), activeJobs: active } });
    });
    await page.goto("/");
    const pill = page.getByTestId("job-pill");
    await expect(pill).toContainText("1 份整理中");
    await expect(pill).toHaveAttribute("href", "/jobs/job_bgpilltestaaaaaaaaaaa");
    await page.goto("/library");
    await expect(page.getByTestId("library-running")).toContainText("整理中");
    await expect(page.getByTestId("running-row")).toContainText("讀書會");
    await expect(page.getByTestId("running-row")).toHaveAttribute("href", "/jobs/job_bgpilltestaaaaaaaaaaa");
    // on that job's own page the pill steps aside
    await page.goto("/jobs/job_bgpilltestaaaaaaaaaaa");
    await expect(page.getByTestId("job-pill")).toHaveCount(0);
  });
});

test.describe("Phase 24B: sectioned progress", () => {
  test("the generating stage shows which section is being laid out", async ({ page }) => {
    await page.route(/\/api\/jobs\/[^/]+\/events$/, (route) => route.abort("connectionreset"));
    await page.route(/\/api\/jobs\/job_[a-z0-9]+$/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, status: "generating", progress: 84, stageDetail: "排版第 3／6 章", recordId: null } });
    });
    await startPaidJob(page);
    await expect(page.getByTestId("stage-section")).toHaveText("排版第 3／6 章");
    await expect(page.getByTestId("stage-gen")).toHaveClass(/is-now/);
  });
});

test.describe("Phase 23: record header on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the header title stays on one line (ellipsis) above the article", async ({ page }) => {
    const path = await createRecord(page);
    await page.goto(path);
    const title = page.locator(".doc-bar .doc-title, .doc-bar .doc-title-input").first();
    await expect(title).toBeVisible();
    const box = await title.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { h: el.getBoundingClientRect().height, font: parseFloat(cs.fontSize), ws: cs.whiteSpace, tag: el.tagName, tip: el.getAttribute("title") };
    });
    if (box.tag === "H1") {
      // view mode: one line with an ellipsis and the full title as a tooltip
      expect(box.h).toBeLessThan(box.font * 2.4); // one line, even with CJK's tall default line height
      expect(box.ws).toBe("nowrap");
      expect(box.tip).toBeTruthy();
    } else {
      // edit mode: a single-line input can't wrap; it stays one compact row
      expect(box.tag).toBe("INPUT");
      expect(box.h).toBeLessThan(48);
    }
    // the article starts right below a slim header
    const bar = await page.locator(".doc-bar").first().boundingBox();
    expect(bar!.height).toBeLessThan(120);
    const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    expect(sw).toBeLessThanOrEqual(iw);
  });
});
