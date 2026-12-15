import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { config, type Env } from "../env";
import { consumePreviewAllowance, previewBlockedReason } from "../lib/records/paywall";
import { payAdvice, quote, usesProWriter, type Quote, type Receipt } from "../../shared/pricing";
import { DEFAULT_JOB_OPTIONS, EMPTY_CONTEXT, type DraftResponse, type JobContext, type JobDTO, type JobOptions, type JobStatus, type UploadDTO, type UploadKind, type UploadPartDTO } from "../../shared/types";
import { KIND_RULES, MAX_TOTAL_AUDIO_BYTES, MAX_TOTAL_AUDIO_MS, PART_SIZE, extensionOf, safeFilename } from "../../shared/files";
import { all, auditStmt, first, now, parseJson } from "../lib/db";
import { HttpError, badRequest, conflict, forbidden, notFound, readJson, tooLarge, unavailable } from "../lib/http";
import { ensureGuest, ownerOf, requireOwner, type Owner } from "../lib/auth/identity";
import { validateKind, type DetectedType } from "../lib/assets/magic";
import { MAX_IMAGES, extractUrls } from "../lib/assets/urlFetch";
import { audioDurationDetail, durationUpperBoundFromSize } from "../lib/assets/audioDuration";
import { MAX_PDF_BYTES } from "../lib/assets/pdf";
import { imageSize, MAX_IMAGE_EDGE } from "../lib/assets/images";
import { readRange } from "../lib/storage/r2stream";
import { s3AbortMultipart, s3CompleteMultipart, s3Config, s3CreateMultipart, s3PresignPart } from "../lib/storage/presign";
import { base64urlDecode, hmacB64, randomId, timingSafeEqual } from "../lib/security/crypto";
import { cleanMultiline, cleanText } from "../lib/security/escape";
import { checkLimit, d1Count, d1Limit } from "../lib/security/ratelimit";
import { releaseDailyBudget, reserveDailyBudget, verifyTurnstile } from "../lib/security/guards";
import { canGenerate, canTranscribe } from "../lib/providers";
import { checkoutCentsForQuote, holdFromWallet, paymentsAvailable, startCheckout, tipsTotalFor } from "../lib/billing/charges";
import { STAGE_PROGRESS, transition, TERMINAL } from "../lib/jobs/state";
import { dispatchJob } from "../lib/jobs/runner";

export const jobs = new Hono<AppEnv>();

export interface JobRow {
  id: string;
  owner_type: "user" | "guest";
  owner_id: string;
  mode: "editorial" | "minutes" | "transcript";
  byoai: number;
  options_json: string;
  context_json: string;
  status: JobStatus;
  progress: number;
  stage_detail: string | null;
  error_code: string | null;
  error_message: string | null;
  audio_duration_ms: number;
  quote_micros: number;
  quote_json: string | null;
  receipt_json: string | null;
  payment_method: "wallet" | "checkout" | "free" | null;
  payment_status: string;
  record_id: string | null;
  preview?: number;
  audio_deleted_at: number | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
}

interface UploadRow {
  id: string;
  job_id: string;
  kind: UploadKind;
  filename: string;
  content_type: string;
  detected_type: string | null;
  size_bytes: number;
  part_size: number;
  part_count: number;
  r2_key: string;
  r2_upload_id: string | null;
  parts_json?: string;
  duration_ms: number | null;
  position: number;
  status: UploadDTO["status"];
  created_at: number;
}

const OptionsSchema = z.object({
  depth: z.enum(["brief", "standard", "detailed"]).default("standard"),
  chartDensity: z.enum(["lean", "balanced", "rich"]).default("balanced"),
  attachTranscript: z.boolean().default(true),
  useSlides: z.boolean().default(true),
  language: z.enum(["zh-TW", "en", "auto"]).default("zh-TW"),
  host: z.boolean().default(false),
  enhanceAudio: z.boolean().default(true),
  craftLevel: z.enum(["clean", "crafted"]).default("crafted"),
});
const ContextSchema = z.object({
  title: z.string().max(400).default(""),
  speakers: z.string().max(1000).default(""),
  terms: z.string().max(4000).default(""),
  notes: z.string().max(8000).default(""),
  eventDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("").transform(() => undefined)),
});

function cleanContext(ctx: z.infer<typeof ContextSchema>): JobContext {
  return {
    title: cleanText(ctx.title, 120),
    speakers: cleanText(ctx.speakers, 400),
    terms: cleanMultiline(ctx.terms, 2000),
    notes: cleanMultiline(ctx.notes, 6000),
    eventDate: ctx.eventDate,
  };
}

export async function ownedJob(env: Env, id: string, owner: Owner): Promise<JobRow> {
  if (!/^job_[a-z2-9]{20}$/.test(id)) throw notFound("找不到這個工作");
  const job = await first<JobRow>(env.DB, "SELECT * FROM jobs WHERE id = ?", id);
  if (!job || job.owner_type !== owner.type || job.owner_id !== owner.id) throw notFound("找不到這個工作");
  return job;
}

function uploadDto(u: UploadRow): UploadDTO {
  return { id: u.id, kind: u.kind, filename: u.filename, sizeBytes: u.size_bytes, contentType: u.detected_type ?? u.content_type, status: u.status, durationMs: u.duration_ms };
}

type EventRow = { job_id?: string; stage: string; message: string; created_at: number };
type Tips = { total: number; currency: "twd" | "usd" };

export async function jobDto(env: Env, job: JobRow, pre?: { uploads: UploadRow[]; events: EventRow[]; tips: Tips | undefined }): Promise<JobDTO> {
  const [uploads, events, tips] = pre
    ? [pre.uploads, pre.events, pre.tips]
    : await Promise.all([
        all<UploadRow>(env.DB, "SELECT * FROM uploads WHERE job_id = ? AND status != 'aborted' ORDER BY kind, position, created_at", job.id),
        all<EventRow>(env.DB, "SELECT stage, message, created_at FROM job_events WHERE job_id = ? ORDER BY created_at, rowid", job.id),
        job.status === "completed" ? tipsTotalFor(env, { recordId: job.record_id, jobId: job.id }) : Promise.resolve(undefined),
      ]);
  return buildJobDto(env, job, uploads, events, tips);
}

