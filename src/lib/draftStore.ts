import type { CraftLevel, Mode } from "../../shared/pricing";
import type { UploadKind, UploadPartDTO } from "../../shared/types";

export const STUDIO_DRAFT_KEY = "inkspool-studio-draft-v1";
export const LOGIN_OTP_KEY = "inkspool-login-otp-v1";
export const AI_DRAFT_PREFIX = "inkspool-ai-draft:";

/** Matches server-side draft TTL (24 h). */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** Matches backend auth challenge TTL (15 min). */
export const LOGIN_OTP_TTL_MS = 15 * 60 * 1000;

export const IDB_DB_NAME = "inkspool-drafts-v1";
export const IDB_DB_VERSION = 1;
export const IDB_STORE_FILES = "pending_files";

/** Per-file and total caps for pending-upload IndexedDB cache (safe on mid-range mobile devices). */
export const IDB_MAX_FILE_BYTES = 80 * 1024 * 1024;
export const IDB_MAX_TOTAL_BYTES = 150 * 1024 * 1024;
/** Leave at least 50 MiB free headroom when navigator.storage.estimate() reports quota. */
export const IDB_MIN_HEADROOM_BYTES = 50 * 1024 * 1024;

export interface StudioDraftMeta {
  jobId: string | null;
  mode: Mode;
  byoai: boolean;
  craftLevel: CraftLevel;
  notes: string;
  updatedAt: number;
}

export interface PendingFileRecord {
  key: string;
  jobId: string | null;
  uploadId: string | null;
  name: string;
  kind: UploadKind;
  size: number;
  durationMs: number | null;
  /** Completed multipart ETags so interrupted uploads can skip finished parts. */
  parts: UploadPartDTO[];
  /** True once audio enhancement or image resize has already been applied to `blob`. */
  preprocessed: boolean;
  /** True for PDFs whose page-image rendering was still pending when saved. */
  needsPdfPages?: boolean;
  blob: Blob;
  createdAt: number;
  updatedAt: number;
}

export type SavePendingResult = { saved: true } | { saved: false; reason: "unavailable" | "too_large" | "quota" | "error" };

export interface LoginOtpDraft {
  email: string;
  redirect: string;
  sentAt: number;
}

// ───────────────────────────── localStorage helpers ─────────────────────────────

