import { blueprintTailGap } from "../generation/blueprint";
import { artDirectionWarnings } from "../generation/recordCss";
import { config, ConfigError, type Env } from "../../env";
import { finalize, maxTokensFor, type LineItem, usesWriter, writerTokens, type ActualUsage, type Mode, type Quote, blueprintTokens, type QuoteInput, type WriterTask } from "../../../shared/pricing";
import type { JobContext, JobOptions, JobStatus, UploadKind } from "../../../shared/types";
import { all, auditStmt, first, now, parseJson } from "../db";
import { reconcile, type DiscrepancyReport } from "../crossref/reconcile";
import { generator, manuscriptWriter, primaryProvider, secondaryProvider } from "../providers";
import type { WriterUsage } from "../generation/hybrid";
import { mergeTranscripts, parseSpeakerMap, parseTerms } from "../stt/segments";
import { autoTerms } from "../stt/autoTerms";
import { ProviderError, type AudioSource, type ProviderHandle, type STTProvider, type TranscribeOptions, type Transcript } from "../stt/types";
import { signUrlParams, randomId } from "../security/crypto";
import { log } from "../security/redact";
import { cleanText } from "../security/escape";
import { extractPdfText } from "../assets/pdf";
import { extractPptx } from "../assets/pptx";
import { bytesToBase64 } from "../assets/images";
import { readAll, putStreamMultipart, readRange } from "../storage/r2stream";
import { GenerationError, type GenerationImage, type GenerationInput, type ModelUsage } from "../generation/types";
import { sanitizeHtml } from "../generation/sanitize";
import { appendToArticle, transcriptArticle, transcriptDetails } from "../generation/transcriptHtml";
import { assignBlockIds } from "../editor/blocks";
import { providerDiagnostic } from "./diagnostics";
import { extractUrls, fetchReferences, referenceBlock } from "../assets/urlFetch";
import { parseUncertainEntities, spellingBlock, verifyEntities, type VerifiedSpelling, type VerifyUsage } from "../generation/verifyEntities";
import { ensureInitialRevision } from "../editor/revisions";
import { buildPackEntries, type PackMedia } from "../pack/byoai";
import { zipStream } from "../pack/zip";
import { keys, saveSource, writeStandalone, getRecordRow, type RecordSource } from "../records/store";
import { hostRecord } from "../records/hosting";
import { refundJob, settleJob } from "../billing/charges";
import { jobEvent, progress, transition } from "./state";

/** Durable step abstraction implemented by the Cloudflare Workflow and by the inline runner. */
export interface StepRunner {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>;
  sleep(name: string, ms: number): Promise<void>;
}

export class PipelineError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "PipelineError";
  }
}

interface JobRow {
  id: string;
  owner_type: "user" | "guest";
  owner_id: string;
  mode: Mode;
  byoai: number;
  options_json: string;
  context_json: string;
  status: JobStatus;
  quote_micros: number;
  quote_json: string | null;
  record_id: string | null;
  audio_deleted_at: number | null;
  /** duration the quote was computed from (container metadata, plausibility-floored) */
  audio_duration_ms: number;
  /** 1 = generate-then-pay preview (migration 0005) */
  preview?: number;
  created_at: number;
}

interface UploadRow {
  id: string;
  kind: UploadKind;
  filename: string;
  detected_type: string | null;
  content_type: string;
  size_bytes: number;
  r2_key: string;
  duration_ms: number | null;
  position: number;
  status: string;
}

const work = (jobId: string, name: string) => `work/${jobId}/${name}`;
const MAX_POLLS = 720;

function pollDelay(i: number, mock: boolean): number {
  if (mock) return 0;
  return i < 6 ? 10_000 : i < 30 ? 20_000 : 30_000;
}

async function putJson(env: Env, key: string, value: unknown) {
  await env.STORAGE.put(key, JSON.stringify(value), { httpMetadata: { contentType: "application/json" } });
}

async function getJson<T>(env: Env, key: string): Promise<T | null> {
  const obj = await env.STORAGE.get(key);
  return obj ? parseJson<T | null>(await obj.text(), null) : null;
}

async function loadJob(env: Env, jobId: string): Promise<JobRow> {
  const job = await first<JobRow>(env.DB, "SELECT * FROM jobs WHERE id = ?", jobId);
  if (!job) throw new PipelineError("job not found", "not_found", false);
  return job;
}

async function loadUploads(env: Env, jobId: string): Promise<UploadRow[]> {
  return all<UploadRow>(env.DB, "SELECT * FROM uploads WHERE job_id = ? AND status IN ('complete','deleted') ORDER BY kind, position, created_at", jobId);
}

async function audioSource(env: Env, up: UploadRow): Promise<AudioSource> {
  const cfg = config(env);
  let signedUrl: string | undefined;
  if (!cfg.mock && !cfg.insecureLocal) {
    const path = `/api/media/${up.id}`;
    const { exp, sig } = await signUrlParams(cfg.sessionSecret, path, 6 * 3600);
    signedUrl = new URL(`${path}?exp=${exp}&sig=${encodeURIComponent(sig)}`, cfg.appUrl).toString();
  }
  return {
    uploadId: up.id,
    filename: up.filename,
    mimeType: up.detected_type ?? up.content_type,
    sizeBytes: up.size_bytes,
    durationMs: up.duration_ms,
    signedUrl,
    open: async () => {
      const obj = await env.STORAGE.get(up.r2_key);
      if (!obj) throw new PipelineError("原始音檔已不存在", "audio_missing", false);
      return obj.body;
    },
    readRange: (offset, length) => readRange(env.STORAGE, up.r2_key, offset, length),
  };
}

