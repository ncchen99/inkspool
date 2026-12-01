import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Moku, type MokuState } from "../components/mascot/Moku";
import { Shell } from "../components/Shell";
import { HeroStory } from "../components/HeroStory";
import { Phrase } from "../components/Phrase";
import { QuoteLedger } from "../components/CostLedger";
import { Badge, Button, Segmented, TextArea, TextInput, useToast } from "../components/ui";
import { IconAlert, IconAudio, IconCheck, IconChevronDown, IconClose, IconImage, IconPackage, IconShield, IconSlides, IconUpload } from "../components/icons";
import { api, ApiError, errorText } from "../lib/api";
import { classify, previewDuration, renderPdfPages, resizeImage, uploadBlob } from "../lib/upload";
import { enhanceAudioFile, type HealthMsg } from "../lib/audioEnhance";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { useI18n } from "../lib/i18n";
import { formatBytes, formatDuration, KIND_RULES } from "../../shared/files";
import { formatPayAmount, formatUsd, type Mode, type Quote } from "../../shared/pricing";
import { DEFAULT_JOB_OPTIONS, EMPTY_CONTEXT, type JobContext, type JobDTO, type JobOptions, type UploadKind } from "../../shared/types";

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

const MODES: { value: Mode; recommended?: boolean }[] = [{ value: "editorial", recommended: true }, { value: "minutes" }, { value: "transcript" }];

const ACCEPT = [...KIND_RULES.audio.extensions, ...KIND_RULES.slides.extensions, ...KIND_RULES.photo.extensions].map((e) => `.${e}`).join(",");

const KIND_ICON = { audio: IconAudio, slides: IconSlides, photo: IconImage, slide_image: IconSlides } as const;
const KIND_LABEL = { audio: "studio.kindAudio", slides: "studio.kindSlides", photo: "studio.kindPhoto", slide_image: "studio.kindSlides" } as const;
const TRUST = ["offline", "payg", "cap", "noAudio"] as const;

