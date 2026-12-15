import { blueprintTailGap, normalizeChapterClocks } from "../generation/blueprint";
import { MAX_TOTAL_AUDIO_MS } from "../../../shared/files";
import { config, ConfigError, type Env } from "../../env";
import { finalize, maxTokensFor, type LineItem, usesWriter, writerTokens, type ActualUsage, type Mode, type Quote, blueprintTokens, type QuoteInput, type WriterTask, MAX_OUTPUT_TOKENS, planGeneration, sectionWriterMaxTokens, SECTION_CONCURRENCY, DESIGN_SYSTEM_MAX_TOKENS, SECTION_REPAIR_CAP, blueprintWindows, blueprintWindowTokens, BLUEPRINT_REDUCE_BUDGET, designModels, isGeminiModel } from "../../../shared/pricing";
import type { JobContext, JobOptions, JobStatus, UploadKind } from "../../../shared/types";
import { all, auditStmt, first, now, parseJson } from "../db";
import { reconcile, type DiscrepancyReport } from "../crossref/reconcile";
import { architect, generator, manuscriptWriter, primaryProvider, secondaryProvider } from "../providers";
import type { BlueprintStage } from "../generation/architect";
import { addWriterUsage, type WriterUsage } from "../generation/hybrid";
import { compactLines, mergeTranscripts, parseSpeakerMap, parseTerms } from "../stt/segments";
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
import { assembleBlueprint, type WindowNotes } from "../generation/blueprintMap";
import { qaSections, repairTargets, sectionTask, type SectionRender, type SectionQaSummary } from "../generation/harness";
import { insertFallbacks, qaAuditMeta, repairNotes, runQa, type QaResult } from "../generation/qa";
import { designSystemBlueprint, planSections, sectionBlueprint, sectionWriterNote, sliceReport, sliceTranscript, type SectionPlan } from "../generation/plan";
import { sharedSectionBlock, type DesignSystemOutput } from "../generation/sections";
import type { GenerationMeta } from "../generation/parse";
import { decodeStepError, providerDiagnostic } from "./diagnostics";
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
/**
 * Runs one engine over every file and returns each file's transcribed duration. `knownDurationsMs`
 * (the primary engine's durations) fills in a length the upload's container did not give: Gemini splits
 * the recording into 15-minute windows by that length and, without it, transcribed only the first one.
 */
