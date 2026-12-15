import type { UploadDTO, UploadKind, UploadPartDTO } from "../../shared/types";
import { CLIENT_CONVERT_EXTENSIONS, KIND_RULES, extensionOf, kindForFilename, kindForMime } from "../../shared/files";
import { EXTENSION_OF_TYPE, KIND_OF_TYPE, sniff } from "../../shared/magic";
import { api, ApiError } from "./api";

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function readHead(blob: Blob, n = 4096): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(0, n).arrayBuffer());
}

export interface Classified {
  file: File;
  kind: UploadKind | null;
  /** i18n key + vars describing why the file was rejected */
  problem: { key: string; vars?: Record<string, string | number> } | null;
  /** extension of what the bytes really are (for picks named without one, e.g. "Recording") */
  ext?: string;
  /** must be converted in the browser before upload (CAF audio, HEIC photos) */
  mustConvert?: boolean;
}

/**
 * Client-side first check (the server re-checks the stored bytes). The kind comes from the extension,
 * else from the MIME type the OS supplied, else from the bytes; phones often name a pick "Recording"
 * or "audio" with no extension at all (Phase 22).
 */
export async function classify(file: File): Promise<Classified> {
  const ext = extensionOf(file.name);
  const head = await readHead(file, 4096);
  const type = sniff(head);
  const convertAudio = CLIENT_CONVERT_EXTENSIONS.audio.includes(ext) || type === "audio/x-caf";
  const convertPhoto = CLIENT_CONVERT_EXTENSIONS.photo.includes(ext) || /^image\/hei[cf]/i.test(file.type);
  const sniffedKind: UploadKind | null = type ? (type === "audio/x-caf" ? "audio" : (KIND_OF_TYPE[type][0] ?? null)) : null;
  const kind: UploadKind | null = kindForFilename(file.name) ?? (convertAudio ? "audio" : convertPhoto ? "photo" : null) ?? kindForMime(file.type) ?? sniffedKind;
  if (!kind) return { file, kind: null, problem: { key: "studio.unsupported", vars: { ext: ext || file.type || "?" } } };
  if (file.size > KIND_RULES[kind].maxBytes) return { file, kind, problem: { key: "studio.tooLarge", vars: { kind, mb: Math.round(KIND_RULES[kind].maxBytes / 1024 / 1024) } } };
  const sameFamily = kind === "photo" ? sniffedKind === "photo" || sniffedKind === "slide_image" || convertPhoto : sniffedKind === kind;
  if (!sameFamily) return { file, kind, problem: { key: "studio.mismatch" } };
  return { file, kind, problem: null, ext: type ? EXTENSION_OF_TYPE[type] : undefined, mustConvert: (kind === "audio" && convertAudio) || (kind === "photo" && convertPhoto) };
}

/** A pick named without an extension gets the real one, so the upload name passes the server's checks. */
export function withExtension(name: string, ext: string | undefined): string {
  if (!ext || extensionOf(name)) return name;
  return `${name || "recording"}.${ext}`;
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

interface ResumeUploadResponse extends CreateUploadResponse {
  completedParts: UploadPartDTO[];
}

export interface UploadBlobOptions {
  /** Existing server uploadId to resume when an upload was interrupted. */
  resumeUploadId?: string;
  /** Locally persisted ETags from previously finished parts. */
  completedParts?: UploadPartDTO[];
  /** Invoked as soon as the server uploadId is known (created or resumed). */
  onCreated?: (uploadId: string) => void;
  /** Invoked after each multipart chunk finishes uploading. */
  onPartDone?: (part: UploadPartDTO, allParts: UploadPartDTO[]) => void;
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
 * Upload a blob to a job: create (or resume) the R2 multipart upload (server sniffs the first 4 KB),
 * PUT remaining parts three at a time with retries, then complete (server re-sniffs and reads the duration).
 */
export async function uploadBlob(
  jobId: string,
  kind: UploadKind,
  filename: string,
  blob: Blob,
  onProgress: (p: UploadProgress) => void,
  signal?: AbortSignal,
  opts?: UploadBlobOptions,
): Promise<UploadDTO> {
  const run = async (resumeId: string | undefined, prevParts: UploadPartDTO[] | undefined): Promise<UploadDTO> => {
    let session: CreateUploadResponse;
    let initialParts: UploadPartDTO[] = [];
    let resumed = false;
    if (resumeId) {
      try {
        const r = await api<ResumeUploadResponse>(`/api/uploads/${resumeId}/resume`, {
          json: prevParts?.length ? { completedParts: prevParts } : {},
          signal,
        });
        session = r;
        initialParts = r.completedParts ?? [];
        resumed = true;
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e;
        // Stale or aborted server upload: remove best-effort and fall back to a fresh multipart upload.
        await api(`/api/uploads/${resumeId}`, { method: "DELETE" }).catch(() => undefined);
        const head = await readHead(blob);
        session = await api<CreateUploadResponse>(`/api/jobs/${jobId}/uploads`, { json: { kind, filename, size: blob.size, head: base64url(head) }, signal });
      }
    } else {
      const head = await readHead(blob);
      session = await api<CreateUploadResponse>(`/api/jobs/${jobId}/uploads`, { json: { kind, filename, size: blob.size, head: base64url(head) }, signal });
    }

    opts?.onCreated?.(session.uploadId);
    const loaded = new Map<number, number>();
    for (const p of initialParts) {
      const partBytes = p.n < session.partCount ? session.partSize : blob.size - session.partSize * (session.partCount - 1);
      loaded.set(p.n, Math.max(0, partBytes));
    }
    const report = () => onProgress({ loaded: [...loaded.values()].reduce((a, b) => a + b, 0), total: blob.size });
    if (initialParts.length) report();

    const etags: UploadPartDTO[] = [...initialParts];
    const queue = [...session.parts];
    const worker = async () => {
      for (;;) {
        const part = queue.shift();
        if (!part) return;
        const start = (part.n - 1) * session.partSize;
        const body = blob.slice(start, start + part.size);
        for (let attempt = 0; ; attempt++) {
          try {
            const etag = await putPart(part.url, body, session.direct, (l) => (loaded.set(part.n, l), report()), signal);
            loaded.set(part.n, part.size);
            report();
            const entry = { n: part.n, etag };
            etags.push(entry);
            opts?.onPartDone?.(entry, [...etags]);
            // In direct-to-R2 mode the Worker doesn't observe PUTs; checkpoint ETags best-effort for resume.
            if (session.direct && session.partCount > 1) {
              void api(`/api/uploads/${session.uploadId}/parts`, { json: { parts: [entry] } }).catch(() => undefined);
            }
            break;
          } catch (e) {
            if ((e as Error).name === "AbortError" || attempt >= 3 || (e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e;
            await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
          }
        }
      }
    };
    if (queue.length) {
      await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
    }
    try {
      const done = await api<{ upload: UploadDTO }>(`/api/uploads/${session.uploadId}/complete`, { json: { parts: etags.sort((a, b) => a.n - b.n) }, signal });
      return done.upload;
    } catch (e) {
      if (resumed && (e as Error).name !== "AbortError") {
        // R2 multipart session may have expired on the server side; clean up and retry once from scratch.
        await api(`/api/uploads/${session.uploadId}`, { method: "DELETE" }).catch(() => undefined);
        return run(undefined, undefined);
      }
      throw e;
    }
  };
  return run(opts?.resumeUploadId, opts?.completedParts);
}
