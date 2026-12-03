import type { UploadKind } from "./types";

export const MiB = 1024 * 1024;
export const GiB = 1024 * MiB;

/** R2 multipart: every part except the last must be ≥ 5 MiB. 10 MiB keeps Worker requests small. */
export const PART_SIZE = 10 * MiB;

export interface KindRule {
  label: string;
  extensions: string[];
  maxBytes: number;
  maxFiles: number;
}

export const KIND_RULES: Record<UploadKind, KindRule> = {
  // phone recordings included (Phase 22): Voice Memos / Pixel / Samsung m4a, AAC, AMR, 3GP, AIFF, and video (mp4 / mov)
  audio: { label: "錄音", extensions: ["mp3", "m4a", "m4b", "aac", "amr", "3gp", "3gpp", "3g2", "aif", "aiff", "aifc", "mp4", "mov", "wav", "ogg", "oga", "opus", "webm", "flac"], maxBytes: 2 * GiB, maxFiles: 8 },
  slides: { label: "簡報", extensions: ["pdf", "pptx"], maxBytes: 150 * MiB, maxFiles: 3 },
  slide_image: { label: "簡報頁面", extensions: ["webp", "jpg", "jpeg", "png"], maxBytes: 4 * MiB, maxFiles: 120 },
  photo: { label: "照片", extensions: ["jpg", "jpeg", "png", "webp"], maxBytes: 25 * MiB, maxFiles: 40 },
};

/**
 * Accepted in the browser only because the browser converts them before upload: CAF audio is decoded to
 * a 16 kHz WAV (the speech engines can't read CAF); HEIC/HEIF photos are re-encoded to WebP/JPEG.
 */
export const CLIENT_CONVERT_EXTENSIONS: { audio: string[]; photo: string[] } = { audio: ["caf"], photo: ["heic", "heif"] };

/** File-picker `accept`: MIME families first (iOS / Android grey out files a bare extension list misses), then extensions. */
export const PICKER_ACCEPT = [
  "audio/*",
  "video/mp4",
  "video/quicktime",
  "video/3gpp",
  "image/*",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ...[...KIND_RULES.audio.extensions, ...CLIENT_CONVERT_EXTENSIONS.audio, ...KIND_RULES.slides.extensions, ...KIND_RULES.photo.extensions, ...CLIENT_CONVERT_EXTENSIONS.photo].map((e) => `.${e}`),
].join(",");

/** Kind from the MIME type the OS supplied, for picks that arrive without a file extension. */
export function kindForMime(mime: string): UploadKind | null {
  const m = mime.toLowerCase();
  if (m.startsWith("audio/") || m === "video/mp4" || m === "video/quicktime" || m === "video/3gpp" || m === "video/3gpp2") return "audio";
  if (m === "application/pdf" || m === "application/vnd.openxmlformats-officedocument.presentationml.presentation") return "slides";
  if (m.startsWith("image/") && m !== "image/svg+xml" && m !== "image/gif") return "photo";
  return null;
}

export const MAX_TOTAL_AUDIO_BYTES = 4 * GiB;
/** Upper bound of what one job may transcribe (4 h is the brief; we allow headroom to 6 h). */
export const MAX_TOTAL_AUDIO_MS = 6 * 60 * 60 * 1000;

export function extensionOf(filename: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(filename);
  return m ? m[1]!.toLowerCase() : "";
}

export function kindForFilename(filename: string): UploadKind | null {
  const ext = extensionOf(filename);
  if (KIND_RULES.audio.extensions.includes(ext)) return "audio";
  if (KIND_RULES.slides.extensions.includes(ext)) return "slides";
  if (KIND_RULES.photo.extensions.includes(ext)) return "photo";
  return null;
}

/** Strip path components and control characters; keep a readable, bounded display name. */
export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/^\.+/, "").trim();
  const bounded = cleaned.slice(-120);
  return bounded.length > 0 ? bounded : "file";
}

export function formatBytes(bytes: number): string {
  if (bytes >= GiB) return `${(bytes / GiB).toFixed(2)} GB`;
  if (bytes >= MiB) return `${(bytes / MiB).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
