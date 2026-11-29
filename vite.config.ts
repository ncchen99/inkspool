import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

// INKSPOOL_MOCK_EXTERNAL=1 (or the dev:mock / e2e scripts) runs every external provider against
// deterministic in-process mocks. Real adapters stay wired; they are selected when the flag is off.
const mock = process.env.INKSPOOL_MOCK_EXTERNAL === "1";
const appUrl = process.env.APP_URL;

export default defineConfig({
  plugins: [
    react(),
    cloudflare({
      config: (config) => {
        config.vars = {
          ...(config.vars ?? {}),
          ...(mock ? { INKSPOOL_MOCK_EXTERNAL: "1" } : {}),
          ...(appUrl ? { APP_URL: appUrl } : {}),
        };
      },
    }),
  ],
  server: { port: Number(process.env.PORT ?? 5173), strictPort: true },
  build: { sourcemap: true, chunkSizeWarningLimit: 900 },
});
