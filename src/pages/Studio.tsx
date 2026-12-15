import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { Shell } from "../components/Shell";
import { Gallery } from "../components/Gallery";
import { QuoteLedger } from "../components/CostLedger";
import { Button, useToast } from "../components/ui";
import { IconAlert, IconAudio, IconCheck, IconChevronDown, IconClose, IconImage, IconPlus, IconShield, IconSlides, IconUpload } from "../components/icons";
import { api, ApiError, errorText } from "../lib/api";
import { classify, previewDuration, renderPdfPages, resizeImage, uploadBlob, withExtension } from "../lib/upload";
import { enhanceAudioFile, type HealthMsg } from "../lib/audioEnhance";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { useI18n } from "../lib/i18n";
import { formatBytes, formatDuration, PICKER_ACCEPT } from "../../shared/files";
import { formatPayAmount, type Mode, type Quote } from "../../shared/pricing";
import { DEFAULT_JOB_OPTIONS, EMPTY_CONTEXT, type JobContext, type JobDTO, type JobOptions, type UploadKind } from "../../shared/types";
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
  file?: File;
  error?: string;
  /** Audio Health badge */
  health?: { tone: "sage" | "amber" | "ink"; msg: Msg };
}

/** Phase 17 §2.4: the illustrated record is the product; transcript-only and the BYOAI pack sit behind one quiet link. */
type Output = "editorial" | "transcript" | "byoai";

// MIME families + extensions: a bare extension list greys out .m4a Voice Memos on iOS and Android (Phase 22)
const ACCEPT = PICKER_ACCEPT;