function buildJobDto(env: Env, job: JobRow, uploads: UploadRow[], events: EventRow[], tips: Tips | undefined): JobDTO {
  return {
    id: job.id,
    mode: job.mode,
    byoai: !!job.byoai,
    status: job.status,
    progress: job.progress,
    stageDetail: job.stage_detail,
    errorCode: job.error_code,
    errorMessage: job.error_message,
    options: { ...DEFAULT_JOB_OPTIONS, ...parseJson<Partial<JobOptions>>(job.options_json, {}) },
    context: { ...EMPTY_CONTEXT, ...parseJson<Partial<JobContext>>(job.context_json, {}) },
    audioDurationMs: job.audio_duration_ms,
    quote: parseJson<Quote | null>(job.quote_json, null),
    receipt: parseJson<Receipt | null>(job.receipt_json, null),
    paymentMethod: job.payment_method,
    paymentStatus: job.payment_status,
    recordId: job.status === "completed" ? job.record_id : null,
    ...(tips ? { tips } : {}),
    audioDeletedAt: job.audio_deleted_at,
    uploads: uploads.map(uploadDto),
    events: events.map((e) => ({ stage: e.stage, message: e.message, createdAt: e.created_at })),
    secondary: config(env).secondary,
    createdAt: job.created_at,
    updatedAt: job.updated_at ?? job.created_at,
    completedAt: job.completed_at,
  };
}

function parsePartsJson(raw: string | undefined, partCount: number): UploadPartDTO[] {
  if (!raw) return [];
  const parsed = parseJson<unknown>(raw, null);
  const out = new Map<number, string>();
  if (Array.isArray(parsed)) {
    for (const p of parsed) {
      if (p && typeof p === "object" && Number.isInteger((p as UploadPartDTO).n) && typeof (p as UploadPartDTO).etag === "string" && (p as UploadPartDTO).etag) {
        const n = (p as UploadPartDTO).n;
        if (n >= 1 && n <= partCount) out.set(n, (p as UploadPartDTO).etag);
      }
    }
  } else if (parsed && typeof parsed === "object") {
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const n = Number(k);
      if (Number.isInteger(n) && n >= 1 && n <= partCount && typeof v === "string" && v) out.set(n, v);
    }
  }
  return [...out.entries()].sort((a, b) => a[0] - b[0]).map(([n, etag]) => ({ n, etag }));
}

function recordPartStmt(db: D1Database, uploadId: string, n: number, etag: string): D1PreparedStatement {
  return db
    .prepare("UPDATE uploads SET parts_json = json_set(CASE WHEN json_valid(parts_json) AND json_type(parts_json) = 'object' THEN parts_json ELSE '{}' END, ?, ?) WHERE id = ?")
    .bind(`$."${n}"`, etag, uploadId);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ───────────────────────────── jobs ─────────────────────────────

const CreateJob = z.object({
  mode: z.enum(["editorial", "minutes", "transcript"]),
  byoai: z.boolean().default(false),
  options: OptionsSchema.default(DEFAULT_JOB_OPTIONS),
  context: ContextSchema.default(EMPTY_CONTEXT),
});

jobs.post("/api/jobs", async (c) => {
  const body = await readJson(c, CreateJob);
  await ensureGuest(c);
  const owner = requireOwner(c);
  const recent = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM jobs WHERE owner_type = ? AND owner_id = ? AND status = 'draft' AND created_at > ?", owner.type, owner.id, now() - 3_600_000);
  if ((recent?.n ?? 0) >= 20) throw new HttpError(429, "too_many_drafts", "草稿太多了，先完成或取消一些再新增");
  const id = randomId("job");
  const t = now();
  const optionsJson = JSON.stringify(body.options);
  const contextJson = JSON.stringify(cleanContext(body.context));
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, byoai, options_json, context_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)").bind(
      id,
      owner.type,
      owner.id,
      body.mode,
      body.byoai ? 1 : 0,
      optionsJson,
      contextJson,
      t,
      t,
    ),
    auditStmt(c.env.DB, { actorType: owner.type, actorId: owner.id, action: "job.created", targetType: "job", targetId: id, ipHash: c.get("identity").ipHash }),
  ]);
  // the row we just wrote, with the table's defaults: no read-back (audit P13); a new draft has no uploads or events
  const row: JobRow = {
    id,
    owner_type: owner.type,
    owner_id: owner.id,
    mode: body.mode,
    byoai: body.byoai ? 1 : 0,
    options_json: optionsJson,
    context_json: contextJson,
    status: "draft",
    progress: 0,
    stage_detail: null,
    error_code: null,
    error_message: null,
    audio_duration_ms: 0,
    quote_micros: 0,
    quote_json: null,
    receipt_json: null,
    payment_method: null,
    payment_status: "unpaid",
    record_id: null,
    audio_deleted_at: null,
    created_at: t,
    updated_at: t,
    completed_at: null,
  };
  return c.json(await jobDto(c.env, row, { uploads: [], events: [], tips: undefined }), 201);
});

const PatchJob = z.object({ mode: z.enum(["editorial", "minutes", "transcript"]).optional(), byoai: z.boolean().optional(), options: OptionsSchema.partial().optional(), context: ContextSchema.partial().optional() });

jobs.patch("/api/jobs/:id", async (c) => {
  const job = await ownedJob(c.env, c.req.param("id"), requireOwner(c));
  if (job.status !== "draft") throw conflict("工作已經開始，不能再修改設定");
  const body = await readJson(c, PatchJob);
  const options = { ...DEFAULT_JOB_OPTIONS, ...parseJson<Partial<JobOptions>>(job.options_json, {}), ...(body.options ?? {}) };
  const context = cleanContext({ ...EMPTY_CONTEXT, ...parseJson<JobContext>(job.context_json, EMPTY_CONTEXT), ...(body.context ?? {}) } as z.infer<typeof ContextSchema>);
  // RETURNING: the updated row in the same round trip (audit P13)
  const updated = await c.env.DB.prepare("UPDATE jobs SET mode = ?, byoai = ?, options_json = ?, context_json = ?, updated_at = ? WHERE id = ? AND status = 'draft' RETURNING *")
    .bind(body.mode ?? job.mode, body.byoai === undefined ? job.byoai : body.byoai ? 1 : 0, JSON.stringify(options), JSON.stringify(context), now(), job.id)
    .first<JobRow>();
  return c.json(await jobDto(c.env, updated ?? (await first<JobRow>(c.env.DB, "SELECT * FROM jobs WHERE id = ?", job.id))!));
});

