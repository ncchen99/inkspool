import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Moku, type MokuState } from "../components/mascot/Moku";
import { Shell } from "../components/Shell";
import { QuoteLedger } from "../components/CostLedger";
import { Badge, Button, CropMarks, Segmented, TextArea, TextInput, useToast } from "../components/ui";
import { IconAlert, IconAudio, IconCheck, IconChevronDown, IconClose, IconImage, IconPackage, IconShield, IconSlides, IconUpload } from "../components/icons";
import { api, ApiError, errorMessage } from "../lib/api";
import { classify, previewDuration, renderPdfPages, resizeImage, uploadBlob } from "../lib/upload";
import { enhanceAudioFile } from "../lib/audioEnhance";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { formatBytes, formatDuration, KIND_RULES } from "../../shared/files";
import { formatUsd, type Mode, type Quote } from "../../shared/pricing";
import { DEFAULT_JOB_OPTIONS, EMPTY_CONTEXT, type JobContext, type JobDTO, type JobOptions, type UploadKind } from "../../shared/types";

type ItemState = "preparing" | "uploading" | "done" | "error";

interface Item {
  key: string;
  name: string;
  kind: UploadKind;
  size: number;
  state: ItemState;
  progress: number;
  durationMs: number | null;
  detail: string | null;
  uploadId: string | null;
  file?: File;
  error?: string;
  /** Audio Health badge text */
  health?: { tone: "sage" | "amber" | "ink"; text: string };
}

const MODES: { value: Mode; title: string; body: string; recommended?: boolean }[] = [
  { value: "editorial", title: "精美圖文紀錄", body: "三十秒重點、依主題分章、互動圖表，照片和簡報放進對應段落，決定和待辦一目了然。", recommended: true },
  { value: "minutes", title: "詳細會議紀錄", body: "依主題整理的完整紀錄，標出講者和時間，保留重要原話、待辦和還沒決定的問題。" },
  { value: "transcript", title: "完整逐字稿", body: "兩個引擎交叉比對過的逐字稿，分講者、附時間，聽不清楚的地方會標出來。" },
];

const ACCEPT = [...KIND_RULES.audio.extensions, ...KIND_RULES.slides.extensions, ...KIND_RULES.photo.extensions].map((e) => `.${e}`).join(",");

const KIND_ICON = { audio: IconAudio, slides: IconSlides, photo: IconImage, slide_image: IconSlides } as const;