function transcribeOptions(ctx: JobContext): TranscribeOptions {
  return {
    languageHints: ["zh", "en"],
    terms: parseTerms(ctx.terms),
    speakers: [...parseSpeakerMap(ctx.speakers).values()],
    topic: cleanText(ctx.title, 200),
  };
}

/** Run one engine over every audio file through submit → poll (durable sleeps) → collect → cleanup. */
async function transcribeAll(env: Env, step: StepRunner, jobId: string, role: "primary" | "secondary", provider: STTProvider, audio: UploadRow[], opts: TranscribeOptions): Promise<number> {
  const mock = config(env).mock;
  const handles: ProviderHandle[] = [];
  for (let n = 0; n < audio.length; n++) {
    handles[n] = await step.do(`${role}-submit-${n}`, async () => provider.submit(await audioSource(env, audio[n]!), opts));
  }
  let total = 0;
  for (let n = 0; n < audio.length; n++) {
    const h = handles[n]!;
    for (let i = 0; ; i++) {
      if (i >= MAX_POLLS) throw new PipelineError(`${role} transcription timed out`, "stt_timeout", false);
      const r = await step.do(`${role}-poll-${n}-${i}`, () => provider.poll(h));
      if (r.state === "ready") break;
      if (r.state === "error") throw new PipelineError(r.message, `${role}_stt_error`, r.retryable);
      await step.sleep(`${role}-wait-${n}-${i}`, pollDelay(i, mock));
    }
    total += await step.do(`${role}-collect-${n}`, async () => {
      const t = await provider.collect(h, await audioSource(env, audio[n]!), opts);
      await putJson(env, work(jobId, `${role}-${n}.json`), t);
      return t.durationMs;
    });
    await step.do(`${role}-cleanup-${n}`, async () => {
      await provider.cleanup(h).catch((e) => log("warn", "stt.cleanup_failed", { jobId, role, error: String(e) }));
      return true;
    });
    if (role === "primary") await progress(env.DB, jobId, 15 + (25 * (n + 1)) / audio.length, `主轉錄完成 ${n + 1}/${audio.length}`);
  }
  return total;
}

async function loadMerged(env: Env, jobId: string, role: "primary" | "secondary", count: number): Promise<Transcript | null> {
  const parts: Transcript[] = [];
  for (let n = 0; n < count; n++) {
    const t = await getJson<Transcript>(env, work(jobId, `${role}-${n}.json`));
    if (!t) return null;
    parts.push(t);
  }
  return mergeTranscripts(parts);
}

/** Delete every raw audio object, verify with head(), and record an auditable timestamp. */
export async function deleteAudio(env: Env, jobId: string): Promise<{ keys: string[]; verifiedAt: number }> {
  const uploads = await all<{ id: string; r2_key: string; r2_upload_id: string | null; status: string }>(env.DB, "SELECT id, r2_key, r2_upload_id, status FROM uploads WHERE job_id = ? AND kind = 'audio'", jobId);
  const keysToDelete = uploads.map((u) => u.r2_key);
  for (const u of uploads) {
    if (u.status === "uploading" && u.r2_upload_id) await env.STORAGE.resumeMultipartUpload(u.r2_key, u.r2_upload_id).abort().catch(() => undefined);
  }
  if (keysToDelete.length) await env.STORAGE.delete(keysToDelete);
  for (const k of keysToDelete) {
    if (await env.STORAGE.head(k)) throw new PipelineError(`audio object still present: ${k}`, "delete_unverified", true);
  }
  const verifiedAt = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE uploads SET status = 'deleted', deleted_at = ? WHERE job_id = ? AND kind = 'audio'").bind(verifiedAt, jobId),
    env.DB.prepare("UPDATE jobs SET audio_deleted_at = ?, updated_at = ? WHERE id = ?").bind(verifiedAt, verifiedAt, jobId),
    auditStmt(env.DB, { actorType: "system", action: "audio.deleted", targetType: "job", targetId: jobId, meta: { keys: keysToDelete, verifiedAt, verified: true } }),
  ]);
  return { keys: keysToDelete, verifiedAt };
}

interface AssetManifest {
  slidesMarkdown: string | null;
  slidePages: number;
  /** id → {key, mime, kind, label} */
  assets: Record<string, { key: string; mime: string; kind: GenerationImage["kind"]; label: string }>;
}

async function copyObject(env: Env, from: string, to: string, mime: string): Promise<boolean> {
  const obj = await env.STORAGE.get(from);
  if (!obj) return false;
  await env.STORAGE.put(to, obj.body, { httpMetadata: { contentType: mime } });
  return true;
}

/** Largest PDF whose text the Worker extracts (bigger decks rely on browser-rendered page images). */
export const PDF_TEXT_MAX_BYTES = 32 * 1024 * 1024;