/** Latest restorable draft for the current caller (user or guest), including quote and 6h audio sweep state. */
jobs.get("/api/jobs/draft", async (c) => {
  c.header("Cache-Control", "no-store");
  const owner = ownerOf(c.get("identity"));
  if (!owner) return c.json<DraftResponse>({ draft: null, quote: null, audioExpired: false });
  const candidates = await all<JobRow>(
    c.env.DB,
    "SELECT * FROM jobs WHERE owner_type = ? AND owner_id = ? AND status = 'draft' ORDER BY updated_at DESC LIMIT 5",
    owner.type,
    owner.id,
  );
  if (!candidates.length) return c.json<DraftResponse>({ draft: null, quote: null, audioExpired: false });
  const ids = candidates.map((r) => r.id);
  const marks = ids.map(() => "?").join(",");
  const [uploads, sweptRows] = await Promise.all([
    all<UploadRow>(c.env.DB, `SELECT * FROM uploads WHERE job_id IN (${marks}) AND status != 'aborted' ORDER BY kind, position, created_at`, ...ids),
    all<{ target_id: string }>(c.env.DB, `SELECT DISTINCT target_id FROM audit_logs WHERE action = 'audio.swept' AND target_type = 'job' AND target_id IN (${marks})`, ...ids),
  ]);
  const swept = new Set(sweptRows.map((r) => r.target_id));
  const byJob = new Map<string, UploadRow[]>();
  for (const u of uploads) (byJob.get(u.job_id) ?? byJob.set(u.job_id, []).get(u.job_id)!).push(u);

  const hasContext = (j: JobRow): boolean => {
    const ctx = parseJson<Partial<JobContext>>(j.context_json, {});
    return !!((ctx.notes ?? "").trim() || (ctx.title ?? "").trim() || (ctx.speakers ?? "").trim() || (ctx.terms ?? "").trim());
  };

  let chosen: JobRow | null = null;
  let chosenUploads: UploadRow[] = [];
  let audioExpired = false;
  for (const j of candidates) {
    const ups = byJob.get(j.id) ?? [];
    const hasActiveUpload = ups.some((u) => (u.status === "complete" || u.status === "uploading" || u.status === "pending") && u.kind !== "slide_image");
    const expired = swept.has(j.id) && ups.some((u) => u.kind === "audio" && u.status === "deleted");
    if (hasActiveUpload || expired || hasContext(j)) {
      chosen = j;
      chosenUploads = ups;
      audioExpired = expired;
      break;
    }
  }
  if (!chosen) return c.json<DraftResponse>({ draft: null, quote: null, audioExpired: false });
  const completeUploads = chosenUploads.filter((u) => u.status === "complete");
  const hasCompleteAudio = completeUploads.some((u) => u.kind === "audio");
  const [dto, quoted] = await Promise.all([
    jobDto(c.env, chosen, { uploads: chosenUploads, events: [], tips: undefined }),
    hasCompleteAudio ? computeQuote(c.env, chosen, completeUploads) : Promise.resolve(null),
  ]);
  return c.json<DraftResponse>({ draft: dto, quote: quoted?.quote ?? null, audioExpired });
});

jobs.get("/api/jobs/:id", async (c) => {
  const job = await ownedJob(c.env, c.req.param("id"), requireOwner(c));
  c.header("Cache-Control", "no-store");
  return c.json(await jobDto(c.env, job));
});

/**
 * Many DTOs in four queries (audit P1): the jobs, then every job's uploads, events and paid tips with
 * one IN() query each, grouped in memory. Same output as calling jobDto per job.
 */
export async function jobDtos(env: Env, rows: JobRow[]): Promise<JobDTO[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => "?").join(",");
  const done = rows.filter((r) => r.status === "completed");
  const currency: "twd" | "usd" = config(env).paymentProvider === "newebpay" ? "twd" : "usd";
  const doneIds = done.map((r) => r.id);
  const doneRecs = done.map((r) => r.record_id).filter((x): x is string => !!x);
  const [uploads, events, tipRows] = await Promise.all([
    all<UploadRow>(env.DB, `SELECT * FROM uploads WHERE job_id IN (${marks}) AND status != 'aborted' ORDER BY kind, position, created_at`, ...ids),
    all<EventRow & { job_id: string }>(env.DB, `SELECT job_id, stage, message, created_at FROM job_events WHERE job_id IN (${marks}) ORDER BY created_at, rowid`, ...ids),
    done.length
      ? all<{ id: string; job_id: string | null; record_id: string | null; amount_cents: number }>(
          env.DB,
          `SELECT id, job_id, record_id, amount_cents FROM payments WHERE kind = 'tip' AND status = 'paid' AND currency = ? AND (job_id IN (${doneIds.map(() => "?").join(",")})${doneRecs.length ? ` OR record_id IN (${doneRecs.map(() => "?").join(",")})` : ""})`,
          currency,
          ...doneIds,
          ...doneRecs,
        )
      : Promise.resolve([]),
  ]);
  const byJob = <T extends { job_id: string }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of list) (m.get(x.job_id) ?? m.set(x.job_id, []).get(x.job_id)!).push(x);
    return m;
  };
  const up = byJob(uploads);
  const ev = byJob(events);
  return rows.map((r) => {
    const tips =
      r.status === "completed"
        ? { total: tipRows.filter((p) => p.job_id === r.id || (!!r.record_id && p.record_id === r.record_id)).reduce((a, p) => a + p.amount_cents, 0), currency }
        : undefined;
    return buildJobDto(env, r, up.get(r.id) ?? [], ev.get(r.id) ?? [], tips);
  });
}

jobs.get("/api/jobs", async (c) => {
  const owner = requireOwner(c);
  const rows = await all<JobRow>(c.env.DB, "SELECT * FROM jobs WHERE owner_type = ? AND owner_id = ? AND status NOT IN ('draft','cancelled') ORDER BY created_at DESC LIMIT 30", owner.type, owner.id);
  return c.json({ jobs: await jobDtos(c.env, rows) });
});

export const SSE_TICK_MS = 2000;
export const SSE_FINGERPRINT_SQL = "SELECT status, progress, updated_at, stage_detail, (SELECT COUNT(*) FROM job_events WHERE job_id = ?) AS ev FROM jobs WHERE id = ?";

/** Server-sent events: pushes the job DTO whenever it changes, until a terminal state. */
jobs.get("/api/jobs/:id/events", async (c) => {
  const owner = requireOwner(c);
  const job = await ownedJob(c.env, c.req.param("id"), owner);
  const env = c.env;
  const enc = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Each tick reads one small fingerprint row; the full DTO (3 queries) is built only when it
      // changes. 10 min at 2 s ≈ 300 cheap reads, well under D1's per-invocation query limit
      // (the old loop ran ~3 full queries every 1.5 s, ~1,200 per connection).
      let lastPrint = "";
      let last = "";
      const started = Date.now();
      while (!closed && Date.now() - started < 10 * 60_000) {
        const fp = await first<{ status: string; progress: number; updated_at: number; stage_detail: string | null; ev: number }>(env.DB, SSE_FINGERPRINT_SQL, job.id, job.id);
        if (!fp) break;
        const print = `${fp.status}|${fp.progress}|${fp.updated_at}|${fp.stage_detail ?? ""}|${fp.ev}`;
        if (print !== lastPrint) {
          lastPrint = print;
          const row = await first<JobRow>(env.DB, "SELECT * FROM jobs WHERE id = ?", job.id);
          if (!row) break;
          const dto = JSON.stringify(await jobDto(env, row));
          if (dto !== last) {
            controller.enqueue(enc.encode(`event: job\ndata: ${dto}\n\n`));
            last = dto;
          }
        } else controller.enqueue(enc.encode(`: ping\n\n`));
        if (TERMINAL.includes(fp.status as JobRow["status"])) break;
        await new Promise((r) => setTimeout(r, SSE_TICK_MS));
      }
      controller.close();
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
});

