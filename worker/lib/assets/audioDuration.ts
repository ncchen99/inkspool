import { isAdtsFrame, type DetectedType } from "./magic";

/**
 * Server-side audio duration from container metadata, using ranged reads only (R2 `get` with
 * `range`), so a 2 GB file costs a few kilobytes of I/O. This is what makes quotes trustworthy:
 * the client's own duration claim is never used for billing.
 *
 * Returns milliseconds, or null when the container doesn't record a duration (e.g. MediaRecorder WebM).
 */
export type RangeReader = (offset: number, length: number) => Promise<Uint8Array>;

const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
const u32le = (b: Uint8Array, i: number) => b[i]! + (b[i + 1]! << 8) + (b[i + 2]! << 16) + ((b[i + 3]! << 24) >>> 0);
const u16le = (b: Uint8Array, i: number) => b[i]! + (b[i + 1]! << 8);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
const u64be = (b: Uint8Array, i: number) => u32be(b, i) * 2 ** 32 + u32be(b, i + 4);
const u64le = (b: Uint8Array, i: number) => u32le(b, i) + u32le(b, i + 4) * 2 ** 32;

/**
 * Highest plausible bitrate per container (bits/s). A header claiming a shorter duration than
 * size ÷ ceiling is forged or broken: e.g. a 1 GB WAV with byteRate 0xFFFFFFF0 claiming 233 ms.
 * Lossless ceilings cover 96 kHz / 24-bit stereo; lossy ones cover 640 kbps.
 */
export const MAX_BITRATE: Partial<Record<DetectedType, number>> = {
  "audio/wav": 4_700_000,
  "audio/flac": 4_700_000,
  "audio/mp4": 640_000,
  "audio/ogg": 640_000,
  "audio/webm": 640_000,
  "audio/mpeg": 640_000,
  "audio/aac": 640_000,
  // AMR-WB tops out at 23.85 kbps
  "audio/amr": 32_000,
  "audio/aiff": 4_700_000,
};
/** Phone videos (mp4 / mov with a video track): the size says little about the length of the talk. */
export const VIDEO_MAX_BITRATE = 80_000_000;

/** Never quote less than the file could physically hold at the format's maximum bitrate. */
export function plausibleDurationMs(type: DetectedType, size: number, claimedMs: number | null, ceilingBps?: number): number | null {
  if (claimedMs == null) return null;
  const ceiling = ceilingBps ?? MAX_BITRATE[type] ?? 640_000;
  const floorMs = Math.ceil(((size * 8) / ceiling) * 1000);
  return Math.max(claimedMs, floorMs);
}

export async function audioDurationMs(type: DetectedType, size: number, read: RangeReader): Promise<number | null> {
  return (await audioDurationDetail(type, size, read)).ms;
}

/**
 * The quoted duration plus what the header itself claimed. `forged` is true when the header claims
 * less than half of what the file must hold even at the format's highest bitrate: such a header was
 * written to shrink the quote, and the real audio would only be discovered after paying for STT
 * (audit M4). Honest files always claim at least the floor, so they are never flagged.
 */
export async function audioDurationDetail(type: DetectedType, size: number, read: RangeReader): Promise<{ ms: number | null; rawMs: number | null; forged: boolean }> {
  let rawMs: number | null;
  let ceiling: number | undefined;
  if (type === "audio/mp4") {
    const info = await mp4Info(size, read).catch(() => null);
    rawMs = info?.ms ?? null;
    ceiling = info?.video ? VIDEO_MAX_BITRATE : undefined;
  } else {
    rawMs = await rawAudioDurationMs(type, size, read);
  }
  const ms = plausibleDurationMs(type, size, rawMs, ceiling);
  const floorMs = plausibleDurationMs(type, size, 0, ceiling) ?? 0;
  return { ms, rawMs, forged: rawMs != null && rawMs > 0 && rawMs * 2 < floorMs };
}

