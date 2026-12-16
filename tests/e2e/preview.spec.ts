import { expect, test } from "@playwright/test";
import { wavFile } from "./helpers";

/** Free generation + voluntary tipping: one-click tip on the finished job, full unlocked record with no tip bar. */
test("free generation → one-click voluntary tip on the job → record unlocked without a tip bar", async ({ page }) => {
  await page.goto("/");
  await page.setInputFiles('[data-testid="file-input"]', wavFile(3));
  await expect(page.locator(".file-row.is-done")).toHaveCount(1, { timeout: 60_000 });
  await page.getByTestId("start-job").click();
  await page.waitForURL(/\/jobs\//);
  const jobUrl = page.url();
  await expect(page.getByTestId("open-record")).toBeVisible({ timeout: 60_000 });
  // the one tip prompt: on the finished job, with this run's cost
  await expect(page.getByTestId("tip-strip")).toBeVisible();
  await expect(page.getByTestId("tip-cost")).toContainText("NT$");

  await page.getByTestId("tip-20").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await expect(page.getByTestId("mock-amount")).toContainText("20");
  await page.getByTestId("mock-pay").click();
  await page.waitForURL(/\/records\//);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  // the record itself carries no tip bar; it's free and fully unlocked
  await expect(page.getByTestId("tip-strip")).toHaveCount(0);
  await expect(page.getByTestId("download-menu")).toBeVisible();
  expect((await page.request.get(`/api/records/${id}/download.html`)).status()).toBe(200);

  // its cost is one tap away in 更多, with a quiet link to 支持墨軸
  await page.getByTestId("more-menu").click();
  await page.getByRole("menuitem", { name: "這份的 AI 費用" }).click();
  await expect(page.locator(".receipt")).toContainText("這份紀錄免費生成");
  await expect(page.locator(".receipt-support a")).toHaveAttribute("href", "/wallet");
  await page.keyboard.press("Escape");

  await page.goto(jobUrl);
  await expect(page.getByTestId("tip-thanks")).toContainText("NT$20");

  // custom tip amount accumulates on top of existing tips
  await page.getByTestId("tip-again").click();
  await page.getByTestId("tip-custom-open").click();
  await page.getByTestId("tip-custom-input").fill("35");
  await page.getByTestId("tip-custom-submit").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await expect(page.getByTestId("mock-amount")).toContainText("35");
  await page.getByTestId("mock-pay").click();
  await page.waitForURL(new RegExp(`/records/${id}`));
  await page.goto(jobUrl);
  await expect(page.getByTestId("tip-thanks")).toContainText("NT$55");
});