/** Expire a pending NewebPay payment older than its 15-minute trade limit; returns true if the job is back to draft. */
async function expireStaleNewebpay(env: Env, jobId: string): Promise<boolean> {
  const [pending, paid] = await Promise.all([
    first<{ id: string; created_at: number }>(env.DB, "SELECT id, created_at FROM payments WHERE job_id = ? AND kind = 'job' AND provider = 'newebpay' AND status = 'pending' ORDER BY created_at DESC LIMIT 1", jobId),
    first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM payments WHERE job_id = ? AND kind = 'job' AND status IN ('paid','partially_refunded')", jobId),
  ]);
  if (!pending || (paid?.n ?? 0) > 0 || now() - pending.created_at < 16 * 60_000) return false;
  await env.DB.prepare("UPDATE payments SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'pending'").bind(now(), pending.id).run();
  return transition(env.DB, jobId, "awaiting_payment", "draft", "付款頁逾時，可以重新付款").then(() => true).catch(() => false);
}

async function computeQuote(env: Env, job: JobRow, completeUploads?: UploadRow[]): Promise<{ quote: Quote; durationMs: number }> {
  const uploads = completeUploads ?? (await all<UploadRow>(env.DB, "SELECT * FROM uploads WHERE job_id = ? AND status = 'complete'", job.id));
  const audio = uploads.filter((u) => u.kind === "audio");
  const options = { ...DEFAULT_JOB_OPTIONS, ...parseJson<Partial<JobOptions>>(job.options_json, {}) };
  const durations = audio.map((u) => u.duration_ms ?? durationUpperBoundFromSize(u.size_bytes));
  const context = { ...EMPTY_CONTEXT, ...parseJson<Partial<JobContext>>(job.context_json, {}) };
  const cfg = config(env);
  const q = quote(
    {
      audioDurationsMs: durations,
      mode: job.mode,
      byoai: !!job.byoai,
      depth: options.depth,
      chartDensity: options.chartDensity,
      useSlides: options.useSlides,
      slidePages: uploads.filter((u) => u.kind === "slides").length * 20 + uploads.filter((u) => u.kind === "slide_image").length,
      slideImages: uploads.filter((u) => u.kind === "slide_image").length,
      // reference pages from the note line: their text goes to the blueprint + writer, up to 6 images to the designer
      photoCount: uploads.filter((u) => u.kind === "photo").length + Math.min(MAX_IMAGES, extractUrls(context.notes ?? "").length * 2),
      referencePages: extractUrls(context.notes ?? "").length,
      secondary: cfg.secondary,
      host: options.host,
      model: cfg.claudeModel,
      // Phase 25 (Option B): Sonnet sections/clean, Gemini 4 Neon blueprint (priced exactly as the pipeline routes)
      sectionModel: cfg.sectionModel,
      blueprintProvider: cfg.blueprintProvider,
      blueprintModel: cfg.blueprintModel,
      craftLevel: options.craftLevel,
      writer: cfg.writer,
      architect: cfg.architect,
      sectioned: cfg.sectioned,
      writerModel: usesProWriter(cfg.architect ? "expand" : "scratch", options.craftLevel) ? cfg.proWriterModel : cfg.writerModel,
      // Phase 26: Claude writer and a movable design system (priced exactly as the pipeline routes)
      claudeWriterModel: cfg.claudeWriterModel,
      designModel: cfg.designModel,
    },
    cfg.rates,
  );
  return { quote: { ...q, pay: payAdvice(q.capMicros, cfg.paymentProvider, cfg.usdTwdRate, cfg.rates) }, durationMs: durations.reduce((a, b) => a + b, 0) };
}

jobs.get("/api/jobs/:id/quote", async (c) => {
  const job = await ownedJob(c.env, c.req.param("id"), requireOwner(c));
  const { quote: q, durationMs } = await computeQuote(c.env, job);
  const owner = requireOwner(c);
  const blocked = await previewBlockedReason(c.env, owner, { durationMs, byoai: !!job.byoai, ipHash: c.get("identity").ipHash });
  return c.json({ quote: q, audioDurationMs: durationMs, usdTwdRate: config(c.env).usdTwdRate, preview: { eligible: !blocked, reason: blocked } });
});

const StartBody = z.object({ payment: z.enum(["free", "wallet", "checkout", "preview"]).default("free"), turnstileToken: z.string().max(2048).optional() });

const DAY_MS = 24 * 3600_000;
/** A claimed-but-not-yet-queued free draft blocks a parallel start for this long (crash safety). */
const FREE_CLAIM_HOLD_MS = 2 * 60_000;

