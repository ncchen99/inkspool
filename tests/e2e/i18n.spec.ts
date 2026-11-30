import { expect, test } from "@playwright/test";

test.describe("bilingual UI", () => {
  test.use({ locale: "en-US" });

  test("defaults to English from the browser, switches to 繁中, and remembers the choice", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Turn recordings and slides into records worth sharing");
    await expect(page.getByRole("button", { name: "Choose files" })).toBeVisible();

    await page.getByTestId("lang-switch").getByRole("radio", { name: "繁中" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hant-TW");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("把錄音與簡報，壓成值得分享的紀錄");

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("把錄音與簡報，壓成值得分享的紀錄");
    await page.goto("/library");
    await expect(page.getByRole("link", { name: "紀錄庫" })).toBeVisible();

    await page.getByTestId("lang-switch").getByRole("radio", { name: "EN" }).click();
    await expect(page.getByRole("link", { name: "Library" })).toBeVisible();
  });

  test("English fits a 375 px phone without horizontal scrolling", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    for (const path of ["/", "/library", "/wallet", "/login"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
});
