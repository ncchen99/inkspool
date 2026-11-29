// Run the shared speech-conditioning chain on a file (same code as the browser Web Worker).
// Usage: node scripts/enhance-audio.mjs <input-audio> [output.wav]   (requires ffmpeg on PATH)
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const [input, output = "/tmp/inkspool-enhanced.wav"] = process.argv.slice(2);
if (!input) {
  console.error("usage: node scripts/enhance-audio.mjs <input> [output.wav]");
  process.exit(1);
}
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const bundle = path.join(root, "node_modules/.cache/audioDsp.mjs");
await build({ entryPoints: [path.join(root, "shared/audioDsp.ts")], bundle: true, format: "esm", platform: "node", outfile: bundle, logLevel: "error" });
const dsp = await import(pathToFileURL(bundle).href);

const SR = 48000;
const dec = spawnSync("ffmpeg", ["-v", "error", "-i", input, "-f", "f32le", "-acodec", "pcm_f32le", "-ac", "2", "-ar", String(SR), "-"], { maxBuffer: 2 ** 31 });
if (dec.status !== 0) throw new Error(`ffmpeg failed: ${dec.stderr}`);
const inter = new Float32Array(dec.stdout.buffer, dec.stdout.byteOffset, dec.stdout.byteLength / 4);
const L = new Float32Array(inter.length / 2);
const R = new Float32Array(inter.length / 2);
for (let i = 0; i < L.length; i++) {
  L[i] = inter[2 * i];
  R[i] = inter[2 * i + 1];
}
const t0 = Date.now();
const r = dsp.enhanceSpeech([L, R], SR);
const ms = Date.now() - t0;
const wav = dsp.encodeWav16(r.samples, r.sampleRate);
writeFileSync(output, wav);
rmSync(bundle);
const f = (d) => `speech ${d.speechDb.toFixed(1)} dBFS · noise floor ${d.noiseFloorDb.toFixed(1)} dBFS · SNR ${d.snrDb.toFixed(1)} dB · peak ${d.peakDb.toFixed(1)} dBFS · clipping ${(d.clippingRatio * 100).toFixed(3)}% · ${d.health}`;
console.log(`duration   ${(L.length / SR / 60).toFixed(1)} min, processed in ${(ms / 1000).toFixed(1)} s`);
console.log(`before     ${f(r.before)}`);
console.log(`after      ${f(r.after)}`);
console.log(`speech RMS ${dsp.speechRmsDb(r.samples, r.sampleRate).toFixed(1)} dBFS (target ${dsp.TARGET_RMS_DB})`);
console.log(`wrote      ${output} (${(wav.length / 1024 / 1024).toFixed(1)} MB, 16 kHz mono)`);
