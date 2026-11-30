import { readFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { expect, test, type Page } from "@playwright/test";
import { choosePayNow, wavFile } from "./helpers";

/**
 * Phase 7 §5 PM feature reality audit: real multi-page PDF, real PPTX with speaker notes and an
 * embedded picture, real JPEG photos, audio conditioning, through the mock pipeline to the record,
 * the offline HTML, the print view and the BYOAI pack. Fixtures: scripts/make-fixtures.mjs + make-pptx.py.
 */
const FX = "tests/fixtures/pm";
const files = [wavFile(4), `${FX}/book-club-deck.pdf`, `${FX}/book-club-notes.pptx`, `${FX}/photo-1.jpg`, `${FX}/photo-2.jpg`];

async function uploadAll(page: Page) {
  await page.goto("/");
  await page.setInputFiles('[data-testid="file-input"]', files);
  await expect(page.getByTestId("file-row")).toHaveCount(5);
  await expect(page.locator(".file-row.is-done")).toHaveCount(5, { timeout: 90_000 });
  // PDF pages are rendered client-side and attached as slide images
  await expect(page.locator(".file-row", { hasText: "book-club-deck.pdf" })).toContainText("已附上 3 頁", { timeout: 60_000 });
  // audio conditioning ran and reported health
  await expect(page.getByTestId("audio-health")).toBeVisible();
  await expect(page.locator(".file-row", { hasText: "photo-1" })).toContainText(/已壓縮|KB/);
}

async function payAndOpen(page: Page) {
  await expect(page.getByTestId("start-job")).toBeEnabled({ timeout: 30_000 });
  await choosePayNow(page);
  await page.getByTestId("start-job").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await page.getByTestId("mock-pay").click();
  await page.waitForURL(/\/jobs\//);
  await expect(page.getByTestId("open-record")).toBeVisible({ timeout: 90_000 });
  await page.getByTestId("open-record").click();
  await page.waitForURL(/\/records\//);
}

test("editorial record uses PDF pages, PPTX text + speaker notes + picture, and photos; offline HTML + print", async ({ page }) => {
  test.setTimeout(240_000);
  await uploadAll(page);
  await expect(page.locator(".ledger")).toBeVisible();
  await page.getByTestId("ledger-details").locator("summary").click();
  // two-stage pipeline: Gemini writes, Claude designs, each billed on its own line
  await expect(page.locator(".ledger")).toContainText("文字撰寫");
  await expect(page.locator(".ledger")).toContainText("排版設計");
  // craft tier: 樸素一點 lowers the estimate shown on the card
  await page.waitForTimeout(1200); // let the quote settle after the PDF page images
  const crafted = await page.locator(".ledger-big").innerText();
  await page.getByTestId("craft-clean").click();
  await expect(page.locator(".ledger-big")).not.toHaveText(crafted, { timeout: 10_000 });
  await page.getByTestId("craft-crafted").click();
  await expect(page.locator(".ledger-big")).toHaveText(crafted, { timeout: 10_000 });
  await payAndOpen(page);

  const article = page.frameLocator('[data-testid="record-frame"]').locator("article.ink-record");
  await expect(article.locator("h2#slides")).toBeVisible();
  await expect(article).toContainText("網站搬家計畫");
  await expect(article).toContainText("短網址會保留"); // speaker note
  await expect(article).toContainText("科技讀書會"); // PDF page text
  // 2 photos + PPTX picture + PDF page renders
  const imgs = article.locator("img");
  expect(await imgs.count()).toBeGreaterThanOrEqual(5);
  const broken = await imgs.evaluateAll((els) => (els as HTMLImageElement[]).filter((i) => !i.complete || i.naturalWidth === 0).length);
  expect(broken).toBe(0);

  // offline HTML: one self-contained file, images inlined, no external scripts
  await page.getByTestId("download-menu").click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: /HTML 離線檔/ }).click()]);
  const html = readFileSync((await dl.path())!, "utf8");
  expect(html).toContain("網站搬家計畫");
  expect((html.match(/src="data:image\//g) ?? []).length).toBeGreaterThanOrEqual(5);
  expect(html).not.toMatch(/<script[^>]+src=/i);
  expect(html).not.toMatch(/\{\{asset:/);

  // PDF: the print view renders the same record and calls print
  const recordId = new URL(page.url()).pathname.split("/").pop()!;
  const print = await page.context().newPage();
  await print.addInitScript(() => (window.print = () => ((window as unknown as { __printed: boolean }).__printed = true)));
  await print.goto(`/r/${recordId}/print`);
  await expect(print.locator("article.ink-record")).toContainText("網站搬家計畫");
  await print.close();

  // no PPTX export anywhere in the download menu
  await page.getByTestId("download-menu").click();
  await expect(page.getByRole("menuitem", { name: /pptx|PowerPoint/i })).toHaveCount(0);
});

test("BYOAI pack: transcript, discrepancy report, slide text with speaker notes, images and prompt", async ({ page }) => {
  test.setTimeout(240_000);
  await uploadAll(page);
  await page.getByRole("button", { name: "更多選項" }).click();
  await page.locator(".byoai input").check();
  await payAndOpen(page);
  await expect(page.getByTestId("pack-download")).toBeVisible();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("pack-download").click()]);
  const zip = unzipSync(new Uint8Array(readFileSync((await dl.path())!)));
  const names = Object.keys(zip);
  const text = (re: RegExp) => {
    const n = names.find((x) => re.test(x));
    expect(n, `pack should contain ${re}`).toBeTruthy();
    return strFromU8(zip[n!]!);
  };
  expect(text(/transcript.*\.md$/i).length).toBeGreaterThan(20);
  expect(text(/report|discrepanc|比對/i).length).toBeGreaterThan(10);
  const slides = text(/slides.*\.md$|簡報.*\.md$/i);
  expect(slides).toContain("網站搬家計畫");
  expect(slides).toContain("講者備註：強調搬家不會影響舊連結，短網址會保留");
  expect(slides).toContain("三月主題"); // PDF radicals normalised (no「⽉」)
  expect(slides).toContain("逐字稿要不要公開");
  expect(text(/prompt/i).length).toBeGreaterThan(200);
  expect(names.filter((n) => /\.(png|jpe?g|webp)$/i.test(n)).length).toBeGreaterThanOrEqual(3);
});
