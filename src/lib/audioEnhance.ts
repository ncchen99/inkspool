import { MAX_ENHANCE_SECONDS, type Diagnostics } from "../../shared/audioDsp";

/**
 * Client-side speech conditioning (docs/AUDIO_ENHANCEMENT_SPEC.md). Decodes with Web Audio, runs the
 * shared DSP chain in a Web Worker (no UI jank), and returns a 16 kHz mono WAV. Every failure path
 * falls back to uploading the original file, with a clear reason for the file pill.
 */
/** A translatable message: an i18n key under `health.*` plus interpolation vars. */
export interface HealthMsg {
  key: string;
  vars?: Record<string, string | number>;
}

export type EnhanceOutcome =
  | { kind: "enhanced"; blob: Blob; filename: string; before: Diagnostics; after: Diagnostics; durationMs: number; note: HealthMsg }
  | { kind: "original"; reason: HealthMsg; before?: Diagnostics };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, (v: unknown) => void>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./audioEnhance.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number }>) => {
      pending.get(e.data.id)?.(e.data);
      pending.delete(e.data.id);
    };
  }
  return worker;
}

function call<T>(msg: Record<string, unknown>, transfer: Transferable[]): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve) => {
    pending.set(id, resolve as (v: unknown) => void);
    getWorker().postMessage({ ...msg, id }, transfer);
  });
}

/** Rough upper bound of decoded PCM bytes, before decoding (avoid OOM on huge files). */
/** Decoding straight to the STT rate: 3× less PCM than 48 kHz and no JS resampling. */
export const DECODE_SAMPLE_RATE = 16_000;

export function decodedBytesEstimate(file: File, durationMs: number | null): number {
  const seconds = durationMs ? durationMs / 1000 : file.size / 4000; // assume ≥ 32 kbps if unknown
  return seconds * DECODE_SAMPLE_RATE * 2 * 4; // stereo float32 AudioBuffer
}

/** Mix an AudioBuffer to one mono Float32Array (a single allocation that is then transferred). */
export function monoFromBuffer(decoded: { numberOfChannels: number; length: number; getChannelData(c: number): Float32Array }): Float32Array {
  const n = decoded.length;
  const out = new Float32Array(n);
  const chans = Math.min(2, decoded.numberOfChannels);
  if (chans === 1) {
    out.set(decoded.getChannelData(0));
    return out;
  }
  const l = decoded.getChannelData(0);
  const r = decoded.getChannelData(1);
  for (let i = 0; i < n; i++) out[i] = (l[i]! + r[i]!) * 0.5;
  return out;
}

export function describe(before: Diagnostics, after?: Diagnostics): HealthMsg {
  if (before.health === "ok") return { key: after ? "health.enhanced" : "health.ok" };
  return { key: `health.${before.health}`, vars: { db: Math.round(before.speechDb) } };
}

export async function enhanceAudioFile(file: File, previewMs: number | null): Promise<EnhanceOutcome> {
  if (typeof Worker === "undefined" || typeof AudioContext === "undefined") return { kind: "original", reason: { key: "health.noSupport" } };
  if ((previewMs ?? 0) / 1000 > MAX_ENHANCE_SECONDS || decodedBytesEstimate(file, previewMs) > 1.4e9) {
    return { kind: "original", reason: { key: "health.tooLong" } };
  }
  let decoded: AudioBuffer | null;
  // decode at 16 kHz where supported (Chrome, Safari, Firefox): the browser resamples natively
  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ sampleRate: DECODE_SAMPLE_RATE });
  } catch {
    ctx = new AudioContext();
  }
  try {
    decoded = await ctx.decodeAudioData(await file.arrayBuffer());
  } catch {
    return { kind: "original", reason: { key: "health.noDecode" } };
  } finally {
    void ctx.close();
  }
  if (decoded.duration > MAX_ENHANCE_SECONDS) return { kind: "original", reason: { key: "health.tooLong" } };
  // one mono buffer, transferred (zero-copy) to the worker; drop the AudioBuffer right away so the
  // decoded PCM and the mono copy are never both alive while the DSP runs
  const mono = monoFromBuffer(decoded);
  const sampleRate = decoded.sampleRate;
  // eslint-disable-next-line no-useless-assignment -- release the AudioBuffer before awaiting the worker
  decoded = null;
  const res = await call<{ ok: boolean; error?: string; before: Diagnostics; after: Diagnostics; wav: Uint8Array; durationMs: number }>({ op: "enhance", channels: [mono], sampleRate }, [mono.buffer]);
  if (!res.ok) return { kind: "original", reason: { key: "health.failed" } };
  if (res.before.health === "silent") return { kind: "original", reason: { key: "health.silent" }, before: res.before };
  const base = file.name.replace(/\.[^.]+$/, "");
  return {
    kind: "enhanced",
    blob: new Blob([res.wav as BlobPart], { type: "audio/wav" }),
    filename: `${base}-enhanced.wav`,
    before: res.before,
    after: res.after,
    durationMs: res.durationMs,
    note: describe(res.before, res.after),
  };
}
