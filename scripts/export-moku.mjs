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
  "--moku-body": "#2A2622", "--moku-ink": "#171614", "--moku-cream": "#FAF7F2", "--moku-ear": "#E9B9A6",
  "--moku-sticker": "#F4EFE6", "--tape": "#6B4A32", "--vermilion": "#D94B2B", "--vermilion-ink": "#B23A1E",
  "--cobalt": "#2554C7", "--sage": "#2E7D5B", "--amber": "#C47A1E", "--brass": "#B8893A",
  "--rule-strong": "#BFB4A3", "--surface-2": "#E9E1D4",
};
const flatten = (svg) =>
  svg
    .replace(/var\((--[a-z0-9-]+)\)/g, (_, v) => palette[v] ?? "#000")
    .replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')
    .replace(/<g class="moku-sticker"[\s\S]*?<\/g>/, "")
    .replace('class="moku-misreg"', 'class="moku-misreg" opacity="0.5" style="mix-blend-mode:multiply"');

const states = ["idle", "listening", "typesetting", "ready", "celebrating", "error"];
await mkdir(path.join(root, "public/moku"), { recursive: true });
for (const state of states) {
  const svg = flatten(render(state));
  await writeFile(path.join(root, `design/moku-${state}.svg`), svg);
  await writeFile(path.join(root, `public/moku/${state}.svg`), svg);
}

// Favicon: head only (ears, bean, face patch, dot eyes, snout), with a cream sticker edge for dark tabs.
const head = (s = "#F4EFE6") => `
  <g fill="none" stroke="${s}" stroke-width="6" stroke-linejoin="round" class="edge">
    <path d="M80 46C110 46 132 66 132 96C132 122 110 140 80 140C50 140 28 122 28 96C28 66 50 46 80 46Z"/>
    <circle cx="46" cy="56" r="11"/><circle cx="114" cy="56" r="11"/>
  </g>
  <circle cx="46" cy="56" r="11" fill="#2A2622"/><circle cx="114" cy="56" r="11" fill="#2A2622"/>
  <circle cx="46" cy="56" r="5.5" fill="#E9B9A6"/><circle cx="114" cy="56" r="5.5" fill="#E9B9A6"/>
  <path d="M80 46C110 46 132 66 132 96C132 122 110 140 80 140C50 140 28 122 28 96C28 66 50 46 80 46Z" fill="#2A2622"/>
  <ellipse cx="80" cy="102" rx="39" ry="30" fill="#FAF7F2"/>
  <circle cx="65" cy="96" r="7.5" fill="#171614"/><circle cx="95" cy="96" r="7.5" fill="#171614"/>
  <circle cx="67.5" cy="93.5" r="2.4" fill="#fff"/><circle cx="97.5" cy="93.5" r="2.4" fill="#fff"/>
  <ellipse cx="80" cy="105" rx="5.6" ry="4" fill="#2A2622"/>
  <path d="M73.5 111.5Q80 117.5 86.5 111.5" fill="none" stroke="#171614" stroke-width="2.8" stroke-linecap="round"/>
  <ellipse cx="52" cy="111" rx="7" ry="4" fill="#D94B2B" opacity=".4"/><ellipse cx="108" cy="111" rx="7" ry="4" fill="#D94B2B" opacity=".4"/>`;
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="24 38 112 106" role="img" aria-label="Inkspool">
  <style>.edge{display:none}@media (prefers-color-scheme: dark){.edge{display:inline}}</style>${head()}
</svg>
`;
await writeFile(path.join(root, "public/favicon.svg"), favicon);

const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#FAF7F2"/>
  <circle cx="256" cy="268" r="200" fill="#F2ECE2"/>
  <g transform="translate(256 262) scale(2.7) translate(-80 -93)">
    <path d="M80 46C110 46 132 66 132 96C132 122 110 140 80 140C50 140 28 122 28 96C28 66 50 46 80 46Z" transform="translate(1.6 1.6)" fill="#2554C7" opacity=".45"/>
    ${head("none")}
    <path d="M40 125Q80 139 120 125L121 132Q80 146 39 132Z" fill="#D94B2B"/>
  </g>
</svg>
`;
await writeFile(path.join(root, "design/icon-master.svg"), icon);
await rm(out);
console.log("exported", states.join(", "), "+ favicon + icon master");
