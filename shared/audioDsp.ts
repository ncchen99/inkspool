/**
 * Speech conditioning DSP — pure Float32 PCM functions shared by the browser Web Worker and the
 * unit tests (docs/AUDIO_ENHANCEMENT_SPEC.md). No Web Audio dependency: identical math everywhere.
 *
 * Chain (enhanceSpeech):
 *   downmix → anti-alias low-pass 7.6 kHz → resample to 16 kHz → DC removal →
 *   high-pass 85 Hz (4th-order Butterworth = two cascaded 2nd-order sections) →
 *   presence +2.5 dB @ 2.8 kHz → speech-gated leveler + compression (near/far speakers) →
 *   adaptive noise-floor attenuation (≈10 dB in pauses, applied after the boost so SNR never drops) →
 *   loudness normalisation to −16 dBFS (speech RMS) → −1 dBFS limiter.
 *
 * Why 4th order: a single 2nd-order 85 Hz high-pass only removes ≈9 dB at 50 Hz mains hum; the
 * cascade gives ≈18 dB while speech fundamentals (≥ 100 Hz) lose < 1.5 dB.
 */

export const TARGET_SR = 16_000;
export const TARGET_RMS_DB = -16;
export const CEILING_DB = -1;
const EPS = 1e-12;

export const dbToLin = (db: number) => 10 ** (db / 20);
export const linToDb = (x: number) => 20 * Math.log10(Math.max(x, EPS));

export function peak(x: Float32Array): number {
  let p = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]!);
    if (a > p) p = a;
  }
  return p;
}

export function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, to - from));
}

/** Per-frame RMS in dBFS. */
export function frameLevels(x: Float32Array, sampleRate: number, frameMs = 20): Float32Array {
  const n = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const frames = Math.max(1, Math.floor(x.length / n));
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) out[f] = linToDb(rms(x, f * n, (f + 1) * n));
  return out;
}

function percentile(values: Float32Array, p: number): number {
  const sorted = Float32Array.from(values).sort();
  if (sorted.length === 0) return -120;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))]!;
}

// ───────────────────────────── diagnostics ─────────────────────────────

export type AudioHealth = "ok" | "quiet" | "noisy" | "quiet_noisy" | "clipping" | "silent";

export interface Diagnostics {
  peakDb: number;
  rmsDb: number;
  /** 10th-percentile frame level: the steady background */
  noiseFloorDb: number;
  /** 90th-percentile frame level: where speech sits */
  speechDb: number;
  snrDb: number;
  clippingRatio: number;
  health: AudioHealth;
  /** short zh-TW label for the file pill */
  label: string;
}

export function diagnose(x: Float32Array, sampleRate: number): Diagnostics {
  const levels = frameLevels(x, sampleRate, 30);
  let clipped = 0;
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i]!) >= 0.999) clipped++;
  const peakDb = linToDb(peak(x));
  const rmsDb = linToDb(rms(x));
  const noiseFloorDb = percentile(levels, 0.1);
  const speechDb = percentile(levels, 0.9);
  const snrDb = speechDb - noiseFloorDb;
  const clippingRatio = clipped / Math.max(1, x.length);
  let health: AudioHealth = "ok";
  if (speechDb < -60) health = "silent";
  else if (clippingRatio > 0.001) health = "clipping";
  else if (speechDb < -28 && snrDb < 18) health = "quiet_noisy";
  else if (speechDb < -28) health = "quiet";
  else if (snrDb < 18) health = "noisy";
  const label = {
    ok: "音量正常",
    quiet: `音量偏低（${Math.round(speechDb)} dBFS），將自動增益`,
    noisy: "背景雜音較高，將自動降噪",
    quiet_noisy: `音量偏低（${Math.round(speechDb)} dBFS）・將自動增益並降噪`,
    clipping: "部分片段音量過大（破音），將壓縮動態",
    silent: "幾乎沒有聲音，請確認檔案",
  }[health];
  return { peakDb, rmsDb, noiseFloorDb, speechDb, snrDb, clippingRatio, health, label };
}

