import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import type { Plugin as PostcssPlugin } from "postcss";

/**
 * F2: every browser we support reads woff2, so @font-face rules that offer woff2 drop their .woff
 * fallback. Same unicode-range slices, same files the browser already picked; the async CJK font CSS
 * gets about half as long and the unused .woff files are no longer emitted.
 */
const woff2Only: PostcssPlugin = {
  postcssPlugin: "inkspool-woff2-only",
  Declaration: {
    src(decl) {
      const parent = decl.parent;
      if (!parent || parent.type !== "atrule" || (parent as unknown as { name: string }).name !== "font-face") return;
      if (!/\.woff2/.test(decl.value)) return;
      const sources = decl.value.split(/,(?=\s*url\()/);
      const kept = sources.filter((part) => !/format\(\s*['"]woff['"]\s*\)/.test(part));
      if (kept.length && kept.length < sources.length) decl.value = kept.join(",").trim();
    },
  },
};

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
    css: { postcss: { plugins: [woff2Only] } },
    // F1 / L4: source maps are still written for debugging, but no longer referenced from the shipped
    // bundles, and public/.assetsignore keeps the .map files out of the deployed assets
    build: { sourcemap: "hidden", chunkSizeWarningLimit: 900 },
  };
});