jobs.post("/api/jobs/:id/start", async (c) => {
  const owner = requireOwner(c);
  const job = await ownedJob(c.env, c.req.param("id"), owner);
  const { payment, turnstileToken } = await readJson(c, StartBody);
  // A NewebPay page that was abandoned (no notify after the 15-minute trade limit) can be retried.
  if (job.status === "awaiting_payment" && (await expireStaleNewebpay(c.env, job.id))) job.status = "draft";
  if (job.status !== "draft") throw conflict("這個工作已經開始了");
  // one read of the job's uploads serves the pending check, the audio check and the quote (audit P6)
  const allUploads = await all<UploadRow>(c.env.DB, "SELECT * FROM uploads WHERE job_id = ?", job.id);
  if (allUploads.some((u) => u.status === "pending" || u.status === "uploading")) throw conflict("還有檔案沒上傳完", "uploads_pending");
  const completeUploads = allUploads.filter((u) => u.status === "complete");
  if (!completeUploads.some((u) => u.kind === "audio")) throw badRequest("至少要上傳一個錄音檔", "no_audio");
  if (!canTranscribe(c.env)) throw unavailable("轉錄服務尚未設定", "stt_unconfigured");
  if (!job.byoai && !canGenerate(c.env)) throw unavailable("排版服務尚未設定，可以先改用「自行使用 AI（素材包）」", "generator_unconfigured");
  const { quote: q, durationMs } = await computeQuote(c.env, job, completeUploads);
  if (durationMs > MAX_TOTAL_AUDIO_MS) throw badRequest("錄音總長超過 6 小時，請分成兩份處理", "too_long");
  await c.env.DB.prepare("UPDATE jobs SET quote_json = ?, quote_micros = ?, audio_duration_ms = ?, updated_at = ? WHERE id = ? AND status = 'draft'").bind(JSON.stringify(q), q.capMicros, durationMs, now(), job.id).run();
  const locked: JobRow = { ...job, quote_json: JSON.stringify(q), quote_micros: q.capMicros, audio_duration_ms: durationMs };
  const queuedRow = (message: string, extra: Partial<JobRow>): JobRow => ({ ...locked, status: "queued", progress: STAGE_PROGRESS.queued, stage_detail: message, ...extra });

  if (payment === "free") {
    // Free generation + voluntary tipping: full unlocked record, actual cost shown after completion.
    await startFree(c, locked, q.capMicros, turnstileToken);
    await dispatchJob(c.env, c.executionCtx, job.id);
    return c.json({ status: "queued" as const, job: await jobDto(c.env, queuedRow("免費開始整理", { payment_method: "free", payment_status: "waived", preview: 0 })) });
  }

  if (payment === "preview") {
    // generate first, pay to unlock: ≤ 30 min, one unpaid record at a time, one preview per IP per 24 h
    const blocked = await previewBlockedReason(c.env, owner, { durationMs, byoai: !!job.byoai, ipHash: c.get("identity").ipHash });
    if (blocked) throw new HttpError(blocked === "has_unpaid" ? 409 : 403, `preview_${blocked}`, blocked === "has_unpaid" ? "你還有一份未付款的預覽，先解鎖或刪除它" : blocked === "too_long" ? "超過 30 分鐘的錄音需要先付款" : blocked === "daily_limit" ? "今天的免費預覽已用完，可以先付款" : "這個版型需要先付款");
    if (!(await consumePreviewAllowance(c.env, c.get("identity").ipHash))) throw new HttpError(403, "preview_daily_limit", "今天的免費預覽已用完，可以先付款");
    // claim atomically: two parallel starts (different networks) must not both get a free preview (audit L1)
    const claim = await c.env.DB.prepare(
      `UPDATE jobs SET preview = 1, payment_status = 'unpaid', updated_at = ?1 WHERE id = ?2 AND status = 'draft'
         AND NOT EXISTS (SELECT 1 FROM records WHERE owner_type = ?3 AND owner_id = ?4 AND payment_status = 'unpaid' AND deleted_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM jobs j2 WHERE j2.owner_type = ?3 AND j2.owner_id = ?4 AND j2.preview = 1 AND j2.id != ?2 AND j2.status NOT IN ('completed','failed','cancelled','draft'))`,
    ).bind(now(), job.id, owner.type, owner.id).run();
    if ((claim.meta.changes ?? 0) !== 1) throw new HttpError(409, "preview_has_unpaid", "你還有一份未付款的預覽，先解鎖或刪除它");
    await transition(c.env.DB, job.id, "draft", "queued", "先整理預覽，完成後付款解鎖");
    await dispatchJob(c.env, c.executionCtx, job.id);
    return c.json({ status: "queued" as const, job: await jobDto(c.env, queuedRow("先整理預覽，完成後付款解鎖", { preview: 1, payment_status: "unpaid" })) });
  }

  if (payment === "wallet") {
    const user = c.get("identity").user;
    if (!user) throw new HttpError(401, "login_required", "使用錢包需要先登入");
    const ok = await holdFromWallet(c.env, locked, user.id);
    if (!ok) throw new HttpError(402, "insufficient_balance", "錢包餘額不足，請先儲值或改用單次付款");
    await transition(c.env.DB, job.id, "draft", "queued", "已從錢包預留費用，開始處理");
    await dispatchJob(c.env, c.executionCtx, job.id);
    return c.json({ status: "queued" as const, job: await jobDto(c.env, queuedRow("已從錢包預留費用，開始處理", { payment_method: "wallet", payment_status: "held" })) });
  }

  if (!paymentsAvailable(c.env)) throw unavailable("付款服務尚未設定", "payments_unconfigured");
  const cfg = config(c.env);
  // NewebPay: whole TWD, cap rounded up, no minimum. Stripe: USD cents, US$0.50 floor.
  const amountCents = cfg.paymentProvider === "newebpay" ? payAdvice(q.capMicros, "newebpay", cfg.usdTwdRate, cfg.rates).amount : checkoutCentsForQuote(q);
  const checkout = await startCheckout(c.env, {
    owner,
    kind: "job",
    jobId: job.id,
    amountCents,
    email: c.get("identity").user?.email ?? null,
    productName: "墨軸 Inkspool 記錄整理",
    description: `${Math.max(1, Math.round(durationMs / 60_000))} 分鐘錄音（跑完只收實際金額，多付的自動退回或轉為錢包餘額）`,
    successPath: `/jobs/${job.id}?paid=1`,
    cancelPath: `/jobs/${job.id}?cancelled=1`,
  });
  await transition(c.env.DB, job.id, "draft", "awaiting_payment");
  return c.json({ status: "awaiting_payment" as const, checkoutUrl: checkout.url });
});

/**
 * Free start guards (audit C1), cheapest first:
 *   1. Cloudflare Turnstile, when both keys are configured
 *   2. this network's free starts today (read-only pre-check)
 *   3. atomic claim: one running free job per owner and per network
 *   4. the site-wide daily budget / job breaker (reserves the quote cap)
 *   5. consume this network's daily allowance
 * then queue. Anything failing after the claim gives the claim and the reservation back.
 */
