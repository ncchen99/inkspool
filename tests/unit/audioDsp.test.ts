import { describe, expect, it } from "vitest";
import {
  attenuateNoiseFloor, level, biquad, applyBiquad, compress, dbToLin, diagnose, downmix, encodeWav16, enhanceSpeech, gain, highPass4, limit,
  linToDb, peak, quickDiagnose, resample, rms, speechRmsDb, CEILING_DB, TARGET_RMS_DB,
} from "../../shared/audioDsp";

const SR = 16_000;

/** Deterministic PRNG so noise fixtures are reproducible. */
function rng(seed = 1) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
}

function tone(freq: number, seconds: number, db: number, sr = SR): Float32Array {
  const n = Math.round(seconds * sr);
  const a = dbToLin(db) * Math.SQRT2; // RMS of a sine = A/√2 → level in dBFS RMS
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = a * Math.sin((2 * Math.PI * freq * i) / sr);
  return x;
}

/** Syllable-like bursts: 1 kHz + 2.4 kHz carriers with a 4 Hz amplitude envelope and gaps. */
function speech(seconds: number, db: number, sr = SR, gaps = true): Float32Array {
  const n = Math.round(seconds * sr);
  const x = new Float32Array(n);
  const a = dbToLin(db) * 2;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = gaps ? Math.max(0, Math.sin(2 * Math.PI * 2 * t)) ** 2 : 1;
    x[i] = a * env * (0.7 * Math.sin(2 * Math.PI * 1000 * t) + 0.3 * Math.sin(2 * Math.PI * 2400 * t));
  }
  return x;
}

function noise(seconds: number, db: number, sr = SR, seed = 7): Float32Array {
  const r = rng(seed);
  const n = Math.round(seconds * sr);
  const x = new Float32Array(n);
  const a = dbToLin(db) * Math.sqrt(3);
  for (let i = 0; i < n; i++) x[i] = r() * a;
  return x;
}

