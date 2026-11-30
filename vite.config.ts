import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

// INKSPOOL_MOCK_EXTERNAL=1 (or the dev:mock / e2e scripts) runs every external provider against
// deterministic in-process mocks. Real adapters stay wired; they are selected when the flag is off.
const mock = process.env.INKSPOOL_MOCK_EXTERNAL === "1";
const port = Number(process.env.PORT ?? 5173);

export default defineConfig(({ command }) => {
  // wrangler.jsonc carries the production APP_URL; `vite dev` must use its own origin or the
  // Origin/CSRF checks reject every request. Builds keep the production value.
  const appUrl =
    process.env.APP_URL ??
    (command === "serve" ? `http://localhost:${port}` : undefined);
  return {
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
    server: { port, strictPort: true },
    build: { sourcemap: true, chunkSizeWarningLimit: 900 },
  };
});
