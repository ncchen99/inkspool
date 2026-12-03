import { expect, test } from "@playwright/test";

/** NewebPay store review: TWD pricing, refund policy, privacy and support contacts are public. */
test("pricing, terms, privacy and support contacts are visible without signing in or uploading", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("pricing-strip")).toContainText("新台幣計價");
  await expect(page.locator("body")).not.toContainText("最低 NT$30");
  const footer = page.getByTestId("site-footer");
  await expect(footer).toContainText("support@inkspool.app");
  await expect(footer).toContainText("billing@inkspool.app");
  await expect(footer).toContainText("週一至週五 10:00–18:00");

  await footer.getByRole("link", { name: "收費標準" }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  const pricing = page.getByTestId("legal-pricing");
  for (const s of ["沒有最低消費", "NT$100", "NT$300", "NT$500", "不會自動續扣"]) await expect(pricing).toContainText(s);

  await page.goto("/terms");
  const terms = page.getByTestId("legal-terms");
  for (const s of ["全額自動退款", "第 19 條", "7 天內", "3–5 個工作天"]) await expect(terms).toContainText(s);

  await page.goto("/privacy");
  await expect(page.getByTestId("legal-privacy")).toContainText("隱私權政策");
});
