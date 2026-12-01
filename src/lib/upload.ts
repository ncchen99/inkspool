import type { UploadDTO, UploadKind } from "../../shared/types";
import { KIND_RULES, extensionOf, kindForFilename } from "../../shared/files";
import { api, ApiError } from "./api";

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function readHead(blob: Blob, n = 4096): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(0, n).arrayBuffer());
}

/** Client-side first check (the server re-checks the stored bytes). */
export function looksLike(kind: UploadKind, head: Uint8Array): boolean {
  const s = (i: number, n: number) => String.fromCharCode(...head.subarray(i, i + n));
  switch (kind) {
    case "audio":
      return s(0, 4) === "RIFF" || s(0, 4) === "OggS" || s(0, 4) === "fLaC" || s(0, 3) === "ID3" || s(4, 4) === "ftyp" || (head[0] === 0x1a && head[1] === 0x45) || (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0);
    case "slides":
      return s(0, 4) === "%PDF" || s(0, 4) === "PK\u0003\u0004";
    default:
      return (head[0] === 0xff && head[1] === 0xd8) || s(1, 3) === "PNG" || (s(0, 4) === "RIFF" && s(8, 4) === "WEBP");
  }
}

export interface Classified {
  file: File;
  kind: UploadKind | null;
  /** i18n key + vars describing why the file was rejected */
  problem: { key: string; vars?: Record<string, string | number> } | null;
}

export async function classify(file: File): Promise<Classified> {
  const kind = kindForFilename(file.name);
  if (!kind) return { file, kind: null, problem: { key: "studio.unsupported", vars: { ext: extensionOf(file.name) || "?" } } };
  if (file.size > KIND_RULES[kind].maxBytes) return { file, kind, problem: { key: "studio.tooLarge", vars: { kind, mb: Math.round(KIND_RULES[kind].maxBytes / 1024 / 1024) } } };
  if (!looksLike(kind, await readHead(file, 64))) return { file, kind, problem: { key: "studio.mismatch" } };
  return { file, kind, problem: null };
}

/** Quick duration preview from the browser's decoder (display only; billing uses the server value). */
export function previewDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    let settled = false;
    const done = (v: number | null) => {
      if (settled) return;
      settled = true;
      // stop the element from buffering the file and free the blob URL
      a.removeAttribute("src");
      a.load();
      URL.revokeObjectURL(url);
      resolve(v);
    };
    a.preload = "metadata";
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : null);
    a.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    a.src = url;
  });
}

async function canvasToBlob(canvas: HTMLCanvasElement | OffscreenCanvas, type: string, quality: number): Promise<Blob> {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise((resolve, reject) => (canvas as HTMLCanvasElement).toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), type, quality));
}

/** Resize photos to ≤ maxEdge px and re-encode (WebP, JPEG fallback). Strips EXIF (incl. GPS). */
/**
 * Studio photos are also what Claude's vision sees, billed at ≈ width×height/750 tokens: 1280 px
 * long edge (1,638 tokens for 4:3, was 2,560 at 1600 px) still gives ~1.7× the 760 px record column.
 */
export const PHOTO_MAX_EDGE = 1280;

export async function resizeImage(file: Blob, maxEdge = PHOTO_MAX_EDGE, quality = 0.82): Promise<{ blob: Blob; ext: "webp" | "jpg" }> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error("canvas unavailable");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const webp = await canvasToBlob(canvas, "image/webp", quality).catch(() => null);
  if (webp && webp.type === "image/webp") return { blob: webp, ext: "webp" };
  return { blob: await canvasToBlob(canvas, "image/jpeg", quality), ext: "jpg" };
}

/** Render PDF pages to WebP images in the browser (pdf.js, lazy-loaded) so Claude can see the slides. */
export async function renderPdfPages(file: File, maxPages = 40, width = 1400, onPage?: (n: number, total: number) => void): Promise<Blob[]> {
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  const out: Blob[] = [];
  const total = Math.min(doc.numPages, maxPages);
  for (let i = 1; i <= total; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / vp.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, viewport }).promise;
    out.push(await canvasToBlob(canvas, "image/webp", 0.8).catch(() => canvasToBlob(canvas, "image/jpeg", 0.8)));
    onPage?.(i, total);
    page.cleanup();
  }
  await task.destroy();
  return out;
}

interface CreateUploadResponse {
  uploadId: string;
  partSize: number;
  partCount: number;
  direct: boolean;
  parts: { n: number; url: string; size: number }[];
}

function putPart(url: string, body: Blob, direct: boolean, onProgress: (loaded: number) => void, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    if (!direct) xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        if (direct) {
          const etag = xhr.getResponseHeader("ETag");
          if (etag) resolve(etag);
          else reject(new ApiError(0, "no_etag", "Upload finished without an ETag (check the R2 CORS rules)"));
        } else {
          try {
            resolve((JSON.parse(xhr.responseText) as { etag: string }).etag);
          } catch {
            reject(new ApiError(xhr.status, "bad_response", "Malformed upload response"));
          }
        }
      } else {
        let msg = `Upload failed (${xhr.status})`;
        try {
          msg = (JSON.parse(xhr.responseText) as { error: { message: string } }).error.message;
        } catch {
          /* ignore */
        }
        reject(new ApiError(xhr.status, "part_failed", msg));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "Network interrupted"));
    signal?.addEventListener("abort", () => {
      xhr.abort();
      reject(new DOMException("aborted", "AbortError"));
    });
    xhr.send(body);
  });
}

export interface UploadProgress {
  loaded: number;
  total: number;
}

/**
 * Upload a blob to a job: create the R2 multipart upload (server sniffs the first 4 KB), PUT parts
 * three at a time with retries, then complete (server re-sniffs and reads the duration).
 */
export async function uploadBlob(jobId: string, kind: UploadKind, filename: string, blob: Blob, onProgress: (p: UploadProgress) => void, signal?: AbortSignal): Promise<UploadDTO> {
  const head = await readHead(blob);
  const created = await api<CreateUploadResponse>(`/api/jobs/${jobId}/uploads`, { json: { kind, filename, size: blob.size, head: base64url(head) }, signal });
  const loaded = new Map<number, number>();
  const report = () => onProgress({ loaded: [...loaded.values()].reduce((a, b) => a + b, 0), total: blob.size });
  const etags: { n: number; etag: string }[] = [];
  const queue = [...created.parts];
  const worker = async () => {
    for (;;) {
      const part = queue.shift();
      if (!part) return;
      const start = (part.n - 1) * created.partSize;
      const body = blob.slice(start, start + part.size);
      for (let attempt = 0; ; attempt++) {
        try {
          const etag = await putPart(part.url, body, created.direct, (l) => (loaded.set(part.n, l), report()), signal);
          loaded.set(part.n, part.size);
          report();
          etags.push({ n: part.n, etag });
          break;
        } catch (e) {
          if ((e as Error).name === "AbortError" || attempt >= 3 || (e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e;
          await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, created.parts.length) }, worker));
  const done = await api<{ upload: UploadDTO }>(`/api/uploads/${created.uploadId}/complete`, { json: { parts: etags.sort((a, b) => a.n - b.n) }, signal });
  return done.upload;
}
