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
  audio: { label: "錄音", extensions: ["mp3", "m4a", "wav", "ogg", "oga", "opus", "webm", "flac"], maxBytes: 2 * GiB, maxFiles: 8 },
  slides: { label: "簡報", extensions: ["pdf", "pptx"], maxBytes: 150 * MiB, maxFiles: 3 },
  slide_image: { label: "簡報頁面", extensions: ["webp", "jpg", "jpeg", "png"], maxBytes: 4 * MiB, maxFiles: 120 },
  photo: { label: "照片", extensions: ["jpg", "jpeg", "png", "webp"], maxBytes: 25 * MiB, maxFiles: 40 },
};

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
