import { expect, test } from "@playwright/test";
import { wavFile } from "./helpers";

test.describe("bilingual UI", () => {
  test.use({ locale: "en-US" });

  test("defaults to English from the browser, switches to 繁中, and remembers the choice", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Inkspool/);
    await expect(page.getByRole("button", { name: "Drop audio or slides to start" })).toBeVisible();

    await page.getByTestId("lang-switch").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.getByRole("menuitemradio", { name: "繁體中文" }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hant-TW");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Inkspool 墨軸");

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Inkspool 墨軸");
    await page.goto("/library");
    await expect(page.getByRole("link", { name: "紀錄庫" })).toBeVisible();

    await page.getByTestId("lang-switch").click();
    await page.getByRole("menuitemradio", { name: "English" }).click();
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

test.describe("header controls (Phase 21)", () => {
  test.use({ locale: "zh-TW" });

  test("globe menu: ARIA menu, arrow keys, Escape and outside click close it; the job's language follows the UI", async ({ page }) => {
    await page.goto("/");
    const globe = page.getByTestId("lang-switch");
    await expect(globe).toHaveAttribute("aria-haspopup", "menu");
    await globe.click();
    await expect(globe).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("menuitemradio", { name: "繁體中文" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("menuitemradio", { name: "繁體中文" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitemradio", { name: "English" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(globe).toBeFocused();
    await globe.click();
    await page.mouse.click(10, 400);
    await expect(page.getByRole("menu")).toHaveCount(0);

    // drop a file in 繁中, switch to English before starting: the draft job follows
    const jobLangs: string[] = [];
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if ((r.method() === "POST" && path === "/api/jobs") || (r.method() === "PATCH" && /^\/api\/jobs\/[^/]+$/.test(path))) {
        const lang = JSON.parse(r.postData() ?? "{}").options?.language;
        if (lang) jobLangs.push(lang);
      }
    });
    await page.setInputFiles('[data-testid="file-input"]', wavFile(2));
    await expect(page.locator(".file-row.is-done")).toHaveCount(1, { timeout: 60_000 });
    await expect.poll(() => jobLangs.at(-1)).toBe("zh-TW");
    await globe.click();
    await page.getByRole("menuitemradio", { name: "English" }).click();
    await expect.poll(() => jobLangs.at(-1)).toBe("en");
  });

  test("the sun/moon follows an OS colour-scheme switch while the page is open", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    const toggle = page.locator(".topbar-end > button.icon-btn");
    await expect(toggle).toHaveAttribute("aria-label", "切換成深色");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(toggle).toHaveAttribute("aria-label", "切換成淺色");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(toggle).toHaveAttribute("aria-label", "切換成深色");
  });
});