async function transcribeAll(env: Env, step: StepRunner, jobId: string, role: "primary" | "secondary", provider: STTProvider, audio: UploadRow[], opts: TranscribeOptions, knownDurationsMs: number[] = []): Promise<number[]> {
  const mock = config(env).mock;
  const handles: ProviderHandle[] = [];
  for (let n = 0; n < audio.length; n++) {
    handles[n] = await step.do(`${role}-submit-${n}`, async () => provider.submit(await audioSource(env, audio[n]!), opts));
  }
  const durations: number[] = [];
  const source = async (n: number) => {
    const src = await audioSource(env, audio[n]!);
    return src.durationMs || !knownDurationsMs[n] ? src : { ...src, durationMs: knownDurationsMs[n]! };
  };
  for (let n = 0; n < audio.length; n++) {
    const h = handles[n]!;
    for (let i = 0; ; i++) {
      if (i >= MAX_POLLS) throw new PipelineError(`${role} transcription timed out`, "stt_timeout", false);
      const r = await step.do(`${role}-poll-${n}-${i}`, () => provider.poll(h));
      if (r.state === "ready") break;
      if (r.state === "error") throw new PipelineError(r.message, `${role}_stt_error`, r.retryable);
      await step.sleep(`${role}-wait-${n}-${i}`, pollDelay(i, mock));
    }
    durations[n] = await step.do(`${role}-collect-${n}`, async () => {
      const t = await provider.collect(h, await source(n), opts);
      await putJson(env, work(jobId, `${role}-${n}.json`), t);
      return t.durationMs;
    });
    await step.do(`${role}-cleanup-${n}`, async () => {
      await provider.cleanup(h).catch((e) => log("warn", "stt.cleanup_failed", { jobId, role, error: String(e) }));
      return true;
    });
    if (role === "primary") await progress(env.DB, jobId, 15 + (25 * (n + 1)) / audio.length, `主轉錄完成 ${n + 1}/${audio.length}`);
  }
  return durations;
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

export function userMessage(err: unknown): { code: string; message: string } {
  if (err instanceof GenerationError) {
    if (err.code === "refusal") return { code: "generation_refused", message: "Claude 拒絕處理這段內容。這次不收費。" };
    if (err.code === "truncated") return { code: "generation_truncated", message: "內容太長，排版沒有完成。試試把「篇幅」調成簡要，這次不收費。" };
    return { code: "generation_failed", message: "排版服務暫時出錯。這次不收費，可以再試一次。" };
  }
  if (err instanceof ProviderError) return { code: `${err.engine}_failed`, message: "轉錄服務沒有回應或無法處理這個音檔。這次不收費。" };
  if (err instanceof ConfigError) return { code: "config", message: "服務設定不完整，請聯絡管理員。這次不收費。" };
  if (err instanceof PipelineError) return { code: err.code, message: err.code === "audio_missing" ? "找不到上傳的音檔，請重新上傳。這次不收費。" : err.code === "duration_mismatch" ? "音檔實際長度和檔案標頭不符，已停止處理。這次不收費。" : "處理過程出錯，這次不收費。" };
  const decoded = decodeStepError(err);
  if (decoded) {
    if (decoded.kind === "GenerationError") {
      if (decoded.code === "refusal") return { code: "generation_refused", message: "Claude 拒絕處理這段內容。這次不收費。" };
      if (decoded.code === "truncated") return { code: "generation_truncated", message: "內容太長，排版沒有完成。試試把「篇幅」調成簡要，這次不收費。" };
      return { code: "generation_failed", message: "排版服務暫時出錯。這次不收費，可以再試一次。" };
    }
    if (decoded.kind === "ProviderError") return { code: `${decoded.code}_failed`, message: "轉錄服務沒有回應或無法處理這個音檔。這次不收費。" };
    if (decoded.kind === "ConfigError") return { code: "config", message: "服務設定不完整，請聯絡管理員。這次不收費。" };
    if (decoded.kind === "PipelineError") return { code: decoded.code, message: decoded.code === "audio_missing" ? "找不到上傳的音檔，請重新上傳。這次不收費。" : decoded.code === "duration_mismatch" ? "音檔實際長度和檔案標頭不符，已停止處理。這次不收費。" : "處理過程出錯，這次不收費。" };
  }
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

    // last cheap check before the first paid STT call (audit M4): never send more than the product allows
    if (job.audio_duration_ms > MAX_TOTAL_AUDIO_MS) throw new PipelineError(`quoted ${job.audio_duration_ms} ms over the limit`, "duration_mismatch", false);
    const primary = primaryProvider(env);
    const primaryDurationsMs = await transcribeAll(env, step, jobId, "primary", primary, audio, opts);
    const transcribedMs = primaryDurationsMs.reduce((a, b) => a + b, 0);
    // The quote came from container metadata. If the real audio is much longer (forged or broken
    // headers), stop before the secondary engine and Claude: the job fails and is fully refunded.
    if (exceedsQuotedDuration(transcribedMs, job.audio_duration_ms)) throw new PipelineError(`audio ${transcribedMs} ms vs quoted ${job.audio_duration_ms} ms`, "duration_mismatch", false);
    const secondary = secondaryProvider(env);
    let secondaryOk = false;
    if (secondary) {
      try {
        await transcribeAll(env, step, jobId, "secondary", secondary, audio, opts, primaryDurationsMs);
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

    // Phase 24A: generation is a chain of durable steps, each checkpointed under work/<jobId>/, so a
    // retry (a 5xx in design, a Worker restart) resumes at the failed stage and never pays twice
    const g: GenCtx = { env, jobId, recordId, options, context, audioCount: audio.length, secondaryOk, speakerNames };
    const prep = await step.do("generate-prep", () => generatePrep(g));
    let generated: GenerationResult | undefined;
    let sectioned = false;
    if (prep.done) generated = prep.done;
    else {
      if (prep.route === "hybrid") {
        if (prep.windows > 1) {
          // Phase 24C: 2–3 hour recordings: one blueprint call per 30-minute window, then one reduce
          await step.do("blueprint-map", () => stageBlueprintMap(g));
          await step.do("blueprint-reduce", () => stageBlueprintReduce(g));
        } else await step.do("blueprint", () => stageBlueprint(g));
        await step.do("verify-entities", () => stageVerify(g));
        // Phase 24B: long records are written and designed in sections sharing one design system
        const plan = await step.do("plan", () => stagePlan(g));
        if (plan.path === "sectioned") {
          // Phase 24D: the design system needs only the blueprint, so it runs while the sections are
          // written (measured: writer 106 s, design system 149 s at 68 min). Each half keeps its own R2
          // checkpoint, so a retry of this step re-runs only the half that failed.
          sectioned = await step.do("write-and-design-system", async () => {
            const [w, d] = await Promise.allSettled([stageWriteSections(g), stageDesignSystem(g)]);
            if (w.status === "rejected") throw w.reason;
            if (d.status === "rejected") throw d.reason;
            return d.value;
          });
        } else await step.do("write", () => stageWrite(g));
      }
    }
    if (prep.done) {
      /* already saved */
    } else if (sectioned) {
      // warm-then-fan-out: section 0 writes the job's prompt cache, the rest read it (≤ 3 in flight)
      await step.do("render-sections", () => stageRenderSections(g, "render"));
      const qa1 = await step.do("assemble-and-qa", () => stageAssembleSections(g, 1));
      let chosen: DesignPass = "design";
      if (qa1.hard > 0) {
        // ≤ 2 targeted section repairs per job, one per section; healthy sections are never touched
        await step.do("repair-sections", () => stageRenderSections(g, "repair"));
        await step.do("assemble-and-qa-repair", () => stageAssembleSections(g, 2));
        chosen = "repair";
      }
      generated = await step.do("save-record", () => stageSave(g, chosen));
    } else {
      await step.do("design", () => stageDesign(g, "design"));
      const qa1 = await step.do("assemble-and-qa", () => stageQa(g, "design"));
      let chosen: DesignPass = "design";
      if (qa1.hard > 0) {
        // at most one targeted repair, only for hard defects; it can never make the record worse
        const repaired = await step.do("repair", () => stageDesign(g, "repair"));
        if (repaired) {
          const qa2 = await step.do("assemble-and-qa-repair", () => stageQa(g, "repair"));
          chosen = qa2.hard <= qa1.hard ? "repair" : "design";
        }
      }
      generated = await step.do("save-record", () => stageSave(g, chosen));
    }
    generated ??= normaliseResult(null);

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
        // a sectioned record has a design-system call + N section renders: one receipt line per model
        claude: (result.harness?.path === "sectioned" ? mergeUsageByModel(result.claude) : result.claude).map((u) => ({ model: u.model, usage: u.usage })),
        ...(result.writer ? { writer: result.writer } : {}),
        // 24C windows + reduce: one receipt line per model (a single blueprint call is unchanged)
        ...(result.architect ? { architect: mergeUsageByModel(result.architect).map((u) => ({ model: u.model, usage: u.usage })) } : {}),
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
          JSON.stringify({ label: l.label, detail: l.detail, ...(l.meta?.model ? { model: l.meta.model } : {}), ...(l.item === "architect" ? { stage: "blueprint", provider: l.meta?.model && isGeminiModel(l.meta.model) ? "gemini" : "claude" } : {}), ...(result.harness && (l.item === "claude" || l.item === "writer") ? { sections: result.harness.sections, repairs: result.harness.repairs } : {}) }),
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
    const diag = providerDiagnostic("pipeline", "pipeline", err);
    await step.do("fail", async () => {
      await audit(env, jobId, "job.failed", { code, ...diag });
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
  /** Phase 24: which path ran (recorded in cost_events.meta_json) */
  harness?: { path: "single" | "sectioned"; sections: number; repairs: number };
}

/** sum usage per model (cost is linear in every token class, so the receipt total is unchanged) */
export function mergeUsageByModel(list: ModelUsage[]): ModelUsage[] {
  const by = new Map<string, ModelUsage>();
  for (const u of list) {
    const m = by.get(u.model);
    if (!m) by.set(u.model, { model: u.model, usage: { ...u.usage } });
    else
      m.usage = {
        input_tokens: m.usage.input_tokens + u.usage.input_tokens,
        output_tokens: m.usage.output_tokens + u.usage.output_tokens,
        cache_creation_input_tokens: (m.usage.cache_creation_input_tokens ?? 0) + (u.usage.cache_creation_input_tokens ?? 0),
        cache_read_input_tokens: (m.usage.cache_read_input_tokens ?? 0) + (u.usage.cache_read_input_tokens ?? 0),
      };
  }
  return [...by.values()];
}

export function normaliseResult(r: GenerationResult | ModelUsage[] | null | undefined): GenerationResult {
  if (!r) return { claude: [] };
  return Array.isArray(r) ? { claude: r } : { claude: r.claude ?? [], ...(r.writer ? { writer: r.writer } : {}), ...(r.architect?.length ? { architect: r.architect } : {}), ...(r.verify ? { verify: r.verify } : {}), ...(r.harness ? { harness: r.harness } : {}) };
}

/** Everything a generation stage needs to reload its inputs from D1/R2 (each step runs on its own). */
interface GenCtx {
  env: Env;
  jobId: string;
  recordId: string;
  options: JobOptions;
  context: JobContext;
  audioCount: number;
  secondaryOk: boolean;
  speakerNames: Map<string, string>;
}
type DesignPass = "design" | "repair";
type Route = "pack" | "transcript" | "hybrid" | "claude";

interface SavedBlueprint {
  text: string;
  usage?: ModelUsage[];
  failed?: boolean;
}
interface SavedManuscript {
  text: string;
  task: WriterTask;
  usage?: WriterUsage;
  failed?: boolean;
}
interface SavedEntities {
  spellings: VerifiedSpelling[];
  usage?: VerifyUsage;
}
interface SavedDesign {
  meta?: GenerationMeta;
  style?: string;
  article?: string;
  usage: ModelUsage[];
  stopReason?: string;
  failed?: boolean;
}
interface SavedQa {
  meta: GenerationMeta;
  style: string;
  /** sanitized, transcript attached, block ids assigned */
  article: string;
  qa: QaResult | null;
}

const DESIGN_KEY: Record<DesignPass, string> = { design: "design.json", repair: "repair.json" };
const QA_KEY: Record<DesignPass, string> = { design: "qa.json", repair: "qa-repair.json" };

async function genSources(g: GenCtx) {
  const job = await loadJob(g.env, g.jobId);
  const primary = (await loadMerged(g.env, g.jobId, "primary", g.audioCount))!;
  const secondary = g.secondaryOk ? await loadMerged(g.env, g.jobId, "secondary", g.audioCount) : null;
  const report = (await getJson<DiscrepancyReport>(g.env, work(g.jobId, "report.json")))!;
  const assets = (await getJson<AssetManifest>(g.env, work(g.jobId, "assets.json")))!;
  return { job, primary, secondary, report, assets };
}

function routeOf(env: Env, job: JobRow, primary: Transcript): Route {
  if (job.byoai) return "pack";
  if (job.mode === "transcript") return "transcript";
  return usesWriter({ writer: config(env).writer, mode: job.mode, byoai: false, audioDurationsMs: [primary.durationMs] }) ? "hybrid" : "claude";
}

/** the generation input every model stage shares; images (base64) only for the design render */
async function genInput(g: GenCtx, src: Awaited<ReturnType<typeof genSources>>, withImages: boolean): Promise<GenerationInput> {
  const cfg = config(g.env);
  const references = (await getJson<{ block: string }>(g.env, work(g.jobId, "references.json")))?.block || null;
  const input: GenerationInput = {
    references,
    mode: src.job.mode,
    options: g.options,
    context: g.context,
    primary: src.primary,
    secondary: src.secondary,
    report: src.report,
    speakerNames: g.speakerNames,
    slidesText: g.options.useSlides ? src.assets.slidesMarkdown : null,
    images: withImages ? await imagesForClaude(g.env, src.assets, g.options.useSlides) : [],
    model: cfg.claudeModel,
    maxTokens: maxTokensFor(src.job.mode, g.options.depth, g.options.chartDensity, g.options.craftLevel ?? "crafted", src.primary.durationMs / 60_000),
  };
  const bp = await getJson<SavedBlueprint>(g.env, work(g.jobId, "blueprint.md.json"));
  if (bp?.text) input.blueprint = bp.text;
  const ent = await getJson<SavedEntities>(g.env, work(g.jobId, "entities.json"));
  if (ent) input.spellings = spellingBlock(ent.spellings) || null;
  const ms = await getJson<SavedManuscript>(g.env, work(g.jobId, "manuscript.md.json"));
  if (ms?.text && ms.task === (input.blueprint ? "expand" : "scratch")) input.manuscript = ms.text;
  return input;
}

function quoteInputFor(g: GenCtx, job: JobRow, primary: Transcript): QuoteInput {
  return { audioDurationsMs: [primary.durationMs], mode: job.mode, byoai: false, depth: g.options.depth, chartDensity: g.options.chartDensity, useSlides: g.options.useSlides, slidePages: 0, slideImages: 0, photoCount: 0, secondary: config(g.env).secondary, host: false };
}

const audit = (env: Env, jobId: string, action: string, meta: Record<string, unknown>) =>
  env.DB.batch([auditStmt(env.DB, { actorType: "system", action, targetType: "job", targetId: jobId, meta })]).catch((e) => log("warn", "audit.failed", { jobId, action, error: String(e) }));

/** step: generating state, record-level transcript/report, and the BYOAI pack (which needs no model) */
async function generatePrep(g: GenCtx): Promise<{ done: GenerationResult | null; route: Route; windows: number }> {
  const { env } = g;
  const j = await loadJob(env, g.jobId);
  if (j.status === "cross_checking") await transition(env.DB, g.jobId, "cross_checking", "generating", j.byoai ? "整理素材包" : undefined);
  if (await getRecordRow(env, g.recordId)) return { done: normaliseResult(await getJson<GenerationResult | ModelUsage[]>(env, work(g.jobId, "usage.json"))), route: "claude", windows: 1 };
  const src = await genSources(g);
  await putJson(env, keys.transcript(g.recordId), { primary: src.primary, secondary: src.secondary, speakers: Object.fromEntries(g.speakerNames) });
  await putJson(env, keys.report(g.recordId), src.report);
  const route = routeOf(env, src.job, src.primary);
  if (route !== "pack") return { done: null, route, windows: route === "hybrid" ? blueprintWindowCount(g, src.job, src.primary) : 1 };

  const lang = g.options.language === "en" ? "en" : "zh-Hant";
  const media = (kind: GenerationImage["kind"]) =>
    Object.entries(src.assets.assets)
      .filter(([, x]) => x.kind === kind)
      .map(([id, x]): PackMedia => ({ path: `${kind === "photo" ? "photos/photo" : "slides/page"}-${id.slice(1).padStart(2, "0")}.${x.key.split(".").pop()}`, open: async () => (await env.STORAGE.get(x.key))!.body }));
  const entries = buildPackEntries({
    mode: src.job.mode,
    options: g.options,
    context: g.context,
    primary: src.primary,
    secondary: src.secondary,
    report: src.report,
    speakerNames: g.speakerNames,
    slidesMarkdown: g.options.useSlides ? src.assets.slidesMarkdown : null,
    slideImages: g.options.useSlides ? [...media("slide_image"), ...media("pptx_media")] : [],
    photos: media("photo"),
    createdAt: new Date(now()),
  });
  const prompt = entries.find((e) => e.path === "PROMPT.md")?.data;
  const [{ size }] = await Promise.all([
    putStreamMultipart(env.STORAGE, keys.pack(g.recordId), zipStream(entries), { httpMetadata: { contentType: "application/zip" } }),
    typeof prompt === "string" ? env.STORAGE.put(keys.packPrompt(g.recordId), prompt, { httpMetadata: { contentType: "text/markdown; charset=utf-8" } }) : null,
  ]);
  const title = cleanText(g.context.title, 120) || "錄音素材包";
  await insertRecord(env, { job: src.job, recordId: g.recordId, report: src.report }, { kind: "pack", title, summary: `雙引擎逐字稿、比對報告與提示詞（${src.report.counts.high} 處需要確認）`, tags: ["素材包"], size, lang });
  const result: GenerationResult = { claude: [] };
  await putJson(env, work(g.jobId, "usage.json"), result);
  return { done: result, route, windows: 1 };
}

/** Phase 24C: > 1 when the blueprint is mapped over 30-minute windows (same planGeneration as the quote) */
function blueprintWindowCount(g: GenCtx, job: JobRow, primary: Transcript): number {
  const cfg = config(g.env);
  if (!cfg.architect) return 1;
  const gen = generator(g.env);
  if (!gen.blueprintWindow || !gen.blueprintReduce) return 1;
  const minutes = primary.durationMs / 60_000;
  const p = planGeneration({ mode: job.mode, depth: g.options.depth, chartDensity: g.options.chartDensity, craftLevel: g.options.craftLevel, minutes, writer: cfg.writer, byoai: false, architect: true, sectioned: cfg.sectioned });
  return p.path === "sectioned-blueprint" ? blueprintWindows(recordingEndMs(primary)).length : 1;
}

const recordingEndMs = (t: Transcript) => Math.max(t.durationMs, ...t.segments.map((x) => x.endMs));

/** the transcript between startMs and endMs (absolute timestamps kept) */
function sliceWindow(t: Transcript, startMs: number, endMs: number): Transcript {
  return { ...t, segments: t.segments.filter((x) => x.endMs > startMs && x.startMs < endMs), tokens: undefined, durationMs: Math.max(1_000, endMs - startMs) };
}

interface SavedWindow {
  text: string;
  usage: ModelUsage[];
  failed?: boolean;
}

/** Phase 25: a Gemini blueprint call failed and Claude (Sonnet) ran it instead: log + audit, not billed */
function blueprintFallbackNote(g: GenCtx) {
  return async (stage: BlueprintStage, err: unknown) => {
    log("warn", "architect.gemini_fallback", { jobId: g.jobId, stage, error: String(err) });
    await audit(g.env, g.jobId, "harness.blueprint_fallback", { ...providerDiagnostic("design", "gemini", err), stage, to: config(g.env).sectionModel });
  };
}

/** step 1a (24C): one blueprint call per window, ≤ 3 in flight, each checkpointed → blueprint/w<i>.json */
async function stageBlueprintMap(g: GenCtx): Promise<number> {
  const { env } = g;
  if (await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json"))) return 0;
  const src = await genSources(g);
  const wins = blueprintWindows(recordingEndMs(src.primary));
  const n = wins.length;
  const pending: number[] = [];
  for (let i = 0; i < n; i++) if (!(await getJson<SavedWindow>(env, work(g.jobId, `blueprint/w${i}.json`)))) pending.push(i);
  if (!pending.length) return n;
  const base = await genInput(g, src, false);
  const arch = architect(env, blueprintFallbackNote(g));
  const q = quoteInputFor(g, src.job, src.primary);
  const errors: unknown[] = [];
  let done = n - pending.length;
  if (done === 0) await jobEvent(env.DB, g.jobId, "generating", `錄音很長：編輯藍圖分成 ${n} 段（每段 30 分鐘、前後重疊 1 分鐘）同時整理，再合併成一份。`);
  await boundedAll(pending, SECTION_CONCURRENCY, async (i) => {
    const [a, b] = wins[i]!;
    await jobEvent(env.DB, g.jobId, "generating", `整理藍圖第 ${i + 1}／${n} 段`);
    const input: GenerationInput = { ...base, primary: sliceWindow(src.primary, a, b), secondary: src.secondary ? sliceWindow(src.secondary, a, b) : null, report: { ...src.report, items: src.report.items.filter((d) => d.startMs >= a && d.startMs < b) } };
    try {
      const out = await arch.blueprintWindow(input, { index: i, total: n, startMs: a, endMs: b }, blueprintWindowTokens(q, (b - a) / 60_000).outMax);
      await putJson(env, work(g.jobId, `blueprint/w${i}.json`), { text: out.text, usage: out.usage } satisfies SavedWindow);
    } catch (err) {
      const attempts = await bumpAttempts(env, work(g.jobId, `attempts/blueprint-w${i}.json`));
      if (!isFinalFailure(err, attempts)) {
        errors.push(err);
        return;
      }
      log("warn", "architect.window_failed", { jobId: g.jobId, window: i, error: String(err) });
      await audit(env, g.jobId, "harness.blueprint_window_failed", { ...providerDiagnostic("design", "claude", err), window: i });
      await putJson(env, work(g.jobId, `blueprint/w${i}.json`), { text: "", usage: err instanceof GenerationError ? (err.usage ?? []) : [], failed: true } satisfies SavedWindow);
    }
    done++;
    await progress(env.DB, g.jobId, 60 + (4 * done) / n, `整理藍圖第 ${done}／${n} 段`);
  });
  if (errors.length) throw errors[0] instanceof GenerationError ? errors[0] : new GenerationError(`藍圖有 ${errors.length} 段暫時失敗，重試中`, "api", true);
  return n;
}

/**
 * step 1b (24C): one reduce call (speaker map, title, 30-second version, closing blocks), then code
 * assembles the chapters (seam dedup, boundary merges, label fixes) → blueprint.md.json, the same
 * format the single call writes. A failed reduce falls back to a deterministic merge; if every
 * window failed, the blueprint fails like a single one would (the writer drafts from scratch).
 */
async function stageBlueprintReduce(g: GenCtx): Promise<boolean> {
  const { env } = g;
  const saved = await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json"));
  if (saved) return !!saved.text;
  const src = await genSources(g);
  const wins = blueprintWindows(recordingEndMs(src.primary));
  const windows: WindowNotes[] = [];
  const usage: ModelUsage[] = [];
  for (let i = 0; i < wins.length; i++) {
    const w = await getJson<SavedWindow>(env, work(g.jobId, `blueprint/w${i}.json`));
    windows.push({ index: i, startMs: wins[i]![0], endMs: wins[i]![1], text: w?.text ?? "" });
    // failed model calls are not billed (same rule as a failed single blueprint)
    if (w?.text) usage.push(...w.usage);
  }
  if (!windows.some((w) => w.text)) {
    await putJson(env, work(g.jobId, "blueprint.md.json"), { text: "", usage, failed: true } satisfies SavedBlueprint);
    await jobEvent(env.DB, g.jobId, "generating", "編輯藍圖沒有完成，改由 Gemini 4 Neon 從逐字稿撰寫全文（藍圖這一步不收費）。");
    return false;
  }
  let reduce: string | null = null;
  await progress(env.DB, g.jobId, 64, "合併編輯藍圖");
  await jobEvent(env.DB, g.jobId, "generating", "合併編輯藍圖：統一講者、寫標題和三十秒版本。");
  try {
    const input = await genInput(g, src, false);
    const out = await architect(env, blueprintFallbackNote(g)).blueprintReduce(input, windows, BLUEPRINT_REDUCE_BUDGET.max);
    reduce = out.text;
    usage.push(...out.usage);
  } catch (err) {
    const attempts = await bumpAttempts(env, work(g.jobId, "attempts/blueprint-reduce.json"));
    if (!isFinalFailure(err, attempts)) throw err;
    log("warn", "architect.reduce_failed", { jobId: g.jobId, error: String(err) });
    await audit(env, g.jobId, "harness.blueprint_reduce_fallback", { ...providerDiagnostic("design", "claude", err) });
  }
  const bp = assembleBlueprint(windows, reduce, cleanText(g.context.title, 120));
  // Phase 26: repair `0:02–0:06` (h:mm) chapter ranges before anything plans sections from them
  const clocks = normalizeChapterClocks(bp.text, src.primary.durationMs);
  const gap = blueprintTailGap(clocks.text, src.primary.durationMs);
  await audit(env, g.jobId, "harness.blueprint", { windows: windows.length, failedWindows: windows.filter((w) => !w.text).map((w) => w.index), chapters: bp.chapters.length, uncoveredWindows: bp.uncoveredWindows, reduced: !!reduce, tailGapSeconds: gap, clocksRewritten: clocks.rewritten });
  await putJson(env, work(g.jobId, "blueprint.md.json"), { text: clocks.text, usage } satisfies SavedBlueprint);
  await progress(env.DB, g.jobId, 65, "編輯藍圖完成");
  return true;
}

// Founder's routing:
//   architect on  → (1) Claude blueprint → (2) Gemini Flash expands it → (3) Claude designs
//   no blueprint  → Gemini Pro writes the whole article + structure from scratch → Claude designs
//   no prose      → Claude-only (following the blueprint when there is one)
// Failed model calls are not billed; a blueprint that was produced is billed (it is used).

/** step 1: Claude blueprint → blueprint.md.json (a failure is checkpointed too: the writer drafts from scratch) */
async function stageBlueprint(g: GenCtx): Promise<boolean> {
  const { env } = g;
  const saved = await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json"));
  if (saved) return !!saved.text;
  if (!config(env).architect) return false;
  const src = await genSources(g);
  const input = await genInput(g, src, false);
  try {
    await progress(env.DB, g.jobId, 62, "整理編輯藍圖");
    await jobEvent(env.DB, g.jobId, "generating", "整理編輯藍圖：核對講者、章節和每一個數字。");
    const minutes = src.primary.durationMs / 60_000;
    const b = await architect(env, blueprintFallbackNote(g)).blueprint(input, blueprintTokens(quoteInputFor(g, src.job, src.primary), minutes).outMax);
    // Phase 26: repair `0:02–0:06` (h:mm) chapter ranges before anything plans sections from them
    const clocks = normalizeChapterClocks(b.text, src.primary.durationMs);
    if (clocks.rewritten) await audit(env, g.jobId, "harness.blueprint_clocks", { rewritten: clocks.rewritten });
    const gap = blueprintTailGap(clocks.text, src.primary.durationMs);
    if (gap > Math.max(180, src.primary.durationMs / 1000 / 10)) log("warn", "architect.tail_gap", { jobId: g.jobId, uncoveredSeconds: gap });
    await putJson(env, work(g.jobId, "blueprint.md.json"), { text: clocks.text, usage: b.usage } satisfies SavedBlueprint);
    await progress(env.DB, g.jobId, 65, "編輯藍圖完成");
    return true;
  } catch (err) {
    const cfg = config(env);
    log("warn", "architect.failed", { jobId: g.jobId, error: String(err) });
    await audit(env, g.jobId, "harness.blueprint_failed", { ...providerDiagnostic("blueprint", "claude", err, cfg.blueprintProvider === "gemini" ? cfg.sectionModel : cfg.blueprintModel) });
    await putJson(env, work(g.jobId, "blueprint.md.json"), { text: "", failed: true } satisfies SavedBlueprint);
    await jobEvent(env.DB, g.jobId, "generating", "編輯藍圖沒有完成，改由 Gemini 4 Neon 從逐字稿撰寫全文（藍圖這一步不收費）。");
    return false;
  }
}

/** step 2: Phase 18 §2 grounded spelling check (≤ 8 doubtful names; never the transcript) → entities.json */
async function stageVerify(g: GenCtx): Promise<number> {
  const { env } = g;
  const saved = await getJson<SavedEntities>(env, work(g.jobId, "entities.json"));
  if (saved) return saved.spellings.length;
  const bp = await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json"));
  if (!bp?.text) return 0;
  const cfg = config(env);
  const items = parseUncertainEntities(bp.text);
  const v = items.length && !cfg.mock && env.GEMINI_API_KEY ? await verifyEntities(env.GEMINI_API_KEY, items) : null;
  if (v) log("info", "entities.verified", { jobId: g.jobId, asked: items.length, fixed: v.spellings.length, queries: v.usage.searchQueries });
  await putJson(env, work(g.jobId, "entities.json"), { spellings: v?.spellings ?? [], ...(v ? { usage: v.usage } : {}) } satisfies SavedEntities);
  await progress(env.DB, g.jobId, 70, "專有名詞查核完成");
  return v?.spellings.length ?? 0;
}

/** step 3: Gemini writer (expand the blueprint, or draft from scratch) → manuscript.md.json */
async function stageWrite(g: GenCtx): Promise<boolean> {
  const { env } = g;
  const bp = await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json"));
  const task: WriterTask = bp?.text ? "expand" : "scratch";
  const saved = await getJson<SavedManuscript>(env, work(g.jobId, "manuscript.md.json"));
  if (saved && saved.task === task) return !!saved.text;
  const src = await genSources(g);
  const input = await genInput(g, src, false);
  const writer = manuscriptWriter(env, task, g.options.craftLevel ?? "crafted");
  if (!writer) return false;
  try {
    await progress(env.DB, g.jobId, 72, task === "expand" ? "依藍圖撰寫文字" : "撰寫全文");
    await jobEvent(env.DB, g.jobId, "generating", task === "expand" ? "依藍圖撰寫文字。" : "從逐字稿規劃結構並撰寫全文。");
    const minutes = src.primary.durationMs / 60_000;
    const m = await writer.write(input, writerTokens(quoteInputFor(g, src.job, src.primary), minutes, task).outMax);
    await putJson(env, work(g.jobId, "manuscript.md.json"), { text: m.text, task, usage: m.usage } satisfies SavedManuscript);
    await progress(env.DB, g.jobId, 78, "文字完成");
    return true;
  } catch (err) {
    log("warn", "writer.failed", { jobId: g.jobId, task, error: String(err) });
    await env.DB.batch([auditStmt(env.DB, { actorType: "system", action: "provider.failed", targetType: "job", targetId: g.jobId, meta: { ...providerDiagnostic("writer", config(env).writer, err), task } })]);
    await putJson(env, work(g.jobId, "manuscript.md.json"), { text: "", task, failed: true } satisfies SavedManuscript);
    await jobEvent(env.DB, g.jobId, "generating", bp?.text ? "撰稿引擎沒有完成，改由 Claude 依藍圖直接撰寫與排版（撰稿不收費）。" : "撰稿引擎沒有完成，改由 Claude 直接撰寫與排版（撰稿不收費）。");
    return false;
  }
}

/**
 * step 4 (and the single repair pass): Claude design render → design.json / repair.json.
 * The first render throws (the Workflow retries the step; finished stages are not re-run). The repair
 * render never throws: a failed repair keeps the first render.
 */
async function stageDesign(g: GenCtx, pass: DesignPass): Promise<boolean> {
  const { env } = g;
  const saved = await getJson<SavedDesign>(env, work(g.jobId, DESIGN_KEY[pass]));
  if (saved) return !saved.failed;
  const src = await genSources(g);
  const gen = generator(env);
  const input = await genInput(g, src, src.job.mode !== "transcript");
  if (src.job.mode === "transcript") {
    await progress(env.DB, g.jobId, 80, "整理目錄");
    const idx = await gen.transcriptIndex(input);
    const lang = g.options.language === "en" ? "en" : "zh-Hant";
    const article = transcriptArticle({ meta: idx.meta, segments: src.primary.segments, names: g.speakerNames, report: src.report, durationMs: src.primary.durationMs, lang, dateLabel: g.context.eventDate ?? idx.meta.eventDate ?? null });
    await putJson(env, work(g.jobId, DESIGN_KEY[pass]), { meta: idx.meta, style: "", article, usage: idx.usage, stopReason: "end_turn" } satisfies SavedDesign);
    return true;
  }
  // Phase 25: crafted keeps Opus, clean runs on Sonnet; the single repair stays on the model that designed it
  const cfg = config(env);
  input.model = designModels({ model: cfg.claudeModel, sectionModel: cfg.sectionModel, designModel: cfg.designModel, craftLevel: g.options.craftLevel }).single;
  if (pass === "design") {
    await progress(env.DB, g.jobId, 80, "排版設計");
    const out = await gen.editorial(input);
    await putJson(env, work(g.jobId, DESIGN_KEY[pass]), { meta: out.meta, style: out.style, article: out.article, usage: out.usage, stopReason: out.stopReason } satisfies SavedDesign);
    await progress(env.DB, g.jobId, 85, "排版完成，品質檢查");
    return true;
  }
  const first = await getJson<SavedQa>(env, work(g.jobId, QA_KEY.design));
  const defects = first?.qa;
  if (!defects?.hard.length) return false;
  const truncated = defects.hard.some((d) => d.code === "truncated");
  input.repairNotes = repairNotes(defects);
  if (truncated) input.maxTokens = Math.min(MAX_OUTPUT_TOKENS, Math.round(input.maxTokens * 1.5));
  await progress(env.DB, g.jobId, 90, "修正排版");
  await jobEvent(env.DB, g.jobId, "generating", "品質檢查發現排版有缺漏，針對這些地方重新排版一次（不另外收費）。");
  try {
    const out = await gen.editorial(input);
    await putJson(env, work(g.jobId, DESIGN_KEY[pass]), { meta: out.meta, style: out.style, article: out.article, usage: out.usage, stopReason: out.stopReason } satisfies SavedDesign);
    await progress(env.DB, g.jobId, 94, "修正完成");
    return true;
  } catch (err) {
    const usage = err instanceof GenerationError ? (err.usage ?? []) : [];
    log("warn", "harness.repair_failed", { jobId: g.jobId, error: String(err) });
    await audit(env, g.jobId, "harness.repair_failed", { ...providerDiagnostic("design", "claude", err), hard: defects.hard.map((d) => d.code) });
    await putJson(env, work(g.jobId, DESIGN_KEY[pass]), { usage, failed: true } satisfies SavedDesign);
    return false;
  }
}

/** step 5: sanitize + QA (+ transcript appendix, block ids) → qa.json / qa-repair.json */
async function stageQa(g: GenCtx, pass: DesignPass): Promise<{ hard: number; soft: number }> {
  const { env } = g;
  const saved = await getJson<SavedQa>(env, work(g.jobId, QA_KEY[pass]));
  if (saved) return { hard: saved.qa?.hard.length ?? 0, soft: saved.qa?.soft.length ?? 0 };
  const d = (await getJson<SavedDesign>(env, work(g.jobId, DESIGN_KEY[pass])))!;
  const src = await genSources(g);
  const lang = g.options.language === "en" ? "en" : "zh-Hant";
  if (src.job.mode === "transcript") {
    const out: SavedQa = { meta: d.meta!, style: "", article: assignBlockIds(d.article!), qa: null };
    await putJson(env, work(g.jobId, QA_KEY[pass]), out);
    return { hard: 0, soft: 0 };
  }
  const input = await genInput(g, src, false);
  const qa = runQa({
    article: d.article!,
    style: d.style ?? "",
    stopReason: d.stopReason,
    blueprint: input.blueprint,
    manuscript: input.manuscript,
    // the transcript defines what exists (a segment can end a moment after the container's duration)
    durationMs: Math.max(src.primary.durationMs, ...src.primary.segments.map((x) => x.endMs)),
    assetIds: Object.keys(src.assets.assets),
    photoIds: Object.entries(src.assets.assets)
      .filter(([, x]) => x.kind === "photo")
      .map(([id]) => id),
  });
  await audit(env, g.jobId, "harness.qa", qaAuditMeta(qa, pass === "design" ? 1 : 2));
  if (qa.hard.length || qa.soft.length) log(qa.hard.length ? "warn" : "info", "harness.qa", { jobId: g.jobId, pass, hard: qa.hard.map((x) => x.code), soft: qa.soft.map((x) => x.code) });
  let article = sanitizeHtml(qa.article);
  if (g.options.attachTranscript) article = appendToArticle(article, transcriptDetails(src.primary.segments, g.speakerNames, src.report, lang));
  article = assignBlockIds(article);
  await putJson(env, work(g.jobId, QA_KEY[pass]), { meta: d.meta!, style: d.style ?? "", article, qa } satisfies SavedQa);
  await progress(env.DB, g.jobId, pass === "design" ? 88 : 95, qa.hard.length ? "品質檢查：需要修正" : "品質檢查通過");
  return { hard: qa.hard.length, soft: qa.soft.length };
}

/** step 6: deterministic fallback for chapters still missing, then standalone HTML + source + D1 row */
async function stageSave(g: GenCtx, chosen: DesignPass): Promise<GenerationResult> {
  const { env } = g;
  if (await getRecordRow(env, g.recordId)) return normaliseResult(await getJson<GenerationResult | ModelUsage[]>(env, work(g.jobId, "usage.json")));
  const src = await genSources(g);
  const lang = g.options.language === "en" ? "en" : "zh-Hant";
  const final = (await getJson<SavedQa>(env, work(g.jobId, QA_KEY[chosen])))!;
  let article = final.article;
  const missing = (final.qa?.hard ?? []).filter((d) => d.code === "chapter_missing" && d.chapter).map((d) => d.chapter!);
  if (missing.length) {
    const ms = await getJson<SavedManuscript>(env, work(g.jobId, "manuscript.md.json"));
    article = assignBlockIds(sanitizeHtml(insertFallbacks(article, missing, ms?.text || null)));
    log("warn", "harness.section_fallback", { jobId: g.jobId, chapters: missing.length });
    await audit(env, g.jobId, "harness.section_fallback", { chapters: missing.length, pass: chosen, fromManuscript: !!ms?.text });
  }
  const source: RecordSource = {
    version: 1,
    title: final.meta.title,
    description: final.meta.ogDescription || final.meta.summary,
    lang,
    article,
    style: final.style,
    assets: Object.fromEntries(Object.entries(src.assets.assets).map(([id, x]) => [id, { key: x.key, mime: x.mime }])),
    eventDate: g.context.eventDate ?? final.meta.eventDate ?? null,
  };
  await saveSource(env, g.recordId, source);
  const size = await writeStandalone(env, g.recordId, source);
  await insertRecord(env, { job: src.job, recordId: g.recordId, report: src.report }, { kind: "html", title: final.meta.title, summary: final.meta.summary, tags: final.meta.tags, size, lang, eventDate: source.eventDate });
  await ensureInitialRevision(env, g.recordId);

  // usage: every render that ran is reported (the repair is absorbed by the quote cap in finalize)
  const design = await getJson<SavedDesign>(env, work(g.jobId, DESIGN_KEY.design));
  const repair = await getJson<SavedDesign>(env, work(g.jobId, DESIGN_KEY.repair));
  const bp = await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json"));
  const ent = await getJson<SavedEntities>(env, work(g.jobId, "entities.json"));
  const ms = await getJson<SavedManuscript>(env, work(g.jobId, "manuscript.md.json"));
  const sec = await sectionedUsage(g);
  if (repair && !sec) await audit(env, g.jobId, "harness.repair", { kept: chosen, failed: !!repair.failed });
  const result: GenerationResult = {
    claude: sec ? sec.claude : [...(design?.usage ?? []), ...(repair?.usage ?? [])],
    harness: sec ? sec.harness : { path: "single", sections: 1, repairs: repair ? 1 : 0 },
    ...(ms?.usage && ms.text ? { writer: ms.usage } : {}),
    ...(bp?.usage && bp.text ? { architect: bp.usage } : {}),
    ...(ent?.usage ? { verify: ent.usage } : {}),
  };
  await putJson(env, work(g.jobId, "usage.json"), result);
  await progress(env.DB, g.jobId, 97, "儲存記錄");
  return result;
}

/* ---------------- Phase 24B: the sectioned path ---------------- */

interface SavedPlan {
  path: "single" | "sectioned";
  sections: SectionPlan[];
  designOutputEstimate: number;
}
type SavedSection = SectionRender;
interface SavedDesignSystem extends Partial<Omit<DesignSystemOutput, "usage">> {
  usage: ModelUsage[];
  failed?: boolean;
}
const secKey = (jobId: string, kind: "manuscript" | "render" | "repair" | "attempts-w" | "attempts-r", i: number) =>
  work(jobId, kind === "manuscript" ? `manuscript/s${i}.md.json` : kind === "render" ? `sections/s${i}.json` : kind === "repair" ? `sections/r${i}.json` : `attempts/${kind}-${i}.json`);

/** run fn over items with at most `limit` in flight (fn must not throw) */
async function boundedAll<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}

/** count an attempt in R2 (a Workflow retry re-enters the step; the counter survives it) */
async function bumpAttempts(env: Env, key: string): Promise<number> {
  const n = ((await getJson<{ n: number }>(env, key))?.n ?? 0) + 1;
  await putJson(env, key, { n });
  return n;
}

/** a transient failure is retried by the Workflow once more; the second failure is final for that unit */
function isFinalFailure(err: unknown, attempts: number): boolean {
  const retryable = err instanceof GenerationError ? err.retryable : (err as { retryable?: boolean })?.retryable !== false;
  return !retryable || attempts >= 2;
}

/** step: decide single vs sectioned (same function the quote used) and group the chapters → plan.json */
async function stagePlan(g: GenCtx): Promise<{ path: "single" | "sectioned"; sections: number }> {
  const { env } = g;
  const saved = await getJson<SavedPlan>(env, work(g.jobId, "plan.json"));
  if (saved) return { path: saved.path, sections: saved.sections.length };
  const cfg = config(env);
  const bp = await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json"));
  const src = await genSources(g);
  const minutes = src.primary.durationMs / 60_000;
  const gen = generator(env);
  const p = planGeneration({ mode: src.job.mode, depth: g.options.depth, chartDensity: g.options.chartDensity, craftLevel: g.options.craftLevel, minutes, writer: cfg.writer, byoai: false, architect: cfg.architect, sectioned: cfg.sectioned && !!gen.renderSection && !!gen.designSystem });
  const durationS = Math.max(src.primary.durationMs, ...src.primary.segments.map((x) => x.endMs)) / 1000;
  const sections = p.path !== "single" && bp?.text ? planSections(bp.text, durationS) : [];
  const plan: SavedPlan = { path: sections.length >= 2 ? "sectioned" : "single", sections, designOutputEstimate: p.designOutputEstimate };
  await putJson(env, work(g.jobId, "plan.json"), plan);
  await audit(env, g.jobId, "harness.plan", { path: plan.path, sections: sections.length, minutes: Math.round(minutes), designOutputEstimate: p.designOutputEstimate, killSwitch: !cfg.sectioned });
  if (plan.path === "sectioned") await jobEvent(env.DB, g.jobId, "generating", `錄音較長：分成 ${sections.length} 段撰寫與排版，每段完成就先存好。`);
  return { path: plan.path, sections: sections.length };
}

/** step: one Gemini writer call per section (≤ 3 in flight), each checkpointed → manuscript/s<i>.md.json */
async function stageWriteSections(g: GenCtx): Promise<number> {
  const { env } = g;
  const plan = (await getJson<SavedPlan>(env, work(g.jobId, "plan.json")))!;
  const joinedKey = work(g.jobId, "manuscript.md.json");
  if (await getJson<SavedManuscript>(env, joinedKey)) return plan.sections.length;
  const bp = (await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json")))!;
  const src = await genSources(g);
  const base = await genInput(g, src, false);
  const writer = manuscriptWriter(env, "expand", g.options.craftLevel ?? "crafted");
  const n = plan.sections.length;
  const minutes = src.primary.durationMs / 60_000;
  const secMax = sectionWriterMaxTokens(writerTokens(quoteInputFor(g, src.job, src.primary), minutes, "expand").outMax, n);
  const pending: SectionPlan[] = [];
  for (const sec of plan.sections) if (!(await getJson<SavedManuscript>(env, secKey(g.jobId, "manuscript", sec.index)))) pending.push(sec);
  let done = n - pending.length;
  const errors: unknown[] = [];
  if (writer) {
    await boundedAll(pending, SECTION_CONCURRENCY, async (sec) => {
      const i = sec.index;
      await jobEvent(env.DB, g.jobId, "generating", `撰寫第 ${i + 1}／${n} 段`);
      const input: GenerationInput = {
        ...base,
        primary: sliceTranscript(src.primary, sec),
        secondary: null,
        report: sliceReport(src.report, sec),
        blueprint: sectionBlueprint(bp.text, plan.sections, i),
        sectionNote: sectionWriterNote(plan.sections, i),
      };
      try {
        const m = await writer.write(input, secMax);
        await putJson(env, secKey(g.jobId, "manuscript", i), { text: m.text, task: "expand", usage: m.usage } satisfies SavedManuscript);
      } catch (err) {
        const attempts = await bumpAttempts(env, secKey(g.jobId, "attempts-w", i));
        if (!isFinalFailure(err, attempts)) {
          errors.push(err);
          return;
        }
        log("warn", "writer.section_failed", { jobId: g.jobId, section: i, error: String(err) });
        await env.DB.batch([auditStmt(env.DB, { actorType: "system", action: "provider.failed", targetType: "job", targetId: g.jobId, meta: { ...providerDiagnostic("writer", config(env).writer, err), task: "expand", section: i } })]);
        await putJson(env, secKey(g.jobId, "manuscript", i), { text: "", task: "expand", failed: true } satisfies SavedManuscript);
        await jobEvent(env.DB, g.jobId, "generating", `第 ${i + 1} 段撰稿沒有完成，這一段改由 Claude 依藍圖直接撰寫（不另外收費）。`);
      }
      done++;
      await progress(env.DB, g.jobId, 70 + (8 * done) / n, `撰寫第 ${done}／${n} 段`);
    });
  }
  if (errors.length) throw errors[0] instanceof GenerationError ? errors[0] : new GenerationError(`撰稿有 ${errors.length} 段暫時失敗，重試中`, "api", true);
  // the joined manuscript keeps the 24A contract (QA, fallback, receipts read manuscript.md.json)
  const parts: string[] = [];
  let usage: WriterUsage | undefined;
  for (const sec of plan.sections) {
    const m = await getJson<SavedManuscript>(env, secKey(g.jobId, "manuscript", sec.index));
    if (m?.text) parts.push(m.text);
    if (m?.usage) usage = addWriterUsage(usage, m.usage);
  }
  await putJson(env, joinedKey, parts.length ? ({ text: parts.join("\n\n"), task: "expand", ...(usage ? { usage } : {}) } satisfies SavedManuscript) : ({ text: "", task: "expand", failed: true } satisfies SavedManuscript));
  await progress(env.DB, g.jobId, 78, "文字完成");
  return n;
}

function photoList(g: GenCtx, assets: AssetManifest): { id: string; label: string }[] {
  return Object.entries(assets.assets)
    .filter(([, a]) => g.options.useSlides || a.kind === "photo")
    .slice(0, 24)
    .map(([id, a]) => ({ id, label: a.label }));
}

/** step: the shared design system (effort high, ≤ 12k) → design-system.json; false → single-pass fallback */
async function stageDesignSystem(g: GenCtx): Promise<boolean> {
  const { env } = g;
  const key = work(g.jobId, "design-system.json");
  const saved = await getJson<SavedDesignSystem>(env, key);
  if (saved) return !saved.failed;
  const plan = (await getJson<SavedPlan>(env, work(g.jobId, "plan.json")))!;
  const src = await genSources(g);
  const input = await genInput(g, src, false);
  await progress(env.DB, g.jobId, 79, "建立版面系統");
  await jobEvent(env.DB, g.jobId, "generating", "建立版面系統：整份共用的字體、色彩、元件、刊頭和三十秒版本。");
  try {
    const bpText = (await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json")))?.text ?? "";
    // Phase 26: Opus by default; DESIGN_MODEL moves it (designModels is what the quote priced)
    const cfg = config(env);
    const dsModel = designModels({ model: cfg.claudeModel, sectionModel: cfg.sectionModel, designModel: cfg.designModel, craftLevel: g.options.craftLevel }).designSystem;
    const ds = await generator(env).designSystem!({ ...input, model: dsModel, blueprint: designSystemBlueprint(bpText, plan.sections) }, { sections: plan.sections, photos: photoList(g, src.assets), maxTokens: DESIGN_SYSTEM_MAX_TOKENS });
    await putJson(env, key, ds satisfies SavedDesignSystem);
    return true;
  } catch (err) {
    const attempts = await bumpAttempts(env, work(g.jobId, "attempts/design-system.json"));
    if (!isFinalFailure(err, attempts)) throw err;
    log("warn", "harness.design_system_failed", { jobId: g.jobId, error: String(err) });
    await audit(env, g.jobId, "harness.design_system_failed", { ...providerDiagnostic("design", "claude", err) });
    await putJson(env, key, { usage: err instanceof GenerationError ? (err.usage ?? []) : [], failed: true } satisfies SavedDesignSystem);
    await jobEvent(env.DB, g.jobId, "generating", "版面系統沒有完成，改成整份一次排版。");
    return false;
  }
}

/**
 * step: section renders. "render": section 0 alone first (it writes the job-level prompt cache), then
 * the rest with ≤ 3 in flight; each lands in R2 immediately, so a retry re-renders only what's missing.
 * "repair": ≤ 2 sections with hard defects, one re-render each with the defect list; never retried.
 */
async function stageRenderSections(g: GenCtx, mode: "render" | "repair"): Promise<number> {
  const { env } = g;
  const plan = (await getJson<SavedPlan>(env, work(g.jobId, "plan.json")))!;
  const ds = (await getJson<SavedDesignSystem>(env, work(g.jobId, "design-system.json")))!;
  const n = plan.sections.length;
  let targets: { index: number; notes: string | null; truncated: boolean }[];
  if (mode === "render") {
    targets = [];
    for (const sec of plan.sections) if (!(await getJson<SavedSection>(env, secKey(g.jobId, "render", sec.index)))) targets.push({ index: sec.index, notes: null, truncated: false });
  } else {
    const qa1 = (await getJson<SavedQa & { sections?: SectionQaSummary[]; defects?: Record<number, QaResult> }>(env, work(g.jobId, QA_KEY.design)))!;
    targets = [];
    for (const t of repairTargets(qa1.sections ?? [], qa1.defects ?? {}, SECTION_REPAIR_CAP)) if (!(await getJson<SavedSection>(env, secKey(g.jobId, "repair", t.index)))) targets.push(t);
    if (targets.length) await jobEvent(env.DB, g.jobId, "generating", `檢查與修補（${targets.length} 處）：只重排有缺漏的段落，其他段落不動（不另外收費）。`);
  }
  if (!targets.length) return 0;
  const src = await genSources(g);
  // Phase 25: every section render and repair on Sonnet; section 0 warms the Sonnet cache for the shared
  // design-system prefix (the design system itself was written by Opus in stageDesignSystem)
  const base = { ...(await genInput(g, src, false)), model: config(env).sectionModel };
  const images = await imagesForClaude(env, src.assets, g.options.useSlides);
  const shared = sharedSectionBlock({ style: ds.style ?? "", layout: ds.layout ?? {} }, plan.sections);
  const photos = photoList(g, src.assets);
  const bp = (await getJson<SavedBlueprint>(env, work(g.jobId, "blueprint.md.json")))?.text ?? "";
  const gen = generator(env);
  const layout = ds.layout ?? {};
  const errors: unknown[] = [];
  let done = mode === "render" ? n - targets.length : 0;

  const renderOne = async (t: { index: number; notes: string | null; truncated: boolean }) => {
    const sec = plan.sections[t.index]!;
    const ms = await getJson<SavedManuscript>(env, secKey(g.jobId, "manuscript", t.index));
    const task = sectionTask({ index: t.index, sections: plan.sections, shared, layout, blueprint: bp, manuscript: ms?.text || null, transcriptExcerpt: ms?.text ? null : compactLines(sliceTranscript(src.primary, sec).segments, g.speakerNames), photos, images, repair: t.notes ? { notes: t.notes, truncated: t.truncated } : null });
    if (mode === "render") await jobEvent(env.DB, g.jobId, "generating", `排版第 ${t.index + 1}／${n} 章`);
    try {
      const out = await gen.renderSection!(base, task);
      await putJson(env, secKey(g.jobId, mode, t.index), { html: out.html, usage: out.usage, stopReason: out.stopReason } satisfies SavedSection);
    } catch (err) {
      const usage = err instanceof GenerationError ? (err.usage ?? []) : [];
      if (mode === "render") {
        const attempts = await bumpAttempts(env, secKey(g.jobId, "attempts-r", t.index));
        if (!isFinalFailure(err, attempts)) {
          errors.push(err);
          return;
        }
      }
      log("warn", "harness.section_failed", { jobId: g.jobId, section: t.index, mode, error: String(err) });
      await audit(env, g.jobId, "harness.section_failed", { ...providerDiagnostic("design", "claude", err), section: t.index, mode });
      await putJson(env, secKey(g.jobId, mode, t.index), { usage, failed: true } satisfies SavedSection);
    }
    done++;
    if (mode === "render") await progress(env.DB, g.jobId, 80 + (10 * done) / n, `排版第 ${done}／${n} 章`);
  };

  if (mode === "render" && targets[0]?.index === 0) {
    // warm: section 0 alone, so the shared design-system block is cached before the fan-out
    await renderOne(targets.shift()!);
  }
  await boundedAll(targets, mode === "render" ? SECTION_CONCURRENCY : SECTION_REPAIR_CAP, renderOne);
  if (mode === "repair") {
    const failed: number[] = [];
    for (const t of targets) if ((await getJson<SavedSection>(env, secKey(g.jobId, "repair", t.index)))?.failed) failed.push(t.index);
    await audit(env, g.jobId, "harness.repair", { path: "sectioned", sections: targets.map((t) => t.index), failed });
  }
  if (errors.length) throw errors[0] instanceof GenerationError ? errors[0] : new GenerationError(`排版有 ${errors.length} 段暫時失敗，重試中`, "api", true);
  return targets.length;
}

/**
 * step: per-section QA + assembly. Pass 1 measures every section; pass 2 (after repairs) keeps the
 * better render per section and renders any section still broken deterministically from its manuscript.
 */
async function stageAssembleSections(g: GenCtx, pass: 1 | 2): Promise<{ hard: number }> {
  const { env } = g;
  const key = work(g.jobId, pass === 1 ? QA_KEY.design : QA_KEY.repair);
  const saved = await getJson<SavedQa & { sections?: SectionQaSummary[] }>(env, key);
  if (saved) return { hard: (saved.sections ?? []).reduce((a, x) => a + (x.fallback ? 0 : x.hard.length), 0) };
  const plan = (await getJson<SavedPlan>(env, work(g.jobId, "plan.json")))!;
  const ds = (await getJson<SavedDesignSystem>(env, work(g.jobId, "design-system.json")))!;
  const src = await genSources(g);
  const lang = g.options.language === "en" ? "en" : "zh-Hant";
  const endMs = Math.max(src.primary.durationMs, ...src.primary.segments.map((x) => x.endMs));
  const assetIds = Object.keys(src.assets.assets);
  const layout = ds.layout ?? {};
  const renders: (SectionRender | null)[] = [];
  const repairs: (SectionRender | null)[] = [];
  const manuscripts: (string | null)[] = [];
  for (const sec of plan.sections) {
    renders.push(await getJson<SectionRender>(env, secKey(g.jobId, "render", sec.index)));
    repairs.push(pass === 2 ? await getJson<SectionRender>(env, secKey(g.jobId, "repair", sec.index)) : null);
    manuscripts.push((await getJson<SavedManuscript>(env, secKey(g.jobId, "manuscript", sec.index)))?.text || null);
  }
  const { body, summaries, defects, fallbacks, artWarnings: soft } = qaSections({ sections: plan.sections, header: ds.header ?? "", style: ds.style ?? "", layout, renders, repairs, manuscripts, endMs, assetIds, pass });
  let article = sanitizeHtml(body);
  if (g.options.attachTranscript) article = appendToArticle(article, transcriptDetails(src.primary.segments, g.speakerNames, src.report, lang));
  article = assignBlockIds(article);
  await audit(env, g.jobId, "harness.qa", {
    pass,
    path: "sectioned",
    sections: plan.sections.length,
    hardSections: summaries.filter((x) => x.hard.length).map((x) => x.index),
    hard: [...new Set(summaries.flatMap((x) => x.hard))],
    soft: [...new Set([...summaries.flatMap((x) => x.soft), ...(soft.length ? ["art_direction"] : [])])],
    repaired: summaries.filter((x) => x.repaired).map((x) => x.index),
  });
  if (fallbacks.length) {
    log("warn", "harness.section_fallback", { jobId: g.jobId, sections: fallbacks });
    await audit(env, g.jobId, "harness.section_fallback", { sections: fallbacks, chapters: fallbacks.reduce((a, i) => a + plan.sections[i]!.chapters.length, 0), pass });
  }
  await putJson(env, key, { meta: ds.meta!, style: ds.style ?? "", article, qa: null, sections: summaries, defects });
  const hard = summaries.reduce((a, x) => a + (x.fallback ? 0 : x.hard.length), 0);
  await progress(env.DB, g.jobId, pass === 1 ? 92 : 95, hard ? `品質檢查：${summaries.filter((x) => x.hard.length).length} 段需要修正` : "品質檢查通過");
  return { hard };
}

/** usage of a sectioned record: design system + every section render + every repair */
async function sectionedUsage(g: GenCtx): Promise<{ claude: ModelUsage[]; harness: NonNullable<GenerationResult["harness"]> } | null> {
  const plan = await getJson<SavedPlan>(g.env, work(g.jobId, "plan.json"));
  const ds = await getJson<SavedDesignSystem>(g.env, work(g.jobId, "design-system.json"));
  if (plan?.path !== "sectioned" || !ds || ds.failed) return null;
  const claude: ModelUsage[] = [...ds.usage];
  let repairs = 0;
  for (const sec of plan.sections) {
    claude.push(...((await getJson<SavedSection>(g.env, secKey(g.jobId, "render", sec.index)))?.usage ?? []));
    const r = await getJson<SavedSection>(g.env, secKey(g.jobId, "repair", sec.index));
    if (r) {
      repairs++;
      claude.push(...r.usage);
    }
  }
  return { claude, harness: { path: "sectioned", sections: plan.sections.length, repairs } };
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