/** Diagnose from first / middle / last windows only (fast pre-check on long files). */
export function quickDiagnose(x: Float32Array, sampleRate: number, windowSeconds = 20): Diagnostics {
  const w = Math.floor(windowSeconds * sampleRate);
  if (x.length <= w * 3) return diagnose(x, sampleRate);
  const mid = Math.floor(x.length / 2 - w / 2);
  const joined = new Float32Array(w * 3);
  joined.set(x.subarray(0, w), 0);
  joined.set(x.subarray(mid, mid + w), w);
  joined.set(x.subarray(x.length - w), w * 2);
  return diagnose(joined, sampleRate);
}

// ───────────────────────────── filters ─────────────────────────────

export interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** RBJ Audio EQ Cookbook coefficients (normalised by a0). */
export function biquad(type: "highpass" | "lowpass" | "peaking" | "highshelf", fc: number, sampleRate: number, q = Math.SQRT1_2, gainDb = 0): Biquad {
  const w0 = (2 * Math.PI * Math.min(fc, sampleRate * 0.49)) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const alpha = sin / (2 * q);
  const A = 10 ** (gainDb / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (type) {
    case "highpass":
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = (1 + cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case "lowpass":
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = (1 - cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case "peaking":
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
      break;
    case "highshelf": {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cos + s);
      b1 = -2 * A * (A - 1 + (A + 1) * cos);
      b2 = A * (A + 1 + (A - 1) * cos - s);
      a0 = A + 1 - (A - 1) * cos + s;
      a1 = 2 * (A - 1 - (A + 1) * cos);
      a2 = A + 1 - (A - 1) * cos - s;
      break;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** Transposed direct form II, in place. */
export function applyBiquad(x: Float32Array, c: Biquad): Float32Array {
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i]!;
    const y = c.b0 * v + z1;
    z1 = c.b1 * v - c.a1 * y + z2;
    z2 = c.b2 * v - c.a2 * y;
    x[i] = y;
  }
  return x;
}

/** 4th-order Butterworth high-pass as two cascaded sections (Q = 0.5412, 1.3066). */
export function highPass4(x: Float32Array, fc: number, sampleRate: number): Float32Array {
  applyBiquad(x, biquad("highpass", fc, sampleRate, 0.5411961));
  return applyBiquad(x, biquad("highpass", fc, sampleRate, 1.3065630));
}

export function removeDc(x: Float32Array): Float32Array {
  let mean = 0;
  for (let i = 0; i < x.length; i++) mean += x[i]!;
  mean /= Math.max(1, x.length);
  for (let i = 0; i < x.length; i++) x[i] = x[i]! - mean;
  return x;
}

// ───────────────────────────── format ─────────────────────────────

/**
 * Average channels into mono. With `inPlace`, a single channel is returned as-is (the caller owns it,
 * e.g. a buffer transferred to the worker) instead of being copied.
 */
export function downmix(channels: Float32Array[], inPlace = false): Float32Array {
  if (channels.length === 1) return inPlace ? channels[0]! : Float32Array.from(channels[0]!);
  const n = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(n);
  const k = 1 / channels.length;
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] = out[i]! + ch[i]! * k;
  return out;
}

/** Cubic (Catmull-Rom) resampling. Call after an anti-alias low-pass when downsampling. */
export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  const ratio = from / to;
  const n = Math.max(1, Math.floor(x.length / ratio));
  const out = new Float32Array(n);
  const at = (i: number) => x[Math.min(x.length - 1, Math.max(0, i))]!;
  for (let j = 0; j < n; j++) {
    const pos = j * ratio;
    const i = Math.floor(pos);
    const t = pos - i;
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    out[j] = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  }
  return out;
}

// ───────────────────────────── dynamics ─────────────────────────────

/** Smooth a per-frame gain curve with separate attack (gain falling) and release (gain rising) times. */
function smoothGains(target: Float32Array, frameMs: number, attackMs: number, releaseMs: number): Float32Array {
  const out = new Float32Array(target.length);
  const aUp = Math.exp(-frameMs / Math.max(1, releaseMs));
  const aDown = Math.exp(-frameMs / Math.max(1, attackMs));
  let g = target[0] ?? 1;
  for (let i = 0; i < target.length; i++) {
    const t = target[i]!;
    const a = t < g ? aDown : aUp;
    g = a * g + (1 - a) * t;
    out[i] = g;
  }
  return out;
}

/** Apply per-frame gains with linear interpolation between frame centres. */
function applyFrameGains(x: Float32Array, gains: Float32Array, frameLen: number): Float32Array {
  for (let i = 0; i < x.length; i++) {
    const pos = i / frameLen - 0.5;
    const f = Math.max(0, Math.min(gains.length - 1, Math.floor(pos)));
    const t = Math.max(0, Math.min(1, pos - f));
    const g = gains[f]! + (gains[Math.min(gains.length - 1, f + 1)]! - gains[f]!) * t;
    x[i] = x[i]! * g;
  }
  return x;
}

export interface GateOptions {
  reductionDb: number;
  /** open when a frame is this far above the noise floor */
  openAboveFloorDb: number;
  lookaheadMs: number;
  holdMs: number;
  attackMs: number;
  releaseMs: number;
}

export const DEFAULT_GATE: GateOptions = { reductionDb: 10, openAboveFloorDb: 6, lookaheadMs: 20, holdMs: 160, attackMs: 60, releaseMs: 4 };

/**
 * Adaptive noise-floor attenuation: frames near the measured floor are turned down by `reductionDb`
 * (not muted). Lookahead opens the gate before a speech onset so attacks are never clipped; hold +
 * slow close avoid pumping between words. (Here "attack" = how fast gain falls into a pause.)
 */
export function attenuateNoiseFloor(x: Float32Array, sampleRate: number, opts: GateOptions = DEFAULT_GATE): { out: Float32Array; floorDb: number } {
  const frameMs = 10;
  const frameLen = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const levels = frameLevels(x, sampleRate, frameMs);
  const floorDb = percentile(levels, 0.1);
  const open = new Uint8Array(levels.length);
  for (let i = 0; i < levels.length; i++) open[i] = levels[i]! > floorDb + opts.openAboveFloorDb ? 1 : 0;
  const ahead = Math.ceil(opts.lookaheadMs / frameMs);
  const hold = Math.ceil(opts.holdMs / frameMs);
  const target = new Float32Array(levels.length);
  const closed = dbToLin(-opts.reductionDb);
  let lastOpen = -1e9;
  for (let i = levels.length - 1, nextOpen = 1e9; i >= 0; i--) {
    if (open[i]) nextOpen = i;
    target[i] = nextOpen - i <= ahead ? 1 : 0; // lookahead marker
  }
  for (let i = 0; i < levels.length; i++) {
    if (open[i] || target[i] === 1) lastOpen = i;
    target[i] = i - lastOpen <= hold ? 1 : closed;
  }
  const gains = smoothGains(target, frameMs, opts.attackMs, opts.releaseMs);
  return { out: applyFrameGains(x, gains, frameLen), floorDb };
}

/** Level of speech = RMS over frames above the floor (pauses don't drag loudness down). */
export function speechRmsDb(x: Float32Array, sampleRate: number): number {
  const levels = frameLevels(x, sampleRate, 20);
  const floor = percentile(levels, 0.1);
  const n = Math.max(1, Math.round(sampleRate * 0.02));
  let s = 0;
  let count = 0;
  for (let f = 0; f < levels.length; f++) {
    if (levels[f]! > floor + 6 || levels.length < 10) {
      for (let i = f * n; i < Math.min(x.length, (f + 1) * n); i++) s += x[i]! * x[i]!;
      count += n;
    }
  }
  return count ? linToDb(Math.sqrt(s / count)) : linToDb(rms(x));
}

export function gain(x: Float32Array, db: number): Float32Array {
  const g = dbToLin(db);
  for (let i = 0; i < x.length; i++) x[i] = x[i]! * g;
  return x;
}

/**
 * Downward compressor on a 50 ms RMS envelope: above `thresholdDb` the level is reduced by
 * (1 − 1/ratio). Combined with the following normalisation this lifts a quiet far-side speaker
 * relative to the one next to the phone.
 */
export function compress(x: Float32Array, sampleRate: number, thresholdDb = -30, ratio = 3.5, attackMs = 15, releaseMs = 250): Float32Array {
  const frameMs = 10;
  const frameLen = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const levels = frameLevels(x, sampleRate, frameMs);
  // 50 ms RMS envelope (5 frames) in dB
  const env = new Float32Array(levels.length);
  for (let i = 0; i < levels.length; i++) {
    let s = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(levels.length - 1, i + 2); k++) {
      s += dbToLin(levels[k]!) ** 2;
      c++;
    }
    env[i] = linToDb(Math.sqrt(s / c));
  }
  const target = new Float32Array(levels.length);
  for (let i = 0; i < levels.length; i++) {
    const over = env[i]! - thresholdDb;
    target[i] = over > 0 ? dbToLin(-over * (1 - 1 / ratio)) : 1;
  }
  return applyFrameGains(x, smoothGains(target, frameMs, attackMs, releaseMs), frameLen);
}