export function Studio() {
  const { me, refresh } = useSession();
  const { navigate } = useRouter();
  const { t, locale } = useI18n();
  const toast = useToast();
  const [job, setJob] = useState<JobDTO | null>(null);
  const jobRef = useRef<Promise<JobDTO> | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [mode, setMode] = useState<Mode>("editorial");
  const [byoai, setByoai] = useState(false);
  const [options, setOptions] = useState<JobOptions>(() => ({ ...DEFAULT_JOB_OPTIONS, language: locale === "en" ? "en" : DEFAULT_JOB_OPTIONS.language }));
  const [context, setContext] = useState<JobContext>(EMPTY_CONTEXT);
  const [moreOpen, setMoreOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [preview, setPreview] = useState<{ eligible: boolean; reason: string | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [starting, setStarting] = useState(false);
  const [paymentChoice, setPayment] = useState<"preview" | "wallet" | "checkout" | null>(null);
  /** bumps when uploads that are not file rows (PDF page images) finish, so the quote refreshes */
  const [assetRev, setAssetRev] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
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
        setItems((all) => [...all, { key, name: file.name, kind, size: file.size, state: "preparing", progress: 0, durationMs: null, detail: null, uploadId: null, file }]);
        if (kind === "audio") {
          const preview = await previewDuration(file);
          if (preview) patch(key, { durationMs: preview });
          if (!enhanceRef.current) {
            void uploadOne(key, kind, file.name, file);
          } else {
            patch(key, { detail: { key: "studio.analyzing" } });
            void enhanceAudioFile(file, preview).then((r) => {
              if (r.kind === "enhanced") {
                patch(key, { name: r.filename, size: r.blob.size, durationMs: r.durationMs, detail: null, health: { tone: r.before.health === "ok" ? "sage" : "amber", msg: r.note } });
                void uploadOne(key, kind, r.filename, r.blob);
              } else {
                patch(key, { detail: null, health: { tone: "ink", msg: r.reason } });
                void uploadOne(key, kind, file.name, file);
              }
            });
          }
        } else if (kind === "photo") {
          patch(key, { detail: { key: "studio.compressing" } });
          try {
            const { blob, ext } = await resizeImage(file);
            patch(key, { size: blob.size, detail: { key: "studio.compressed", vars: { size: formatBytes(file.size) } } });
            void uploadOne(key, kind, file.name.replace(/\.[^.]+$/, `.${ext}`), blob);
          } catch {
            void uploadOne(key, kind, file.name, file);
          }
        } else {
          void uploadOne(key, kind, file.name, file).then(async (up) => {
            if (!up || !/\.pdf$/i.test(file.name)) return;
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
        const q = await api<{ quote: Quote; preview?: { eligible: boolean; reason: string | null } }>(`/api/jobs/${job.id}/quote`);
        setQuote(q.quote);
        setPreview(q.preview ?? null);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) return;
        toast({ tone: "error", text: errorText(e, tRef.current) });
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [job, mode, byoai, options, context, uploadedCount, assetRev, toast]);

  const balance = me?.user?.walletBalanceMicros ?? 0;
  const walletOk = !!(quote && me?.user && balance >= quote.capMicros);
  const previewOk = !!preview?.eligible;
  // default: preview first when allowed, else the wallet when it covers the cap, else one-off checkout
  const payment: "preview" | "wallet" | "checkout" =
    paymentChoice === "preview" && previewOk ? "preview" : paymentChoice === "wallet" && walletOk ? "wallet" : paymentChoice === "checkout" ? "checkout" : previewOk ? "preview" : walletOk ? "wallet" : "checkout";
  const paymentsOff = payment === "checkout" && me != null && !me.features.stripe;
  const twd = quote?.pay?.currency === "twd";

  const hasAudio = items.some((i) => i.kind === "audio");
  const busy = items.some((i) => i.state === "uploading" || i.state === "preparing");
  const audioDone = items.some((i) => i.kind === "audio" && i.state === "done");
  const totalAudioMs = items.filter((i) => i.kind === "audio").reduce((a, i) => a + (i.durationMs ?? 0), 0);
  const mokuState: MokuState = dragging ? "listening" : busy ? "listening" : items.some((i) => i.state === "error") ? "error" : audioDone ? "ready" : "idle";

  const start = async (method: "preview" | "wallet" | "checkout") => {
    if (!job) return;
    setStarting(true);
    try {
      await api(`/api/jobs/${job.id}`, { method: "PATCH", json: { mode, byoai, options, context } });
      const r = await api<{ status: string; checkoutUrl?: string }>(`/api/jobs/${job.id}/start`, { json: { payment: method } });
      if (r.checkoutUrl) window.location.assign(r.checkoutUrl);
      else {
        void refresh();
        navigate(`/jobs/${job.id}`);
      }
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
      setStarting(false);
    }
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

  const onOff = [
    { value: "on" as const, label: t("common.on") },
    { value: "off" as const, label: t("common.off") },
  ];
  const working = items.length > 0;

  const dropZone = (
    <div
      className={`drop-plate${dragging ? " is-dragging" : ""}${working ? " has-files" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <Moku state={mokuState} size={working ? 72 : 104} decorative />
      <div className="drop-copy">
        <p className="drop-title">{dragging ? t("drop.titleDragging") : working ? t("drop.titleMore") : t("drop.title")}</p>
        <p className="drop-hint">{t("drop.hint")}</p>
      </div>
      <Button variant={working ? "secondary" : "primary"} size={working ? "md" : "lg"} icon={<IconUpload size={18} />} onClick={() => inputRef.current?.click()}>
        {t("drop.choose")}
      </Button>
      <input ref={inputRef} type="file" multiple accept={ACCEPT} hidden data-testid="file-input" onChange={(e) => e.target.files && (void addFiles(e.target.files), (e.target.value = ""))} />
    </div>
  );

  return (
    <Shell>
      {!working ? (
        <section className="studio-hero" aria-labelledby="studio-title">
          <div className="hero-copy">
            <h1 id="studio-title" className="studio-title">
              <Phrase>{t("hero.title")}</Phrase>
            </h1>
            <p className="studio-sub">{t("hero.sub")}</p>
            {dropZone}
            <a className="sample-link" href="/sample/" target="_blank" rel="noopener" data-testid="sample-link">
              {t("hero.sample")} →
            </a>
            <p className="pricing-strip" data-testid="pricing-strip">
              {t("hero.pricing")} · <Link to="/pricing">{t("legal.link.pricing")}</Link>
            </p>
            <ul className="trust-strip" aria-label={t("trust.aria")}>
              {TRUST.map((k) => (
                <li key={k} title={t(`trust.${k}Body`)}>
                  <IconCheck size={14} aria-hidden="true" />
                  {t(`trust.${k}`)}
                </li>
              ))}
            </ul>
          </div>
          <HeroStory />
        </section>
      ) : (
        <header className="studio-compact">
          <h1 id="studio-title" className="studio-compact-title">
            {t("studio.compactTitle")}
          </h1>
          {dropZone}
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

            <section aria-labelledby="mode-title">
              <h2 id="mode-title" className="section-title">
                {t("studio.modeTitle")}
              </h2>
              <div className="mode-cards" role="radiogroup" aria-label={t("modes.groupAria")}>
                {MODES.map((m) => {
                  const on = mode === m.value && !byoai;
                  return (
                    <label key={m.value} className={`mode-card mode-${m.value}${on ? " is-on" : ""}`}>
                      <input type="radio" name="mode" value={m.value} checked={on} onChange={() => (setMode(m.value), setByoai(false))} />
                      <span className="mode-thumb" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span className="mode-title">
                        {t(`modes.${m.value}.title`)}
                        {m.recommended && <Badge tone="vermilion">{t("modes.recommended")}</Badge>}
                        {on && <IconCheck size={16} className="mode-check" aria-hidden="true" />}
                      </span>
                      <span className="mode-body">{t(`modes.${m.value}.body`)}</span>
                    </label>
                  );
                })}
              </div>
            </section>

            {mode !== "transcript" && !byoai && (
              <section aria-labelledby="craft-title" className="craft">
                <h2 id="craft-title" className="section-title">
                  {t("craft.title")}
                </h2>
                <div className="craft-options" role="radiogroup" aria-label={t("craft.aria")}>
                  {(["clean", "crafted"] as const).map((c) => (
                    <label key={c} className={`craft-option${options.craftLevel === c ? " is-on" : ""}`} data-testid={`craft-${c}`}>
                      <input type="radio" name="craft" value={c} checked={options.craftLevel === c} onChange={() => setOptions({ ...options, craftLevel: c })} />
                      <span className="craft-name">{t(`craft.${c}`)}</span>
                      <span className="craft-body">{t(`craft.${c}Body`)}</span>
                    </label>
                  ))}
                </div>
              </section>
            )}

            <section className="disclosure">
              <button className="disclosure-toggle" aria-expanded={contextOpen} onClick={() => setContextOpen((v) => !v)}>
                <IconChevronDown size={18} className="chev" />
                {t("studio.contextToggle")}
              </button>
              {contextOpen && (
                <div className="disclosure-body context-grid">
                  <TextInput label={t("context.eventTitle")} placeholder={t("context.eventTitlePh")} value={context.title} maxLength={120} onChange={(e) => setContext({ ...context, title: e.target.value })} />
                  <TextInput label={t("context.date")} type="date" value={context.eventDate ?? ""} onChange={(e) => setContext({ ...context, eventDate: e.target.value || undefined })} />
                  <TextInput label={t("context.speakers")} placeholder={t("context.speakersPh")} hint={t("context.speakersHint")} value={context.speakers} maxLength={400} onChange={(e) => setContext({ ...context, speakers: e.target.value })} />
                  <TextArea label={t("context.terms")} placeholder={t("context.termsPh")} hint={t("context.termsHint")} value={context.terms} maxLength={2000} rows={2} onChange={(e) => setContext({ ...context, terms: e.target.value })} />
                  <TextArea label={t("context.notes")} placeholder={t("context.notesPh")} value={context.notes} maxLength={6000} rows={3} onChange={(e) => setContext({ ...context, notes: e.target.value })} />
                </div>
              )}
            </section>

            <section className="disclosure">
              <button className="disclosure-toggle" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
                <IconChevronDown size={18} className="chev" />
                {t("studio.moreToggle")}
              </button>
              {moreOpen && (
                <div className="disclosure-body options-grid">
                  <Segmented label={t("options.depth")} value={options.depth} onChange={(v) => setOptions({ ...options, depth: v })} options={[{ value: "brief", label: t("options.depthBrief") }, { value: "standard", label: t("options.depthStandard") }, { value: "detailed", label: t("options.depthDetailed") }]} />
                  <Segmented label={t("options.charts")} value={options.chartDensity} onChange={(v) => setOptions({ ...options, chartDensity: v })} options={[{ value: "lean", label: t("options.chartsLean") }, { value: "balanced", label: t("options.chartsBalanced") }, { value: "rich", label: t("options.chartsRich") }]} />
                  <Segmented label={t("options.transcript")} value={options.attachTranscript ? "on" : "off"} onChange={(v) => setOptions({ ...options, attachTranscript: v === "on" })} options={onOff} />
                  <Segmented label={t("options.slides")} value={options.useSlides ? "on" : "off"} onChange={(v) => setOptions({ ...options, useSlides: v === "on" })} options={onOff} />
                  <Segmented label={t("options.language")} value={options.language} onChange={(v) => setOptions({ ...options, language: v })} options={[{ value: "zh-TW", label: t("options.langZh") }, { value: "en", label: t("options.langEn") }, { value: "auto", label: t("options.langAuto") }]} />
                  <Segmented label={t("options.enhance")} value={options.enhanceAudio ? "on" : "off"} onChange={(v) => setOptions({ ...options, enhanceAudio: v === "on" })} options={[{ value: "on", label: t("options.enhanceOn") }, { value: "off", label: t("options.enhanceOff") }]} />
                  <Segmented label={t("options.host")} value={options.host ? "on" : "off"} onChange={(v) => setOptions({ ...options, host: v === "on" })} options={[{ value: "off", label: t("options.hostOff") }, { value: "on", label: t("options.hostOn") }]} />
                  <label className={`byoai${byoai ? " is-on" : ""}`}>
                    <input type="checkbox" checked={byoai} onChange={(e) => setByoai(e.target.checked)} />
                    <IconPackage size={22} />
                    <span>
                      <strong>{t("options.byoaiTitle")}</strong>
                      <span className="muted">{t("options.byoaiBody")}</span>
                    </span>
                  </label>
                </div>
              )}
            </section>
          </div>

          <aside className="studio-side" aria-label={t("studio.optionsAria")}>
            <div className="side-card">
              <h2 className="section-title">{t("studio.costTitle")}</h2>
              {quote && audioDone ? <QuoteLedger quote={quote} rate={me?.usdTwdRate ?? 32} transcriptMode={mode === "transcript" && !byoai} /> : <p className="muted">{t("studio.costPending")}</p>}
              {quote && audioDone && (
                <div className="pay">
                  {previewOk || me?.user ? (
                    <div className="pay-choice" role="radiogroup" aria-label={t("pay.methodAria")}>
                      {previewOk && (
                        <label className={payment === "preview" ? "is-on" : ""} data-testid="pay-preview">
                          <input type="radio" name="pay" checked={payment === "preview"} onChange={() => setPayment("preview")} />
                          <span>
                            {t("pay.preview")} <small>{t("pay.previewShort")}</small>
                          </span>
                        </label>
                      )}
                      {me?.user && (
                      <label className={payment === "wallet" ? "is-on" : ""} data-testid="pay-wallet">
                        <input type="radio" name="pay" checked={payment === "wallet"} disabled={balance < quote.capMicros} onChange={() => setPayment("wallet")} />
                        <span>
                          {t("pay.wallet")} <span className="mono">{formatUsd(balance)}</span>
                          {balance < quote.capMicros && <small>{t("pay.walletShort")}</small>}
                        </span>
                      </label>
                      )}
                      <label className={payment === "checkout" ? "is-on" : ""} data-testid="pay-checkout">
                        <input type="radio" name="pay" checked={payment === "checkout"} onChange={() => setPayment("checkout")} />
                        <span>
                          {t("pay.checkout")} <span className="mono">{quote.pay ? formatPayAmount(quote.pay.currency, quote.pay.amount) : formatUsd(quote.stripe.checkoutCents * 10_000)}</span>
                        </span>
                      </label>
                    </div>
                  ) : null}
                  {payment === "checkout" && (quote.pay?.belowFloor ?? quote.stripe.belowFloor) && !paymentsOff && (
                    <p className="pay-line">{t("pay.minShort", { min: quote.pay ? formatPayAmount(quote.pay.currency, quote.pay.floor) : "US$0.50" })}</p>
                  )}
                  {!previewOk && preview?.reason && preview.reason !== "byoai" && <p className="pay-line">{t(`pay.previewOff.${preview.reason}`)}</p>}
                  {paymentsOff && (
                    <p className="alert alert-info" role="note" data-testid="payments-off">
                      {t("unavailable.payments")}
                    </p>
                  )}
                  <Button variant="primary" size="lg" className="start-btn" loading={starting} disabled={!audioDone || busy || paymentsOff} onClick={() => void start(payment)} data-testid="start-job">
                    {busy ? t("studio.waitUploads") : payment === "preview" ? t("studio.startPreview") : payment === "wallet" ? t("studio.startWallet") : t("studio.startCheckout")}
                  </Button>
                  {twd && payment !== "wallet" && (
                    <ul className="pay-methods" aria-label={t("pay.methodsAria")}>
                      {[...(me?.features.payMethods ?? ["card"]).map((m) => (m === "card" ? t("pay.card") : m === "atm" ? "ATM" : m)), t("pay.newebpay")].map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  )}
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