/** Slide text for term inference only (small decks; the full extraction runs later in "assets"). */
const TERMS_PDF_MAX_BYTES = 8 * 1024 * 1024;
async function slidesTextForTerms(env: Env, uploads: UploadRow[]): Promise<string | null> {
  const parts: string[] = [];
  for (const up of uploads.filter((u) => u.kind === "slides")) {
    try {
      const obj = await env.STORAGE.get(up.r2_key);
      if (!obj) continue;
      if (up.detected_type === "application/pdf") {
        if (obj.size > TERMS_PDF_MAX_BYTES) {
          await obj.body.cancel();
          continue;
        }
        const pdf = await extractPdfText(await readAll(obj.body, TERMS_PDF_MAX_BYTES));
        parts.push(...pdf.pages.map((p) => p.text));
      } else {
        const deck = await extractPptx(obj.body);
        parts.push(...deck.slides.map((x) => [x.title, x.text, x.notes].filter(Boolean).join("\n")));
      }
    } catch {
      // unreadable deck: the assets step reports it; terms just come from the file names
    }
  }
  return parts.length ? parts.join("\n") : null;
}

async function extractAssets(env: Env, jobId: string, recordId: string, uploads: UploadRow[]): Promise<AssetManifest> {
  const manifest: AssetManifest = { slidesMarkdown: null, slidePages: 0, assets: {} };
  const md: string[] = [];
  let pptxMedia = 0;
  for (const up of uploads.filter((u) => u.kind === "slides")) {
    const obj = await env.STORAGE.get(up.r2_key);
    if (!obj) continue;
    try {
      if (up.detected_type === "application/pdf") {
        // pdf.js keeps its own structures beside the buffer; past ~32 MB that risks the 128 MB isolate.
        // The browser already attached rendered page images, so skip server-side text for huge PDFs.
        if (obj.size > PDF_TEXT_MAX_BYTES) {
          await obj.body.cancel();
          await jobEvent(env.DB, jobId, "assets", `簡報 ${up.filename} 太大，只使用頁面圖片（不讀取文字）`);
          continue;
        }
        const pdf = await extractPdfText(await readAll(obj.body, PDF_TEXT_MAX_BYTES));
        manifest.slidePages += pdf.totalPages;
        md.push(`# ${up.filename}`, "");
        for (const p of pdf.pages) md.push(`## 第 ${p.index} 頁`, "", p.text || "（這頁沒有文字）", "");
      } else {
        const deck = await extractPptx(obj.body);
        manifest.slidePages += deck.slides.length;
        md.push(`# ${up.filename}`, "");
        for (const s of deck.slides) {
          md.push(`## 第 ${s.index} 頁${s.title ? `：${s.title}` : ""}`, "", s.text || "（這頁沒有文字）");
          if (s.notes) md.push("", `講者備註：${s.notes}`);
          md.push("");
        }
        for (const m of deck.media.slice(0, 30)) {
          const id = `m${++pptxMedia}`;
          const ext = m.mime === "image/png" ? "png" : m.mime === "image/webp" ? "webp" : "jpg";
          const key = keys.asset(recordId, id, ext);
          await env.STORAGE.put(key, m.bytes, { httpMetadata: { contentType: m.mime } });
          const slide = deck.slides.find((s) => s.images.includes(m.path));
          manifest.assets[id] = { key, mime: m.mime, kind: "pptx_media", label: `簡報圖片${slide ? `（第 ${slide.index} 頁${slide.title ? `「${slide.title}」` : ""}）` : ""}` };
        }
        for (const w of deck.warnings) await jobEvent(env.DB, jobId, "assets", w);
      }
    } catch (err) {
      await jobEvent(env.DB, jobId, "assets", `簡報 ${up.filename} 無法讀取：${err instanceof Error ? err.message : "格式錯誤"}`);
    }
  }
  if (md.length) manifest.slidesMarkdown = md.join("\n");
  let s = 0;
  let p = 0;
  for (const up of uploads.filter((u) => u.kind === "slide_image" || u.kind === "photo")) {
    const isSlide = up.kind === "slide_image";
    const id = isSlide ? `s${++s}` : `p${++p}`;
    const mime = up.detected_type ?? up.content_type;
    const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
    const key = keys.asset(recordId, id, ext);
    if (await copyObject(env, up.r2_key, key, mime)) {
      manifest.assets[id] = { key, mime, kind: isSlide ? "slide_image" : "photo", label: isSlide ? `簡報第 ${s} 頁` : `活動照片 ${p}（${cleanText(up.filename, 60)}）` };
    }
  }
  return manifest;
}

/** Raw image bytes sent to Claude per job. Base64 adds a third, and the SDK serialises the body again. */
export const CLAUDE_IMAGE_BUDGET_BYTES = 18 * 1024 * 1024;
const CLAUDE_IMAGE_MAX_BYTES = 4.5 * 1024 * 1024;

/**
 * Pick images for Claude within a total byte budget, checking sizes with `head()` before reading, so
 * the Worker never holds more than ~24 MB of base64 at once (24 × 4.5 MB images used to mean ~144 MB).
 */
export function pickWithinBudget<T extends { size: number }>(items: T[], budget = CLAUDE_IMAGE_BUDGET_BYTES, maxEach = CLAUDE_IMAGE_MAX_BYTES, maxCount = 24): T[] {
  const out: T[] = [];
  let used = 0;
  for (const it of items) {
    if (out.length >= maxCount) break;
    if (it.size > maxEach || used + it.size > budget) continue;
    used += it.size;
    out.push(it);
  }
  return out;
}

