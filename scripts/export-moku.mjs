// Exports static SVGs of every Moku state from the React component (single source of truth).
// Usage: node scripts/export-moku.mjs  →  design/moku-<state>.svg (+ public/moku/*.svg)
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
      export const render = (state) => renderToStaticMarkup(createElement(Moku, { state, size: 160 }));`,
    resolveDir: root, loader: "tsx",
  },
  bundle: true, platform: "node", format: "esm", outfile: out, jsx: "automatic",
  loader: { ".css": "empty" }, external: ["react", "react-dom"], logLevel: "error",
});
const { render } = await import(pathToFileURL(out).href);
const palette = {
  "--moku-body": "#2B2925", "--moku-outline": "#171614", "--moku-cream": "#FAF7F2", "--tape": "#6B4A32",
  "--vermilion": "#D94B2B", "--cobalt": "#2554C7", "--sage": "#2E7D5B", "--sage-wash": "rgba(46,125,91,.12)",
  "--brass": "#B8893A",
};
const visible = {
  idle: [], listening: ["moku-arcs"], typesetting: ["moku-type"], ready: ["moku-stamp"],
  celebrating: ["moku-dots", "moku-stamp"], error: ["moku-tape-loose"],
};
const hidden = ["moku-arcs", "moku-type", "moku-stamp", "moku-dots", "moku-tape-loose"];
await mkdir(path.join(root, "public/moku"), { recursive: true });
for (const state of Object.keys(visible)) {
  let svg = render(state).replace(/var\((--[a-z-]+)\)/g, (_, v) => palette[v] ?? "#000");
  svg = svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  for (const cls of hidden) {
    const show = visible[state].includes(cls) || (state === "error" && cls === "moku-tape");
    svg = svg.replace(`class="${cls}"`, `class="${cls}"${show ? "" : ' opacity="0"'}`);
  }
  if (state === "error") svg = svg.replace('class="moku-tape"', 'class="moku-tape" opacity="0"');
  svg = svg.replace('class="moku-misreg"', 'class="moku-misreg" opacity="0.38" style="mix-blend-mode:multiply"');
  await writeFile(path.join(root, `design/moku-${state}.svg`), svg);
  await writeFile(path.join(root, `public/moku/${state}.svg`), svg);
}
await rm(out);
console.log("exported", Object.keys(visible).join(", "));
