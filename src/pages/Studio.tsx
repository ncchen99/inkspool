import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { Shell } from "../components/Shell";
import { Gallery } from "../components/Gallery";
import { QuoteLedger } from "../components/CostLedger";
import { Button, Confirm, useToast } from "../components/ui";
import { IconAlert, IconAudio, IconCheck, IconChevronDown, IconClose, IconImage, IconInfo, IconPlus, IconShield, IconSlides, IconTrash, IconUpload } from "../components/icons";
import { api, ApiError, errorText, getCsrf } from "../lib/api";
import { classify, previewDuration, renderPdfPages, resizeImage, uploadBlob, withExtension, type UploadBlobOptions } from "../lib/upload";
import { enhanceAudioFile, type HealthMsg } from "../lib/audioEnhance";
import {
  clearAllPendingFiles,
  clearStudioDraftMeta,
  deletePendingFile,
  listPendingFiles,
  readStudioDraftMeta,
  savePendingFile,
  updatePendingFile,
  writeStudioDraftMeta,
  type PendingFileRecord,
} from "../lib/draftStore";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { useI18n } from "../lib/i18n";
import { formatBytes, formatDuration, PICKER_ACCEPT } from "../../shared/files";
import { formatPayAmount, type Mode, type Quote } from "../../shared/pricing";
import { DEFAULT_JOB_OPTIONS, EMPTY_CONTEXT, type DraftResponse, type JobContext, type JobDTO, type JobOptions, type UploadDTO, type UploadKind, type UploadPartDTO } from "../../shared/types";
import type { TurnstileError, TurnstileState, TurnstileWidget } from "../lib/turnstile";

function isTurnstileError(e: unknown): e is TurnstileError {
  return e instanceof Error && e.name === "TurnstileError" && "kind" in e;
}

type ItemState = "preparing" | "uploading" | "done" | "error";

/** A translatable status line for a file row. */
type Msg = HealthMsg;

interface Item {
  key: string;
  name: string;
  kind: UploadKind;
  size: number;
  state: ItemState;
  progress: number;
  durationMs: number | null;
  detail: Msg | null;
  uploadId: string | null;
  file?: Blob;
  error?: string;
  /** True when restored from an incomplete server upload whose local file bytes are unavailable. */
  interrupted?: boolean;
  /** Audio Health badge */
  health?: { tone: "sage" | "amber" | "ink"; msg: Msg };
}

/** Phase 17 §2.4: the illustrated record is the product; transcript-only and the BYOAI pack sit behind one quiet link. */
type Output = "editorial" | "transcript" | "byoai";

// MIME families + extensions: a bare extension list greys out .m4a Voice Memos on iOS and Android (Phase 22)
const ACCEPT = PICKER_ACCEPT;

const KIND_ICON = { audio: IconAudio, slides: IconSlides, photo: IconImage, slide_image: IconSlides } as const;
const KIND_LABEL = { audio: "studio.kindAudio", slides: "studio.kindSlides", photo: "studio.kindPhoto", slide_image: "studio.kindSlides" } as const;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pdfSlideImageCount(pdfName: string, uploads: UploadDTO[]): number {
  const base = pdfName.replace(/\.pdf$/i, "");
  const re = new RegExp(`^${escapeRegex(base)}-p\\d+\\.(webp|jpg|jpeg|png)$`, "i");
  return uploads.filter((u) => u.kind === "slide_image" && u.status === "complete" && re.test(u.filename)).length;
}

function blobAsFile(blob: Blob, name: string): File {
  return blob instanceof File ? blob : new File([blob], name, { type: blob.type || "application/octet-stream" });
}