async function startFree(c: Context<AppEnv>, job: JobRow, capMicros: number, turnstileToken: string | undefined): Promise<void> {
  const env = c.env;
  const cfg = config(env);
  const limits = cfg.abuse;
  const ipHash = c.get("identity").ipHash;
  const owner = { type: job.owner_type, id: job.owner_id };
  const expected = { action: "free_start", hostname: cfg.appUrl.hostname }; // matches src/lib/turnstile.ts
  // Omit optional remoteip: Turnstile pre-renders while audio uploads, and mobile devices often
  // switch IPv4/IPv6 or Wi-Fi/cellular (CGNAT) before Start is tapped; action + hostname still bind the token.
  if (limits.turnstile && !(await verifyTurnstile(limits.turnstile.secretKey, turnstileToken, null, fetch, expected))) {
    throw new HttpError(403, "turnstile_failed", "請先完成真人驗證再開始整理");
  }
  const ipKey = ipHash ? `free-ip:${ipHash}` : null;
  const dailyLimited = () => new HttpError(429, "free_daily_limit", "這個網路今天的免費整理次數已經用完，明天再來試試");
  if (ipKey && limits.freeJobsPerIpDaily > 0 && (await d1Count(env.DB, ipKey, DAY_MS)) >= limits.freeJobsPerIpDaily) throw dailyLimited();

  const t = now();
  const claim = await env.DB.prepare(
    `UPDATE jobs SET payment_method = 'free', payment_status = 'waived', preview = 0, start_ip_hash = ?1, updated_at = ?2
      WHERE id = ?3 AND status = 'draft'
        AND NOT EXISTS (SELECT 1 FROM jobs j2 WHERE j2.owner_type = ?4 AND j2.owner_id = ?5 AND j2.id != ?3 AND j2.payment_method = 'free'
                          AND j2.status NOT IN ('completed','failed','cancelled','awaiting_payment') AND (j2.status != 'draft' OR j2.updated_at > ?6))
        AND (?7 = 0 OR ?1 IS NULL OR NOT EXISTS (SELECT 1 FROM jobs j3 WHERE j3.start_ip_hash = ?1 AND j3.id != ?3 AND j3.payment_method = 'free'
                          AND j3.status NOT IN ('completed','failed','cancelled','awaiting_payment') AND (j3.status != 'draft' OR j3.updated_at > ?6)))`,
  )
    .bind(ipHash, t, job.id, owner.type, owner.id, t - FREE_CLAIM_HOLD_MS, limits.freeActivePerIp ? 1 : 0)
    .run();
  if ((claim.meta.changes ?? 0) !== 1) {
    const cur = await first<{ status: string }>(env.DB, "SELECT status FROM jobs WHERE id = ?", job.id);
    if (cur?.status !== "draft") throw conflict("這個工作已經開始了");
    throw new HttpError(429, "free_job_active", "已經有一份免費整理正在進行，等它完成再開始下一份");
  }
  const unclaim = () =>
    env.DB.prepare("UPDATE jobs SET payment_method = ?, payment_status = ?, start_ip_hash = NULL, free_reserved_micros = 0, free_reserved_day = NULL WHERE id = ? AND status = 'draft'")
      .bind(job.payment_method, job.payment_status, job.id)
      .run();
  let reservation: Awaited<ReturnType<typeof reserveDailyBudget>> = null;
  try {
    reservation = await reserveDailyBudget(env, "job", capMicros);
    if (!reservation) throw new HttpError(503, "free_budget_exhausted", "今天的免費整理額度已經滿了，明天再來試試");
    if (ipKey && limits.freeJobsPerIpDaily > 0 && !(await d1Limit(env.DB, ipKey, limits.freeJobsPerIpDaily, DAY_MS))) throw dailyLimited();
    await env.DB.prepare("UPDATE jobs SET free_reserved_micros = ?, free_reserved_day = ? WHERE id = ?").bind(reservation.micros, reservation.day, job.id).run();
    if (!(await transition(env.DB, job.id, "draft", "queued", "免費開始整理"))) throw conflict("這個工作已經開始了");
  } catch (err) {
    if (reservation) await releaseDailyBudget(env, reservation, reservation.micros).catch(() => undefined);
    await unclaim().catch(() => undefined);
    throw err;
  }
  await auditStmt(env.DB, { actorType: owner.type, actorId: owner.id, action: "job.free_started", targetType: "job", targetId: job.id, ipHash, meta: { capMicros } }).run();
}

jobs.post("/api/jobs/:id/cancel", async (c) => {
  const owner = requireOwner(c);
  const job = await ownedJob(c.env, c.req.param("id"), owner);
  if (job.status !== "draft" && job.status !== "awaiting_payment") throw conflict("工作已經在處理中，不能取消");
  await transition(c.env.DB, job.id, job.status, "cancelled");
  await purgeUploads(c.env, job.id);
  return c.json({ ok: true });
});

export async function purgeUploads(env: Env, jobId: string): Promise<void> {
  const ups = await all<UploadRow>(env.DB, "SELECT * FROM uploads WHERE job_id = ? AND status != 'deleted'", jobId);
  for (const u of ups) if (u.status === "uploading" && u.r2_upload_id) await env.STORAGE.resumeMultipartUpload(u.r2_key, u.r2_upload_id).abort().catch(() => undefined);
  if (ups.length) await env.STORAGE.delete(ups.map((u) => u.r2_key));
  const t = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE uploads SET status = 'deleted', deleted_at = ? WHERE job_id = ?").bind(t, jobId),
    env.DB.prepare("UPDATE jobs SET audio_deleted_at = COALESCE(audio_deleted_at, ?) WHERE id = ?").bind(t, jobId),
    auditStmt(env.DB, { actorType: "system", action: "uploads.purged", targetType: "job", targetId: jobId, meta: { keys: ups.map((u) => u.r2_key) } }),
  ]);
}

// ───────────────────────────── uploads ─────────────────────────────

const CreateUpload = z.object({
  kind: z.enum(["audio", "slides", "slide_image", "photo"]),
  filename: z.string().min(1).max(400),
  size: z.number().int().positive(),
  /** base64url of the first ≤ 4096 bytes, sniffed before any byte is stored */
  head: z.string().min(8).max(6000),
});

async function partToken(env: Env, uploadId: string, n: number): Promise<string> {
  return hmacB64(config(env).sessionSecret, `part:${uploadId}:${n}`);
}

