// Phase 8 perf benchmarks (docs/PERF_AND_SEC_AUDIT_R2.md). First: git show c4f850b:worker/lib/pack/zip.ts > /tmp/bench-r2/zip-before.ts. Run:
//   npx esbuild scripts/bench-r2.ts --bundle --platform=node --format=esm --outfile=/tmp/bench-r2/b.mjs && node --expose-gc /tmp/bench-r2/b.mjs
import { zipStream } from "../worker/lib/pack/zip";
import { enhanceSpeech, downmix } from "../shared/audioDsp";

const MB = 1024 * 1024;
const gc = (globalThis as { gc?: () => void }).gc ?? (() => undefined);

async function stalledZip(impl: typeof zipStream, total: number) {
  let produced = 0;
  const src = new ReadableStream<Uint8Array>({
    pull(c) {
      if (produced >= total) return c.close();
      produced += MB;
      c.enqueue(new Uint8Array(MB));
    },
  });
  const r = impl([{ path: "big.bin", data: async () => src, compress: false }]).getReader();
  await r.read();
  await new Promise((res) => setTimeout(res, 400));
  await r.cancel().catch(() => undefined);
  return produced;
}

function tone(seconds: number, rate: number) {
  const x = new Float32Array(seconds * rate);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * 220 * i) / rate) * 0.1 * (1 + Math.sin(i / rate)) + (Math.random() - 0.5) * 0.004;
  return x;
}

function peakArrayBuffers(fn: () => void): { ms: number; peakMB: number } {
  gc();
  const base = process.memoryUsage().arrayBuffers;
  let peak = base;
  const iv = setInterval(() => (peak = Math.max(peak, process.memoryUsage().arrayBuffers)), 1);
  const t = performance.now();
  fn();
  const ms = performance.now() - t;
  clearInterval(iv);
  peak = Math.max(peak, process.memoryUsage().arrayBuffers);
  return { ms: Math.round(ms), peakMB: Math.round((peak - base) / MB) };
}

// the pre-Phase-8 implementation, extracted from git (see docs/PERF_AND_SEC_AUDIT_R2.md)
const beforePath: string = "/tmp/bench-r2/zip-before.ts";
const { zipStream: zipBefore } = (await import(beforePath)) as { zipStream: typeof zipStream };
const out: Record<string, unknown> = {};
out.zipBufferedBeforeMB = (await stalledZip(zipBefore, 200 * MB)) / MB;
out.zipBufferedAfterMB = (await stalledZip(zipStream, 200 * MB)) / MB;

const minutes = 10;
// before: 48 kHz decode, per-channel .slice() copies, copying downmix, JS resample
{
  const l = tone(minutes * 60, 48_000);
  const r = l.slice();
  out.dspBefore48kStereo = peakArrayBuffers(() => {
    const ch = [l.slice(), r.slice()]; // the old main-thread copies
    enhanceSpeech(ch, 48_000);
  });
}
// after: browser decodes at 16 kHz, one mono buffer, DSP in place
{
  const l = tone(minutes * 60, 16_000);
  const r = l.slice();
  out.dspAfter16kMono = peakArrayBuffers(() => {
    const mono = downmix([l, r]);
    enhanceSpeech([mono], 16_000, { inPlace: true });
  });
}
console.log(JSON.stringify(out, null, 2));
