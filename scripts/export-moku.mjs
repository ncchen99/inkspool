// Exports static SVGs of every Moku state from the React component (single source of truth),
// plus the head-only favicon and the 512 px icon master.
// Usage: node scripts/export-moku.mjs  →  design/moku-<state>.svg, public/moku/*.svg, public/favicon.svg, design/icon-master.svg
import { build } from "esbuild";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, "node_modules/.cache/moku-export.mjs");
await build({
  stdin: {
    contents: `import { renderToStaticMarkup } from "react-dom/server"; import { createElement } from "react";
      import { Moku } from "./src/components/mascot/Moku.tsx";
      export const render = (state, size = 160) => renderToStaticMarkup(createElement(Moku, { state, size }));`,
    resolveDir: root,
    loader: "tsx",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: out,
  jsx: "automatic",
  loader: { ".css": "empty" },
  external: ["react", "react-dom"],
  logLevel: "error",
});
const { render } = await import(pathToFileURL(out).href);
const palette = {
  "--moku-body": "#2A2622", "--moku-ink": "#171614", "--moku-cream": "#FAF7F2", "--moku-ear": "#F2B8A8", "--moku-foot": "#6E6A64",
  "--moku-sticker": "#F4EFE6", "--tape": "#6B4A32", "--vermilion": "#D94B2B", "--vermilion-ink": "#B23A1E",
  "--cobalt": "#2554C7", "--sage": "#2E7D5B", "--amber": "#C47A1E", "--brass": "#B8893A",
  "--rule-strong": "#BFB4A3", "--surface-2": "#E9E1D4",
};
const flatten = (svg) =>
  svg
    .replace(/var\((--[a-z0-9-]+)\)/g, (_, v) => palette[v] ?? "#000")
    .replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')
    .replace(/<g class="moku-sticker"[\s\S]*?<\/g>/, "")
    ;

const states = ["idle", "listening", "typesetting", "ready", "celebrating", "error"];
await mkdir(path.join(root, "public/moku"), { recursive: true });
for (const state of states) {
  const svg = flatten(render(state));
  await writeFile(path.join(root, `design/moku-${state}.svg`), svg);
  await writeFile(path.join(root, `public/moku/${state}.svg`), svg);
}

// Favicon: head only (ears, bean, face patch, dot eyes, snout), with a cream sticker edge for dark tabs.
const HEAD = "M80 18C110 18 128 38 128 64C128 86 112 102 80 102C48 102 32 86 32 64C32 38 50 18 80 18Z";
const FACE = "M42 70C42 52 52 42 64 42C72 42 77 46 80 51C83 46 88 42 96 42C108 42 118 52 118 70C118 88 102 98 80 98C58 98 42 88 42 70Z";
const head = (s = "#F4EFE6") => `
  <g fill="none" stroke="${s}" stroke-width="6" stroke-linejoin="round" class="edge">
    <path d="${HEAD}"/><circle cx="42" cy="26" r="13"/><circle cx="118" cy="26" r="13"/>
  </g>
  <circle cx="42" cy="26" r="13" fill="#2A2622"/><circle cx="118" cy="26" r="13" fill="#2A2622"/>
  <circle cx="43" cy="27" r="6.5" fill="#F2B8A8"/><circle cx="117" cy="27" r="6.5" fill="#F2B8A8"/>
  <path d="${HEAD}" fill="#2A2622"/>
  <path d="${FACE}" fill="#FAF7F2"/>
  <circle cx="63" cy="68" r="7.2" fill="#171614"/><circle cx="97" cy="68" r="7.2" fill="#171614"/>
  <circle cx="65.2" cy="65.8" r="2.4" fill="#fff"/><circle cx="99.2" cy="65.8" r="2.4" fill="#fff"/>
  <ellipse cx="80" cy="77" rx="5" ry="3.6" fill="#171614"/>
  <path d="M72.5 83.5Q80 90.5 87.5 83.5" fill="none" stroke="#171614" stroke-width="2.8" stroke-linecap="round"/>
  <ellipse cx="51" cy="80" rx="7" ry="4" fill="#D94B2B" opacity=".35"/><ellipse cx="109" cy="80" rx="7" ry="4" fill="#D94B2B" opacity=".35"/>`;
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="25 8 110 100" role="img" aria-label="Inkspool">
  <style>.edge{display:none}@media (prefers-color-scheme: dark){.edge{display:inline}}</style>${head()}
</svg>
`;
await writeFile(path.join(root, "public/favicon.svg"), favicon);

const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#FAF7F2"/>
  <circle cx="256" cy="268" r="200" fill="#F2ECE2"/>
  <g transform="translate(256 262) scale(3.2) translate(-80 -62)">
    ${head("none")}
    <path d="M44 98Q80 112 116 98L118 107Q80 122 42 107Z" fill="#D94B2B"/>
  </g>
</svg>
`;
await writeFile(path.join(root, "design/icon-master.svg"), icon);
await rm(out);
console.log("exported", states.join(", "), "+ favicon + icon master");