async function rawAudioDurationMs(type: DetectedType, size: number, read: RangeReader): Promise<number | null> {
  try {
    switch (type) {
      case "audio/wav":
        return wavDuration(await read(0, Math.min(size, 64 * 1024)), size);
      case "audio/flac":
        return flacDuration(await read(0, Math.min(size, 64)));
      case "audio/mp4":
        return await mp4Duration(size, read);
      case "audio/ogg": {
        const head = await read(0, Math.min(size, 4096));
        const tailLen = Math.min(size, 65_536);
        const tail = await read(size - tailLen, tailLen);
        return oggDuration(head, tail);
      }
      case "audio/webm":
        return webmDuration(await read(0, Math.min(size, 256 * 1024)));
      case "audio/mpeg":
        return await mp3Duration(size, read);
      case "audio/aac":
        return adtsDuration(await read(0, Math.min(size, 256 * 1024)), size);
      case "audio/amr":
        return amrDuration(await read(0, Math.min(size, 64 * 1024)), size);
      case "audio/aiff":
        return aiffDuration(await read(0, Math.min(size, 64 * 1024)));
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export function wavDuration(b: Uint8Array, size: number): number | null {
  if (ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WAVE") return null;
  let i = 12;
  let byteRate = 0;
  while (i + 8 <= b.length) {
    const id = ascii(b, i, 4);
    const len = u32le(b, i + 4);
    if (id === "fmt ") {
      byteRate = u32le(b, i + 16);
      const channels = u16le(b, i + 10);
      const sampleRate = u32le(b, i + 12);
      const bits = u16le(b, i + 22);
      // PCM headers must agree with themselves; a forged byteRate is rejected (quote falls back to size)
      const format = u16le(b, i + 8);
      if ((format === 1 || format === 3) && bits && channels && sampleRate && byteRate !== (sampleRate * channels * bits) / 8) return null;
    }
    if (id === "data") {
      if (!byteRate) return null;
      const dataLen = len === 0xffffffff || len === 0 || i + 8 + len > size ? size - (i + 8) : len;
      return Math.round((dataLen / byteRate) * 1000);
    }
    i += 8 + len + (len % 2);
  }
  return null;
}

export function flacDuration(b: Uint8Array): number | null {
  if (ascii(b, 0, 4) !== "fLaC" || (b[4]! & 0x7f) !== 0) return null;
  const d = 8; // STREAMINFO data
  const sampleRate = (b[d + 10]! << 12) | (b[d + 11]! << 4) | (b[d + 12]! >> 4);
  const totalSamples = (b[d + 13]! & 0x0f) * 2 ** 32 + u32be(b, d + 14);
  if (!sampleRate || !totalSamples) return null;
  return Math.round((totalSamples / sampleRate) * 1000);
}

async function mp4Duration(size: number, read: RangeReader): Promise<number | null> {
  return (await mp4Info(size, read))?.ms ?? null;
}

/** mvhd duration plus whether the movie has a video track (hdlr "vide"). */
async function mp4Info(size: number, read: RangeReader): Promise<{ ms: number | null; video: boolean } | null> {
  let offset = 0;
  for (let guard = 0; guard < 64 && offset + 8 <= size; guard++) {
    const h = await read(offset, 16);
    let boxSize = u32be(h, 0);
    const type = ascii(h, 4, 4);
    let header = 8;
    if (boxSize === 1) {
      boxSize = u64be(h, 8);
      header = 16;
    } else if (boxSize === 0) boxSize = size - offset;
    if (boxSize < header) return null;
    if (type === "moov") {
      const moov = await read(offset + header, Math.min(boxSize - header, 4 * 1024 * 1024));
      return { ms: mvhdDuration(moov), video: hasVideoTrack(moov) };
    }
    offset += boxSize;
  }
  return null;
}

export function hasVideoTrack(moov: Uint8Array): boolean {
  for (let i = 0; i + 12 <= moov.length; i++) {
    // hdlr box: size, "hdlr", version+flags (4), pre_defined (4), handler_type
    if (moov[i] === 0x68 && ascii(moov, i, 4) === "hdlr" && ascii(moov, i + 12, 4) === "vide") return true;
  }
  return false;
}

const ADTS_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];

/** ADTS AAC has no duration header: average the bitrate over the first frames (≈ exact for CBR, close for VBR). */
export function adtsDuration(head: Uint8Array, size: number): number | null {
  let i = 0;
  if (ascii(head, 0, 3) === "ID3" && head.length >= 10) i = 10 + (((head[6]! & 0x7f) << 21) | ((head[7]! & 0x7f) << 14) | ((head[8]! & 0x7f) << 7) | (head[9]! & 0x7f));
  const start = i;
  let bytes = 0;
  let seconds = 0;
  for (let frames = 0; frames < 2000 && isAdtsFrame(head, i); frames++) {
    const len = ((head[i + 3]! & 0x03) << 11) | (head[i + 4]! << 3) | (head[i + 5]! >> 5);
    const rate = ADTS_RATES[(head[i + 2]! >> 2) & 0x0f]!;
    const blocks = (head[i + 6]! & 0x03) + 1;
    if (len < 7 || i + len > head.length) break;
    bytes += len;
    seconds += (blocks * 1024) / rate;
    i += len;
  }
  if (!bytes || !seconds) return null;
  return Math.round(((size - start) / (bytes / seconds)) * 1000);
}

// frame sizes incl. the 1-byte header, by frame type (AMR-NB modes 0–7 + SID; AMR-WB modes 0–8 + SID); 0 = no data
const AMR_NB = [13, 14, 16, 18, 20, 21, 27, 32, 6, 0, 0, 0, 0, 0, 0, 1];
const AMR_WB = [18, 24, 33, 37, 41, 47, 51, 59, 61, 6, 0, 0, 0, 0, 1, 1];

/** AMR: 20 ms frames whose size depends on the mode byte; average over the first frames. */
export function amrDuration(head: Uint8Array, size: number): number | null {
  const wb = ascii(head, 0, 9) === "#!AMR-WB\n";
  const sizes = wb ? AMR_WB : AMR_NB;
  const start = wb ? 9 : 6;
  let i = start;
  let frames = 0;
  while (frames < 3000 && i < head.length) {
    const len = sizes[(head[i]! >> 3) & 0x0f]!;
    if (!len) return null;
    i += len;
    frames++;
  }
  if (!frames) return null;
  const avg = (i - start) / frames;
  return Math.round(((size - start) / avg) * 20);
}

/** AIFF / AIFC: COMM chunk = channels (2), sample frames (4), bits (2), sample rate (80-bit extended float). */
export function aiffDuration(b: Uint8Array): number | null {
  let i = 12;
  while (i + 8 <= b.length) {
    const id = ascii(b, i, 4);
    const len = u32be(b, i + 4);
    if (id === "COMM" && i + 26 <= b.length) {
      const frames = u32be(b, i + 10);
      const exp = ((b[i + 16]! & 0x7f) << 8) | b[i + 17]!;
      const mant = u32be(b, i + 18) * 2 ** 32 + u32be(b, i + 22);
      const rate = mant * 2 ** (exp - 16383 - 63);
      return rate > 0 ? Math.round((frames / rate) * 1000) : null;
    }
    i += 8 + len + (len & 1);
  }
  return null;
}

export function mvhdDuration(moov: Uint8Array): number | null {
  let i = 0;
  while (i + 8 <= moov.length) {
    const len = u32be(moov, i);
    if (ascii(moov, i + 4, 4) === "mvhd") {
      const v = moov[i + 8]!;
      const timescale = v === 1 ? u32be(moov, i + 28) : u32be(moov, i + 20);
      const duration = v === 1 ? u64be(moov, i + 32) : u32be(moov, i + 24);
      return timescale ? Math.round((duration / timescale) * 1000) : null;
    }
    if (len < 8) return null;
    i += len;
  }
  return null;
}

export function oggDuration(head: Uint8Array, tail: Uint8Array): number | null {
  const headText = ascii(head, 0, head.length);
  let rate = 0;
  let preSkip = 0;
  const opus = headText.indexOf("OpusHead");
  const vorbis = headText.indexOf("\u0001vorbis");
  const flac = headText.indexOf("\u007fFLAC");
  if (opus >= 0) {
    rate = 48_000; // Opus granule positions are always 48 kHz
    preSkip = u16le(head, opus + 10);
  } else if (vorbis >= 0) {
    rate = u32le(head, vorbis + 12);
  } else if (flac >= 0) {
    const si = flac + 9 + 4 + 8; // "\x7fFLAC" + ver(2) + hdrs(2) + "fLaC" + block header(4) → STREAMINFO
    rate = (head[si + 10]! << 12) | (head[si + 11]! << 4) | (head[si + 12]! >> 4);
  }
  if (!rate) return null;
  for (let i = tail.length - 14; i >= 0; i--) {
    if (tail[i] === 0x4f && ascii(tail, i, 4) === "OggS") {
      const granule = u64le(tail, i + 6);
      if (granule <= 0 || granule === 2 ** 64 - 1) continue;
      return Math.round(((granule - preSkip) / rate) * 1000);
    }
  }
  return null;
}

function readVint(b: Uint8Array, i: number): { value: number; length: number } | null {
  const first = b[i];
  if (first == null || first === 0) return null;
  let length = 1;
  while (length <= 8 && !(first & (0x80 >> (length - 1)))) length++;
  let value = first & (0xff >> length);
  for (let k = 1; k < length; k++) value = value * 256 + (b[i + k] ?? 0);
  return { value, length };
}

export function webmDuration(b: Uint8Array): number | null {
  let timecodeScale = 1_000_000;
  for (let i = 0; i + 3 < b.length; i++) {
    if (b[i] === 0x2a && b[i + 1] === 0xd7 && b[i + 2] === 0xb1) {
      const sz = readVint(b, i + 3);
      if (sz && sz.value <= 8) {
        let v = 0;
        for (let k = 0; k < sz.value; k++) v = v * 256 + b[i + 3 + sz.length + k]!;
        if (v > 0) timecodeScale = v;
      }
    }
    if (b[i] === 0x44 && b[i + 1] === 0x89) {
      const sz = readVint(b, i + 2);
      if (!sz || (sz.value !== 4 && sz.value !== 8)) continue;
      const start = i + 2 + sz.length;
      if (start + sz.value > b.length) return null;
      const view = new DataView(b.buffer, b.byteOffset + start, sz.value);
      const ticks = sz.value === 4 ? view.getFloat32(0) : view.getFloat64(0);
      if (!Number.isFinite(ticks) || ticks <= 0) return null;
      return Math.round((ticks * timecodeScale) / 1_000_000);
    }
  }
  return null;
}

const MP3_BITRATES: Record<string, number[]> = {
  "1-3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1-1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "2-3": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
};
const MP3_RATES: Record<number, number[]> = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 25: [11025, 12000, 8000] };

export interface Mp3Frame {
  version: 1 | 2 | 25;
  layer: 1 | 2 | 3;
  bitrateKbps: number;
  sampleRate: number;
  mono: boolean;
  samplesPerFrame: number;
}

export function parseMp3Frame(b: Uint8Array, i: number): Mp3Frame | null {
  if (b[i] !== 0xff || (b[i + 1]! & 0xe0) !== 0xe0) return null;
  const vBits = (b[i + 1]! >> 3) & 3;
  const lBits = (b[i + 1]! >> 1) & 3;
  if (vBits === 1 || lBits === 0) return null;
  const version = vBits === 3 ? 1 : vBits === 2 ? 2 : 25;
  const layer = (4 - lBits) as 1 | 2 | 3;
  const table = MP3_BITRATES[`${version === 1 ? 1 : 2}-${layer}`]!;
  const bitrateKbps = table[(b[i + 2]! >> 4) & 0x0f] ?? 0;
  const sampleRate = MP3_RATES[version]![(b[i + 2]! >> 2) & 3] ?? 0;
  if (!bitrateKbps || !sampleRate) return null;
  const mono = ((b[i + 3]! >> 6) & 3) === 3;
  const samplesPerFrame = layer === 1 ? 384 : layer === 2 ? 1152 : version === 1 ? 1152 : 576;
  return { version, layer, bitrateKbps, sampleRate, mono, samplesPerFrame };
}

async function mp3Duration(size: number, read: RangeReader): Promise<number | null> {
  let head = await read(0, Math.min(size, 16 * 1024));
  let start = 0;
  if (ascii(head, 0, 3) === "ID3") {
    const tag = ((head[6]! & 0x7f) << 21) | ((head[7]! & 0x7f) << 14) | ((head[8]! & 0x7f) << 7) | (head[9]! & 0x7f);
    start = 10 + tag + (head[5]! & 0x10 ? 10 : 0);
    head = await read(start, Math.min(size - start, 16 * 1024));
  }
  // find first frame (allow padding junk)
  let off = -1;
  for (let i = 0; i + 4 < head.length; i++) {
    if (parseMp3Frame(head, i)) {
      off = i;
      break;
    }
  }
  if (off < 0) return null;
  const f = parseMp3Frame(head, off)!;
  const sideInfo = f.version === 1 ? (f.mono ? 17 : 32) : f.mono ? 9 : 17;
  const xing = off + 4 + sideInfo;
  const tag = ascii(head, xing, 4);
  if ((tag === "Xing" || tag === "Info") && head[xing + 7]! & 1) {
    const frames = u32be(head, xing + 8);
    if (frames > 0) return Math.round((frames * f.samplesPerFrame * 1000) / f.sampleRate);
  }
  if (ascii(head, off + 36, 4) === "VBRI") {
    const frames = u32be(head, off + 36 + 14);
    if (frames > 0) return Math.round((frames * f.samplesPerFrame * 1000) / f.sampleRate);
  }
  const audioBytes = size - start - off;
  return Math.round((audioBytes * 8) / f.bitrateKbps);
}

/** Pessimistic bound when the container has no duration: assume 24 kbps (lowest sane speech bitrate). */
export function durationUpperBoundFromSize(size: number): number {
  return Math.round((size * 8) / 24);
}