export function Studio() {
  const { me, refresh } = useSession();
  const { navigate, search } = useRouter();
  const { t, locale } = useI18n();
  const toast = useToast();
  useEffect(() => {
    const tipped = Number(search.get("tipped") ?? "0");
    if (tipped > 0) {
      const currency = me?.features.paymentProvider === "stripe" ? "usd" : "twd";
      toast({ tone: "success", text: t("tip.thanksToast", { amount: formatPayAmount(currency, tipped) }) });
      navigate("/", { replace: true });
    }
  }, [search, navigate, toast, t, me?.features.paymentProvider]);

  const [job, setJob] = useState<JobDTO | null>(null);
  const jobRef = useRef<Promise<JobDTO> | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const itemsRef = useRef<Item[]>([]);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const [mode, setMode] = useState<Mode>("editorial");
  const [byoai, setByoai] = useState(false);
  // everything except the craft tier is inferred: slides and photos are used when present, audio is
  // analysed and enhanced only when it needs it, terms come from the slides. The output language is the
  // UI language (Phase 21), kept in sync until the job starts; a language named in the note line wins.
  const [craftOptions, setOptions] = useState<JobOptions>(() => ({ ...DEFAULT_JOB_OPTIONS }));
  const options = useMemo<JobOptions>(() => ({ ...craftOptions, language: locale === "en" ? "en" : "zh-TW" }), [craftOptions, locale]);
  const [context, setContext] = useState<JobContext>(EMPTY_CONTEXT);
  const [altOpen, setAltOpen] = useState(false);
  const reduced = !!useReducedMotion();
  const [quote, setQuote] = useState<Quote | null>(null);
  const [dragging, setDragging] = useState(false);
  const [starting, setStarting] = useState(false);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const [audioExpiredNotice, setAudioExpiredNotice] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [turnstileState, setTurnstileState] = useState<TurnstileState>("loading");
  /** bumps when uploads that are not file rows (PDF page images) finish or server uploads are deleted, so the quote refreshes */
  const [assetRev, setAssetRev] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const turnstileSlotRef = useRef<HTMLDivElement>(null);
  const turnstileHostRef = useRef<HTMLDivElement>(null);
  const turnstileRef = useRef<TurnstileWidget | null>(null);
  const turnstileMountRef = useRef<Promise<TurnstileWidget | null> | null>(null);
  const enhanceRef = useRef(true);
  useEffect(() => {
    enhanceRef.current = options.enhanceAudio;
  }, [options.enhanceAudio]);
  const aborters = useRef(new Map<string, AbortController>());
  const pdfAborted = useRef(new Set<string>());
  const hydratedRef = useRef(false);
  const dirtyDraftRef = useRef(false);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const draftSnapshotRef = useRef({ job, mode, byoai, options, context });
  useEffect(() => {
    draftSnapshotRef.current = { job, mode, byoai, options, context };
  }, [job, mode, byoai, options, context]);
  const prevLocaleRef = useRef(locale);
  useEffect(() => {
    if (prevLocaleRef.current !== locale) {
      prevLocaleRef.current = locale;
      if (draftSnapshotRef.current.job) dirtyDraftRef.current = true;
    }
  }, [locale]);

  const patch = useCallback((key: string, p: Partial<Item>) => {
    setItems((all) => all.map((i) => (i.key === key ? { ...i, ...p } : i)));
  }, []);

  const ensureJob = useCallback(async (): Promise<JobDTO> => {
    if (draftSnapshotRef.current.job) return draftSnapshotRef.current.job;
    if (!jobRef.current) {
      const snap = draftSnapshotRef.current;
      jobRef.current = api<JobDTO>("/api/jobs", {
        json: { mode: snap.mode, byoai: snap.byoai, options: snap.options, context: snap.context },
      }).then((j) => {
        setJob(j);
        return j;
      });
      jobRef.current.catch(() => (jobRef.current = null));
    }
    return jobRef.current;
  }, []);

  const renderAndUploadPdfPages = useCallback(
    async (key: string, name: string, blob: Blob) => {
      if (pdfAborted.current.has(key)) return;
      try {
        patch(key, { detail: { key: "studio.pdfPagesStart" } });
        const pages = await renderPdfPages(blobAsFile(blob, name), 40, 1400, (n, total) => {
          if (!pdfAborted.current.has(key)) patch(key, { detail: { key: "studio.pdfPages", vars: { n, total } } });
        });
        if (pdfAborted.current.has(key)) return;
        const j = await ensureJob();
        const base = name.replace(/\.pdf$/i, "");
        for (let i = 0; i < pages.length; i++) {
          if (pdfAborted.current.has(key)) return;
          await uploadBlob(j.id, "slide_image", `${base}-p${String(i + 1).padStart(2, "0")}.webp`, pages[i]!, () => undefined);
        }
        if (!pdfAborted.current.has(key)) {
          patch(key, { detail: { key: "studio.pdfPagesDone", vars: { n: pages.length } } });
          setAssetRev((n) => n + 1);
        }
      } catch {
        if (!pdfAborted.current.has(key)) patch(key, { detail: { key: "studio.pdfTextOnly" } });
      } finally {
        void deletePendingFile(key);
      }
    },
    [ensureJob, patch],
  );

  const uploadOne = useCallback(
    async (key: string, kind: UploadKind, name: string, blob: Blob, resumeOpts?: Pick<UploadBlobOptions, "resumeUploadId" | "completedParts">) => {
      const j = await ensureJob();
      const ac = new AbortController();
      aborters.current.set(key, ac);
      patch(key, {
        state: "uploading",
        progress: 0,
        error: undefined,
        interrupted: false,
        detail: resumeOpts?.resumeUploadId ? { key: "studio.resumingUpload" } : null,
      });
      try {
        const up = await uploadBlob(
          j.id,
          kind,
          name,
          blob,
          (p) => patch(key, { progress: p.total ? p.loaded / p.total : 0 }),
          ac.signal,
          {
            resumeUploadId: resumeOpts?.resumeUploadId,
            completedParts: resumeOpts?.completedParts,
            onCreated: (uploadId) => {
              patch(key, { uploadId });
              void updatePendingFile(key, { jobId: j.id, uploadId });
            },
            onPartDone: (_part, allParts) => {
              void updatePendingFile(key, { parts: allParts });
            },
          },
        );
        patch(key, { state: "done", progress: 1, uploadId: up.id, durationMs: up.durationMs ?? null, detail: null, interrupted: false });
        if (kind === "audio") setAudioExpiredNotice(false);
        const isPdf = kind === "slides" && /\.pdf$/i.test(name);
        if (!isPdf) void deletePendingFile(key);
        return up;
      } catch (e) {
        if ((e as Error).name === "AbortError") return null;
        patch(key, { state: "error", detail: null, error: errorText(e, tRef.current) });
        return null;
      } finally {
        aborters.current.delete(key);
      }
    },
    [ensureJob, patch],
  );

  const runFilePipeline = useCallback(
    async (
      key: string,
      kind: UploadKind,
      name: string,
      blob: Blob,
      opts: { mustConvert?: boolean; preprocessed?: boolean; resumeUploadId?: string; completedParts?: UploadPartDTO[] } = {},
    ) => {
      const isPdf = kind === "slides" && /\.pdf$/i.test(name);
      if (opts.resumeUploadId || opts.preprocessed) {
        const up = await uploadOne(key, kind, name, blob, { resumeUploadId: opts.resumeUploadId, completedParts: opts.completedParts });
        if (up && isPdf) void renderAndUploadPdfPages(key, name, blob);
        return;
      }
      const file = blobAsFile(blob, name);
      if (kind === "audio") {
        const preview = await previewDuration(file);
        if (preview) {
          patch(key, { durationMs: preview });
          void updatePendingFile(key, { durationMs: preview });
        }
        if (!enhanceRef.current && !opts.mustConvert) {
          void updatePendingFile(key, { preprocessed: true });
          void uploadOne(key, kind, name, file);
        } else {
          patch(key, { detail: { key: "studio.analyzing" } });
          void enhanceAudioFile(file, preview).then((r) => {
            if (pdfAborted.current.has(key)) return;
            if (r.kind === "enhanced") {
              patch(key, { name: r.filename, size: r.blob.size, durationMs: r.durationMs, detail: null, file: r.blob, health: { tone: r.before.health === "ok" ? "sage" : "amber", msg: r.note } });
              void updatePendingFile(key, { name: r.filename, size: r.blob.size, durationMs: r.durationMs, blob: r.blob, preprocessed: true });
              void uploadOne(key, kind, r.filename, r.blob);
            } else if (opts.mustConvert) {
              // CAF: the speech engines can't read it, so without a browser conversion there is nothing to send
              patch(key, { state: "error", detail: null, error: tRef.current("studio.needsConvert") });
              void deletePendingFile(key);
            } else {
              patch(key, { detail: null, health: { tone: "ink", msg: r.reason } });
              void updatePendingFile(key, { preprocessed: true });
              void uploadOne(key, kind, name, file);
            }
          });
        }
      } else if (kind === "photo") {
        patch(key, { detail: { key: "studio.compressing" } });
        try {
          const { blob: resized, ext } = await resizeImage(file);
          if (pdfAborted.current.has(key)) return;
          const nextName = `${name.replace(/\.[^.]+$/, "")}.${ext}`;
          patch(key, { name: nextName, size: resized.size, file: resized, detail: { key: "studio.compressed", vars: { size: formatBytes(file.size) } } });
          void updatePendingFile(key, { name: nextName, size: resized.size, blob: resized, preprocessed: true });
          void uploadOne(key, kind, nextName, resized);
        } catch {
          if (opts.mustConvert) {
            patch(key, { state: "error", detail: null, error: tRef.current("studio.needsConvertPhoto") });
            void deletePendingFile(key);
          } else {
            void updatePendingFile(key, { preprocessed: true });
            void uploadOne(key, kind, name, file);
          }
        }
      } else {
        void uploadOne(key, kind, name, file).then((up) => {
          if (up && isPdf) void renderAndUploadPdfPages(key, name, file);
        });
      }
    },
    [patch, uploadOne, renderAndUploadPdfPages],
  );

  const addFiles = useCallback(
    async (files: FileList | File[]) => {
      for (const file of Array.from(files)) {
        const c = await classify(file);
        const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`;
        if (!c.kind || c.problem) {
          const tr = tRef.current;
          const vars = { ...c.problem?.vars, kindLabel: c.kind ? tr(KIND_LABEL[c.kind]) : "" };
          toast({ tone: "error", text: tr("studio.rejected", { name: file.name, reason: c.problem ? tr(c.problem.key, vars) : tr("errors.bad_file_type") }) });
          continue;
        }
        const kind = c.kind;
        const name = withExtension(file.name, c.ext);
        setItems((all) => [...all, { key, name, kind, size: file.size, state: "preparing", progress: 0, durationMs: null, detail: null, uploadId: null, file }]);
        const nowMs = Date.now();
        void savePendingFile({
          key,
          jobId: draftSnapshotRef.current.job?.id ?? null,
          uploadId: null,
          name,
          kind,
          size: file.size,
          durationMs: null,
          parts: [],
          preprocessed: false,
          needsPdfPages: kind === "slides" && /\.pdf$/i.test(name),
          blob: file,
          createdAt: nowMs,
          updatedAt: nowMs,
        });
        void runFilePipeline(key, kind, name, file, { mustConvert: c.mustConvert });
      }
    },
    [toast, runFilePipeline],
  );

  // Restore server-side draft + localStorage notes/options + IndexedDB pending uploads on mount.
  useEffect(() => {
    if (!me || hydratedRef.current) return;
    let alive = true;
    void (async () => {
      const [serverRes, pendingFiles] = await Promise.all([
        api<DraftResponse>("/api/jobs/draft").catch<DraftResponse>(() => ({ draft: null, quote: null, audioExpired: false })),
        listPendingFiles(),
      ]);
      if (!alive || itemsRef.current.length > 0) return;
      hydratedRef.current = true;
      const localMeta = readStudioDraftMeta();
      const draft = serverRes.draft;

      if (draft) {
        jobRef.current = Promise.resolve(draft);
        setJob(draft);
        setQuote(serverRes.quote);

        // Prefer newer localStorage notes/options if user closed the page within the 350ms PATCH debounce window.
        const useLocalMeta = !!localMeta && (!localMeta.jobId || localMeta.jobId === draft.id) && localMeta.updatedAt > draft.updatedAt;
        if (useLocalMeta) {
          setMode(localMeta.mode);
          setByoai(localMeta.byoai);
          setOptions({ ...draft.options, craftLevel: localMeta.craftLevel });
          setContext({ ...draft.context, notes: localMeta.notes });
          dirtyDraftRef.current = true;
        } else {
          setMode(draft.mode);
          setByoai(draft.byoai);
          setOptions({ ...DEFAULT_JOB_OPTIONS, ...draft.options });
          setContext({ ...EMPTY_CONTEXT, ...draft.context });
          dirtyDraftRef.current = false;
        }

        const pendingByKey = new Map<string, PendingFileRecord>(pendingFiles.map((p) => [p.key, p]));
        const consumedPendingKeys = new Set<string>();
        const restoredItems: Item[] = [];
        const resumeTasks: { key: string; rec: PendingFileRecord; uploadId?: string }[] = [];

        // Visible uploads exclude hidden PDF slide_image pages and deleted/aborted rows.
        const visibleUploads = draft.uploads.filter((u) => u.kind !== "slide_image" && u.status !== "deleted" && u.status !== "aborted");
        for (const u of visibleUploads) {
          if (u.status === "complete") {
            // If IDB still holds a file whose upload actually finished on the server, clean up IDB right away.
            const matchingDone = pendingFiles.find((p) => p.uploadId === u.id);
            if (matchingDone) {
              consumedPendingKeys.add(matchingDone.key);
              if (u.kind === "slides" && /\.pdf$/i.test(u.filename) && matchingDone.needsPdfPages && pdfSlideImageCount(u.filename, draft.uploads) === 0) {
                // Main PDF finished uploading before close, but slide page images hadn't rendered yet.
                void renderAndUploadPdfPages(u.id, u.filename, matchingDone.blob);
              } else {
                void deletePendingFile(matchingDone.key);
              }
            }
            const pageCount = u.kind === "slides" && /\.pdf$/i.test(u.filename) ? pdfSlideImageCount(u.filename, draft.uploads) : 0;
            restoredItems.push({
              key: u.id,
              name: u.filename,
              kind: u.kind,
              size: u.sizeBytes,
              state: "done",
              progress: 1,
              durationMs: u.durationMs,
              detail: pageCount > 0 ? { key: "studio.pdfPagesDone", vars: { n: pageCount } } : null,
              uploadId: u.id,
            });
          } else if (u.status === "uploading" || u.status === "pending") {
            const match =
              pendingFiles.find((p) => !consumedPendingKeys.has(p.key) && p.uploadId === u.id) ??
              pendingFiles.find(
                (p) => !consumedPendingKeys.has(p.key) && !p.uploadId && (!p.jobId || p.jobId === draft.id) && p.name === u.filename && p.size === u.sizeBytes,
              );
            if (match) {
              consumedPendingKeys.add(match.key);
              restoredItems.push({
                key: match.key,
                name: match.name,
                kind: match.kind,
                size: match.size,
                state: "uploading",
                progress: 0,
                durationMs: match.durationMs ?? u.durationMs,
                detail: { key: "studio.resumingUpload" },
                uploadId: u.id,
                file: match.blob,
              });
              resumeTasks.push({ key: match.key, rec: match, uploadId: u.id });
            } else {
              restoredItems.push({
                key: u.id,
                name: u.filename,
                kind: u.kind,
                size: u.sizeBytes,
                state: "error",
                progress: 0,
                durationMs: u.durationMs,
                detail: null,
                uploadId: u.id,
                interrupted: true,
                error: tRef.current("studio.uploadInterrupted"),
              });
            }
          }
        }

        // Any remaining local IDB files that were interrupted during preprocessing (before /uploads was created)
        for (const p of pendingByKey.values()) {
          if (consumedPendingKeys.has(p.key)) continue;
          if (p.jobId && p.jobId !== draft.id) {
            void deletePendingFile(p.key);
            continue;
          }
          restoredItems.push({
            key: p.key,
            name: p.name,
            kind: p.kind,
            size: p.size,
            state: "preparing",
            progress: 0,
            durationMs: p.durationMs,
            detail: null,
            uploadId: null,
            file: p.blob,
          });
          resumeTasks.push({ key: p.key, rec: p });
        }

        const hasCompleteAudio = restoredItems.some((i) => i.kind === "audio" && i.state === "done");
        setItems(restoredItems);
        setRestoredDraft(true);
        setAudioExpiredNotice(serverRes.audioExpired && !hasCompleteAudio);

        for (const task of resumeTasks) {
          void runFilePipeline(task.key, task.rec.kind, task.rec.name, task.rec.blob, {
            preprocessed: task.rec.preprocessed,
            resumeUploadId: task.uploadId,
            completedParts: task.rec.parts,
          });
        }
      } else if (pendingFiles.length > 0) {
        // Tab closed during preprocessing before POST /api/jobs was created: restore from IDB + localStorage.
        if (localMeta && !localMeta.jobId) {
          setMode(localMeta.mode);
          setByoai(localMeta.byoai);
          setOptions((prev) => ({ ...prev, craftLevel: localMeta.craftLevel }));
          setContext((prev) => ({ ...prev, notes: localMeta.notes }));
          dirtyDraftRef.current = true;
        }
        setItems(
          pendingFiles.map((p) => ({
            key: p.key,
            name: p.name,
            kind: p.kind,
            size: p.size,
            state: "preparing",
            progress: 0,
            durationMs: p.durationMs,
            detail: null,
            uploadId: null,
            file: p.blob,
          })),
        );
        setRestoredDraft(true);
        for (const p of pendingFiles) {
          void runFilePipeline(p.key, p.kind, p.name, p.blob, { preprocessed: p.preprocessed });
        }
      } else if (localMeta) {
        // Server draft is gone (expired/cancelled) and no local pending files remain: clean stale localStorage.
        clearStudioDraftMeta();
      }
    })();
    return () => {
      alive = false;
    };
  }, [me, runFilePipeline, renderAndUploadPdfPages]);

  const remove = async (item: Item) => {
    pdfAborted.current.add(item.key);
    aborters.current.get(item.key)?.abort();
    const remaining = itemsRef.current.filter((i) => i.key !== item.key);
    setItems(remaining);
    if (remaining.length === 0 && !restoredDraft) {
      setVerifying(false);
      setTurnstileState("loading");
    }
    void deletePendingFile(item.key);
    if (item.uploadId) {
      await api(`/api/uploads/${item.uploadId}`, { method: "DELETE" }).catch(() => undefined);
      setAssetRev((n) => n + 1);
    }
  };

  const hasAudio = items.some((i) => i.kind === "audio" && !i.interrupted);
  const busy = items.some((i) => i.state === "uploading" || i.state === "preparing");
  const hasInterrupted = items.some((i) => i.interrupted);
  const audioDone = items.some((i) => i.kind === "audio" && i.state === "done");
  const totalAudioMs = items.filter((i) => i.kind === "audio" && !i.interrupted).reduce((a, i) => a + (i.durationMs ?? 0), 0);
  const working = items.length > 0 || restoredDraft;

  const clearInterrupted = async () => {
    const targets = items.filter((i) => i.interrupted);
    await Promise.all(targets.map((i) => remove(i)));
  };

  const discardDraft = async () => {
    setDiscarding(true);
    try {
      for (const item of itemsRef.current) pdfAborted.current.add(item.key);
      for (const ac of aborters.current.values()) ac.abort();
      aborters.current.clear();
      const currentJob = draftSnapshotRef.current.job;
      if (currentJob) {
        await api(`/api/jobs/${currentJob.id}/cancel`, { method: "POST", json: {} }).catch(() => undefined);
      }
      clearStudioDraftMeta();
      await clearAllPendingFiles();
      turnstileMountRef.current = null;
      turnstileRef.current?.destroy();
      turnstileRef.current = null;
      setVerifying(false);
      setTurnstileState("loading");
      jobRef.current = null;
      dirtyDraftRef.current = false;
      setJob(null);
      setItems([]);
      setMode("editorial");
      setByoai(false);
      setOptions({ ...DEFAULT_JOB_OPTIONS });
      setContext(EMPTY_CONTEXT);
      setQuote(null);
      setAltOpen(false);
      setRestoredDraft(false);
      setAudioExpiredNotice(false);
      setConfirmDiscard(false);
      toast({ tone: "info", text: t("studio.discarded") });
    } finally {
      setDiscarding(false);
    }
  };

  // Persist lightweight draft metadata to localStorage whenever working state changes.
  useEffect(() => {
    if (!working) return;
    writeStudioDraftMeta({
      jobId: job?.id ?? null,
      mode,
      byoai,
      craftLevel: craftOptions.craftLevel,
      notes: context.notes,
      updatedAt: Date.now(),
    });
  }, [working, job?.id, mode, byoai, craftOptions.craftLevel, context.notes]);

  // Keep the server-side draft in sync and refresh the quote.
  const uploadedCount = items.filter((i) => i.state === "done").length;
  useEffect(() => {
    if (!job) return;
    const timer = setTimeout(async () => {
      try {
        if (dirtyDraftRef.current) {
          await api(`/api/jobs/${job.id}`, { method: "PATCH", json: { mode, byoai, options, context } });
          dirtyDraftRef.current = false;
        }
        if (uploadedCount > 0) {
          const q = await api<{ quote: Quote }>(`/api/jobs/${job.id}/quote`);
          setQuote(q.quote);
        } else {
          setQuote(null);
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) return;
        toast({ tone: "error", text: errorText(e, tRef.current) });
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [job, mode, byoai, options, context, uploadedCount, assetRev, toast]);

  // Flush unsaved notes/options with keepalive when the page is hidden or unloaded (mobile tab switch / search replace).
  useEffect(() => {
    const flush = () => {
      const snap = draftSnapshotRef.current;
      const isWorking = itemsRef.current.length > 0 || !!snap.job;
      if (isWorking) {
        writeStudioDraftMeta({
          jobId: snap.job?.id ?? null,
          mode: snap.mode,
          byoai: snap.byoai,
          craftLevel: snap.options.craftLevel,
          notes: snap.context.notes,
          updatedAt: Date.now(),
        });
      }
      if (!snap.job || !dirtyDraftRef.current) return;
      dirtyDraftRef.current = false;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const csrf = getCsrf();
      if (csrf) headers["X-Inkspool-CSRF"] = csrf;
      void fetch(`/api/jobs/${snap.job.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ mode: snap.mode, byoai: snap.byoai, options: snap.options, context: snap.context }),
        credentials: "same-origin",
        keepalive: true,
      }).catch(() => undefined);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Warn before closing tab while files are still preprocessing or uploading.
  useEffect(() => {
    if (!busy) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [busy]);

  const siteKey = me?.features.turnstileSiteKey;

  // Preload and mount Turnstile inline once files are added (or a draft is restored) so the token is usually ready before Start.
  useEffect(() => {
    if (!working || !siteKey) {
      turnstileMountRef.current = null;
      turnstileRef.current?.destroy();
      turnstileRef.current = null;
      return;
    }
    const host = turnstileHostRef.current;
    if (!host) return;
    let active = true;
    const mounted = import("../lib/turnstile")
      .then(({ mountTurnstile }) => {
        if (!active) return null;
        setTurnstileState("loading");
        const widget = mountTurnstile(host, {
          siteKey,
          lang: locale,
          onState: (next) => {
            if (!active) return;
            setTurnstileState(next);
            if (next === "interactive") {
              turnstileSlotRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
            }
          },
        });
        turnstileRef.current = widget;
        return widget;
      })
      .catch(() => null);
    turnstileMountRef.current = mounted;
    return () => {
      active = false;
      turnstileMountRef.current = null;
      turnstileRef.current?.destroy();
      turnstileRef.current = null;
    };
  }, [working, siteKey, locale]);

  const start = async () => {
    if (!job || hasInterrupted) return;
    setStarting(true);
    let tokenConsumed = false;
    try {
      await api(`/api/jobs/${job.id}`, { method: "PATCH", json: { mode, byoai, options, context } });
      dirtyDraftRef.current = false;
      // human check only when the server asks for one (Turnstile keys configured)
      let turnstileToken: string | undefined;
      if (siteKey) {
        setVerifying(true);
        if (turnstileState === "interactive") {
          turnstileSlotRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
        }
        let widget = turnstileRef.current ?? (await turnstileMountRef.current);
        if (!widget && turnstileHostRef.current) {
          const host = turnstileHostRef.current;
          widget = await import("../lib/turnstile")
            .then(({ mountTurnstile }) => {
              if (turnstileHostRef.current !== host) return null;
              setTurnstileState("loading");
              const mounted = mountTurnstile(host, {
                siteKey,
                lang: locale,
                onState: (next) => {
                  if (turnstileHostRef.current !== host) return;
                  setTurnstileState(next);
                  if (next === "interactive") {
                    turnstileSlotRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
                  }
                },
              });
              turnstileRef.current = mounted;
              return mounted;
            })
            .catch(() => null);
        }
        if (!widget) {
          toast({ tone: "error", text: t("errors.turnstile_load_failed") });
          setVerifying(false);
          setStarting(false);
          return;
        }
        turnstileToken = await widget.getToken();
        tokenConsumed = true;
        setVerifying(false);
      }
      await api<{ status: string }>(`/api/jobs/${job.id}/start`, { json: { payment: "free", ...(turnstileToken ? { turnstileToken } : {}) } });
      clearStudioDraftMeta();
      void clearAllPendingFiles();
      void refresh();
      navigate(`/jobs/${job.id}`);
    } catch (e) {
      setVerifying(false);
      if (tokenConsumed) turnstileRef.current?.reset();
      const text = isTurnstileError(e)
        ? e.kind === "load_failed"
          ? t("errors.turnstile_load_failed")
          : e.kind === "timeout"
            ? t("errors.turnstile_timeout")
            : t("errors.turnstile_failed")
        : errorText(e, t);
      toast({ tone: "error", text });
      setStarting(false);
    }
  };

  // the whole page is a drop target (gallery home and work view alike)
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: globalThis.DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    const enter = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const over = (e: globalThis.DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (e.dataTransfer?.files.length) void addFiles(e.dataTransfer.files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [addFiles]);

  const output: Output = byoai ? "byoai" : mode === "transcript" ? "transcript" : "editorial";
  const setOutput = (o: Output) => {
    dirtyDraftRef.current = true;
    setByoai(o === "byoai");
    setMode(o === "transcript" ? "transcript" : "editorial");
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
  };

  const grouped = useMemo(() => {
    const g: Record<"audio" | "slides" | "photo", Item[]> = { audio: [], slides: [], photo: [] };
    for (const i of items) g[i.kind === "slide_image" ? "slides" : (i.kind as "audio" | "slides" | "photo")].push(i);
    return g;
  }, [items]);

  const fileInput = <input ref={inputRef} type="file" multiple accept={ACCEPT} hidden data-testid="file-input" onChange={(e) => e.target.files && (void addFiles(e.target.files), (e.target.value = ""))} />;
  const enter = reduced ? {} : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { type: "spring" as const, stiffness: 220, damping: 28 } };

  return (
    <Shell>
      {fileInput}
      <AnimatePresence>
        {dragging && (
          <m.div className="drop-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reduced ? 0 : 0.18 }} aria-hidden="true">
            <m.p initial={reduced ? false : { scale: 0.96 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 260, damping: 24 }}>
              {t("drop.titleDragging")}
            </m.p>
          </m.div>
        )}
      </AnimatePresence>
      {!working ? (
        <section className="home" aria-labelledby="studio-title">
          <h1 id="studio-title" className="sr-only">
            Inkspool {t("meta.brandZh")}
          </h1>
          <m.div className="home-drop" {...enter} transition={{ ...(enter.transition ?? {}), delay: reduced ? 0 : 0.12 }}>
            <button type="button" className="drop-pill" onClick={() => inputRef.current?.click()} data-testid="drop-pill">
              <IconUpload size={18} aria-hidden="true" />
              {t("home.drop")}
            </button>
            <p className="drop-hint">{t("home.dropHint")}</p>
          </m.div>
          <Gallery />
        </section>
      ) : (
        <header className="studio-compact">
          {restoredDraft && (
            <div className="draft-banner" role="status" data-testid="draft-banner">
              <span className="draft-banner-copy">
                <IconInfo size={16} aria-hidden="true" />
                <span>{t("studio.draftRestored")}</span>
              </span>
              <Button type="button" size="sm" variant="quiet" icon={<IconTrash size={14} />} loading={discarding} onClick={() => setConfirmDiscard(true)} data-testid="discard-draft">
                {t("studio.discardDraft")}
              </Button>
            </div>
          )}
          <div className="studio-compact-head">
            <h1 id="studio-title" className="studio-compact-title">
              {t("studio.compactTitle")}
            </h1>
            {!restoredDraft && (
              <Button type="button" size="sm" variant="quiet" icon={<IconTrash size={14} />} loading={discarding} onClick={() => setConfirmDiscard(true)} data-testid="discard-draft">
                {t("studio.discardDraft")}
              </Button>
            )}
          </div>
          <button type="button" className="add-more" onClick={() => inputRef.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
            <IconPlus size={16} aria-hidden="true" />
            {t("drop.titleMore")}
          </button>
        </header>
      )}

      {working && (
        <div className="studio-work">
          <div className="studio-main">
            <section aria-labelledby="files-title" className="files">
              <h2 id="files-title" className="section-title">
                {t("studio.filesTitle")}
                {totalAudioMs > 0 && <span className="section-meta mono">{t("studio.audioTotal", { duration: formatDuration(totalAudioMs) })}</span>}
              </h2>
              {audioExpiredNotice && (
                <p className="alert" role="status" data-testid="audio-expired-alert">
                  <IconAlert size={18} /> {t("studio.audioExpired")}
                </p>
              )}
              {hasInterrupted && (
                <div className="alert alert-row" role="status" data-testid="interrupted-uploads-alert">
                  <span className="alert-copy">
                    <IconAlert size={18} />
                    <span>{t("studio.interruptedAlert")}</span>
                  </span>
                  <Button type="button" size="sm" variant="quiet" onClick={() => void clearInterrupted()} data-testid="clear-interrupted">
                    {t("studio.clearInterrupted")}
                  </Button>
                </div>
              )}
              {!hasAudio && !audioExpiredNotice && (
                <p className="alert" role="note">
                  <IconAlert size={18} /> {t("studio.needAudio")}
                </p>
              )}
              {(["audio", "slides", "photo"] as const).map((g) =>
                grouped[g].length ? (
                  <ul key={g} className="file-list" aria-label={t(KIND_LABEL[g])}>
                    {grouped[g].map((i) => {
                      const Icon = KIND_ICON[i.kind];
                      return (
                        <li key={i.key} className={`file-row is-${i.state}`} data-testid="file-row">
                          <Icon size={20} />
                          <div className="file-main">
                            <span className="file-name">{i.name}</span>
                            <span className="file-meta">
                              <span className="mono">{formatBytes(i.size)}</span>
                              {i.durationMs != null && <span className="mono">{formatDuration(i.durationMs)}</span>}
                              {i.detail && <span>{t(i.detail.key, i.detail.vars)}</span>}
                              {i.error && <span className="file-error">{i.error}</span>}
                            </span>
                            {i.health && (
                              <span className={`health health-${i.health.tone}`} data-testid="audio-health">
                                {t(i.health.msg.key, i.health.msg.vars)}
                              </span>
                            )}
                            {(i.state === "uploading" || i.state === "preparing") && (
                              <span className="file-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(i.progress * 100)} aria-label={t("studio.uploadProgress", { name: i.name })}>
                                <span style={{ transform: `scaleX(${i.progress})` }} />
                              </span>
                            )}
                          </div>
                          <span className="file-state">
                            {i.state === "done" ? <IconCheck size={18} aria-label={t("studio.uploaded")} /> : i.state === "uploading" ? <span className="mono">{Math.round(i.progress * 100)}%</span> : null}
                            {i.state === "error" && i.file && (
                              <Button size="sm" variant="quiet" onClick={() => void uploadOne(i.key, i.kind, i.name, i.file!)}>
                                {t("common.retry")}
                              </Button>
                            )}
                          </span>
                          <button className="icon-btn" onClick={() => void remove(i)} aria-label={t("studio.removeFile", { name: i.name })}>
                            <IconClose size={18} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null,
              )}
            </section>

            <section className="intent" aria-label={t("studio.intentAria")}>
              <label className="note-line">
                <span className="sr-only">{t("studio.noteLabel")}</span>
                <input
                  className="note-input"
                  value={context.notes}
                  maxLength={600}
                  placeholder={t("studio.notePh")}
                  onChange={(e) => {
                    dirtyDraftRef.current = true;
                    setContext({ ...context, notes: e.target.value });
                  }}
                  data-testid="studio-note"
                />
                <span className="note-hint">{t("studio.noteHint")}</span>
              </label>
              {output === "editorial" && (
                <div className="craft-options" role="radiogroup" aria-label={t("craft.aria")}>
                  {(["clean", "crafted"] as const).map((c) => (
                    <label key={c} className={`craft-option${options.craftLevel === c ? " is-on" : ""}`} data-testid={`craft-${c}`}>
                      <input
                        type="radio"
                        name="craft"
                        value={c}
                        checked={options.craftLevel === c}
                        onChange={() => {
                          dirtyDraftRef.current = true;
                          setOptions({ ...craftOptions, craftLevel: c });
                        }}
                      />
                      <span className="craft-name">{t(`craft.${c}`)}</span>
                      <span className="craft-body">{t(`craft.${c}Body`)}</span>
                    </label>
                  ))}
                </div>
              )}
              <div className="alt">
                <button type="button" className="alt-link" aria-expanded={altOpen} onClick={() => setAltOpen((v) => !v)} data-testid="alt-toggle">
                  {output === "editorial" ? t("studio.altLink") : t(`studio.alt.${output}`)}
                  <IconChevronDown size={14} className="chev" aria-hidden="true" />
                </button>
                <AnimatePresence initial={false}>
                  {altOpen && (
                    <m.div className="alt-choices" role="radiogroup" aria-label={t("studio.altAria")} initial={reduced ? false : { opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: reduced ? 0 : 0.2 }}>
                      {(["editorial", "transcript", "byoai"] as const).map((o) => (
                        <label key={o} className={`alt-choice${output === o ? " is-on" : ""}`} data-testid={`alt-${o}`}>
                          <input type="radio" name="output" checked={output === o} onChange={() => setOutput(o)} />
                          <span className="alt-name">{t(`studio.alt.${o}`)}</span>
                          <span className="alt-body">{t(`studio.alt.${o}Body`)}</span>
                        </label>
                      ))}
                    </m.div>
                  )}
                </AnimatePresence>
              </div>
            </section>
          </div>

          <aside className="studio-side" aria-label={t("studio.optionsAria")}>
            <div className="side-card">
              <h2 className="section-title">{t("studio.costTitle")}</h2>
              {quote && audioDone ? <QuoteLedger quote={quote} rate={me?.usdTwdRate ?? 32} transcriptMode={mode === "transcript" && !byoai} free /> : <p className="muted">{t("studio.costPending")}</p>}
              {siteKey && (
                <div ref={turnstileSlotRef} className={`turnstile-slot${turnstileState === "interactive" ? " is-interactive" : ""}`}>
                  {turnstileState === "interactive" && (
                    <p className="turnstile-hint" role="status" aria-live="polite" data-testid="turnstile-hint">
                      <IconShield size={15} aria-hidden="true" />
                      <span>{t("studio.turnstileInteractive")}</span>
                    </p>
                  )}
                  <div ref={turnstileHostRef} className="turnstile-host" data-testid="turnstile" />
                </div>
              )}
              {quote && audioDone && (
                <div className="pay">
                  <Button variant="primary" size="lg" className="start-btn" loading={starting} disabled={!audioDone || busy || hasInterrupted} onClick={() => void start()} data-testid="start-job">
                    {busy ? t("studio.waitUploads") : verifying ? t("studio.verifying") : t("studio.startFree")}
                  </Button>
                  <p className="start-note">
                    <IconShield size={15} /> {t("studio.trustLine")}
                  </p>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {!working && (
        <section className="how" aria-labelledby="how-title">
          <p className="pricing-strip" data-testid="pricing-strip">
            {t("hero.pricing")} · <Link to="/pricing">{t("legal.link.pricing")}</Link>
          </p>
          <details className="how-details">
            <summary>
              <IconChevronDown size={18} className="chev" />
              <h2 id="how-title">{t("how.title")}</h2>
            </summary>
            <ol className="how-list">
              {(["1", "2", "3"] as const).map((n) => (
                <li key={n}>
                  <strong>{t(`how.step${n}`)}</strong>
                  <span>{t(`how.step${n}Body`)}</span>
                </li>
              ))}
            </ol>
          </details>
          <details className="how-details">
            <summary>
              <IconChevronDown size={18} className="chev" />
              <h2>{t("faq.title")}</h2>
            </summary>
            <dl className="faq-list">
              {(["1", "2", "3", "4"] as const).map((n) => (
                <div key={n}>
                  <dt>{t(`faq.q${n}`)}</dt>
                  <dd>{t(`faq.a${n}`)}</dd>
                </div>
              ))}
            </dl>
          </details>
        </section>
      )}
      <Confirm
        open={confirmDiscard}
        title={t("studio.discardTitle")}
        body={t("studio.discardBody")}
        confirmLabel={t("studio.discardConfirm")}
        danger
        onConfirm={() => void discardDraft()}
        onCancel={() => setConfirmDiscard(false)}
      />
    </Shell>
  );
}
