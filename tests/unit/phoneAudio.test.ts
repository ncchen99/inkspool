import { describe, expect, it } from "vitest";
import { sniff, validateKind } from "../../worker/lib/assets/magic";
import { adtsDuration, aiffDuration, amrDuration, audioDurationMs, hasVideoTrack } from "../../worker/lib/assets/audioDuration";
import { KIND_RULES, PICKER_ACCEPT, kindForFilename, kindForMime } from "../../shared/files";
import { rangeReader } from "../fixtures/builders";

const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** ADTS AAC: `frames` frames of `len` bytes at 44.1 kHz (sync 0xFFF1 = MPEG-4, 0xFFF9 = MPEG-2). */
function adts(frames: number, len = 372, mpeg2 = false): Uint8Array {
  const f = new Uint8Array(len);
  f[0] = 0xff;
  f[1] = mpeg2 ? 0xf9 : 0xf1;
  f[2] = (1 << 6) | (4 << 2); // AAC LC, sample-rate index 4 (44.1 kHz)
  f[3] = 0x80 | ((len >> 11) & 0x03);
  f[4] = (len >> 3) & 0xff;
  f[5] = ((len & 0x07) << 5) | 0x1f;
  f[6] = 0xfc; // one raw data block
  return cat(...Array.from({ length: frames }, () => f));
}

/** AMR-NB 12.2 kbps (mode 7, 32-byte frames incl. header) or AMR-WB 23.85 kbps (mode 8, 61 bytes). */
function amr(frames: number, wb = false): Uint8Array {
  const head = enc(wb ? "#!AMR-WB\n" : "#!AMR\n");
  const size = wb ? 61 : 32;
  const frame = new Uint8Array(size);
  frame[0] = ((wb ? 8 : 7) << 3) | 0x04;
  return cat(head, ...Array.from({ length: frames }, () => frame));
}

/** AIFF with a COMM chunk: 16-bit mono, `rate` Hz, `frames` sample frames. */
function aiff(frames: number, rate = 44_100): Uint8Array {
  const comm = new Uint8Array(26);
  const v = new DataView(comm.buffer);
  comm.set(enc("COMM"), 0);
  v.setUint32(4, 18);
  v.setUint16(8, 1);
  v.setUint32(10, frames);
  v.setUint16(14, 16);
  // 80-bit extended float of `rate`
  const exp = Math.floor(Math.log2(rate));
  v.setUint16(16, 16383 + exp);
  const mant = rate / 2 ** exp; // 1.x
  const hi = Math.floor(mant * 2 ** 31);
  v.setUint32(18, hi);
  v.setUint32(22, 0);
  const form = new Uint8Array(12);
  form.set(enc("FORM"), 0);
  new DataView(form.buffer).setUint32(4, 4 + comm.length);
  form.set(enc("AIFF"), 8);
  return cat(form, comm);
}

/** MP4 / MOV with an mvhd and optionally a video track handler. */
function mp4(brand: string, seconds: number, video: boolean): Uint8Array {
  const box = (type: string, body: Uint8Array) => {
    const b = new Uint8Array(8 + body.length);
    new DataView(b.buffer).setUint32(0, b.length);
    b.set(enc(type), 4);
    b.set(body, 8);
    return b;
  };
  const ftyp = box("ftyp", cat(enc(brand), new Uint8Array(4)));
  const mvhdBody = new Uint8Array(100);
  new DataView(mvhdBody.buffer).setUint32(12, 1000);
  new DataView(mvhdBody.buffer).setUint32(16, seconds * 1000);
  const hdlr = box("hdlr", cat(new Uint8Array(8), enc(video ? "vide" : "soun"), new Uint8Array(12)));
  return cat(ftyp, box("moov", cat(box("mvhd", mvhdBody), box("trak", hdlr))));
}