jobs.post("/api/jobs/:id/uploads", async (c) => {
  const owner = requireOwner(c);
  const job = await ownedJob(c.env, c.req.param("id"), owner);
  if (job.status !== "draft") throw conflict("工作已經開始，不能再加檔案");
  if (!(await checkLimit(c, "upload", `create:${owner.id}`))) throw new HttpError(429, "rate_limited", "上傳太頻繁，請稍後再試");
  const body = await readJson(c, CreateUpload);
  const rule = KIND_RULES[body.kind];
  const filename = safeFilename(body.filename);
  const ext = extensionOf(filename);
  if (!rule.extensions.includes(ext)) throw badRequest(`${rule.label}只接受 ${rule.extensions.join("、")}`, "bad_extension");
  if (body.size > rule.maxBytes) throw tooLarge(`${rule.label}單檔上限 ${Math.round(rule.maxBytes / 1024 / 1024)} MB`);
  if (ext === "pdf" && body.size > MAX_PDF_BYTES) throw tooLarge("PDF 上限 60 MB");
  const existing = await all<{ kind: UploadKind; size_bytes: number }>(c.env.DB, "SELECT kind, size_bytes FROM uploads WHERE job_id = ? AND status IN ('pending','uploading','complete')", job.id);
  if (existing.filter((u) => u.kind === body.kind).length >= rule.maxFiles) throw badRequest(`${rule.label}最多 ${rule.maxFiles} 個`, "too_many_files");
  if (body.kind === "audio" && existing.filter((u) => u.kind === "audio").reduce((a, u) => a + u.size_bytes, 0) + body.size > MAX_TOTAL_AUDIO_BYTES) throw tooLarge("錄音總大小超過 4 GB");
  let head: Uint8Array;
  try {
    head = base64urlDecode(body.head);
  } catch {
    throw badRequest("檔案開頭資料格式錯誤", "bad_head");
  }
  const sniff = validateKind(head, body.kind);
  if (!sniff.ok) throw badRequest(sniff.reason, "bad_file_type");

  const id = randomId("up");
  const prefix = body.kind === "audio" ? "tmp-audio" : "uploads";
  const r2Key = `${prefix}/${job.id}/${id}.${sniff.extension}`;
  const partSize = PART_SIZE;
  const partCount = Math.max(1, Math.ceil(body.size / partSize));
  const s3 = s3Config(c.env);
  const r2UploadId = s3 ? await s3CreateMultipart(s3, r2Key, sniff.type) : (await c.env.STORAGE.createMultipartUpload(r2Key, { httpMetadata: { contentType: sniff.type } })).uploadId;
  const position = existing.filter((u) => u.kind === body.kind).length;
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO uploads (id, job_id, kind, filename, content_type, detected_type, size_bytes, part_size, part_count, r2_key, r2_upload_id, position, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?)",
    ).bind(id, job.id, body.kind, filename, sniff.type, sniff.type, body.size, partSize, partCount, r2Key, r2UploadId, position, t),
    c.env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE id = ? AND status = 'draft'").bind(t, job.id),
  ]);
  // every part signed in parallel; order is kept by index (audit P2)
  const parts = await Promise.all(
    Array.from({ length: partCount }, async (_, i) => {
      const n = i + 1;
      const url = s3 ? await s3PresignPart(s3, r2Key, r2UploadId, n) : `/api/uploads/${id}/parts/${n}?t=${encodeURIComponent(await partToken(c.env, id, n))}`;
      return { n, url, size: n < partCount ? partSize : body.size - partSize * (partCount - 1) };
    }),
  );
  return c.json({ uploadId: id, partSize, partCount, direct: !!s3, parts }, 201);
});

async function ownedUpload(c: Context<AppEnv>, uploadId: string): Promise<{ upload: UploadRow; job: JobRow }> {
  if (!/^up_[a-z2-9]{20}$/.test(uploadId)) throw notFound("找不到這個上傳");
  const upload = await first<UploadRow>(c.env.DB, "SELECT * FROM uploads WHERE id = ?", uploadId);
  if (!upload) throw notFound("找不到這個上傳");
  const job = await ownedJob(c.env, upload.job_id, requireOwner(c));
  return { upload, job };
}

jobs.put("/api/uploads/:uploadId/parts/:n", async (c) => {
  const n = Number(c.req.param("n"));
  const { upload, job } = await ownedUpload(c, c.req.param("uploadId"));
  if (!Number.isInteger(n) || n < 1 || n > upload.part_count) throw badRequest("分段編號錯誤");
  if (!timingSafeEqual(await partToken(c.env, upload.id, n), c.req.query("t") ?? "")) throw forbidden("上傳權杖無效");
  if (upload.status !== "uploading" || job.status !== "draft" || !upload.r2_upload_id) throw conflict("這個上傳已經結束");
  const expected = n < upload.part_count ? upload.part_size : upload.size_bytes - upload.part_size * (upload.part_count - 1);
  const len = Number(c.req.header("content-length") ?? "-1");
  if (len !== expected) throw badRequest(`分段大小不符（預期 ${expected} bytes）`, "bad_part_size");
  if (!c.req.raw.body) throw badRequest("沒有內容");
  const part = await c.env.STORAGE.resumeMultipartUpload(upload.r2_key, upload.r2_upload_id).uploadPart(n, c.req.raw.body);
  const t = now();
  await c.env.DB.batch([
    recordPartStmt(c.env.DB, upload.id, n, part.etag),
    c.env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE id = ? AND status = 'draft'").bind(t, job.id),
  ]);
  return c.json({ n, etag: part.etag });
});

const PartsCheckpointBody = z.object({ parts: z.array(z.object({ n: z.number().int().positive(), etag: z.string().min(1).max(200) })).min(1).max(1000) });

/** Checkpoint completed multipart ETags for direct-to-R2 uploads so interrupted uploads can resume. */
jobs.post("/api/uploads/:uploadId/parts", async (c) => {
  const { upload, job } = await ownedUpload(c, c.req.param("uploadId"));
  if (upload.status !== "uploading" || job.status !== "draft" || !upload.r2_upload_id) throw conflict("這個上傳已經結束");
  const { parts } = await readJson(c, PartsCheckpointBody, 256 * 1024);
  const valid = parts.filter((p) => p.n >= 1 && p.n <= upload.part_count);
  if (valid.length) {
    const t = now();
    await c.env.DB.batch([
      ...valid.map((p) => recordPartStmt(c.env.DB, upload.id, p.n, p.etag)),
      c.env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE id = ? AND status = 'draft'").bind(t, job.id),
    ]);
  }
  const fresh = await first<{ parts_json: string }>(c.env.DB, "SELECT parts_json FROM uploads WHERE id = ?", upload.id);
  return c.json({ parts: parsePartsJson(fresh?.parts_json, upload.part_count) });
});

const ResumeUploadBody = z.object({ completedParts: z.array(z.object({ n: z.number().int().positive(), etag: z.string().min(1).max(200) })).max(1000).optional() });