export function readStudioDraftMeta(nowMs = Date.now()): StudioDraftMeta | null {
  try {
    const raw = localStorage.getItem(STUDIO_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StudioDraftMeta> | null;
    if (!parsed || typeof parsed !== "object" || typeof parsed.updatedAt !== "number") {
      localStorage.removeItem(STUDIO_DRAFT_KEY);
      return null;
    }
    if (nowMs - parsed.updatedAt > DRAFT_TTL_MS) {
      localStorage.removeItem(STUDIO_DRAFT_KEY);
      return null;
    }
    const mode: Mode = parsed.mode === "transcript" || parsed.mode === "minutes" ? parsed.mode : "editorial";
    const craftLevel: CraftLevel = parsed.craftLevel === "clean" ? "clean" : "crafted";
    return {
      jobId: typeof parsed.jobId === "string" && parsed.jobId ? parsed.jobId : null,
      mode,
      byoai: !!parsed.byoai,
      craftLevel,
      notes: typeof parsed.notes === "string" ? parsed.notes.slice(0, 600) : "",
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

export function writeStudioDraftMeta(meta: StudioDraftMeta): boolean {
  try {
    localStorage.setItem(STUDIO_DRAFT_KEY, JSON.stringify(meta));
    return true;
  } catch {
    return false;
  }
}

export function clearStudioDraftMeta(): void {
  try {
    localStorage.removeItem(STUDIO_DRAFT_KEY);
  } catch {
    /* storage blocked */
  }
}

export function readAiDraft(recordId: string, nowMs = Date.now()): string {
  try {
    const raw = localStorage.getItem(`${AI_DRAFT_PREFIX}${recordId}`);
    if (!raw) return "";
    const parsed = JSON.parse(raw) as { text?: string; updatedAt?: number } | null;
    if (!parsed || typeof parsed.text !== "string" || typeof parsed.updatedAt !== "number") return "";
    if (nowMs - parsed.updatedAt > DRAFT_TTL_MS) {
      localStorage.removeItem(`${AI_DRAFT_PREFIX}${recordId}`);
      return "";
    }
    return parsed.text;
  } catch {
    return "";
  }
}

export function writeAiDraft(recordId: string, text: string, nowMs = Date.now()): void {
  try {
    if (!text) localStorage.removeItem(`${AI_DRAFT_PREFIX}${recordId}`);
    else localStorage.setItem(`${AI_DRAFT_PREFIX}${recordId}`, JSON.stringify({ text: text.slice(0, 2000), updatedAt: nowMs }));
  } catch {
    /* storage blocked */
  }
}

export function clearAiDraft(recordId: string): void {
  try {
    localStorage.removeItem(`${AI_DRAFT_PREFIX}${recordId}`);
  } catch {
    /* storage blocked */
  }
}

export function readLoginOtpDraft(nowMs = Date.now()): LoginOtpDraft | null {
  try {
    const raw = localStorage.getItem(LOGIN_OTP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LoginOtpDraft> | null;
    if (!parsed || typeof parsed.email !== "string" || !parsed.email || typeof parsed.sentAt !== "number") {
      localStorage.removeItem(LOGIN_OTP_KEY);
      return null;
    }
    if (nowMs - parsed.sentAt > LOGIN_OTP_TTL_MS) {
      localStorage.removeItem(LOGIN_OTP_KEY);
      return null;
    }
    return { email: parsed.email, redirect: typeof parsed.redirect === "string" ? parsed.redirect : "/library", sentAt: parsed.sentAt };
  } catch {
    return null;
  }
}

export function writeLoginOtpDraft(email: string, redirect: string, nowMs = Date.now()): void {
  try {
    localStorage.setItem(LOGIN_OTP_KEY, JSON.stringify({ email, redirect, sentAt: nowMs }));
  } catch {
    /* storage blocked */
  }
}

export function clearLoginOtpDraft(): void {
  try {
    localStorage.removeItem(LOGIN_OTP_KEY);
  } catch {
    /* storage blocked */
  }
}

// ───────────────────────────── IndexedDB pending-file cache ─────────────────────────────

export function isIdbAvailable(): boolean {
  try {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  } catch {
    return false;
  }
}

function openDraftDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIdbAvailable()) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(IDB_DB_NAME, IDB_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE_FILES)) {
        db.createObjectStore(IDB_STORE_FILES, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
    req.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

let idbQueue: Promise<unknown> = Promise.resolve();

/** Serialize IndexedDB mutations so a late updatePendingFile can never resurrect a deleted or cleared record. */
function enqueueIdb<T>(fn: () => Promise<T>): Promise<T> {
  const next = idbQueue.then(fn, fn);
  idbQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function withDb<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openDraftDb();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

export interface QuotaCheckOptions {
  maxFileBytes?: number;
  maxTotalBytes?: number;
  minHeadroomBytes?: number;
  estimate?: () => Promise<{ usage?: number; quota?: number }>;
}

/** Check per-file cap, total pending cache cap, and browser storage quota headroom. */
export async function canStorePendingBlob(
  blobSize: number,
  existingBytes: number,
  opts: QuotaCheckOptions = {},
): Promise<{ ok: true } | { ok: false; reason: "too_large" | "quota" }> {
  const maxFile = opts.maxFileBytes ?? IDB_MAX_FILE_BYTES;
  const maxTotal = opts.maxTotalBytes ?? IDB_MAX_TOTAL_BYTES;
  const minHeadroom = opts.minHeadroomBytes ?? IDB_MIN_HEADROOM_BYTES;
  if (blobSize <= 0 || blobSize > maxFile || existingBytes + blobSize > maxTotal) {
    return { ok: false, reason: "too_large" };
  }
  const estFn = opts.estimate ?? (typeof navigator !== "undefined" && navigator.storage?.estimate ? () => navigator.storage.estimate() : undefined);
  if (estFn) {
    try {
      const est = await estFn();
      if (typeof est.quota === "number" && typeof est.usage === "number") {
        const remaining = est.quota - est.usage;
        if (remaining - blobSize < minHeadroom) return { ok: false, reason: "quota" };
      }
    } catch {
      /* ignore estimate failures and fall back to static caps */
    }
  }
  return { ok: true };
}

/** Detach a File/Blob from Android SAF content:// handles by copying its bytes into an independent Blob. */
async function materializeBlob(blob: Blob): Promise<Blob> {
  if (typeof File !== "undefined" && blob instanceof File && typeof blob.arrayBuffer === "function") {
    const buf = await blob.arrayBuffer();
    return new Blob([buf], { type: blob.type || "application/octet-stream" });
  }
  return blob;
}

/** List valid (non-expired) pending files and prune expired records in one pass. */
async function listPendingFilesUnlocked(nowMs = Date.now()): Promise<PendingFileRecord[]> {
  if (!isIdbAvailable()) return [];
  try {
    return await withDb(async (db) => {
      const tx = db.transaction(IDB_STORE_FILES, "readwrite");
      const store = tx.objectStore(IDB_STORE_FILES);
      const all = await idbReq<PendingFileRecord[]>(store.getAll());
      const kept: PendingFileRecord[] = [];
      for (const rec of all) {
        if (!rec || typeof rec.updatedAt !== "number" || nowMs - rec.updatedAt > DRAFT_TTL_MS || !(rec.blob instanceof Blob)) {
          if (rec?.key) store.delete(rec.key);
        } else {
          kept.push(rec);
        }
      }
      await idbTxDone(tx);
      return kept.sort((a, b) => a.createdAt - b.createdAt);
    });
  } catch {
    return [];
  }
}

export function listPendingFiles(nowMs = Date.now()): Promise<PendingFileRecord[]> {
  return enqueueIdb(() => listPendingFilesUnlocked(nowMs));
}

/** Save or replace a pending file in IndexedDB with size/quota checks and graceful degradation. */
export function savePendingFile(record: PendingFileRecord, opts: QuotaCheckOptions = {}, nowMs = Date.now()): Promise<SavePendingResult> {
  return enqueueIdb(async () => {
    if (!isIdbAvailable()) return { saved: false, reason: "unavailable" };
    try {
      const existing = await listPendingFilesUnlocked(nowMs);
      const otherBytes = existing.filter((r) => r.key !== record.key).reduce((sum, r) => sum + (r.size || r.blob.size), 0);
      const size = record.blob.size || record.size;
      const check = await canStorePendingBlob(size, otherBytes, opts);
      if (!check.ok) return { saved: false, reason: check.reason };
      const safeBlob = await materializeBlob(record.blob);
      const toStore: PendingFileRecord = { ...record, size: safeBlob.size || size, blob: safeBlob, updatedAt: nowMs };
      await withDb(async (db) => {
        const tx = db.transaction(IDB_STORE_FILES, "readwrite");
        tx.objectStore(IDB_STORE_FILES).put(toStore);
        await idbTxDone(tx);
      });
      return { saved: true };
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "QuotaExceededError") return { saved: false, reason: "quota" };
      return { saved: false, reason: "error" };
    }
  });
}

/** Update metadata (or replace blob after preprocessing) on an existing pending file record. */
export function updatePendingFile(
  key: string,
  patch: Partial<Omit<PendingFileRecord, "key">>,
  opts: QuotaCheckOptions = {},
  nowMs = Date.now(),
): Promise<boolean> {
  return enqueueIdb(async () => {
    if (!isIdbAvailable()) return false;
    try {
      const existing = await listPendingFilesUnlocked(nowMs);
      const current = existing.find((r) => r.key === key);
      if (!current) return false;
      let nextBlob = current.blob;
      let nextSize = patch.size ?? current.size;
      if (patch.blob) {
        const otherBytes = existing.filter((r) => r.key !== key).reduce((sum, r) => sum + (r.size || r.blob.size), 0);
        const check = await canStorePendingBlob(patch.blob.size, otherBytes, opts);
        if (!check.ok) return false;
        nextBlob = await materializeBlob(patch.blob);
        nextSize = nextBlob.size;
      }
      const next: PendingFileRecord = { ...current, ...patch, blob: nextBlob, size: nextSize, updatedAt: nowMs };
      await withDb(async (db) => {
        const tx = db.transaction(IDB_STORE_FILES, "readwrite");
        tx.objectStore(IDB_STORE_FILES).put(next);
        await idbTxDone(tx);
      });
      return true;
    } catch {
      return false;
    }
  });
}

/** Remove one pending file from IndexedDB immediately (after upload completes or file removed). */
export function deletePendingFile(key: string): Promise<void> {
  return enqueueIdb(async () => {
    if (!isIdbAvailable()) return;
    try {
      await withDb(async (db) => {
        const tx = db.transaction(IDB_STORE_FILES, "readwrite");
        tx.objectStore(IDB_STORE_FILES).delete(key);
        await idbTxDone(tx);
      });
    } catch {
      /* ignore */
    }
  });
}

/** Clear all pending files from IndexedDB (on discard draft or job start). */
export function clearAllPendingFiles(): Promise<void> {
  return enqueueIdb(async () => {
    if (!isIdbAvailable()) return;
    try {
      await withDb(async (db) => {
        const tx = db.transaction(IDB_STORE_FILES, "readwrite");
        tx.objectStore(IDB_STORE_FILES).clear();
        await idbTxDone(tx);
      });
    } catch {
      /* ignore */
    }
  });
}