/**
 * Speech-gated leveler (slow AGC): over a 400 ms window, frames that carry speech are steered toward
 * `targetDb` (boost ≤ `maxBoostDb`, cut ≤ `maxCutDb`). Non-speech frames glide back to unity gain, so
 * the boost lands on speech and never on the room noise between sentences (SNR goes up, not down).
 * This is what lifts the far-side speaker in a phone recording.
 */
export function level(x: Float32Array, sampleRate: number, targetDb = -24, maxBoostDb = 18, maxCutDb = 10, windowMs = 400, smoothMs = 300): Float32Array {
  const frameMs = 10;
  const frameLen = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const levels = frameLevels(x, sampleRate, frameMs);
  const floor = percentile(levels, 0.1);
  const half = Math.max(1, Math.round(windowMs / frameMs / 2));
  const target = new Float32Array(levels.length);
  for (let i = 0; i < levels.length; i++) {
    let s = 0;
    let c = 0;
    for (let k = Math.max(0, i - half); k <= Math.min(levels.length - 1, i + half); k++) {
      if (levels[k]! > floor + 6) {
        s += dbToLin(levels[k]!) ** 2;
        c++;
      }
    }
    if (c >= 3 && levels[i]! > floor + 6) {
      const env = linToDb(Math.sqrt(s / c));
      target[i] = dbToLin(Math.max(-maxCutDb, Math.min(maxBoostDb, targetDb - env)));
    } else target[i] = 1;
  }
  return applyFrameGains(x, smoothGains(target, frameMs, smoothMs, smoothMs), frameLen);
}

