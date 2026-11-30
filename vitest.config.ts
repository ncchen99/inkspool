import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import path from "node:path";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
  return {
    test: {
      projects: [
        {
          test: {
            name: "unit",
            include: ["tests/unit/**/*.test.ts"],
            environment: "node",
          },
        },
        {
          test: {
            name: "ui",
            include: ["tests/ui/**/*.test.tsx"],
            environment: "jsdom",
          },
        },
        {
          plugins: [
            cloudflareTest({
              main: "./worker/index.ts",
              wrangler: { configPath: "./wrangler.jsonc" },
              miniflare: {
                bindings: {
                  TEST_MIGRATIONS: migrations,
                  INKSPOOL_MOCK_EXTERNAL: "1",
                  APP_URL: "http://localhost:5173",
                  SESSION_SECRET: "test-session-secret-0123456789abcdef0123456789abcdef",
                  STRIPE_WEBHOOK_SECRET: "whsec_test_inkspool_0123456789",
                  PAYMENT_PROVIDER: "stripe",
                },
              },
            }),
          ],
          test: {
            name: "integration",
            include: ["tests/integration/**/*.test.ts"],
            setupFiles: ["./tests/integration/setup.ts"],
          },
        },
        {
          plugins: [
            cloudflareTest({
              main: "./worker/index.ts",
              wrangler: { configPath: "./wrangler.jsonc" },
              miniflare: {
                bindings: {
                  TEST_MIGRATIONS: migrations,
                  INKSPOOL_MOCK_EXTERNAL: "1",
                  APP_URL: "http://localhost:5173",
                  SESSION_SECRET: "test-session-secret-0123456789abcdef0123456789abcdef",
                  PAYMENT_PROVIDER: "newebpay",
                },
              },
            }),
          ],
          test: {
            name: "integration-newebpay",
            include: ["tests/integration-newebpay/**/*.test.ts"],
            setupFiles: ["./tests/integration/setup.ts"],
          },
        },
      ],
    },
  };
});