const KIND_ICON = { audio: IconAudio, slides: IconSlides, photo: IconImage, slide_image: IconSlides } as const;
const KIND_LABEL = { audio: "studio.kindAudio", slides: "studio.kindSlides", photo: "studio.kindPhoto", slide_image: "studio.kindSlides" } as const;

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
  const [verifying, setVerifying] = useState(false);
  const [turnstileState, setTurnstileState] = useState<TurnstileState>("loading");
  /** bumps when uploads that are not file rows (PDF page images) finish, so the quote refreshes */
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
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const patch = (key: string, p: Partial<Item>) => setItems((all) => all.map((i) => (i.key === key ? { ...i, ...p } : i)));

  const ensureJob = useCallback(async (): Promise<JobDTO> => {
    if (job) return job;
    if (!jobRef.current) {
      jobRef.current = api<JobDTO>("/api/jobs", { json: { mode, byoai, options, context } }).then((j) => {
        setJob(j);
        return j;
      });
      jobRef.current.catch(() => (jobRef.current = null));
    }
    return jobRef.current;
  }, [job, mode, byoai, options, context]);

  const uploadOne = useCallback(
    async (key: string, kind: UploadKind, name: string, blob: Blob) => {
      const j = await ensureJob();
      const ac = new AbortController();
      aborters.current.set(key, ac);
      patch(key, { state: "uploading", progress: 0, error: undefined });
      try {
        const up = await uploadBlob(j.id, kind, name, blob, (p) => patch(key, { progress: p.total ? p.loaded / p.total : 0 }), ac.signal);
        patch(key, { state: "done", progress: 1, uploadId: up.id, durationMs: up.durationMs ?? null });
        return up;
      } catch (e) {
        if ((e as Error).name === "AbortError") return null;
        patch(key, { state: "error", error: errorText(e, tRef.current) });
        return null;
      } finally {
        aborters.current.delete(key);
      }
    },
    [ensureJob],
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
        if (kind === "audio") {
          const preview = await previewDuration(file);
          if (preview) patch(key, { durationMs: preview });
          if (!enhanceRef.current && !c.mustConvert) {
            void uploadOne(key, kind, name, file);
          } else {
            patch(key, { detail: { key: "studio.analyzing" } });
            void enhanceAudioFile(file, preview).then((r) => {
              if (r.kind === "enhanced") {
                patch(key, { name: r.filename, size: r.blob.size, durationMs: r.durationMs, detail: null, health: { tone: r.before.health === "ok" ? "sage" : "amber", msg: r.note } });
                void uploadOne(key, kind, r.filename, r.blob);
              } else if (c.mustConvert) {
                // CAF: the speech engines can't read it, so without a browser conversion there is nothing to send
                patch(key, { state: "error", detail: null, error: tRef.current("studio.needsConvert") });
              } else {
                patch(key, { detail: null, health: { tone: "ink", msg: r.reason } });
                void uploadOne(key, kind, name, file);
              }
            });
          }
        } else if (kind === "photo") {
          patch(key, { detail: { key: "studio.compressing" } });
          try {
            const { blob, ext } = await resizeImage(file);
            patch(key, { size: blob.size, detail: { key: "studio.compressed", vars: { size: formatBytes(file.size) } } });
            void uploadOne(key, kind, `${name.replace(/\.[^.]+$/, "")}.${ext}`, blob);
          } catch {
            if (c.mustConvert) patch(key, { state: "error", detail: null, error: tRef.current("studio.needsConvertPhoto") });
            else void uploadOne(key, kind, name, file);
          }
        } else {
          void uploadOne(key, kind, name, file).then(async (up) => {
            if (!up || !/\.pdf$/i.test(name)) return;
            try {
              patch(key, { detail: { key: "studio.pdfPagesStart" } });
              const pages = await renderPdfPages(file, 40, 1400, (n, total) => patch(key, { detail: { key: "studio.pdfPages", vars: { n, total } } }));
              const j = await ensureJob();
              for (let i = 0; i < pages.length; i++) await uploadBlob(j.id, "slide_image", `${file.name.replace(/\.pdf$/i, "")}-p${String(i + 1).padStart(2, "0")}.webp`, pages[i]!, () => undefined);
              patch(key, { detail: { key: "studio.pdfPagesDone", vars: { n: pages.length } } });
              setAssetRev((n) => n + 1);
            } catch {
              patch(key, { detail: { key: "studio.pdfTextOnly" } });
            }
          });
        }
      }
    },
    [toast, uploadOne, ensureJob],
  );

  const remove = async (item: Item) => {
    aborters.current.get(item.key)?.abort();
    setItems((all) => all.filter((i) => i.key !== item.key));
    if (item.uploadId) await api(`/api/uploads/${item.uploadId}`, { method: "DELETE" }).catch(() => undefined);
  };

  // keep the server-side draft in sync and refresh the quote
  const uploadedCount = items.filter((i) => i.state === "done").length;
  useEffect(() => {
    if (!job) return;
    const timer = setTimeout(async () => {
      try {
        await api(`/api/jobs/${job.id}`, { method: "PATCH", json: { mode, byoai, options, context } });
        const q = await api<{ quote: Quote }>(`/api/jobs/${job.id}/quote`);
        setQuote(q.quote);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) return;
        toast({ tone: "error", text: errorText(e, tRef.current) });
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [job, mode, byoai, options, context, uploadedCount, assetRev, toast]);

  const working = items.length > 0;
  const siteKey = me?.features.turnstileSiteKey;
  const hasAudio = items.some((i) => i.kind === "audio");
  const busy = items.some((i) => i.state === "uploading" || i.state === "preparing");
  const audioDone = items.some((i) => i.kind === "audio" && i.state === "done");
  const totalAudioMs = items.filter((i) => i.kind === "audio").reduce((a, i) => a + (i.durationMs ?? 0), 0);

  // Preload and mount Turnstile inline once files are added so the token is usually ready before Start.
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
    if (!job) return;
    setStarting(true);
    let tokenConsumed = false;
    try {
      await api(`/api/jobs/${job.id}`, { method: "PATCH", json: { mode, byoai, options, context } });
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
          <h1 id="studio-title" className="studio-compact-title">
            {t("studio.compactTitle")}
          </h1>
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
              {!hasAudio && (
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
                  onChange={(e) => setContext({ ...context, notes: e.target.value })}
                  data-testid="studio-note"
                />
                <span className="note-hint">{t("studio.noteHint")}</span>
              </label>
              {output === "editorial" && (
                <div className="craft-options" role="radiogroup" aria-label={t("craft.aria")}>
                  {(["clean", "crafted"] as const).map((c) => (
                    <label key={c} className={`craft-option${options.craftLevel === c ? " is-on" : ""}`} data-testid={`craft-${c}`}>
                      <input type="radio" name="craft" value={c} checked={options.craftLevel === c} onChange={() => setOptions({ ...craftOptions, craftLevel: c })} />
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
                  <Button variant="primary" size="lg" className="start-btn" loading={starting} disabled={!audioDone || busy} onClick={() => void start()} data-testid="start-job">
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
    </Shell>
  );
}