/** Re-sign only the remaining multipart upload URLs for an interrupted draft upload. */
jobs.post("/api/uploads/:uploadId/resume", async (c) => {
  const { upload, job } = await ownedUpload(c, c.req.param("uploadId"));
  if (upload.status !== "uploading" || !upload.r2_upload_id) throw conflict("這個上傳已經結束");
  if (job.status !== "draft") throw conflict("這份工作已經開始，不能再續傳檔案", "job_started");
  const body = await readJson(c, ResumeUploadBody, 256 * 1024).catch(() => ({ completedParts: undefined }));
  const serverParts = parsePartsJson(upload.parts_json, upload.part_count);
  const mergedMap = new Map<number, string>(serverParts.map((p) => [p.n, p.etag]));
  const extra: UploadPartDTO[] = [];
  for (const p of body.completedParts ?? []) {
    if (p.n >= 1 && p.n <= upload.part_count && !mergedMap.has(p.n)) {
      mergedMap.set(p.n, p.etag);
      extra.push(p);
    }
  }
  if (extra.length) {
    await c.env.DB.batch(extra.map((p) => recordPartStmt(c.env.DB, upload.id, p.n, p.etag)));
  }
  const completedParts = [...mergedMap.entries()].sort((a, b) => a[0] - b[0]).map(([n, etag]) => ({ n, etag }));
  const s3 = s3Config(c.env);
  const remainingNums: number[] = [];
  for (let n = 1; n <= upload.part_count; n++) if (!mergedMap.has(n)) remainingNums.push(n);
  const parts = await Promise.all(
    remainingNums.map(async (n) => {
      const url = s3
        ? await s3PresignPart(s3, upload.r2_key, upload.r2_upload_id!, n)
        : `/api/uploads/${upload.id}/parts/${n}?t=${encodeURIComponent(await partToken(c.env, upload.id, n))}`;
      return { n, url, size: n < upload.part_count ? upload.part_size : upload.size_bytes - upload.part_size * (upload.part_count - 1) };
    }),
  );
  return c.json({ uploadId: upload.id, partSize: upload.part_size, partCount: upload.part_count, direct: !!s3, completedParts, parts });
});

const CompleteBody = z.object({ parts: z.array(z.object({ n: z.number().int().positive(), etag: z.string().min(1).max(200) })).min(1).max(1000) });

jobs.post("/api/uploads/:uploadId/complete", async (c) => {
  const { upload, job } = await ownedUpload(c, c.req.param("uploadId"));
  const { parts } = await readJson(c, CompleteBody, 256 * 1024);
  if (upload.status !== "uploading" || !upload.r2_upload_id) throw conflict("這個上傳已經結束");
  if (job.status !== "draft") throw conflict("這份工作已經開始，不能再加檔案", "job_started");
  const sorted = [...parts].sort((a, b) => a.n - b.n);
  if (sorted.length !== upload.part_count || sorted.some((p, i) => p.n !== i + 1)) throw badRequest("分段不完整", "parts_incomplete");
  const s3 = s3Config(c.env);
  try {
    if (s3) await s3CompleteMultipart(s3, upload.r2_key, upload.r2_upload_id, sorted.map((p) => ({ partNumber: p.n, etag: p.etag })));
    else await c.env.STORAGE.resumeMultipartUpload(upload.r2_key, upload.r2_upload_id).complete(sorted.map((p) => ({ partNumber: p.n, etag: p.etag })));
  } catch {
    throw badRequest("上傳的分段無法合併，請重新上傳", "complete_failed");
  }
  const head = await c.env.STORAGE.head(upload.r2_key);
  const reject = async (message: string, code: string) => {
    await c.env.STORAGE.delete(upload.r2_key);
    await c.env.DB.prepare("UPDATE uploads SET status = 'aborted', deleted_at = ? WHERE id = ?").bind(now(), upload.id).run();
    throw badRequest(message, code);
  };
  if (!head || head.size !== upload.size_bytes) return reject("檔案大小和宣告的不一致", "size_mismatch");
  // Never trust the browser: sniff the stored bytes again.
  const first4k = await readRange(c.env.STORAGE, upload.r2_key, 0, Math.min(4096, upload.size_bytes));
  const sniff = validateKind(first4k, upload.kind);
  if (!sniff.ok || sniff.type !== upload.detected_type) return reject("檔案內容和開頭宣告的格式不一致", "type_mismatch");
  let durationMs: number | null = null;
  if (upload.kind === "audio") {
    const detail = await audioDurationDetail(sniff.type as DetectedType, upload.size_bytes, (o, l) => readRange(c.env.STORAGE, upload.r2_key, o, l));
    // a header that claims far less audio than the file holds is refused before any STT is paid (audit M4)
    if (detail.forged) return reject("錄音檔的長度資訊和檔案大小對不起來，請重新匯出後再上傳", "audio_header_mismatch");
    durationMs = detail.ms;
  } else if (upload.kind === "photo" || upload.kind === "slide_image") {
    const dim = imageSize(sniff.type as DetectedType, first4k);
    if (dim && (dim.width > MAX_IMAGE_EDGE || dim.height > MAX_IMAGE_EDGE)) return reject(`圖片邊長超過 ${MAX_IMAGE_EDGE}px`, "image_too_large");
  }
  const completedAt = now();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE uploads SET status = 'complete', duration_ms = ?, completed_at = ? WHERE id = ?").bind(durationMs, completedAt, upload.id),
    c.env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE id = ? AND status = 'draft'").bind(completedAt, job.id),
    auditStmt(c.env.DB, { actorType: job.owner_type, actorId: job.owner_id, action: "upload.completed", targetType: "upload", targetId: upload.id, meta: { kind: upload.kind, size: upload.size_bytes, durationMs } }),
  ]);
  return c.json({ upload: uploadDto({ ...upload, status: "complete", duration_ms: durationMs }) });
});

jobs.delete("/api/uploads/:uploadId", async (c) => {
  const { upload, job } = await ownedUpload(c, c.req.param("uploadId"));
  if (job.status !== "draft") throw conflict("工作已經開始，不能移除檔案");
  const targets: UploadRow[] = [upload];
  // Removing a PDF also cleans up its rendered slide_image pages so they don't linger in storage or quotes.
  if (upload.kind === "slides" && /\.pdf$/i.test(upload.filename)) {
    const base = upload.filename.replace(/\.pdf$/i, "");
    const re = new RegExp(`^${escapeRegex(base)}-p\\d+\\.(webp|jpg|jpeg|png)$`, "i");
    const siblings = await all<UploadRow>(c.env.DB, "SELECT * FROM uploads WHERE job_id = ? AND kind = 'slide_image' AND status != 'deleted'", job.id);
    for (const s of siblings) if (re.test(s.filename)) targets.push(s);
  }
  const s3 = s3Config(c.env);
  for (const u of targets) {
    if (u.status === "uploading" && u.r2_upload_id) {
      if (s3) await s3AbortMultipart(s3, u.r2_key, u.r2_upload_id).catch(() => undefined);
      else await c.env.STORAGE.resumeMultipartUpload(u.r2_key, u.r2_upload_id).abort().catch(() => undefined);
    }
  }
  if (targets.length) await c.env.STORAGE.delete(targets.map((u) => u.r2_key));
  const t = now();
  await c.env.DB.batch([
    ...targets.map((u) => c.env.DB.prepare("UPDATE uploads SET status = 'deleted', deleted_at = ? WHERE id = ?").bind(t, u.id)),
    c.env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE id = ? AND status = 'draft'").bind(t, job.id),
  ]);
  return c.json({ ok: true, deletedIds: targets.map((u) => u.id) });
});