/**
 * Brickwall limiter with 2 ms lookahead and soft knee: required gain per sample, forward-min over
 * the lookahead window, instant attack / smooth release, then a final hard clamp so the ceiling is
 * guaranteed even for the first samples.
 */
export function limit(x: Float32Array, sampleRate: number, ceilingDb = CEILING_DB, releaseMs = 80): Float32Array {
  const ceiling = dbToLin(ceilingDb);
  const look = Math.max(1, Math.round(sampleRate * 0.002));
  const need = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]!);
    need[i] = a > ceiling ? ceiling / a : 1;
  }
  // forward min over [i, i+look] via a monotonic deque
  const minAhead = new Float32Array(x.length);
  const dq: number[] = [];
  let head = 0;
  for (let i = x.length - 1; i >= 0; i--) {
    while (dq.length > head && need[dq[dq.length - 1]!]! >= need[i]!) dq.pop();
    dq.push(i);
    while (dq[head]! > i + look) head++;
    minAhead[i] = need[dq[head]!]!;
  }
  const rel = Math.exp(-1 / (sampleRate * (releaseMs / 1000)));
  let g = 1;
  for (let i = 0; i < x.length; i++) {
    const t = minAhead[i]!;
    g = t < g ? t : rel * g + (1 - rel) * t;
    let y = x[i]! * g;
    if (y > ceiling) y = ceiling;
    else if (y < -ceiling) y = -ceiling;
    x[i] = y;
  }
  return x;
}

