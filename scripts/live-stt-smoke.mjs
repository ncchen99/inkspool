// Live smoke test of the real Soniox adapter (costs ~US$0.10/hour of audio).
// Usage: SONIOX_API_KEY=… node scripts/live-stt-smoke.mjs <audio-file>   (key is never printed)
import { build } from "esbuild";
import { readFileSync, statSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const file = process.argv[2];
if (!file || !process.env.SONIOX_API_KEY) {
  console.error("usage: SONIOX_API_KEY=… node scripts/live-stt-smoke.mjs <audio>");
  process.exit(1);
}
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, "node_modules/.cache/soniox-smoke.mjs");
await build({ entryPoints: [path.join(root, "worker/lib/stt/soniox.ts")], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "error" });
const { SonioxProvider } = await import(pathToFileURL(out).href);
const bytes = readFileSync(file);
const src = {
  uploadId: "smoke",
  filename: path.basename(file),
  mimeType: "audio/wav",
  sizeBytes: statSync(file).size,
  durationMs: null,
  open: async () => new Response(bytes).body,
};
const p = new SonioxProvider(process.env.SONIOX_API_KEY);
const opts = { languageHints: ["zh", "en"], terms: [], speakers: [], topic: "" };
const t0 = Date.now();
const h = await p.submit(src, opts);
for (let i = 0; ; i++) {
  const r = await p.poll(h);
  if (r.state === "ready") break;
  if (r.state === "error") throw new Error(r.message);
  await new Promise((res) => setTimeout(res, 3000));
}
const t = await p.collect(h);
await p.cleanup(h);
rmSync(out);
const speakers = new Set(t.segments.map((s) => s.speaker));
console.log(`ok: ${(t.durationMs / 1000).toFixed(1)} s audio, ${t.tokens.length} tokens, ${t.segments.length} turns, speakers ${[...speakers].join(",")}, ${((Date.now() - t0) / 1000).toFixed(0)} s wall`);
console.log(`sample: ${t.segments.slice(0, 2).map((s) => `[${s.speaker}] ${s.text.slice(0, 40)}`).join(" / ")}`);
console.log("cleanup: transcription + file deleted on Soniox");