function mix(...parts: Float32Array[]): Float32Array {
  const n = Math.max(...parts.map((p) => p.length));
  const out = new Float32Array(n);
  for (const p of parts) for (let i = 0; i < p.length; i++) out[i] = out[i]! + p[i]!;
  return out;
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Steady-state level of one frequency component (single-bin DFT over the second half). */
function levelAt(x: Float32Array, freq: number, sr = SR): number {
  const from = Math.floor(x.length / 2);
  let re = 0;
  let im = 0;
  for (let i = from; i < x.length; i++) {
    re += x[i]! * Math.cos((2 * Math.PI * freq * i) / sr);
    im += x[i]! * Math.sin((2 * Math.PI * freq * i) / sr);
  }
  return linToDb((2 * Math.hypot(re, im)) / (x.length - from) / Math.SQRT2);
}

describe("levels & diagnostics", () => {
  it("measures dBFS correctly", () => {
    expect(linToDb(rms(tone(1000, 1, -20)))).toBeCloseTo(-20, 1);
    expect(linToDb(peak(tone(1000, 1, -20)))).toBeCloseTo(-17, 0);
  });
  it("classifies quiet, noisy, clipping and silent recordings", () => {
    expect(diagnose(mix(speech(4, -36), noise(4, -70)), SR).health).toBe("quiet");
    expect(diagnose(mix(speech(4, -14), noise(4, -24)), SR).health).toBe("noisy");
    expect(diagnose(mix(speech(4, -38), noise(4, -50)), SR).health).toBe("quiet_noisy");
    expect(diagnose(mix(speech(4, -14), noise(4, -70)), SR).health).toBe("ok");
    const clip = speech(2, 0).map((v) => Math.max(-1, Math.min(1, v * 4)));
    expect(diagnose(clip, SR).health).toBe("clipping");
    expect(diagnose(new Float32Array(SR), SR).health).toBe("silent");
    expect(diagnose(mix(speech(4, -36), noise(4, -70)), SR).label).toMatch(/音量偏低（-\d+ dBFS）/);
  });
  it("quick diagnosis samples first/middle/last windows", () => {
    const long = concat(speech(30, -20), speech(30, -20), speech(30, -20));
    expect(quickDiagnose(long, SR, 5).speechDb).toBeCloseTo(diagnose(long, SR).speechDb, 0);
  });
});

describe("filters", () => {
  it("4th-order 85 Hz high-pass removes >15 dB of 50 Hz hum and keeps 1 kHz speech", () => {
    const x = mix(tone(50, 2, -20), tone(1000, 2, -20));
    const hum0 = levelAt(x, 50);
    const sp0 = levelAt(x, 1000);
    highPass4(x, 85, SR);
    expect(hum0 - levelAt(x, 50)).toBeGreaterThan(15);
    expect(Math.abs(sp0 - levelAt(x, 1000))).toBeLessThan(0.5);
    // speech fundamentals around 150 Hz lose little
    const f0 = tone(150, 2, -20);
    highPass4(f0, 85, SR);
    expect(levelAt(f0, 150)).toBeGreaterThan(-22);
  });
  it("low-pass at 7.6 kHz attenuates hiss above the band, presence EQ lifts 2.8 kHz by ~2.5 dB", () => {
    const hi = tone(7900, 2, -20, 48_000);
    applyBiquad(hi, biquad("lowpass", 7600, 48_000));
    expect(levelAt(hi, 7900, 48_000)).toBeLessThan(-22);
    const p = tone(2800, 2, -20);
    applyBiquad(p, biquad("peaking", 2800, SR, 1, 2.5));
    expect(levelAt(p, 2800)).toBeCloseTo(-17.5, 0);
  });
  it("downmixes and resamples 48 kHz stereo to 16 kHz mono preserving pitch and level", () => {
    const l = tone(1000, 1, -20, 48_000);
    const m = downmix([l, l]);
    const r = resample(m, 48_000, SR);
    expect(r.length).toBe(SR);
    expect(levelAt(r, 1000)).toBeCloseTo(-20, 0);
  });
});

describe("dynamics", () => {
  it("noise-floor attenuation lowers steady hiss in pauses without chopping speech onsets", () => {
    const quiet = noise(1, -50);
    const burst = mix(speech(1, -18, SR, false), noise(1, -50, SR, 9));
    const x = concat(quiet, burst, noise(1, -50, SR, 11));
    const pauseBefore = linToDb(rms(x, 1000, 14_000));
    const onsetBefore = linToDb(rms(x, SR, SR + 160)); // first 10 ms of speech
    const { out } = attenuateNoiseFloor(x, SR);
    expect(pauseBefore - linToDb(rms(out, 1000, 14_000))).toBeGreaterThan(7);
    expect(Math.abs(onsetBefore - linToDb(rms(out, SR, SR + 160)))).toBeLessThan(1.5);
    expect(Math.abs(linToDb(rms(x, SR + 1600, 2 * SR)) - linToDb(rms(out, SR + 1600, 2 * SR)))).toBeLessThan(0.5);
  });
  it("leveler + compression narrow the gap between a quiet and a loud speaker", () => {
    // realistic: syllable gaps over a −65 dBFS room-noise bed
    const x = mix(concat(speech(3, -40), speech(3, -16)), noise(6, -65));
    const gapBefore = linToDb(rms(x, 3 * SR, 6 * SR)) - linToDb(rms(x, 0, 3 * SR));
    gain(x, -24 - speechRmsDb(x, SR));
    level(x, SR, -24);
    compress(x, SR, -30, 3.5);
    const gapAfter = linToDb(rms(x, 3 * SR + SR / 2, 6 * SR)) - linToDb(rms(x, SR / 2, 3 * SR));
    expect(gapBefore).toBeCloseTo(24, 0);
    expect(gapAfter).toBeLessThan(gapBefore - 8);
  });
  it("leveler boosts speech but not the noise in pauses", () => {
    const x = concat(speech(2, -30, SR, false), noise(2, -60), speech(2, -30, SR, false));
    const pause0 = linToDb(rms(x, 2 * SR + SR / 2, 4 * SR - SR / 2));
    const speech0 = linToDb(rms(x, SR / 2, 2 * SR));
    level(x, SR, -24);
    const boost = linToDb(rms(x, SR / 2, 2 * SR)) - speech0;
    const pauseBoost = linToDb(rms(x, 2 * SR + SR / 2, 4 * SR - SR / 2)) - pause0;
    expect(boost).toBeGreaterThan(4);
    expect(pauseBoost).toBeLessThan(boost - 3);
  });
  it("limiter guarantees the −1 dBFS ceiling", () => {
    const x = gain(tone(440, 1, -6), 12);
    limit(x, SR, -1);
    expect(linToDb(peak(x))).toBeLessThanOrEqual(-1 + 1e-6);
  });
});

describe("full speech conditioning chain", () => {
  it("boosts quiet −36 dBFS speech to ≈ −16 dBFS with no clipping", () => {
    const quiet = mix(speech(6, -36), noise(6, -72));
    const r = enhanceSpeech([quiet], SR);
    expect(r.before.health).toBe("quiet");
    expect(speechRmsDb(r.samples, SR)).toBeGreaterThan(TARGET_RMS_DB - 2);
    expect(speechRmsDb(r.samples, SR)).toBeLessThan(TARGET_RMS_DB + 2);
    expect(linToDb(peak(r.samples))).toBeLessThanOrEqual(CEILING_DB + 1e-6);
    expect(r.after.clippingRatio).toBe(0);
  });
  it("hum + speech: 50 Hz hum attenuated >15 dB relative to the 1 kHz speech", () => {
    const x = mix(tone(50, 4, -24, 48_000), tone(1000, 4, -24, 48_000));
    const r = enhanceSpeech([x, x], 48_000);
    expect(r.sampleRate).toBe(16_000);
    const rel = levelAt(r.samples, 1000) - levelAt(r.samples, 50);
    expect(rel).toBeGreaterThan(15);
  });
  it("quiet far speaker + loud near speaker: quiet gains, loud never clips", () => {
    const x = mix(concat(speech(4, -42), speech(4, -14)), noise(8, -66));
    const r = enhanceSpeech([x], SR, { noiseReductionDb: 0 });
    const q = linToDb(rms(r.samples, SR, 4 * SR));
    const l = linToDb(rms(r.samples, 5 * SR, 8 * SR));
    expect(q).toBeGreaterThan(-42 + 10);
    expect(l - q).toBeLessThan(28 - 8);
    expect(linToDb(peak(r.samples))).toBeLessThanOrEqual(CEILING_DB + 1e-6);
  });
  it("never worsens the signal-to-noise ratio of a quiet, noisy phone recording", () => {
    const x = mix(speech(8, -34), noise(8, -50));
    const r = enhanceSpeech([x], SR);
    expect(r.before.health).toBe("quiet_noisy");
    expect(r.after.snrDb).toBeGreaterThanOrEqual(r.before.snrDb);
    expect(r.after.speechDb).toBeGreaterThan(r.before.speechDb + 12);
  });
  it("encodes 16-bit mono WAV the server can parse", () => {
    const wav = encodeWav16(tone(1000, 1, -16), SR);
    const v = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
    expect(v.getUint32(24, true)).toBe(SR);
    expect(v.getUint16(22, true)).toBe(1);
    expect(wav.length).toBe(44 + SR * 2);
  });
});