async function imagesForClaude(env: Env, manifest: AssetManifest, useSlides: boolean): Promise<GenerationImage[]> {
  const entries = Object.entries(manifest.assets).filter(([, a]) => useSlides || a.kind === "photo");
  // photos first (they matter most to the narrative), then slides in order
  entries.sort(([, x], [, y]) => Number(y.kind === "photo") - Number(x.kind === "photo"));
  const sized = (await Promise.all(entries.slice(0, 60).map(async ([id, a]) => ({ id, a, size: (await env.STORAGE.head(a.key))?.size ?? Infinity })))).filter((x) => Number.isFinite(x.size));
  const picked = pickWithinBudget(sized);
  const out: GenerationImage[] = [];
  for (let i = 0; i < picked.length; i += 6) {
    // fetch in parallel batches of 6 (was one R2 round trip at a time)
    const batch = await Promise.all(
      picked.slice(i, i + 6).map(async ({ id, a }) => {
        const obj = await env.STORAGE.get(a.key);
        return obj ? { id, kind: a.kind, label: a.label, mime: a.mime as GenerationImage["mime"], base64: bytesToBase64(await readAll(obj.body)) } : null;
      }),
    );
    for (const x of batch) if (x) out.push(x);
  }
  return out;
}

function userMessage(err: unknown): { code: string; message: string } {
  if (err instanceof GenerationError) {
    if (err.code === "refusal") return { code: "generation_refused", message: "Claude 拒絕處理這段內容。這次不收費。" };
    if (err.code === "truncated") return { code: "generation_truncated", message: "內容太長，排版沒有完成。試試把「篇幅」調成簡要，這次不收費。" };
    return { code: "generation_failed", message: "排版服務暫時出錯。這次不收費，可以再試一次。" };
  }
  if (err instanceof ProviderError) return { code: `${err.engine}_failed`, message: "轉錄服務沒有回應或無法處理這個音檔。這次不收費。" };
  if (err instanceof ConfigError) return { code: "config", message: "服務設定不完整，請聯絡管理員。這次不收費。" };
  if (err instanceof PipelineError) return { code: err.code, message: err.code === "audio_missing" ? "找不到上傳的音檔，請重新上傳。這次不收費。" : err.code === "duration_mismatch" ? "音檔實際長度和檔案標頭不符，已停止處理。這次不收費。" : "處理過程出錯，這次不收費。" };
  return { code: "internal", message: "處理過程出錯，這次不收費。" };
}

/**
 * The whole job, as durable steps. Order: start → dual transcription → delete audio (verified) →
 * cross-check → assets → generate (Claude / transcript / BYOAI pack) → settle exact cost → done.
 * Any failure: audio deleted, job failed, full refund.
 */
/** Real (transcribed) audio may exceed the quoted duration by 10% + 60 s before the job is stopped. */
export function exceedsQuotedDuration(transcribedMs: number, quotedMs: number | null): boolean {
  if (!quotedMs || quotedMs <= 0) return false;
  return transcribedMs > quotedMs * 1.1 + 60_000;
}