// ───────────────────────────── full chain ─────────────────────────────

export interface EnhanceOptions {
  targetRmsDb: number;
  ceilingDb: number;
  highPassHz: number;
  lowPassHz: number;
  presenceHz: number;
  presenceDb: number;
  noiseReductionDb: number;
  outputSampleRate: number;
}

export const DEFAULT_ENHANCE: EnhanceOptions = {
  targetRmsDb: TARGET_RMS_DB,
  ceilingDb: CEILING_DB,
  highPassHz: 85,
  lowPassHz: 7600,
  presenceHz: 2800,
  presenceDb: 2.5,
  noiseReductionDb: 10,
  outputSampleRate: TARGET_SR,
};

export interface EnhanceResult {
  samples: Float32Array;
  sampleRate: number;
  before: Diagnostics;
  after: Diagnostics;
}

export function enhanceSpeech(channels: Float32Array[], sampleRate: number, opts: Partial<EnhanceOptions> & { inPlace?: boolean } = {}): EnhanceResult {
  const o = { ...DEFAULT_ENHANCE, ...opts };
  let x = downmix(channels, opts.inPlace ?? false);
  const before = quickDiagnose(x, sampleRate);
  // anti-alias, then work at 16 kHz (cheap, and what the STT engines want)
  applyBiquad(x, biquad("lowpass", o.lowPassHz, sampleRate, Math.SQRT1_2));
  if (sampleRate > o.outputSampleRate) applyBiquad(x, biquad("lowpass", o.lowPassHz, sampleRate, Math.SQRT1_2));
  x = resample(x, sampleRate, o.outputSampleRate);
  const sr = o.outputSampleRate;
  removeDc(x);
  highPass4(x, o.highPassHz, sr);
  applyBiquad(x, biquad("peaking", o.presenceHz, sr, 1.0, o.presenceDb));
  // bring speech to a known level and even out near/far speakers …
  gain(x, -24 - speechRmsDb(x, sr));
  level(x, sr, -24);
  compress(x, sr, -20, 3); // peaks only: speech already sits near −24 dBFS
  // … then attenuate the (now lifted) background in pauses, so the boost never costs SNR
  if (o.noiseReductionDb > 0) x = attenuateNoiseFloor(x, sr, { ...DEFAULT_GATE, reductionDb: o.noiseReductionDb }).out;
  gain(x, o.targetRmsDb - speechRmsDb(x, sr));
  limit(x, sr, o.ceilingDb);
  return { samples: x, sampleRate: sr, before, after: diagnose(x, sr) };
}

/** 16-bit PCM mono WAV. */
export function encodeWav16(x: Float32Array, sampleRate: number): Uint8Array {
  const dataLen = x.length * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const v = new DataView(buf);
  const w = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  w(0, "RIFF");
  v.setUint32(4, 36 + dataLen, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, dataLen, true);
  for (let i = 0; i < x.length; i++) {
    const s = Math.max(-1, Math.min(1, x[i]!));
    v.setInt16(44 + i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return new Uint8Array(buf);
}

/** Safety limit for in-browser enhancement (decoded PCM is held in memory). */
export const MAX_ENHANCE_SECONDS = 90 * 60;
