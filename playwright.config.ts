import { defineConfig, devices } from "@playwright/test";

const PORT = 5174;
const BASE = `http://localhost:${PORT}`;

/** E2E runs against `vite dev` (real workerd + local D1/R2/KV) in INKSPOOL_MOCK_EXTERNAL=1 mode. */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: { baseURL: BASE, trace: "retain-on-failure", screenshot: "only-on-failure", locale: "zh-TW" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { ...devices["iPhone 13"], viewport: { width: 375, height: 812 }, browserName: "chromium" }, testMatch: /mobile\.spec\.ts/ },
  ],
  webServer: {
    command: `npx wrangler d1 migrations apply inkspool-db --local && INKSPOOL_MOCK_EXTERNAL=1 PORT=${PORT} APP_URL=${BASE} npx vite dev`,
    url: `${BASE}/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