export async function runPipeline(env: Env, jobId: string, step: StepRunner): Promise<void> {
  try {
    const started = await step.do("start", async () => {
      const job = await loadJob(env, jobId);
      if (job.status === "queued") await transition(env.DB, jobId, "queued", "transcribing", undefined, { started_at: now(), attempts: 1 });
      else if (job.status !== "transcribing") return { skip: true, recordId: job.record_id ?? "" };
      const recordId = job.record_id ?? randomId("rec");
      await env.DB.prepare("UPDATE jobs SET record_id = ? WHERE id = ?").bind(recordId, jobId).run();
      return { skip: false, recordId };
    });
    if (started.skip) return;
    const recordId = started.recordId;
    const job = await loadJob(env, jobId);
    const options = parseJson<JobOptions>(job.options_json, {} as JobOptions);
    const context = parseJson<JobContext>(job.context_json, { title: "", speakers: "", terms: "", notes: "" });
    const uploads = await loadUploads(env, jobId);
    const audio = uploads.filter((u) => u.kind === "audio");
    if (audio.length === 0) throw new PipelineError("no audio", "no_audio", false);
    const opts = transcribeOptions(context);
    // Phase 17 §2.4: no glossary form — bias Soniox with names and jargon from the slides and file names
    opts.terms = await step.do("auto-terms", async () => autoTerms({ userTerms: opts.terms, slidesText: await slidesTextForTerms(env, uploads), filenames: uploads.map((u) => u.filename) }));

    const primary = primaryProvider(env);
    const transcribedMs = await transcribeAll(env, step, jobId, "primary", primary, audio, opts);
    // The quote came from container metadata. If the real audio is much longer (forged or broken
    // headers), stop before the secondary engine and Claude: the job fails and is fully refunded.
    if (exceedsQuotedDuration(transcribedMs, job.audio_duration_ms)) throw new PipelineError(`audio ${transcribedMs} ms vs quoted ${job.audio_duration_ms} ms`, "duration_mismatch", false);
    const secondary = secondaryProvider(env);
    let secondaryOk = false;
    if (secondary) {
      try {
        await transcribeAll(env, step, jobId, "secondary", secondary, audio, opts);
        secondaryOk = true;
      } catch (err) {
        log("warn", "secondary.failed", { jobId, error: String(err) });
        const diag = providerDiagnostic("secondary_stt", secondary.engine, err, config(env).geminiModel);
        await step.do("secondary-failed-note", async () => {
          await env.DB.batch([auditStmt(env.DB, { actorType: "system", action: "provider.failed", targetType: "job", targetId: jobId, meta: { ...diag } })]);
          await jobEvent(env.DB, jobId, "transcribing", "對照轉錄引擎沒有完成，這份記錄只根據主逐字稿，不收對照引擎的費用。");
          return true;
        });
      }
    }

    await step.do("delete-audio", async () => {
      const j = await loadJob(env, jobId);
      if (j.status === "transcribing") await transition(env.DB, jobId, "transcribing", "deleting_audio");
      const r = await deleteAudio(env, jobId);
      await transition(env.DB, jobId, "deleting_audio", "cross_checking", `原始音檔已刪除並確認（${r.keys.length} 個檔案）`);
      return r.verifiedAt;
    });

    const speakerNames = parseSpeakerMap(context.speakers);
    await step.do("crossref", async () => {
      const p = await loadMerged(env, jobId, "primary", audio.length);
      if (!p) throw new PipelineError("primary transcript missing", "transcript_missing", false);
      const s = secondaryOk ? await loadMerged(env, jobId, "secondary", audio.length) : null;
      const report = reconcile(p, s, { terms: opts.terms, speakerNames });
      await putJson(env, work(jobId, "report.json"), report);
      await progress(env.DB, jobId, 60, report.skippedReason ?? `比對完成：一致率 ${((report.agreement ?? 0) * 100).toFixed(1)}%，${report.counts.high} 處需要確認`);
      return report.items.length;
    });

    const manifest = await step.do("assets", async () => {
      const m = await extractAssets(env, jobId, recordId, uploads);
      await putJson(env, work(jobId, "assets.json"), m);
      return { count: Object.keys(m.assets).length };
    });
    void manifest;

    // Phase 22: reference pages pasted into the note line → text for the blueprint / writer, images for the designer
    await step.do("references", async () => {
      const urls = extractUrls(context.notes ?? "");
      if (!urls.length) return 0;
      if (config(env).mock) {
        await putJson(env, work(jobId, "references.json"), { block: "" });
        return 0;
      }
      const ref = await fetchReferences(context.notes, undefined, { geminiKey: env.GEMINI_API_KEY });
      const m = (await getJson<AssetManifest>(env, work(jobId, "assets.json")))!;
      let n = 0;
      for (const img of ref.images) {
        const id = `w${++n}`;
        const key = keys.asset(recordId, id, img.ext);
        await env.STORAGE.put(key, img.bytes, { httpMetadata: { contentType: img.mime } });
        m.assets[id] = { key, mime: img.mime, kind: "photo", label: `參考網頁圖片「${img.pageTitle.slice(0, 60)}」（不是活動照片；用的話圖說要註明來源 ${new URL(img.source).hostname}，連結 ${img.source}）` };
      }
      if (n) await putJson(env, work(jobId, "assets.json"), m);
      await putJson(env, work(jobId, "references.json"), { block: referenceBlock(ref.pages) });
      for (const note of ref.notes) await jobEvent(env.DB, jobId, "assets", note);
      if (ref.pages.length) await jobEvent(env.DB, jobId, "assets", `已讀取 ${ref.pages.length} 個參考網頁${n ? `、${n} 張圖片` : ""}`);
      return ref.pages.length;
    });

    const generated = await step.do("generate", async (): Promise<GenerationResult> => {
      const j = await loadJob(env, jobId);
      if (j.status === "cross_checking") await transition(env.DB, jobId, "cross_checking", "generating", j.byoai ? "整理素材包" : undefined);
      const existing = await getRecordRow(env, recordId);
      if (existing) return normaliseResult(await getJson<GenerationResult | ModelUsage[]>(env, work(jobId, "usage.json")));
      const p = (await loadMerged(env, jobId, "primary", audio.length))!;
      const s = secondaryOk ? await loadMerged(env, jobId, "secondary", audio.length) : null;
      const report = (await getJson<DiscrepancyReport>(env, work(jobId, "report.json")))!;
      const assets = (await getJson<AssetManifest>(env, work(jobId, "assets.json")))!;
      const result = await generateRecord(env, { job: j, recordId, options, context, primary: p, secondary: s, report, assets, speakerNames });
      await putJson(env, work(jobId, "usage.json"), result);
      return result;
    });

    await step.do("settle", async () => {
      const j = await loadJob(env, jobId);
      if (j.status !== "generating") return true;
      const p = await loadMerged(env, jobId, "primary", audio.length);
      const s = secondaryOk ? await loadMerged(env, jobId, "secondary", audio.length) : null;
      const q = parseJson<Quote | null>(j.quote_json, null);
      const result = normaliseResult(generated);
      const actual: ActualUsage = {
        sonioxDurationsMs: [p?.durationMs ?? 0],
        hosted: options.host,
        claude: result.claude.map((u) => ({ model: u.model, usage: u.usage })),
        ...(result.writer ? { writer: result.writer } : {}),
        ...(result.architect ? { architect: result.architect.map((u) => ({ model: u.model, usage: u.usage })) } : {}),
        ...(result.verify ? { verify: result.verify } : {}),
      };
      if (s?.usage.kind === "gemini") actual.gemini = { audioTokens: s.usage.audioTokens, textTokens: s.usage.textTokens, outputTokens: s.usage.outputTokens };
      else if (s && config(env).secondary === "deepgram") actual.deepgramDurationMs = s.durationMs;
      const receipt = finalize(actual, q?.capMicros ?? j.quote_micros, config(env).rates);
      const t = now();
      const costRows = receipt.lines.map((l) =>
        env.DB.prepare("INSERT INTO cost_events (id, job_id, item, quantity, unit, unit_cost_micros, amount_micros, meta_json, created_at) VALUES (?, ?, ?, 1, 'line', ?, ?, ?, ?)").bind(
          randomId("cost"),
          jobId,
          costEventItem(l.item, !!result.writer),
          l.amountMicros,
          l.amountMicros,
          JSON.stringify({ label: l.label, detail: l.detail }),
          t,
        ),
      );
      await env.DB.batch([...costRows, env.DB.prepare("UPDATE jobs SET receipt_json = ? WHERE id = ?").bind(JSON.stringify(receipt), jobId)]);
      await settleJob(env, jobId, receipt);
      await transition(env.DB, jobId, "generating", "completed", undefined, { completed_at: now(), progress: 100 });
      return true;
    });

    if (options.host) {
      await step.do("auto-host", async () => {
        const rec = await getRecordRow(env, recordId);
        if (rec && rec.kind === "html" && !rec.hosted_slug && rec.payment_status !== "unpaid") await hostRecord(env, rec, { visibility: "unlisted", actor: { type: "system", id: "pipeline" } }).catch((e) => log("warn", "autohost.failed", { jobId, error: String(e) }));
        return true;
      });
    }
    await step.do("cleanup-work", async () => {
      const listed = await env.STORAGE.list({ prefix: `work/${jobId}/` });
      if (listed.objects.length) await env.STORAGE.delete(listed.objects.map((o) => o.key));
      return true;
    });
  } catch (err) {
    log("error", "pipeline.failed", { jobId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
    const { code, message } = userMessage(err);
    await step.do("fail", async () => {
      await failJob(env, jobId, code, message);
      return true;
    });
  }
}

export async function failJob(env: Env, jobId: string, code: string, message: string): Promise<void> {
  const job = await first<{ status: JobStatus; audio_deleted_at: number | null }>(env.DB, "SELECT status, audio_deleted_at FROM jobs WHERE id = ?", jobId);
  if (!job || job.status === "completed" || job.status === "failed" || job.status === "cancelled") return;
  if (!job.audio_deleted_at) await deleteAudio(env, jobId).catch((e) => log("error", "audio.delete_failed", { jobId, error: String(e) }));
  await transition(env.DB, jobId, job.status, "failed", message, { error_code: code, error_message: message });
  await refundJob(env, jobId, code);
  const listed = await env.STORAGE.list({ prefix: `work/${jobId}/` });
  if (listed.objects.length) await env.STORAGE.delete(listed.objects.map((o) => o.key));
}

/** What the generate step returns (and caches in usage.json). Old runs stored a bare ModelUsage[]. */
/**
 * The cost_events.item a receipt line is stored as. Every value must be in the D1 CHECK constraint
 * (migrations/0007): tests/integration/cost-items.test.ts inserts each one into the migrated schema.
 */
export function costEventItem(item: LineItem, threeStage: boolean): string {
  switch (item) {
    case "claude":
      return threeStage ? "claude_design" : "claude_output";
    case "writer":
      return "gemini_writing";
    case "architect":
      return "claude_blueprint";
    case "verify":
      return "entity_verification";
    default:
      return item;
  }
}

export interface GenerationResult {
  claude: ModelUsage[];
  writer?: WriterUsage;
  /** stage-1 blueprint usage (three-stage pipeline) */
  architect?: ModelUsage[];
  /** Phase 18 grounded proper-noun check */
  verify?: VerifyUsage;
}

export function normaliseResult(r: GenerationResult | ModelUsage[] | null | undefined): GenerationResult {
  if (!r) return { claude: [] };
  return Array.isArray(r) ? { claude: r } : { claude: r.claude ?? [], ...(r.writer ? { writer: r.writer } : {}), ...(r.architect?.length ? { architect: r.architect } : {}), ...(r.verify ? { verify: r.verify } : {}) };
}

async function generateRecord(
  env: Env,
  a: {
    job: JobRow;
    recordId: string;
    options: JobOptions;
    context: JobContext;
    primary: Transcript;
    secondary: Transcript | null;
    report: DiscrepancyReport;
    assets: AssetManifest;
    speakerNames: Map<string, string>;
  },
): Promise<GenerationResult> {
  const cfg = config(env);
  const lang = a.options.language === "en" ? "en" : "zh-Hant";
  const t = now();
  const transcriptDoc = { primary: a.primary, secondary: a.secondary, speakers: Object.fromEntries(a.speakerNames) };
  await putJson(env, keys.transcript(a.recordId), transcriptDoc);
  await putJson(env, keys.report(a.recordId), a.report);

  if (a.job.byoai) {
    const media = (kind: GenerationImage["kind"]) =>
      Object.entries(a.assets.assets)
        .filter(([, x]) => x.kind === kind)
        .map(([id, x]): PackMedia => ({ path: `${kind === "photo" ? "photos/photo" : "slides/page"}-${id.slice(1).padStart(2, "0")}.${x.key.split(".").pop()}`, open: async () => (await env.STORAGE.get(x.key))!.body }));
    const entries = buildPackEntries({
      mode: a.job.mode,
      options: a.options,
      context: a.context,
      primary: a.primary,
      secondary: a.secondary,
      report: a.report,
      speakerNames: a.speakerNames,
      slidesMarkdown: a.options.useSlides ? a.assets.slidesMarkdown : null,
      slideImages: a.options.useSlides ? [...media("slide_image"), ...media("pptx_media")] : [],
      photos: media("photo"),
      createdAt: new Date(t),
    });
    const prompt = entries.find((e) => e.path === "PROMPT.md")?.data;
    const [{ size }] = await Promise.all([
      putStreamMultipart(env.STORAGE, keys.pack(a.recordId), zipStream(entries), { httpMetadata: { contentType: "application/zip" } }),
      typeof prompt === "string" ? env.STORAGE.put(keys.packPrompt(a.recordId), prompt, { httpMetadata: { contentType: "text/markdown; charset=utf-8" } }) : null,
    ]);
    const title = cleanText(a.context.title, 120) || "錄音素材包";
    await insertRecord(env, a, { kind: "pack", title, summary: `雙引擎逐字稿、比對報告與提示詞（${a.report.counts.high} 處需要確認）`, tags: ["素材包"], size, lang });
    return { claude: [] };
  }

  const gen = generator(env);
  const images = await imagesForClaude(env, a.assets, a.options.useSlides);
  const references = (await getJson<{ block: string }>(env, work(a.job.id, "references.json")))?.block || null;
  const input: GenerationInput = {
    references,
    mode: a.job.mode,
    options: a.options,
    context: a.context,
    primary: a.primary,
    secondary: a.secondary,
    report: a.report,
    speakerNames: a.speakerNames,
    slidesText: a.options.useSlides ? a.assets.slidesMarkdown : null,
    images,
    model: cfg.claudeModel,
    maxTokens: maxTokensFor(a.job.mode, a.options.depth, a.options.chartDensity, a.options.craftLevel ?? "crafted", a.primary.durationMs / 60_000),
  };
  // Founder's routing:
  //   architect on  → (1) Claude blueprint → (2) Gemini Flash expands it → (3) Claude designs
  //   no blueprint  → Gemini Pro writes the whole article + structure from scratch → Claude designs
  //   no prose      → Claude-only (following the blueprint when there is one)
  // Failed model calls are not billed; a blueprint that was produced is billed (it is used).
  let writerUsage: WriterUsage | undefined;
  let architectUsage: ModelUsage[] | undefined;
  let verifyUsage: VerifyUsage | undefined;
  const hybrid = a.job.mode !== "transcript" && usesWriter({ writer: cfg.writer, mode: a.job.mode, byoai: !!a.job.byoai, audioDurationsMs: [a.primary.durationMs] });
  if (hybrid) {
    const minutes = a.primary.durationMs / 60_000;
    const q: QuoteInput = { audioDurationsMs: [a.primary.durationMs], mode: a.job.mode, byoai: false, depth: a.options.depth, chartDensity: a.options.chartDensity, useSlides: a.options.useSlides, slidePages: 0, slideImages: 0, photoCount: 0, secondary: cfg.secondary, host: false };
    // a retried generate step (e.g. design hit a 5xx) resumes from the stages that already finished
    // instead of paying for them again (Phase 16 token audit: ≈ US$0.69 per design retry)
    const savedBlueprint = await getJson<{ text: string; usage?: ModelUsage[] }>(env, work(a.job.id, "blueprint.md.json"));
    const savedManuscript = await getJson<{ text: string; task: WriterTask; usage?: WriterUsage }>(env, work(a.job.id, "manuscript.md.json"));
    if (savedBlueprint?.text) {
      input.blueprint = savedBlueprint.text;
      architectUsage = savedBlueprint.usage;
    } else if (cfg.architect) {
      try {
        await jobEvent(env.DB, a.job.id, "generating", "整理編輯藍圖：核對講者、章節和每一個數字。");
        const b = await gen.blueprint(input, blueprintTokens(q, minutes).outMax);
        input.blueprint = b.text;
        architectUsage = b.usage;
        const gap = blueprintTailGap(b.text, a.primary.durationMs);
        if (gap > Math.max(180, a.primary.durationMs / 1000 / 10)) log("warn", "architect.tail_gap", { jobId: a.job.id, uncoveredSeconds: gap });
        await putJson(env, work(a.job.id, "blueprint.md.json"), { text: b.text, usage: b.usage });
      } catch (err) {
        log("warn", "architect.failed", { jobId: a.job.id, error: String(err) });
        await jobEvent(env.DB, a.job.id, "generating", "編輯藍圖沒有完成，改由 Gemini 4 Neon 從逐字稿撰寫全文（藍圖這一步不收費）。");
      }
    }
    if (input.blueprint) {
      // Phase 18 §2: ≤ 8 doubtful names → one grounded Gemini call (never the transcript); skip on any failure
      const saved = await getJson<{ spellings: VerifiedSpelling[]; usage?: VerifyUsage }>(env, work(a.job.id, "entities.json"));
      if (saved) {
        input.spellings = spellingBlock(saved.spellings) || null;
        verifyUsage = saved.usage;
      } else {
        const items = parseUncertainEntities(input.blueprint);
        const v = items.length && !cfg.mock && env.GEMINI_API_KEY ? await verifyEntities(env.GEMINI_API_KEY, items) : null;
        if (v) {
          input.spellings = spellingBlock(v.spellings) || null;
          verifyUsage = v.usage;
          log("info", "entities.verified", { jobId: a.job.id, asked: items.length, fixed: v.spellings.length, queries: v.usage.searchQueries });
        }
        await putJson(env, work(a.job.id, "entities.json"), { spellings: v?.spellings ?? [], ...(v ? { usage: v.usage } : {}) });
      }
    }
    const task: WriterTask = input.blueprint ? "expand" : "scratch";
    const writer = savedManuscript?.text && savedManuscript.task === task ? null : manuscriptWriter(env, task, a.options.craftLevel ?? "crafted");
    if (savedManuscript?.text && savedManuscript.task === task) {
      input.manuscript = savedManuscript.text;
      writerUsage = savedManuscript.usage;
    } else if (writer) {
      try {
        await jobEvent(env.DB, a.job.id, "generating", task === "expand" ? "依藍圖撰寫文字。" : "從逐字稿規劃結構並撰寫全文。");
        const m = await writer.write(input, writerTokens(q, minutes, task).outMax);
        input.manuscript = m.text;
        writerUsage = m.usage;
        await putJson(env, work(a.job.id, "manuscript.md.json"), { text: m.text, task, usage: m.usage });
      } catch (err) {
        log("warn", "writer.failed", { jobId: a.job.id, task, error: String(err) });
        await env.DB.batch([auditStmt(env.DB, { actorType: "system", action: "provider.failed", targetType: "job", targetId: a.job.id, meta: { ...providerDiagnostic("writer", "gemini", err), task } })]);
        await jobEvent(env.DB, a.job.id, "generating", input.blueprint ? "撰稿引擎沒有完成，改由 Claude 依藍圖直接撰寫與排版（撰稿不收費）。" : "撰稿引擎沒有完成，改由 Claude 直接撰寫與排版（撰稿不收費）。");
      }
    }
  }
  let article: string;
  let style = "";
  let meta;
  let usage: ModelUsage[];
  if (a.job.mode === "transcript") {
    const idx = await gen.transcriptIndex(input);
    meta = idx.meta;
    usage = idx.usage;
    article = transcriptArticle({ meta, segments: a.primary.segments, names: a.speakerNames, report: a.report, durationMs: a.primary.durationMs, lang, dateLabel: a.context.eventDate ?? meta.eventDate ?? null });
  } else {
    const out = await gen.editorial(input);
    meta = out.meta;
    usage = out.usage;
    style = out.style;
    const adWarn = artDirectionWarnings(out.style, out.article);
    if (adWarn.length) log("warn", "art_direction.weak", { jobId: a.job.id, warnings: adWarn });
    article = sanitizeHtml(out.article);
    if (a.options.attachTranscript) article = appendToArticle(article, transcriptDetails(a.primary.segments, a.speakerNames, a.report, lang));
  }
  article = assignBlockIds(article);
  const source: RecordSource = {
    version: 1,
    title: meta.title,
    description: meta.ogDescription || meta.summary,
    lang,
    article,
    style,
    assets: Object.fromEntries(Object.entries(a.assets.assets).map(([id, x]) => [id, { key: x.key, mime: x.mime }])),
    eventDate: a.context.eventDate ?? meta.eventDate ?? null,
  };
  await saveSource(env, a.recordId, source);
  const size = await writeStandalone(env, a.recordId, source);
  await insertRecord(env, a, { kind: "html", title: meta.title, summary: meta.summary, tags: meta.tags, size, lang, eventDate: source.eventDate });
  await ensureInitialRevision(env, a.recordId);
  return { claude: usage, ...(writerUsage ? { writer: writerUsage } : {}), ...(architectUsage ? { architect: architectUsage } : {}), ...(verifyUsage ? { verify: verifyUsage } : {}) };
}

async function insertRecord(
  env: Env,
  a: { job: JobRow; recordId: string; report: DiscrepancyReport },
  r: { kind: "html" | "pack"; title: string; summary: string; tags: string[]; size: number; lang: string; eventDate?: string | null },
) {
  const t = now();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO records (id, owner_type, owner_id, job_id, kind, mode, title, summary, tags_json, language, event_date, html_r2_key, transcript_r2_key, report_r2_key, pack_r2_key, size_bytes, discrepancy_count, created_at, updated_at, payment_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      a.recordId,
      a.job.owner_type,
      a.job.owner_id,
      a.job.id,
      r.kind,
      a.job.mode,
      cleanText(r.title, 120) || "未命名記錄",
      cleanText(r.summary, 300),
      JSON.stringify(r.tags),
      r.lang,
      r.eventDate ?? null,
      r.kind === "html" ? keys.html(a.recordId) : null,
      keys.transcript(a.recordId),
      keys.report(a.recordId),
      r.kind === "pack" ? keys.pack(a.recordId) : null,
      r.size,
      a.report.counts.high + a.report.counts.medium,
      t,
      t,
      a.job.preview ? "unpaid" : "paid",
    )
    .run();
}