export function Studio() {
  const { me, refresh } = useSession();
  const { navigate } = useRouter();
  const toast = useToast();
  const [job, setJob] = useState<JobDTO | null>(null);
  const jobRef = useRef<Promise<JobDTO> | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [mode, setMode] = useState<Mode>("editorial");
  const [byoai, setByoai] = useState(false);
  const [options, setOptions] = useState<JobOptions>(DEFAULT_JOB_OPTIONS);
  const [context, setContext] = useState<JobContext>(EMPTY_CONTEXT);
  const [moreOpen, setMoreOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [dragging, setDragging] = useState(false);
  const [starting, setStarting] = useState(false);
  const [paymentChoice, setPayment] = useState<"wallet" | "checkout" | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const enhanceRef = useRef(true);
  useEffect(() => {
    enhanceRef.current = options.enhanceAudio;
  }, [options.enhanceAudio]);
  const aborters = useRef(new Map<string, AbortController>());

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
        patch(key, { state: "error", error: errorMessage(e) });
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
          toast({ tone: "error", text: `${file.name}：${c.problem}` });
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
            patch(key, { detail: "分析音訊中…" });
            void enhanceAudioFile(file, preview).then((r) => {
              if (r.kind === "enhanced") {
                patch(key, { name: r.filename, size: r.blob.size, durationMs: r.durationMs, detail: null, health: { tone: r.before.health === "ok" ? "sage" : "amber", text: r.note } });
                void uploadOne(key, kind, r.filename, r.blob);
              } else {
                patch(key, { detail: null, health: { tone: "ink", text: r.reason } });
                void uploadOne(key, kind, file.name, file);
              }
            });
          }
        } else if (kind === "photo") {
          patch(key, { detail: "壓縮中…" });
          try {
            const { blob, ext } = await resizeImage(file);
            patch(key, { size: blob.size, detail: `已壓縮（原本 ${formatBytes(file.size)}）` });
            void uploadOne(key, kind, file.name.replace(/\.[^.]+$/, `.${ext}`), blob);
          } catch {
            void uploadOne(key, kind, file.name, file);
          }
        } else {
          void uploadOne(key, kind, file.name, file).then(async (up) => {
            if (!up || !/\.pdf$/i.test(file.name)) return;
            try {
              patch(key, { detail: "產生簡報頁面圖片…" });
              const pages = await renderPdfPages(file, 40, 1400, (n, t) => patch(key, { detail: `產生簡報頁面圖片 ${n}/${t}` }));
              const j = await ensureJob();
              for (let i = 0; i < pages.length; i++) await uploadBlob(j.id, "slide_image", `${file.name.replace(/\.pdf$/i, "")}-p${String(i + 1).padStart(2, "0")}.webp`, pages[i]!, () => undefined);
              patch(key, { detail: `${pages.length} 頁圖片已附上` });
            } catch {
              patch(key, { detail: "只讀取文字（這份 PDF 無法產生頁面圖片）" });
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
    const t = setTimeout(async () => {
      try {
        await api(`/api/jobs/${job.id}`, { method: "PATCH", json: { mode, byoai, options, context } });
        const q = await api<{ quote: Quote }>(`/api/jobs/${job.id}/quote`);
        setQuote(q.quote);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) return;
        toast({ tone: "error", text: errorMessage(e) });
      }
    }, 350);
    return () => clearTimeout(t);
  }, [job, mode, byoai, options, context, uploadedCount, toast]);

  const balance = me?.user?.walletBalanceMicros ?? 0;
  const walletOk = !!(quote && me?.user && balance >= quote.capMicros);
  const payment: "wallet" | "checkout" = walletOk ? (paymentChoice ?? "wallet") : "checkout";

  const hasAudio = items.some((i) => i.kind === "audio");
  const busy = items.some((i) => i.state === "uploading" || i.state === "preparing");
  const audioDone = items.some((i) => i.kind === "audio" && i.state === "done");
  const totalAudioMs = items.filter((i) => i.kind === "audio").reduce((a, i) => a + (i.durationMs ?? 0), 0);
  const mokuState: MokuState = dragging ? "listening" : busy ? "listening" : items.some((i) => i.state === "error") ? "error" : audioDone ? "ready" : "idle";

  const start = async (method: "wallet" | "checkout") => {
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
      toast({ tone: "error", text: errorMessage(e) });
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

  return (
    <Shell>
      <section className="studio-hero" aria-labelledby="studio-title">
        <h1 id="studio-title" className="studio-title">
          把錄音與簡報，壓成值得分享的精美紀錄。
        </h1>
        <p className="studio-sub">不用註冊。丟進錄音，選一種版型，墨軸用兩個轉錄引擎交叉比對，排成可以離線保存的網頁。隨用隨付，原始音檔處理完立即刪除。</p>
      </section>

      <div
        className={`drop-plate${dragging ? " is-dragging" : ""}${items.length ? " has-files" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <CropMarks active={dragging || items.length === 0} />
        <Moku state={mokuState} size={items.length ? 84 : 132} decorative />
        <div className="drop-copy">
          <p className="drop-title">{dragging ? "放開，Moku 接住了" : items.length ? "再加錄音、簡報或照片" : "把錄音拖進來"}</p>
          <p className="drop-hint">錄音（MP3、M4A、WAV、OGG、WEBM、FLAC，可多個）・簡報（PDF、PPTX）・照片（JPG、PNG、WEBP）</p>
        </div>
        <Button variant={items.length ? "secondary" : "primary"} size={items.length ? "md" : "lg"} icon={<IconUpload size={18} />} onClick={() => inputRef.current?.click()}>
          選擇檔案
        </Button>
        <input ref={inputRef} type="file" multiple accept={ACCEPT} hidden data-testid="file-input" onChange={(e) => e.target.files && (void addFiles(e.target.files), (e.target.value = ""))} />
      </div>

      {items.length > 0 && (
        <div className="studio-work">
          <div className="studio-main">
            <section aria-labelledby="files-title" className="files">
              <h2 id="files-title" className="section-title">
                檔案
                {totalAudioMs > 0 && <span className="section-meta mono">錄音共 {formatDuration(totalAudioMs)}</span>}
              </h2>
              {!hasAudio && (
                <p className="alert" role="note">
                  <IconAlert size={18} /> 還需要至少一個錄音檔。
                </p>
              )}
              {(["audio", "slides", "photo"] as const).map((g) =>
                grouped[g].length ? (
                  <ul key={g} className="file-list" aria-label={KIND_RULES[g].label}>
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
                              {i.detail && <span>{i.detail}</span>}
                              {i.error && <span className="file-error">{i.error}</span>}
                            </span>
                            {i.health && (
                              <span className={`health health-${i.health.tone}`} data-testid="audio-health">
                                {i.health.text}
                              </span>
                            )}
                            {(i.state === "uploading" || i.state === "preparing") && (
                              <span className="file-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(i.progress * 100)} aria-label={`${i.name} 上傳進度`}>
                                <span style={{ transform: `scaleX(${i.progress})` }} />
                              </span>
                            )}
                          </div>
                          <span className="file-state">
                            {i.state === "done" ? <IconCheck size={18} aria-label="上傳完成" /> : i.state === "uploading" ? <span className="mono">{Math.round(i.progress * 100)}%</span> : null}
                            {i.state === "error" && i.file && (
                              <Button size="sm" variant="quiet" onClick={() => void uploadOne(i.key, i.kind, i.name, i.file!)}>
                                重試
                              </Button>
                            )}
                          </span>
                          <button className="icon-btn" onClick={() => void remove(i)} aria-label={`移除 ${i.name}`}>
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
                想要哪一種記錄？
              </h2>
              <div className="mode-cards" role="radiogroup" aria-label="記錄版型">
                {MODES.map((m) => (
                  <label key={m.value} className={`mode-card${mode === m.value && !byoai ? " is-on" : ""}`}>
                    <input type="radio" name="mode" value={m.value} checked={mode === m.value && !byoai} onChange={() => (setMode(m.value), setByoai(false))} />
                    <CropMarks active={mode === m.value && !byoai} />
                    <span className="mode-title">
                      {m.title}
                      {m.recommended && <Badge tone="vermilion">推薦</Badge>}
                    </span>
                    <span className="mode-body">{m.body}</span>
                  </label>
                ))}
              </div>
            </section>

            <section className="disclosure">
              <button className="disclosure-toggle" aria-expanded={contextOpen} onClick={() => setContextOpen((v) => !v)}>
                <IconChevronDown size={18} className="chev" />
                活動資訊（選填，填了會更準）
              </button>
              {contextOpen && (
                <div className="disclosure-body context-grid">
                  <TextInput label="活動名稱" placeholder="例如：科技讀書會第三次聚會" value={context.title} maxLength={120} onChange={(e) => setContext({ ...context, title: e.target.value })} />
                  <TextInput label="日期" type="date" value={context.eventDate ?? ""} onChange={(e) => setContext({ ...context, eventDate: e.target.value || undefined })} />
                  <TextInput label="講者" placeholder="1=方方, 2=念誠" hint="依出場順序對應，不確定可以留空" value={context.speakers} maxLength={400} onChange={(e) => setContext({ ...context, speakers: e.target.value })} />
                  <TextArea label="專有名詞" placeholder="人名、產品名、英文術語，用逗號分開" hint="轉錄引擎會照這個寫法辨識" value={context.terms} maxLength={2000} rows={2} onChange={(e) => setContext({ ...context, terms: e.target.value })} />
                  <TextArea label="補充說明" placeholder="錄音裡沒提到、但寫記錄時要知道的事" value={context.notes} maxLength={6000} rows={3} onChange={(e) => setContext({ ...context, notes: e.target.value })} />
                </div>
              )}
            </section>

            <section className="disclosure">
              <button className="disclosure-toggle" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
                <IconChevronDown size={18} className="chev" />
                更多選項
              </button>
              {moreOpen && (
                <div className="disclosure-body options-grid">
                  <Segmented label="篇幅" value={options.depth} onChange={(v) => setOptions({ ...options, depth: v })} options={[{ value: "brief", label: "簡要" }, { value: "standard", label: "標準" }, { value: "detailed", label: "詳盡" }]} />
                  <Segmented label="圖表" value={options.chartDensity} onChange={(v) => setOptions({ ...options, chartDensity: v })} options={[{ value: "lean", label: "精簡" }, { value: "balanced", label: "平衡" }, { value: "rich", label: "豐富圖表" }]} />
                  <Segmented label="附上完整逐字稿" value={options.attachTranscript ? "on" : "off"} onChange={(v) => setOptions({ ...options, attachTranscript: v === "on" })} options={[{ value: "on", label: "開" }, { value: "off", label: "關" }]} />
                  <Segmented label="引用簡報與照片" value={options.useSlides ? "on" : "off"} onChange={(v) => setOptions({ ...options, useSlides: v === "on" })} options={[{ value: "on", label: "開" }, { value: "off", label: "關" }]} />
                  <Segmented label="輸出語言" value={options.language} onChange={(v) => setOptions({ ...options, language: v })} options={[{ value: "zh-TW", label: "台灣繁體中文" }, { value: "en", label: "English" }, { value: "auto", label: "自動" }]} />
                  <Segmented label="人聲增強與降噪" value={options.enhanceAudio ? "on" : "off"} onChange={(v) => setOptions({ ...options, enhanceAudio: v === "on" })} options={[{ value: "on", label: "開（建議）" }, { value: "off", label: "關（已處理過的錄音）" }]} />
                  <Segmented label="完成後產生分享網址" value={options.host ? "on" : "off"} onChange={(v) => setOptions({ ...options, host: v === "on" })} options={[{ value: "off", label: "不用" }, { value: "on", label: "要（US$0.01）" }]} />
                  <label className={`byoai${byoai ? " is-on" : ""}`}>
                    <input type="checkbox" checked={byoai} onChange={(e) => setByoai(e.target.checked)} />
                    <IconPackage size={22} />
                    <span>
                      <strong>自行使用 AI（素材包）</strong>
                      <span className="muted">已經訂閱 Claude 或 ChatGPT？只跑雙引擎轉錄和比對，下載逐字稿、比對報告、簡報文字、照片和調好的提示詞，自己貼給 AI 排版。不收 Claude 費用。</span>
                    </span>
                  </label>
                </div>
              )}
            </section>
          </div>

          <aside className="studio-side" aria-label="費用與開始">
            <div className="side-card">
              <h2 className="section-title">費用</h2>
              {quote && audioDone ? (
                <QuoteLedger quote={quote} rate={me?.usdTwdRate ?? 32} />
              ) : (
                <p className="muted">上傳完錄音後會顯示逐項費用。</p>
              )}
              {quote && audioDone && (
                <div className="pay">
                  {me?.user ? (
                    <div className="pay-choice" role="radiogroup" aria-label="付款方式">
                      <label className={payment === "wallet" ? "is-on" : ""}>
                        <input type="radio" name="pay" checked={payment === "wallet"} disabled={balance < quote.capMicros} onChange={() => setPayment("wallet")} />
                        <span>
                          錢包 <span className="mono">{formatUsd(balance)}</span>
                          {balance < quote.capMicros && <small>餘額不足</small>}
                        </span>
                      </label>
                      <label className={payment === "checkout" ? "is-on" : ""}>
                        <input type="radio" name="pay" checked={payment === "checkout"} onChange={() => setPayment("checkout")} />
                        <span>
                          單次付款 <span className="mono">{formatUsd(quote.stripe.checkoutCents * 10_000)}</span>
                        </span>
                      </label>
                    </div>
                  ) : null}
                  {payment === "checkout" && quote.stripe.belowFloor && (
                    <div className="floor-note">
                      <p>
                        這份最多 {formatUsd(quote.capMicros)}，但 Stripe 每筆刷卡有固定手續費，單次最低收 <strong>US$0.50</strong>。
                      </p>
                      <p>{me?.user ? <Link to="/wallet?return=/">改成儲值 US$3 到錢包</Link> : <Link to="/login?redirect=/wallet">登入後儲值 US$3</Link>}，之後每次只扣實際金額，不會過期。</p>
                    </div>
                  )}
                  <Button variant="primary" size="lg" className="start-btn" loading={starting} disabled={!audioDone || busy} onClick={() => void start(payment)} data-testid="start-job">
                    {busy ? "等檔案上傳完…" : payment === "wallet" ? `從錢包預留並開始` : `付款並開始`}
                  </Button>
                  <p className="start-note">
                    <IconShield size={16} /> 原始錄音在轉錄完成後立即刪除，會顯示刪除時間。
                  </p>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {items.length === 0 && (
        <>
          <section className="process" aria-labelledby="process-title">
            <h2 id="process-title" className="sr-only">
              墨軸怎麼做
            </h2>
            <ol className="process-strip">
              <li>
                <span className="mono">01</span>
                <strong>雙引擎轉錄</strong>
                <span>Soniox 分講者、抓時間，Gemini 再轉一次當對照。</span>
              </li>
              <li>
                <span className="mono">02</span>
                <strong>刪除原始音檔</strong>
                <span>轉錄一完成就刪，記錄裡會寫刪除時間。</span>
              </li>
              <li>
                <span className="mono">03</span>
                <strong>交叉比對</strong>
                <span>人名、數字、英文對不上的地方列出來，不亂猜。</span>
              </li>
              <li>
                <span className="mono">04</span>
                <strong>排版繪圖</strong>
                <span>Claude 依主題分章，畫出有根據的圖，排成離線網頁。</span>
              </li>
            </ol>
          </section>
          <section className="promises" aria-labelledby="promise-title">
            <h2 id="promise-title" className="promises-title">
              四個承諾
            </h2>
            <dl className="promise-list">
              <div>
                <dt>記錄屬於你</dt>
                <dd>下載的 HTML 不需要網路也能打開，隨時一鍵匯出全部記錄。</dd>
              </div>
              <div>
                <dt>用多少付多少</dt>
                <dd>逐項列出轉錄、排版的實際成本，加每份 US$0.10 維運支持費。沒有訂閱，不會自動續費。</dd>
              </div>
              <div>
                <dt>先報上限，跑完只收實際金額</dt>
                <dd>開始前就知道最多多少錢。沒有完成的工作不收費。</dd>
              </div>
              <div>
                <dt>錄音不留</dt>
                <dd>原始音檔轉錄完立即刪除並驗證，分享頁和你的帳號完全隔離。</dd>
              </div>
            </dl>
          </section>
        </>
      )}
    </Shell>
  );
}