describe("phone recording formats (Phase 22)", () => {
  it.each([
    ["AAC ADTS (MPEG-4, 0xFFF1)", adts(20), "audio/aac"],
    ["AAC ADTS (MPEG-2, 0xFFF9)", adts(20, 372, true), "audio/aac"],
    ["AMR-NB", amr(10), "audio/amr"],
    ["AMR-WB", amr(10, true), "audio/amr"],
    ["AIFF", aiff(44_100), "audio/aiff"],
    ["CAF", cat(enc("caff"), new Uint8Array([0, 1, 0, 0])), "audio/x-caf"],
    ["3GP (Android)", mp4("3gp4", 60, false), "audio/mp4"],
    ["M4A (Voice Memos)", mp4("M4A ", 60, false), "audio/mp4"],
    ["MOV (iPhone video)", mp4("qt  ", 60, true), "audio/mp4"],
    ["MP4 (Samsung / Pixel video)", mp4("mp42", 60, true), "audio/mp4"],
  ])("sniffs %s", (_n, bytes, type) => {
    expect(sniff(bytes.subarray(0, 4096))).toBe(type);
  });

  it("accepts the speech formats as audio; CAF only after the browser converts it", () => {
    for (const b of [adts(20), amr(10), aiff(100), mp4("3gp4", 10, false)]) expect(validateKind(b, "audio").ok).toBe(true);
    expect(validateKind(adts(20), "audio")).toMatchObject({ extension: "aac" });
    const caf = validateKind(cat(enc("caff"), new Uint8Array(4)), "audio");
    expect(caf.ok).toBe(false);
    expect(!caf.ok && caf.reason).toContain("CAF");
  });

  it("estimates durations: ADTS from frame bitrate, AMR from 20 ms frames, AIFF from COMM", async () => {
    const aac = adts(431); // 431 frames × 1024 / 44100 ≈ 10.0 s
    expect(adtsDuration(aac, aac.length)).toBeCloseTo(10_008, -2);
    const nb = amr(500); // 500 × 20 ms
    expect(amrDuration(nb, nb.length)).toBe(10_000);
    const wb = amr(250, true);
    expect(amrDuration(wb, wb.length)).toBe(5_000);
    expect(aiffDuration(aiff(441_000))).toBe(10_000);
    expect(await audioDurationMs("audio/aiff", 40, rangeReader(aiff(441_000)))).toBe(10_000);
  });

  it("phone videos are quoted by their real length, not by file size at an audio bitrate", async () => {
    const movie = mp4("qt  ", 600, true);
    expect(hasVideoTrack(movie)).toBe(true);
    expect(hasVideoTrack(mp4("M4A ", 600, false))).toBe(false);
    const big = 900 * 1024 * 1024; // a 10-minute 12 Mbps iPhone video
    const pad = new Uint8Array(0);
    const read = rangeReader(cat(movie, pad));
    expect(await audioDurationMs("audio/mp4", big, read)).toBeLessThan(15 * 60_000);
    // an audio-only container of that size can't be 10 minutes long: the audio ceiling still applies
    expect(await audioDurationMs("audio/mp4", big, rangeReader(mp4("M4A ", 600, false)))).toBeGreaterThan(3 * 3600_000);
  });

  it("the picker accepts MIME families (iOS / Android) and every phone extension; MIME-only picks still classify", () => {
    for (const a of ["audio/*", "video/mp4", "video/quicktime", "image/*", ".m4a", ".aac", ".amr", ".3gp", ".caf", ".aiff", ".mov", ".heic", ".pdf", ".pptx"]) expect(PICKER_ACCEPT.split(",")).toContain(a);
    for (const e of ["m4a", "m4b", "aac", "amr", "3gp", "3gpp", "aif", "aiff", "mp4", "mov", "mp3", "wav", "ogg", "oga", "opus", "webm", "flac"]) expect(KIND_RULES.audio.extensions, e).toContain(e);
    expect(kindForFilename("Recording")).toBeNull();
    expect(kindForMime("audio/x-m4a")).toBe("audio");
    expect(kindForMime("audio/aac")).toBe("audio");
    expect(kindForMime("video/quicktime")).toBe("audio");
    expect(kindForMime("video/mp4")).toBe("audio");
    expect(kindForMime("image/heic")).toBe("photo");
    expect(kindForMime("image/svg+xml")).toBeNull();
    expect(kindForMime("application/pdf")).toBe("slides");
    expect(kindForMime("text/html")).toBeNull();
  });
});
