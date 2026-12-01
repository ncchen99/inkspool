import type { DetectedType } from "./magic";

export interface ImageInfo {
  width: number;
  height: number;
}

/** Read pixel dimensions from JPEG/PNG/WebP headers without decoding. */
export function imageSize(type: DetectedType, b: Uint8Array): ImageInfo | null {
  if (type === "image/png") {
    if (b.length < 24) return null;
    const w = (b[16]! << 24) | (b[17]! << 16) | (b[18]! << 8) | b[19]!;
    const h = (b[20]! << 24) | (b[21]! << 16) | (b[22]! << 8) | b[23]!;
    return w > 0 && h > 0 ? { width: w >>> 0, height: h >>> 0 } : null;
  }
  if (type === "image/webp") {
    const chunk = String.fromCharCode(...b.subarray(12, 16));
    if (chunk === "VP8 ") return { width: (b[26]! | (b[27]! << 8)) & 0x3fff, height: (b[28]! | (b[29]! << 8)) & 0x3fff };
    if (chunk === "VP8L") {
      const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") return { width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
    return null;
  }
  if (type === "image/jpeg") {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = b[i + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = (b[i + 2]! << 8) | b[i + 3]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: (b[i + 5]! << 8) | b[i + 6]!, width: (b[i + 7]! << 8) | b[i + 8]! };
      }
      i += 2 + len;
    }
    return null;
  }
  return null;
}

export const MAX_IMAGE_EDGE = 6000;

export function bytesToBase64(bytes: Uint8Array): string {
  // nodejs_compat Buffer: ~100× faster than fromCharCode + btoa (28 ms → 0.25 ms per 2 MB photo)
  if (typeof Buffer !== "undefined") return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

export function dataUri(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}
