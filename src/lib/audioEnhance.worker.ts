/// <reference lib="webworker" />
import { encodeWav16, enhanceSpeech, quickDiagnose } from "../../shared/audioDsp";

type Req = { id: number; op: "diagnose" | "enhance"; channels: Float32Array[]; sampleRate: number };

self.onmessage = (e: MessageEvent<Req>) => {
  const { id, op, channels, sampleRate } = e.data;
  try {
    if (op === "diagnose") {
      const mono = channels[0]!;
      (self as DedicatedWorkerGlobalScope).postMessage({ id, ok: true, diagnostics: quickDiagnose(mono, sampleRate) });
      return;
    }
    // the channel buffers were transferred to this worker, so the chain may work on them in place
    const r = enhanceSpeech(channels, sampleRate, { inPlace: true });
    const wav = encodeWav16(r.samples, r.sampleRate);
    (self as DedicatedWorkerGlobalScope).postMessage({ id, ok: true, before: r.before, after: r.after, wav, durationMs: Math.round((r.samples.length / r.sampleRate) * 1000) }, [wav.buffer]);
  } catch (err) {
    (self as DedicatedWorkerGlobalScope).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
