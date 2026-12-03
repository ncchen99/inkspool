import type { UploadKind } from "./types";

/**
 * Detected container type from the first bytes of a file. Client-supplied MIME types are ignored.
 * Shared by the Worker (authoritative) and the browser (early, friendly rejection), so both agree.
 * Phase 22 adds the formats phones record in: ADTS AAC, AMR, AIFF, CAF and 3GP / QuickTime brands.
 */
export type DetectedType =
  | "audio/mpeg"
  | "audio/wav"
  | "audio/ogg"
  | "audio/flac"
  | "audio/webm"
  | "audio/mp4"
  | "audio/aac"
  | "audio/amr"
  | "audio/aiff"
  | "audio/x-caf"
  | "application/pdf"
  | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  | "image/jpeg"
  | "image/png"
  | "image/webp";

export const KIND_OF_TYPE: Record<DetectedType, UploadKind[]> = {
  "audio/mpeg": ["audio"],
  "audio/wav": ["audio"],
  "audio/ogg": ["audio"],
  "audio/flac": ["audio"],
  "audio/webm": ["audio"],
  "audio/mp4": ["audio"],
  "audio/aac": ["audio"],
  "audio/amr": ["audio"],
  "audio/aiff": ["audio"],
  // CAF: neither speech engine reads it, so the browser must convert it to WAV first (see validateKind)
  "audio/x-caf": [],
  "application/pdf": ["slides"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ["slides"],
  "image/jpeg": ["photo", "slide_image"],
  "image/png": ["photo", "slide_image"],
  "image/webp": ["photo", "slide_image"],
};

export const EXTENSION_OF_TYPE: Record<DetectedType, string> = {
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "audio/aiff": "aiff",
  "audio/x-caf": "caf",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const ascii = (b: Uint8Array, start: number, len: number) =>
  String.fromCharCode(...b.subarray(start, Math.min(b.length, start + len)));

const MP4_BRANDS = new Set(["M4A ", "M4B ", "M4V ", "M4VH", "M4VP", "mp41", "mp42", "mp71", "isom", "iso2", "iso4", "iso5", "iso6", "dash", "3gp4", "3gp5", "3gp6", "3gp7", "3gs7", "3ge6", "3ge7", "3g2a", "3g2b", "3g2c", "qt  ", "MSNV", "avc1", "f4a ", "f4v ", "XAVC"]);

/** ADTS AAC frame header (sync 0xFFF, layer 00): 0xFFF1 (MPEG-4) or 0xFFF9 (MPEG-2), sample-rate index < 12. */
export function isAdtsFrame(b: Uint8Array, i: number): boolean {
  if (b.length < i + 7) return false;
  return b[i] === 0xff && (b[i + 1]! & 0xf6) === 0xf0 && ((b[i + 2]! >> 2) & 0x0f) < 12;
}

function isMp3Frame(b: Uint8Array, i: number): boolean {
  if (b.length < i + 4) return false;
  if (b[i] !== 0xff || (b[i + 1]! & 0xe0) !== 0xe0) return false;
  const version = (b[i + 1]! >> 3) & 0x03; // 01 reserved
  const layer = (b[i + 1]! >> 1) & 0x03; // 00 reserved
  const bitrate = (b[i + 2]! >> 4) & 0x0f; // 1111 bad
  const rate = (b[i + 2]! >> 2) & 0x03; // 11 reserved
  return version !== 1 && layer !== 0 && bitrate !== 0x0f && rate !== 0x03;
}

/**
 * Sniff the container. `head` should be ≥ 4 KB when available (PPTX check reads the first entry
 * name; ID3-prefixed MP3 skips the tag when it fits in the buffer).
 */
export function sniff(head: Uint8Array): DetectedType | null {
  if (head.length < 4) return null;
  const s4 = ascii(head, 0, 4);

  if (s4 === "RIFF" && head.length >= 12) {
    const form = ascii(head, 8, 4);
    if (form === "WAVE") return "audio/wav";
    if (form === "WEBP") return "image/webp";
    return null;
  }
  if (s4 === "FORM" && head.length >= 12) {
    const form = ascii(head, 8, 4);
    return form === "AIFF" || form === "AIFC" ? "audio/aiff" : null;
  }
  if (s4 === "caff") return "audio/x-caf";
  if (ascii(head, 0, 6) === "#!AMR\n" || ascii(head, 0, 9) === "#!AMR-WB\n") return "audio/amr";
  if (s4 === "OggS") return "audio/ogg";
  if (s4 === "fLaC") return "audio/flac";
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    const text = ascii(head, 0, Math.min(head.length, 64));
    if (text.includes("webm") || text.includes("matroska")) return "audio/webm";
    return null;
  }
  if (head.length >= 12 && ascii(head, 4, 4) === "ftyp" && MP4_BRANDS.has(ascii(head, 8, 4))) return "audio/mp4";
  // old QuickTime files without ftyp start straight with a wide / moov / mdat atom
  if (head.length >= 16 && ["wide", "moov"].includes(ascii(head, 4, 4)) && ["mdat", "moov", "mvhd", "free", "wide"].some((a) => ascii(head, 0, 64).includes(a))) return "audio/mp4";
  if (s4 === "%PDF") return "application/pdf";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.length >= 8 && head[0] === 0x89 && ascii(head, 1, 3) === "PNG" && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) return "image/png";
  if (s4 === "PK\u0003\u0004") {
    // OOXML packages start with [Content_Types].xml or a ppt/ / _rels/ entry. Deep check happens in pptx.ts.
    const nameLen = (head[26] ?? 0) | ((head[27] ?? 0) << 8);
    const name = ascii(head, 30, nameLen);
    const window = ascii(head, 0, Math.min(head.length, 4096));
    if (name === "[Content_Types].xml" || name.startsWith("ppt/") || name.startsWith("_rels/") || window.includes("ppt/")) {
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    }
    return null;
  }
  if (ascii(head, 0, 3) === "ID3") {
    if (head.length < 10) return "audio/mpeg";
    const size = ((head[6]! & 0x7f) << 21) | ((head[7]! & 0x7f) << 14) | ((head[8]! & 0x7f) << 7) | (head[9]! & 0x7f);
    const after = 10 + size;
    // Tag larger than our sniff window: trust the ID3 header (frame validated later by duration parser).
    if (after + 4 > head.length) return "audio/mpeg";
    if (isAdtsFrame(head, after)) return "audio/aac";
    return isMp3Frame(head, after) ? "audio/mpeg" : null;
  }
  if (isAdtsFrame(head, 0)) return "audio/aac";
  if (isMp3Frame(head, 0)) return "audio/mpeg";
  return null;
}

export type SniffResult = { ok: true; type: DetectedType; extension: string } | { ok: false; reason: string };

export function validateKind(head: Uint8Array, kind: UploadKind): SniffResult {
  const type = sniff(head);
  if (!type) return { ok: false, reason: "看不出這是什麼格式的檔案，可能已損壞或副檔名不符" };
  if (type === "audio/x-caf") return { ok: false, reason: "CAF 錄音需要先在瀏覽器轉成 WAV，這個瀏覽器無法轉換。請改用 Safari，或先存成 m4a" };
  if (!KIND_OF_TYPE[type].includes(kind)) return { ok: false, reason: "檔案內容和選擇的類型不符" };
  return { ok: true, type, extension: EXTENSION_OF_TYPE[type] };
}
