/**
 * Inkspool pricing engine — the single source of truth for every number a user pays.
 *
 * All amounts are integer micro-USD (1 USD = 1_000_000 µ$). Rates are public list prices; each has a
 * source note. Change a rate here (or override through env in the Worker) and both the studio quote
 * and the post-run receipt follow.
 *
 * Model of a charge:
 *   quote()  → { estimate, cap } before the run. The user authorises the cap.
 *   finalize() → exact cost from provider-reported usage, never above the cap.
 */

export const MICROS_PER_USD = 1_000_000;

export type SecondaryEngine = "gemini" | "deepgram" | "none";
export type Mode = "editorial" | "minutes" | "transcript";
export type Depth = "brief" | "standard" | "detailed";
export type ChartDensity = "lean" | "balanced" | "rich";
/** 樸素一點 (clean) keeps Claude's output lean; 精緻一點 (crafted) pays for bespoke SVG and illustration. */
export type CraftLevel = "clean" | "crafted";
/**
 * Two-stage hybrid: a prose writer drafts the manuscript, Claude designs the HTML (docs/PHASE9…).
 * Phase 26: "claude" runs the same writer prompts on Claude (Sonnet 5.5 by default), so a whole job can
 * be billed to Anthropic / Bedrock credits; "gemini" stays the default and the rollback.
 */
export type WriterEngine = "gemini" | "claude" | "none";

export interface ClaudeRate {
  /** µ$ per token (== USD per million tokens) */
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

/**
 * Gemini secondary STT window. Phase 18 chose 15 minutes after a 120-minute window stopped around 0:02
 * on a 68-minute recording. With 4 Hydrogen (Phase 26), 30-minute windows matched 15-minute ones on a
 * 75-minute lecture (agreement with Soniox 0.918 vs 0.921, even coverage) at about 60% of the cost:
 * every window bills the whole file's audio. 30 minutes of speech is ~15k output tokens, well under 65k.
 */
export const GEMINI_WINDOW_MINUTES = 30;

export interface Rates {
  /** Soniox async STT: USD 0.10 / hour (soniox.com/pricing, checked 2026-11). */
  sonioxPerMinute: number;
  /**
   * Secondary-STT model rates. These defaults are gemini-4-hydrogen's (USD 1.50 / 1M input, 7.50 / 1M
   * output); config() replaces them with GEMINI_MODEL's rates. Audio is 32 tokens/s on the 4-series
   * (aistudio.google.com/docs/pricing, checked 2026-11-30).
   * gemini-2.5-flash is no longer offered to new projects.
   */
  geminiAudioPerToken: number;
  geminiTextPerToken: number;
  geminiOutputPerToken: number;
  geminiAudioTokensPerSecond: number;
  /** Max audio span per Gemini request so the transcript fits the 65k output-token limit. */
  geminiWindowMinutes: number;
  /** Deepgram Nova-3 multilingual pre-recorded: USD 0.0052 / min (deepgram.com/pricing). */
  deepgramPerMinute: number;
  /** Anthropic list prices (platform.claude.com pricing, cached 2026-11-03). */
  claude: Record<string, ClaudeRate>;
  /** R2 storage + KV write for a hosted page, flat (≈ 2 MB × 5 years). */
  hostingFlat: number;
  /** Inkspool sustainability tip per job. */
  tip: number;
  /** Stripe's practical minimum charge. */
  stripeFloor: number;
}

export const DEFAULT_RATES: Rates = {
  sonioxPerMinute: (0.1 / 60) * MICROS_PER_USD,
  geminiAudioPerToken: 1.5,
  geminiTextPerToken: 1.5,
  geminiOutputPerToken: 7.5,
  geminiAudioTokensPerSecond: 32,
  // one Gemini call per window; every call bills the whole file's audio (audio can't be clipped), so cost ≈ windows × audio
  geminiWindowMinutes: GEMINI_WINDOW_MINUTES,
  deepgramPerMinute: 0.0052 * MICROS_PER_USD,
  claude: {
    "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
    "claude-opus-5": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
    "claude-opus-4-8": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
    "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
    "claude-sonnet-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  },
  hostingFlat: 0.01 * MICROS_PER_USD,
  tip: 0.1 * MICROS_PER_USD,
  stripeFloor: 0.5 * MICROS_PER_USD,
};

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
/**
 * Phase 25 (Option B): sectioned renders, their repairs and the clean single pass run on Sonnet; the
 * design system and the crafted single pass stay on Opus. Phase 25B: Sonnet 5.5 everywhere — Bedrock
 * spells it `global.anthropic.claude-sonnet-5-5` (Bedrock Runtime inference profile), billed at the
 * claude-sonnet-5-5 list rate; the direct API uses claude-sonnet-5-5.
 */
export const DEFAULT_SECTION_MODEL = "claude-sonnet-5-5";

/** Phase 25: who writes the blueprint. "gemini" (Option B default) or "claude" (instant rollback). */
export type BlueprintProvider = "gemini" | "claude";
/**
 * Phase 25: Gemini 4 Neon blueprint. Thinking counts against maxOutputTokens, so the cap is the Claude
 * budget for the same call (floored, and clamped to Neon's 65,536-token output limit); billed only when used.
 * Output estimates reuse the Claude per-minute figures until a real Gemini run recalibrates them.
 */
export const GEMINI_BLUEPRINT = { model: "gemini-4-neon", maxOutput: 65_536, floor: { single: 32_000, window: 16_000, reduce: 16_000 }, timeoutMs: 480_000 } as const;
export function geminiBlueprintMaxTokens(kind: "single" | "window" | "reduce", claudeMax: number): number {
  return Math.min(GEMINI_BLUEPRINT.maxOutput, Math.max(GEMINI_BLUEPRINT.floor[kind], claudeMax));
}
export const isGeminiModel = (model: string) => /^gemini-/.test(model);
/** Phase 26: any Claude id, direct API (`claude-…`) or Bedrock (`anthropic.claude-…`, `global.anthropic.claude-…`) */
export const isClaudeModel = (model: string) => /^claude-/.test(canonicalClaudeModel(model));

/** Gemini list prices per model, µ$ per token (USD per 1M). Paid tier: prompts are not used for training. */
export const GEMINI_RATES: Record<string, { input: number; audio: number; output: number }> = {
  // aistudio.google.com/docs/pricing, checked 2026-12-01. 3.8/3.6 Flash: 1.50 / 7.50 from 2027-01-01 — update before then
  // Gemini 4 (founder-provided list prices, 2026-12-02; ids verified on the key via /v1beta/models)
  "gemini-4-neon": { input: 3.0, audio: 3.0, output: 15.0 },
  "gemini-4-hydrogen": { input: 1.5, audio: 1.5, output: 7.5 },
  "gemini-3.8-flash": { input: 0.75, audio: 0.75, output: 3.75 },
  "gemini-3.6-flash": { input: 0.75, audio: 0.75, output: 3.75 },
  "gemini-3-flash-preview": { input: 0.5, audio: 1.0, output: 3.0 },
  "gemini-3.1-pro-preview": { input: 2.0, audio: 2.0, output: 12.0 },
  "gemini-3.5-flash-lite": { input: 0.3, audio: 0.3, output: 2.5 },
  "gemini-2.5-flash": { input: 0.3, audio: 1.0, output: 2.5 },
};
/**
 * Prose writer (stage 2), founder's routing 2026-12-02: Gemini 4 Hydrogen (daily-use tier) expands
 * Claude's blueprint; Gemini 4 Neon (high tier) writes a whole article from scratch. No older
 * Flash/Pro by default and never Flash-Lite; if the model fails, the pipeline falls back to Claude.
 * Historical note: Flash-Lite is banned for prose (it compressed a 19-minute talk to 40% of the target
 * and ignored attribution rules); models without a published price (3.5/3.7 Flash) are left out so
 * a receipt never bills an unpublished rate. Pro can be chosen explicitly with WRITER_MODEL.
 */
export const WRITER_MODELS = ["gemini-4-hydrogen"] as const;
/**
 * Founder's routing (paid billing, 2026-12-02): Gemini Pro only when Gemini must build the whole
 * article AND its structure from scratch (no Claude blueprint). Stable model id, not the
 * `gemini-pro-latest` alias, so the billed rate can't silently change.
 */
export const PRO_WRITER_MODELS = ["gemini-4-neon"] as const;

/** True for models allowed to write prose: full-tier Gemini Flash / Pro, never Lite, image, TTS or audio variants. */
export function isProseModel(model: string): boolean {
  return (/^gemini-4-(neon|hydrogen)$/.test(model) || /^gemini-[\d.]+-(flash|pro)(-preview)?$/.test(model)) && !/lite/.test(model);
}
/** Daily-use tier: rewrites / expands Claude's blueprint (Gemini 4 Hydrogen; full-tier Flash only by explicit override). */
export function isFlashProseModel(model: string): boolean {
  return isProseModel(model) && (/^gemini-4-hydrogen$/.test(model) || /-flash(-preview)?$/.test(model));
}
/** High tier: whole article + structure from scratch (Gemini 4 Neon; Pro only by explicit override). */
export function isProProseModel(model: string): boolean {
  return isProseModel(model) && (/^gemini-4-neon$/.test(model) || /-pro(-preview)?$/.test(model));
}

/** What Gemini is asked to do: expand/rewrite Claude's blueprint, or write the whole article from scratch. */
export type WriterTask = "expand" | "scratch";

/**
 * Phase 17 §1.3 routing: the high tier (Gemini 4 Neon) writes whenever the prose quality is the
 * product — the 精緻 (crafted) tier, and every whole-article-from-scratch run; 樸素 (clean) expands
 * the blueprint with Gemini 4 Hydrogen to stay lean.
 */
export function usesProWriter(task: WriterTask, craft: CraftLevel = "crafted"): boolean {
  return task === "scratch" || craft === "crafted";
}

/**
 * The writer chain actually used (preference first if it belongs to the tier). Crafted expand falls
 * back to Hydrogen if Neon fails; scratch stays on the high tier. Never Flash-Lite.
 */
export function writerChain(preferred?: string | null, task: WriterTask = "expand", craft: CraftLevel = "clean"): string[] {
  const pro = usesProWriter(task, craft);
  const ok = pro ? isProProseModel : isFlashProseModel;
  const first = preferred && ok(preferred) ? [preferred] : [];
  const base = pro ? [...PRO_WRITER_MODELS, ...(task === "expand" ? WRITER_MODELS : [])] : WRITER_MODELS;
  return [...new Set([...first, ...base])];
}

/** Display name for a writer model on quotes and receipts. */
export function writerLabel(model: string): string {
  if (isClaudeModel(model)) return claudeLabel(model);
  return model === "gemini-4-neon" ? "Gemini 4 Neon" : model === "gemini-4-hydrogen" ? "Gemini 4 Hydrogen" : "Gemini";
}

/** Phase 26: "Claude Sonnet 5.5" for claude-sonnet-5-5 / global.anthropic.claude-sonnet-5-5; "Claude" if unknown */
export function claudeLabel(model: string): string {
  const m = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?$/.exec(canonicalClaudeModel(model));
  if (!m) return "Claude";
  return `Claude ${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
}

/** Unknown Gemini models are priced at the most expensive known rate, so a quote is never understated. */
export function geminiRate(model: string | undefined): { input: number; audio: number; output: number } {
  return (model && GEMINI_RATES[model]) || Object.values(GEMINI_RATES).reduce((a, b) => (b.output > a.output ? b : a));
}

/**
 * Bedrock spells the same models differently: `anthropic.claude-opus-5-5`, inference profiles such as
 * `global.anthropic.claude-opus-5-5` / `us.anthropic.…`, or legacy `…-v1:0` suffixes. Receipts bill
 * the Anthropic list rate of the underlying model (Phase 18 §3).
 */
export function canonicalClaudeModel(model: string): string {
  return model.replace(/^(global|us|eu|apac|jp|au|us-gov)\./, "").replace(/^anthropic\./, "").replace(/-v\d+(:\d+)?$/, "");
}

export function claudeRate(model: string, rates: Rates = DEFAULT_RATES): ClaudeRate {
  const exact = rates.claude[model] ?? rates.claude[canonicalClaudeModel(model)];
  if (exact) return exact;
  // Unknown model ids are priced at the most expensive known rate so a quote is never understated.
  const all = Object.values(rates.claude);
  return all.reduce((a, b) => (b.output > a.output ? b : a));
}

// ───────────────────────── quote ─────────────────────────

export interface QuoteInput {
  /** one entry per audio file, milliseconds */
  audioDurationsMs: number[];
  mode: Mode;
  byoai: boolean;
  depth: Depth;
  chartDensity: ChartDensity;
  useSlides: boolean;
  slidePages: number;
  slideImages: number;
  photoCount: number;
  /** Phase 22: reference web pages pasted in the note line (each ≤ 8,000 chars into blueprint + writer) */
  referencePages?: number;
  secondary: SecondaryEngine;
  host: boolean;
  model?: string;
  /** default "crafted" */
  craftLevel?: CraftLevel;
  /** default "none" (Claude-only) */
  writer?: WriterEngine;
  /** Gemini model the prose line is priced at (default: first of the chain for the writer task) */
  writerModel?: string;
  /** Phase 26: the Claude writer's model when writer is "claude" (default DEFAULT_SECTION_MODEL) */
  claudeWriterModel?: string;
  /** Phase 26: the design system and the crafted single pass (default `model`, i.e. Opus) */
  designModel?: string;
  /** Claude architect stage (blueprint) on? default true. Off → Gemini Pro writes from scratch. */
  architect?: boolean;
  /** Phase 24B kill switch (HARNESS_SECTIONED): false forces the single-pass path. Default true. */
  sectioned?: boolean;
  /** Phase 25: model for section renders, repairs and the clean single pass (default DEFAULT_SECTION_MODEL) */
  sectionModel?: string;
  /** Phase 25: blueprint writer (default "gemini") */
  blueprintProvider?: BlueprintProvider;
  /** Phase 25: the blueprint's model (default gemini-4-neon for "gemini", `model` for "claude") */
  blueprintModel?: string;
}

/**
 * Phase 25: which model each Claude design call runs on (quote and pipeline share this).
 * Phase 26: DESIGN_MODEL (designModel) moves the design system and the crafted single pass off Opus.
 */
export function designModels(input: { model?: string; sectionModel?: string; designModel?: string; craftLevel?: CraftLevel }): { designSystem: string; section: string; single: string } {
  const opus = input.designModel || input.model || DEFAULT_CLAUDE_MODEL;
  const section = input.sectionModel ?? DEFAULT_SECTION_MODEL;
  return { designSystem: opus, section, single: (input.craftLevel ?? "crafted") === "clean" ? section : opus };
}

/** Every receipt line item (a test maps each one through costEventItem into the real D1 schema). */
export const LINE_ITEMS = ["soniox", "gemini", "deepgram", "architect", "writer", "verify", "claude", "hosting", "tip"] as const;
export type LineItem = (typeof LINE_ITEMS)[number];

export interface QuoteLine {
  item: LineItem;
  label: string;
  detail: string;
  estimateMicros: number;
  capMicros: number;
}

/**
 * Phase 18 §2: grounded proper-noun check (≤ 8 names + one line of context each, never the
 * transcript) on Gemini 4 Hydrogen with Google Search. Google Search grounding is billed per search
 * query; Gemini 3 lists US$14 / 1,000 queries and Gemini 4 is assumed to match until the founder's rate
 * card says otherwise.
 */
export const GROUNDING_QUERY_MICROS = 14_000;
export const VERIFY_BUDGET = { model: "gemini-4-hydrogen", inputEstimate: 1_500, inputMax: 4_000, outputEstimate: 600, outputMax: 1_024, queriesEstimate: 4, queriesMax: 8 };

export function verifyCostMicros(u: { model: string; inputTokens: number; outputTokens: number; searchQueries: number }): number {
  const r = geminiRate(u.model);
  return Math.round(u.inputTokens * r.input + u.outputTokens * r.output + u.searchQueries * GROUNDING_QUERY_MICROS);
}

export interface Quote {
  lines: QuoteLine[];
  estimateMicros: number;
  capMicros: number;
  audioMinutes: number;
  claude?: { model: string; inputTokens: number; outputEstimate: number; maxTokens: number };
  /** stage-2 Gemini prose, when the three-stage pipeline runs */
  writer?: { inputTokens: number; outputEstimate: number; maxTokens: number };
  /** stage-1 Claude editorial blueprint, when the three-stage pipeline runs */
  architect?: { model: string; inputTokens: number; outputEstimate: number; maxTokens: number };
  /** Phase 24B: the generation path the pipeline will take (same function as the pipeline's plan step) */
  plan?: GenerationPlan;
  stripe: StripeAdvice;
  /** provider-aware checkout advice (added by the Worker, which knows the payment provider) */
  pay?: PayAdvice;
}

export interface StripeAdvice {
  belowFloor: boolean;
  /** what a one-off Checkout charges (cents) — the cap, lifted to the floor if needed */
  checkoutCents: number;
  floorCents: number;
  topupOptionsCents: number[];
}

/** Claude generation budget per mode and depth. maxTokens includes adaptive thinking. */
export const GENERATION_BUDGET: Record<Exclude<Mode, "transcript">, Record<Depth, { estimate: number; max: number }>> = {
  editorial: {
    brief: { estimate: 16_000, max: 32_000 },
    standard: { estimate: 26_000, max: 48_000 },
    detailed: { estimate: 38_000, max: 64_000 },
  },
  minutes: {
    brief: { estimate: 11_000, max: 24_000 },
    standard: { estimate: 19_000, max: 40_000 },
    detailed: { estimate: 29_000, max: 56_000 },
  },
};
export const CHART_EXTRA: Record<ChartDensity, { estimate: number; max: number }> = {
  lean: { estimate: 0, max: 0 },
  balanced: { estimate: 4_000, max: 8_000 },
  rich: { estimate: 9_000, max: 16_000 },
};
export const TRANSCRIPT_MODE_BUDGET = { estimate: 3_000, max: 8_000 };
export const MAX_OUTPUT_TOKENS = 128_000;

/** Token estimates for what we send Claude (Taiwan Mandarin speech ≈ 230 chars/min). */
export const INPUT_ESTIMATE = {
  systemPrompt: 7_500,
  primaryPerMinute: 360,
  secondaryPerMinute: 330,
  reportBase: 1_500,
  reportPerMinute: 20,
  slideTextPerPage: 250,
  // ≈ w×h/750 for a 1280×960 Studio photo (1,638); covers 16:9 and slides at ≤1280 px wide
  imageTokens: 1_700,
  maxImages: 24,
  /** tokenizer variance headroom used for the cap */
  capFactor: 1.15,
};

/**
 * Output-token multipliers per craft level. `clean` skips bespoke SVG illustration and keeps charts
 * light, which is most of the difference in HTML size; the prose itself is the same length.
 */
export const CRAFT_FACTOR: Record<CraftLevel, { estimate: number; max: number }> = {
  clean: { estimate: 0.6, max: 0.72 },
  crafted: { estimate: 1, max: 1 },
};

/**
 * Output headroom per audio minute beyond the first 20. A flat 56k cap truncated a 68-minute podcast
 * (Phase 11): adaptive thinking and a longer record both grow with the source.
 */
export const LONG_AUDIO_TOKENS_PER_MIN = 400;

export function maxTokensFor(mode: Mode, depth: Depth, chart: ChartDensity, craft: CraftLevel = "crafted", minutes = 0): number {
  if (mode === "transcript") return TRANSCRIPT_MODE_BUDGET.max;
  const base = (GENERATION_BUDGET[mode][depth].max + CHART_EXTRA[chart].max) * CRAFT_FACTOR[craft].max;
  return Math.min(MAX_OUTPUT_TOKENS, Math.round(base + Math.max(0, minutes - 20) * LONG_AUDIO_TOKENS_PER_MIN));
}

export function outputEstimateFor(mode: Mode, depth: Depth, chart: ChartDensity, minutes: number, craft: CraftLevel = "crafted"): number {
  if (mode === "transcript") return TRANSCRIPT_MODE_BUDGET.estimate;
  const base = (GENERATION_BUDGET[mode][depth].estimate + CHART_EXTRA[chart].estimate) * CRAFT_FACTOR[craft].estimate;
  return Math.min(Math.round(base + minutes * 40), maxTokensFor(mode, depth, chart, craft, minutes));
}

/**
 * Stage-1 editorial blueprint (Claude architect): dense notes, not HTML, so it is small next to the
 * design stage. Includes adaptive thinking at effort medium. Grows with the recording.
 */
// measured: a dense 68-minute, 4-speaker podcast produced a 46.5k-token blueprint at effort medium
// (≈ 685 tokens/min incl. thinking); a 12k + 220/min cap truncated it. Estimate from data, generous cap.
// Phase 24D: three real 68-minute blueprints used 16k, 46.5k and 59.7k output tokens (adaptive thinking
// varies run to run on the same transcript); estimate at the mean (≈ 650/min), cap above the largest
export const BLUEPRINT_BUDGET = { estimate: 3_000, max: 16_000, estimatePerMin: 650, maxPerMin: 1_000 };
export const BLUEPRINT_SYSTEM_TOKENS = 3_500;

/** ≤ 8,000 characters of page text ≈ 8k tokens (CJK is about one token per character). */
export const REFERENCE_PAGE_TOKENS = 8_000;

export function blueprintTokens(input: QuoteInput, minutes: number): { input: number; outEstimate: number; outMax: number } {
  const e = INPUT_ESTIMATE;
  let tokens = BLUEPRINT_SYSTEM_TOKENS + minutes * e.primaryPerMinute + (input.referencePages ?? 0) * REFERENCE_PAGE_TOKENS;
  if (input.secondary !== "none") tokens += minutes * e.secondaryPerMinute + e.reportBase + minutes * e.reportPerMinute;
  if (input.useSlides) tokens += input.slidePages * e.slideTextPerPage;
  const b = BLUEPRINT_BUDGET;
  return { input: Math.round(tokens), outEstimate: Math.round(b.estimate + minutes * b.estimatePerMin), outMax: Math.min(MAX_OUTPUT_TOKENS, Math.round(b.max + minutes * b.maxPerMin)) };
}

/** Stage-2 manuscript (Gemini) size: the prose of the record, without markup. Includes a small thinking budget. */
export const WRITER_BUDGET: Record<Depth, { estimate: number; max: number }> = {
  brief: { estimate: 5_000, max: 10_000 },
  standard: { estimate: 8_000, max: 16_000 },
  detailed: { estimate: 12_000, max: 24_000 },
};
export const WRITER_SYSTEM_TOKENS = 4_500;

export function writerTokens(input: QuoteInput, minutes: number, task: WriterTask = "expand"): { input: number; outEstimate: number; outMax: number } {
  const e = INPUT_ESTIMATE;
  let tokens = WRITER_SYSTEM_TOKENS + minutes * e.primaryPerMinute + (input.referencePages ?? 0) * REFERENCE_PAGE_TOKENS;
  // expand: the verified blueprint + the primary transcript (for voice and verbatim quotes)
  if (task === "expand") tokens += blueprintTokens(input, minutes).outEstimate;
  // scratch: Pro plans the structure itself from the transcript and the cross-check report
  else if (input.secondary !== "none") tokens += e.reportBase + minutes * e.reportPerMinute;
  const b = WRITER_BUDGET[input.depth];
  return { input: Math.round(tokens), outEstimate: Math.round(b.estimate + minutes * 30), outMax: b.max + Math.round(minutes * 60) };
}

/**
 * Phase 24B — adaptive sectioned harness. One source of truth for quote() and the pipeline's plan step.
 *
 * The threshold is the estimated *visible* design output (HTML without thinking): above ~24k tokens a
 * single design call starts to truncate or run past 10 minutes, so long records are written and
 * designed in sections of 8–15 minutes of audio, sharing one design system (cached prefix).
 */
export type GenerationPath = "single" | "sectioned" | "sectioned-blueprint";
export interface GenerationPlan {
  path: GenerationPath;
  /** estimated number of sections (the pipeline groups the blueprint's chapters for the real count) */
  sections: number;
  /** Phase 24C: 30-minute blueprint windows (map) before one reduce call; 1 = a single blueprint call */
  windows: number;
  designOutputEstimate: number;
}
/** visible design HTML per audio minute: ≈ 24k at 40 min standard, 25 min detailed */
export const DESIGN_VISIBLE_TOKENS_PER_MIN: Record<Depth, number> = { brief: 400, standard: 600, detailed: 960 };
export const SECTIONED_THRESHOLD_TOKENS = 24_000;
export const SECTION_MINUTES = { min: 8, target: 11.5, max: 15 };
// Phase 24D (real run): at effort high, adaptive thinking spent all of a 12k budget before writing a
// character; max_tokens is a ceiling (billed only when used), so give thinking room
export const DESIGN_SYSTEM_MAX_TOKENS = 24_000;
// measured 18.1k (thinking at effort high + ≈ 9.5k chars of CSS, layout contract, header and .tldr)
export const DESIGN_SYSTEM_OUTPUT_ESTIMATE = 18_000;
export const SECTION_RENDER_MAX_TOKENS = 16_000;
/** a repair of a truncated section gets 1.5× the room */
export const SECTION_REPAIR_MAX_TOKENS = 24_000;
export const SECTION_REPAIR_CAP = 2;
export const SECTION_CONCURRENCY = 3;
/** shared prefix every section render reads from the cache: system + design system + layout contract + outline */
export const SECTION_PREFIX_TOKENS = 7_500 + 5_000 + 1_000;
export const WRITER_SECTION_SUMMARY_TOKENS = 2_000;
/**
 * Section render output (visible + thinking at effort medium) relative to the nominal design estimate:
 * observed ≈ 280 visible tok/min × 1.6 ≈ 450/min, against the 600/min the threshold is expressed in.
 */
// Phase 24D: measured 44.0k output over 6 sections against a nominal 40.7k (1.08×; the RFC's 0.75 was low)
// Phase 26 (real runs on Sonnet 5.5 sections, baseline and all-Claude alike): six or seven sections cost
// US$0.39–0.40 at 68–75 min, ≈ 28k output tokens against the 1.1× estimate's 45k. Estimate only; the cap
// still assumes every section at SECTION_RENDER_MAX_TOKENS.
export const SECTION_OUTPUT_FACTOR = 0.7;
/** Phase 24D: sectioned Gemini writer output incl. thinking (measured 32.3k at 68 min on Gemini 4 Neon) */
export const SECTION_WRITER_OUTPUT_PER_MIN = 480;
/**
 * Phase 26 (real runs): Sonnet 5.5 as the sectioned writer used ≈ 155–255 output tokens/min (US$0.318 at
 * 75 min, US$0.350 at 68 min), well under Gemini's 480 with thinking. Estimate at the top of that range.
 */
export const CLAUDE_SECTION_WRITER_OUTPUT_PER_MIN = 260;
/**
 * Phase 26 (real runs): a Sonnet or Haiku blueprint at effort medium wrote ≈ 8k (75 min) and ≈ 17k (68 min)
 * output tokens against the 650/min Opus-era estimate (≈ 50k). Scales the estimate only; the cap keeps outMax.
 */
export const CLAUDE_LIGHT_BLUEPRINT_OUTPUT_FACTOR = 0.4;

/**
 * Phase 24C: visible blueprint notes per minute (observed ≈ 350/min standard, Phase 24 RFC §3.1). Above
 * 40k a single blueprint call gets slow and truncation-prone (≈ > 110 min standard, > 80 min detailed),
 * so the blueprint is mapped over 30-minute windows (60 s overlap) and reduced once. Not
 * blueprintTokens().outEstimate: that includes thinking (600/min) and would trip at ~62 min.
 */
export const BLUEPRINT_VISIBLE_TOKENS_PER_MIN: Record<Depth, number> = { brief: 280, standard: 350, detailed: 500 };
export const BLUEPRINT_WINDOW_THRESHOLD_TOKENS = 40_000;
export const BLUEPRINT_WINDOW_MS = 30 * 60_000;
export const BLUEPRINT_WINDOW_OVERLAP_MS = 60_000;
/** a last window shorter than this merges into the previous one */
export const BLUEPRINT_WINDOW_MIN_TAIL_MS = 5 * 60_000;
export const BLUEPRINT_REDUCE_BUDGET = { estimate: 6_000, max: 16_000 };
/** a window writes no title, 30-second version or visual plan: a smaller fixed part than a single call */
export const BLUEPRINT_WINDOW_BUDGET = { estimate: 1_000, max: 8_000 };

/** one window's blueprint call (same per-minute density as a single call; quote and pipeline share it) */
export function blueprintWindowTokens(input: QuoteInput, windowMinutes: number): { input: number; outEstimate: number; outMax: number } {
  const t = blueprintTokens(input, windowMinutes);
  const b = BLUEPRINT_BUDGET;
  return { input: t.input, outEstimate: Math.round(BLUEPRINT_WINDOW_BUDGET.estimate + windowMinutes * b.estimatePerMin), outMax: Math.min(MAX_OUTPUT_TOKENS, Math.round(BLUEPRINT_WINDOW_BUDGET.max + windowMinutes * b.maxPerMin)) };
}

export function blueprintVisibleEstimate(depth: Depth, minutes: number): number {
  return Math.round(BLUEPRINT_VISIBLE_TOKENS_PER_MIN[depth] * minutes);
}

/** 30-minute windows with a 60 s lead-in overlap covering 0..durationMs: [startMs, endMs] pairs */
export function blueprintWindows(durationMs: number): [number, number][] {
  const d = Math.max(0, durationMs);
  const n = Math.max(1, Math.ceil(d / BLUEPRINT_WINDOW_MS));
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) out.push([Math.max(0, i * BLUEPRINT_WINDOW_MS - (i ? BLUEPRINT_WINDOW_OVERLAP_MS : 0)), Math.min(d, (i + 1) * BLUEPRINT_WINDOW_MS)]);
  if (out.length > 1 && out[out.length - 1]![1] - n * BLUEPRINT_WINDOW_MS + BLUEPRINT_WINDOW_MS < BLUEPRINT_WINDOW_MIN_TAIL_MS) {
    out.pop();
    out[out.length - 1]![1] = d;
  }
  return out;
}

export function designOutputEstimate(mode: Mode, depth: Depth, chart: ChartDensity, minutes: number, craft: CraftLevel = "crafted"): number {
  if (mode === "transcript") return 0;
  const chartFactor = chart === "rich" ? 1.15 : chart === "lean" ? 0.9 : 1;
  return Math.round(DESIGN_VISIBLE_TOKENS_PER_MIN[depth] * (mode === "minutes" ? 0.8 : 1) * chartFactor * CRAFT_FACTOR[craft].estimate * minutes);
}

export function planGeneration(i: { mode: Mode; depth: Depth; chartDensity: ChartDensity; craftLevel?: CraftLevel; minutes: number; writer?: WriterEngine; byoai: boolean; architect?: boolean; sectioned?: boolean }): GenerationPlan {
  const est = designOutputEstimate(i.mode, i.depth, i.chartDensity, i.minutes, i.craftLevel ?? "crafted");
  const eligible = usesWriter({ writer: i.writer, mode: i.mode, byoai: i.byoai }) && i.architect !== false && i.sectioned !== false;
  if (!eligible || est <= SECTIONED_THRESHOLD_TOKENS) return { path: "single", sections: 1, windows: 1, designOutputEstimate: est };
  const sections = Math.max(2, Math.round(i.minutes / SECTION_MINUTES.target));
  if (blueprintVisibleEstimate(i.depth, i.minutes) > BLUEPRINT_WINDOW_THRESHOLD_TOKENS) {
    return { path: "sectioned-blueprint", sections, windows: blueprintWindows(i.minutes * 60_000).length, designOutputEstimate: est };
  }
  return { path: "sectioned", sections, windows: 1, designOutputEstimate: est };
}

/**
 * Per-section writer cap. Phase 24D (real 68-min run): a 6k cap truncated every 14-minute section on
 * Gemini 4 Neon (thinking counts against maxOutputTokens, and a section is written more densely than its
 * share of one long draft). Floor 12k, 2.5× the even share above that.
 */
export function sectionWriterMaxTokens(wholeMax: number, sections: number): number {
  return Math.max(12_000, Math.ceil((wholeMax / Math.max(1, sections)) * 2.5));
}

/**
 * True when the three-stage pipeline runs: Claude architect (blueprint) → Gemini prose → Claude
 * design. Long recordings included: the blueprint is what keeps a long draft complete and correct
 * (Phase 12 had routed >45 min to Claude-only; the architect stage replaces that workaround).
 * Quote and pipeline both decide through usesWriter, so the price matches the path.
 */
export function usesWriter(input: Pick<QuoteInput, "writer" | "mode" | "byoai"> & { audioDurationsMs?: number[] }): boolean {
  return (input.writer === "gemini" || input.writer === "claude") && input.mode !== "transcript" && !input.byoai;
}

/**
 * Phase 26: the model the prose line is priced at, and its µ$/token. The Claude writer has no chain (one
 * model, failures fall back to the designer writing the prose, unbilled); the Gemini writer keeps its chain.
 */
export function writerPricing(input: Pick<QuoteInput, "writer" | "writerModel" | "claudeWriterModel" | "craftLevel">, task: WriterTask, rates: Rates = DEFAULT_RATES): { model: string; input: number; output: number } {
  if (input.writer === "claude") {
    const model = input.claudeWriterModel || DEFAULT_SECTION_MODEL;
    const r = claudeRate(model, rates);
    return { model, input: r.input, output: r.output };
  }
  const model = writerChain(input.writerModel, task, input.craftLevel ?? "crafted")[0]!;
  const r = geminiRate(model);
  return { model, input: r.input, output: r.output };
}

export function estimateClaudeInputTokens(input: QuoteInput, minutes: number, manuscriptTokens?: number, blueprintTokensOut?: number): number {
  const e = INPUT_ESTIMATE;
  let tokens = e.systemPrompt;
  if (manuscriptTokens != null) {
    // three-stage: Claude designs from Gemini's prose + the verified blueprint (no raw transcripts);
    // without a blueprint (Pro wrote from scratch) the primary transcript rides along for checking
    tokens += manuscriptTokens + e.reportBase + (blueprintTokensOut != null ? blueprintTokensOut : minutes * e.primaryPerMinute);
  } else {
    tokens += minutes * e.primaryPerMinute;
    if (input.secondary !== "none" && input.mode !== "transcript") {
      tokens += minutes * e.secondaryPerMinute + e.reportBase + minutes * e.reportPerMinute;
    }
  }
  if (input.mode !== "transcript") {
    if (input.useSlides) tokens += input.slidePages * e.slideTextPerPage;
    const images = Math.min(e.maxImages, (input.useSlides ? input.slideImages : 0) + input.photoCount);
    tokens += images * e.imageTokens;
  }
  return Math.round(tokens);
}

export function geminiCostMicros(durationMs: number, rates: Rates = DEFAULT_RATES, outputTokens?: number): number {
  const seconds = durationMs / 1000;
  const windows = Math.max(1, Math.ceil(seconds / 60 / rates.geminiWindowMinutes));
  const audioTokens = Math.ceil(seconds * rates.geminiAudioTokensPerSecond);
  const promptTokens = 600;
  const out = outputTokens ?? Math.ceil((seconds / 60) * 330);
  return Math.round(
    windows * (audioTokens * rates.geminiAudioPerToken + promptTokens * rates.geminiTextPerToken) +
      out * rates.geminiOutputPerToken,
  );
}

export function sonioxCostMicros(durationMs: number, rates: Rates = DEFAULT_RATES): number {
  return Math.round((durationMs / 60_000) * rates.sonioxPerMinute);
}

export function deepgramCostMicros(durationMs: number, rates: Rates = DEFAULT_RATES): number {
  return Math.round((durationMs / 60_000) * rates.deepgramPerMinute);
}

export interface ClaudeUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function claudeCostMicros(usage: ClaudeUsage, model: string, rates: Rates = DEFAULT_RATES): number {
  const r = claudeRate(model, rates);
  return Math.round(
    usage.input_tokens * r.input +
      usage.output_tokens * r.output +
      (usage.cache_creation_input_tokens ?? 0) * r.cacheWrite +
      (usage.cache_read_input_tokens ?? 0) * r.cacheRead,
  );
}

export function quote(input: QuoteInput, rates: Rates = DEFAULT_RATES): Quote {
  const totalMs = input.audioDurationsMs.reduce((a, b) => a + Math.max(0, b), 0);
  const minutes = totalMs / 60_000;
  const lines: QuoteLine[] = [];

  const soniox = input.audioDurationsMs.reduce((a, d) => a + sonioxCostMicros(d, rates), 0);
  lines.push({
    item: "soniox",
    label: "主轉錄（Soniox）",
    detail: `${formatMinutes(minutes)} × US$0.10/小時`,
    estimateMicros: soniox,
    capMicros: soniox,
  });

  if (input.secondary === "gemini") {
    const g = input.audioDurationsMs.reduce((a, d) => a + geminiCostMicros(d, rates), 0);
    const gCap = input.audioDurationsMs.reduce(
      (a, d) => a + geminiCostMicros(d, rates, Math.ceil((d / 60_000) * 500)),
      0,
    );
    lines.push({ item: "gemini", label: "對照轉錄（Gemini）", detail: `${formatMinutes(minutes)} 音訊`, estimateMicros: g, capMicros: gCap });
  } else if (input.secondary === "deepgram") {
    const d = input.audioDurationsMs.reduce((a, x) => a + deepgramCostMicros(x, rates), 0);
    lines.push({ item: "deepgram", label: "對照轉錄（Deepgram Nova-3）", detail: `${formatMinutes(minutes)} × US$0.0052/分`, estimateMicros: d, capMicros: d });
  }

  let claude: Quote["claude"];
  let writer: Quote["writer"];
  let architect: Quote["architect"];
  const withArchitect = input.architect !== false;
  const task: WriterTask = withArchitect ? "expand" : "scratch";
  const plan = planGeneration({ mode: input.mode, depth: input.depth, chartDensity: input.chartDensity, craftLevel: input.craftLevel, minutes, writer: input.writer, byoai: input.byoai, architect: withArchitect, sectioned: input.sectioned });
  const sectioned = plan.path !== "single";
  if (usesWriter(input) && withArchitect) {
    // 24C: one blueprint call per 30-minute window (+60 s overlap) and one reduce call; else one call
    const calls: { kind: "single" | "window" | "reduce"; input: number; outEstimate: number; outMax: number }[] = [];
    if (plan.path === "sectioned-blueprint") {
      const wins = blueprintWindows(minutes * 60_000);
      for (const [a, b] of wins) {
        const t = blueprintWindowTokens({ ...input, referencePages: 0 }, (b - a) / 60_000);
        calls.push({ kind: "window", input: t.input + (input.referencePages ?? 0) * REFERENCE_PAGE_TOKENS, outEstimate: t.outEstimate, outMax: t.outMax });
      }
      calls.push({ kind: "reduce", input: BLUEPRINT_SYSTEM_TOKENS + blueprintVisibleEstimate(input.depth, minutes), outEstimate: BLUEPRINT_REDUCE_BUDGET.estimate, outMax: BLUEPRINT_REDUCE_BUDGET.max });
    } else {
      const b = blueprintTokens(input, minutes);
      calls.push({ kind: "single", input: b.input, outEstimate: b.outEstimate, outMax: b.outMax });
    }
    const gemini = (input.blueprintProvider ?? "gemini") === "gemini";
    const model = gemini ? (input.blueprintModel ?? GEMINI_BLUEPRINT.model) : (input.blueprintModel ?? input.model ?? DEFAULT_CLAUDE_MODEL);
    const rate = gemini ? geminiRate(model) : claudeRate(model, rates);
    // Phase 26: Sonnet / Haiku blueprints think far less than the Opus runs the budget was measured on
    const outFactor = !gemini && !/opus/.test(canonicalClaudeModel(model)) ? CLAUDE_LIGHT_BLUEPRINT_OUTPUT_FACTOR : 1;
    // a failed Gemini call falls back to Claude (Sonnet): the cap covers whichever of the two costs more
    const fallback = claudeRate(input.sectionModel ?? DEFAULT_SECTION_MODEL, rates);
    let inTok = 0;
    let outEst = 0;
    let outMax = 0;
    let est = 0;
    let cap = 0;
    for (const c of calls) {
      const max = gemini ? geminiBlueprintMaxTokens(c.kind, c.outMax) : c.outMax;
      inTok += c.input;
      const cOut = Math.round(c.outEstimate * outFactor);
      outEst += cOut;
      outMax += max;
      est += c.input * rate.input + cOut * rate.output;
      const own = c.input * INPUT_ESTIMATE.capFactor * rate.input + max * rate.output;
      cap += gemini ? Math.max(own, c.input * INPUT_ESTIMATE.capFactor * fallback.input + c.outMax * fallback.output) : own;
    }
    const who = gemini ? writerLabel(model) : "Claude";
    architect = { model, inputTokens: inTok, outputEstimate: outEst, maxTokens: outMax };
    lines.push({
      item: "architect",
      label: plan.path === "sectioned-blueprint" ? `架構與查核（${who}，分 ${calls.length - 1} 段）` : `架構與查核（${who}）`,
      detail: `約 ${formatTokens(inTok)} 輸入 + ${formatTokens(outEst)} 輸出 tokens`,
      estimateMicros: Math.round(est),
      capMicros: Math.round(cap),
    });
  }
  if (usesWriter(input)) {
    const w = writerTokens(input, minutes, task);
    const wr = writerPricing(input, task, rates);
    if (sectioned) {
      // each section: system + global summary + its chapters' notes + its transcript slice (±30 s)
      const n = plan.sections;
      // each section reads its chapters' visible notes (not the blueprint's thinking): measured 77k input at 68 min
      const inTok = Math.round(n * (WRITER_SYSTEM_TOKENS + WRITER_SECTION_SUMMARY_TOKENS + INPUT_ESTIMATE.primaryPerMinute) + blueprintVisibleEstimate(input.depth, minutes) + minutes * INPUT_ESTIMATE.primaryPerMinute + (input.referencePages ?? 0) * REFERENCE_PAGE_TOKENS);
      const secMax = sectionWriterMaxTokens(w.outMax, n);
      const outEst = Math.round(minutes * (input.writer === "claude" ? CLAUDE_SECTION_WRITER_OUTPUT_PER_MIN : SECTION_WRITER_OUTPUT_PER_MIN));
      writer = { inputTokens: inTok, outputEstimate: outEst, maxTokens: secMax * n };
      lines.push({
        item: "writer",
        label: `文字撰寫（${writerLabel(wr.model)}，分 ${n} 段）`,
        detail: `約 ${formatTokens(inTok)} 輸入 + ${formatTokens(outEst)} 輸出 tokens`,
        estimateMicros: Math.round(inTok * wr.input + outEst * wr.output),
        capMicros: Math.round(inTok * INPUT_ESTIMATE.capFactor * wr.input + secMax * n * wr.output),
      });
    } else {
      writer = { inputTokens: w.input, outputEstimate: w.outEstimate, maxTokens: w.outMax };
      lines.push({
        item: "writer",
        label: `${task === "scratch" ? "全文撰寫" : "文字撰寫"}（${writerLabel(wr.model)}）`,
        detail: `約 ${formatTokens(w.input)} 輸入 + ${formatTokens(w.outEstimate)} 輸出 tokens`,
        estimateMicros: Math.round(w.input * wr.input + w.outEstimate * wr.output),
        capMicros: Math.round(w.input * INPUT_ESTIMATE.capFactor * wr.input + w.outMax * wr.output),
      });
    }
  }
  if (usesWriter(input) && withArchitect) {
    const v = VERIFY_BUDGET;
    lines.push({
      item: "verify",
      label: "名詞查核（Gemini＋Google 搜尋）",
      detail: `最多 8 個名詞，約 ${v.queriesEstimate} 次搜尋`,
      estimateMicros: verifyCostMicros({ model: v.model, inputTokens: v.inputEstimate, outputTokens: v.outputEstimate, searchQueries: v.queriesEstimate }),
      capMicros: verifyCostMicros({ model: v.model, inputTokens: v.inputMax, outputTokens: v.outputMax, searchQueries: v.queriesMax }),
    });
  }
  if (!input.byoai && sectioned) {
    // design system (effort high) + N section renders sharing a cached prefix (one write, N−1 reads);
    // the cap assumes no cache hits and adds the 2-repair allowance; the estimate excludes repairs.
    // Phase 25: the design system runs on Opus (r), every section render and repair on Sonnet (sr)
    const models = designModels(input);
    const model = models.designSystem;
    const r = claudeRate(model, rates);
    const sr = claudeRate(models.section, rates);
    const n = plan.sections;
    const images = Math.min(INPUT_ESTIMATE.maxImages, (input.useSlides ? input.slideImages : 0) + input.photoCount);
    // the design system sees the blueprint without per-chapter notes (≈ 4k) + photo labels + the outline
    const dsIn = INPUT_ESTIMATE.systemPrompt + 4_000 + images * 60 + 1_000;
    // a section reads its manuscript share + its chapters' visible notes + the global summary (measured ≈ 11.8k
    // uncached per section at 68 min); each photo goes to one section, +1 image of slack in the cap
    const bpVisible = blueprintVisibleEstimate(input.depth, minutes);
    const perSectionIn = Math.round((writer?.outputEstimate ?? 0) / n + bpVisible / n + WRITER_SECTION_SUMMARY_TOKENS + (images / n) * INPUT_ESTIMATE.imageTokens + 800);
    const perSectionCapIn = Math.round((writer?.maxTokens ?? 0) / n + bpVisible / n + WRITER_SECTION_SUMMARY_TOKENS + (Math.ceil(images / n) + 1) * INPUT_ESTIMATE.imageTokens + 800);
    const perSectionOut = Math.min(SECTION_RENDER_MAX_TOKENS, Math.round((plan.designOutputEstimate * SECTION_OUTPUT_FACTOR) / n));
    const prefix = SECTION_PREFIX_TOKENS;
    const est = Math.round(
      dsIn * r.input + DESIGN_SYSTEM_OUTPUT_ESTIMATE * r.output + prefix * sr.cacheWrite + (n - 1) * prefix * sr.cacheRead + n * (perSectionIn * sr.input + perSectionOut * sr.output),
    );
    // cap: every section at its max_tokens, the prefix written once and read after (renders run within
    // the cache TTL), plus the 2-repair allowance (2 × one section's max); Inkspool absorbs anything above
    const sectionIn = perSectionCapIn * INPUT_ESTIMATE.capFactor * sr.input;
    const cap = Math.round(
      dsIn * INPUT_ESTIMATE.capFactor * r.input + DESIGN_SYSTEM_MAX_TOKENS * r.output + prefix * sr.cacheWrite + (n - 1 + SECTION_REPAIR_CAP) * prefix * sr.cacheRead + (n + SECTION_REPAIR_CAP) * (sectionIn + SECTION_RENDER_MAX_TOKENS * sr.output),
    );
    const inTok = dsIn + n * (prefix + perSectionIn);
    const outEst = DESIGN_SYSTEM_OUTPUT_ESTIMATE + n * perSectionOut;
    const maxTok = DESIGN_SYSTEM_MAX_TOKENS + (n + SECTION_REPAIR_CAP) * SECTION_RENDER_MAX_TOKENS;
    claude = { model, inputTokens: inTok, outputEstimate: outEst, maxTokens: maxTok };
    lines.push({
      item: "claude",
      label: "排版與繪圖（Claude）",
      detail: `版面系統 + ${n} 段排版，約 ${formatTokens(inTok)} 輸入 + ${formatTokens(outEst)} 輸出 tokens（上限 ${formatTokens(maxTok)}）`,
      estimateMicros: est,
      capMicros: cap,
    });
  } else if (!input.byoai) {
    // Phase 25: clean single pass on Sonnet, crafted (and the transcript index) on Opus
    const model = input.mode === "transcript" ? (input.model ?? DEFAULT_CLAUDE_MODEL) : designModels(input).single;
    const craft = input.craftLevel ?? "crafted";
    const r = claudeRate(model, rates);
    const inTok = estimateClaudeInputTokens(input, minutes, writer?.outputEstimate, architect?.outputEstimate);
    const inCapTok = writer ? estimateClaudeInputTokens(input, minutes, writer.maxTokens, architect?.maxTokens) : inTok;
    const outEst = outputEstimateFor(input.mode, input.depth, input.chartDensity, minutes, craft);
    const maxTok = maxTokensFor(input.mode, input.depth, input.chartDensity, craft, minutes);
    const est = Math.round(inTok * r.input + outEst * r.output);
    const cap = Math.round(inCapTok * INPUT_ESTIMATE.capFactor * r.input + maxTok * r.output);
    claude = { model, inputTokens: inTok, outputEstimate: outEst, maxTokens: maxTok };
    lines.push({
      item: "claude",
      label: input.mode === "transcript" ? "標題與目錄（Claude）" : "排版與繪圖（Claude）",
      detail: `約 ${formatTokens(inTok)} 輸入 + ${formatTokens(outEst)} 輸出 tokens（上限 ${formatTokens(maxTok)}）`,
      estimateMicros: est,
      capMicros: cap,
    });
  }

  if (input.host) {
    lines.push({ item: "hosting", label: "分享網址與託管", detail: "R2 儲存 + 短網址", estimateMicros: rates.hostingFlat, capMicros: rates.hostingFlat });
  }
  lines.push({ item: "tip", label: "雜支", detail: "每份固定", estimateMicros: rates.tip, capMicros: rates.tip });

  const estimateMicros = lines.reduce((a, l) => a + l.estimateMicros, 0);
  const capMicros = lines.reduce((a, l) => a + l.capMicros, 0);
  return { lines, estimateMicros, capMicros, audioMinutes: minutes, claude, writer, architect, plan, stripe: stripeAdvice(capMicros, rates) };
}

export function microsToCentsCeil(micros: number): number {
  return Math.ceil(micros / 10_000);
}

export function stripeAdvice(capMicros: number, rates: Rates = DEFAULT_RATES): StripeAdvice {
  const floorCents = microsToCentsCeil(rates.stripeFloor);
  const capCents = microsToCentsCeil(capMicros);
  return {
    belowFloor: capCents < floorCents,
    checkoutCents: Math.max(capCents, floorCents),
    floorCents,
    topupOptionsCents: [...TOPUP_OPTIONS_CENTS],
  };
}

export const TOPUP_OPTIONS_CENTS = [300, 500, 1000] as const;

export type PaymentProvider = "newebpay" | "stripe";

/** NewebPay（藍新金流）: flat 2.8 %, no fixed fee, so no minimum beyond the smallest whole amount (NT$1). */
export const NEWEBPAY_PRICING = { minChargeTwd: 1, topupOptionsTwd: [100, 300, 500] as const };

/** Voluntary tipping presets and bounds (whole TWD for NewebPay; USD cents for Stripe). */
export const TIP_PRESETS_TWD = [10, 20, 50, 100] as const;
export const TIP_MIN_TWD = 1;
export const TIP_MAX_TWD = 50_000;
export const TIP_PRESETS_USD_CENTS = [100, 300, 500] as const;
export const TIP_MIN_USD_CENTS = 50;
export const TIP_MAX_USD_CENTS = 500_000;

/** What a one-off checkout charges, in the provider's currency (TWD whole dollars or USD cents). */
export interface PayAdvice {
  provider: PaymentProvider;
  currency: "twd" | "usd";
  /** minor units: whole TWD, or USD cents */
  amount: number;
  floor: number;
  belowFloor: boolean;
  topupOptions: number[];
}

export function payAdvice(capMicros: number, provider: PaymentProvider, usdTwdRate: number, rates: Rates = DEFAULT_RATES): PayAdvice {
  if (provider === "newebpay") {
    const twd = Math.ceil(Math.round((capMicros / MICROS_PER_USD) * usdTwdRate * 100) / 100);
    const floor = NEWEBPAY_PRICING.minChargeTwd;
    return { provider, currency: "twd", amount: Math.max(twd, floor), floor, belowFloor: false, topupOptions: [...NEWEBPAY_PRICING.topupOptionsTwd] };
  }
  const s = stripeAdvice(capMicros, rates);
  return { provider, currency: "usd", amount: s.checkoutCents, floor: s.floorCents, belowFloor: s.belowFloor, topupOptions: s.topupOptionsCents };
}

export function formatPayAmount(currency: "twd" | "usd", amount: number): string {
  return currency === "twd" ? `NT$${amount.toLocaleString("en-US")}` : `US$${(amount / 100).toFixed(amount % 100 === 0 ? 0 : 2)}`;
}

// ───────────────────────── receipt ─────────────────────────

export interface ActualUsage {
  /** audio duration Soniox reports, per file */
  sonioxDurationsMs: number[];
  gemini?: { audioTokens: number; textTokens: number; outputTokens: number };
  deepgramDurationMs?: number;
  /**
   * stage-2 prose (three-stage pipeline): Gemini, or Claude (Phase 26). inputTokens is the whole prompt;
   * for Claude the cached part of it is also reported so the receipt bills cache rates.
   */
  writer?: { model: string; inputTokens: number; outputTokens: number; cacheCreationTokens?: number; cacheReadTokens?: number };
  /** Phase 18 grounded proper-noun check */
  verify?: { model: string; inputTokens: number; outputTokens: number; searchQueries: number };
  /** stage-1 editorial blueprint (Gemini 4 Neon under Option B, or Claude; priced by model) */
  architect?: { model: string; usage: ClaudeUsage }[];
  claude?: { model: string; usage: ClaudeUsage }[];
  hosted: boolean;
}

export interface ReceiptLine {
  item: LineItem;
  label: string;
  detail: string;
  amountMicros: number;
  /** structured facts so the UI can render the line in any language */
  meta?: { minutes?: number; inputTokens?: number; outputTokens?: number; model?: string };
}

export interface Receipt {
  lines: ReceiptLine[];
  subtotalMicros: number;
  /** what the user actually pays: min(subtotal, cap) */
  totalMicros: number;
  capMicros: number;
  /** amount Inkspool absorbed because usage exceeded the quote cap */
  absorbedMicros: number;
}

export function finalize(actual: ActualUsage, capMicros: number, rates: Rates = DEFAULT_RATES): Receipt {
  const lines: ReceiptLine[] = [];
  const sonioxMs = actual.sonioxDurationsMs.reduce((a, b) => a + b, 0);
  lines.push({
    item: "soniox",
    label: "主轉錄（Soniox）",
    detail: `${formatMinutes(sonioxMs / 60_000)} 音訊`,
    amountMicros: actual.sonioxDurationsMs.reduce((a, d) => a + sonioxCostMicros(d, rates), 0),
    meta: { minutes: sonioxMs / 60_000 },
  });
  if (actual.gemini) {
    const g = actual.gemini;
    lines.push({
      item: "gemini",
      label: "對照轉錄（Gemini）",
      detail: `${formatTokens(g.audioTokens)} 音訊 + ${formatTokens(g.textTokens)} 文字 → ${formatTokens(g.outputTokens)} 輸出 tokens`,
      meta: { minutes: sonioxMs / 60_000, inputTokens: g.audioTokens + g.textTokens, outputTokens: g.outputTokens },
      amountMicros: Math.round(
        g.audioTokens * rates.geminiAudioPerToken + g.textTokens * rates.geminiTextPerToken + g.outputTokens * rates.geminiOutputPerToken,
      ),
    });
  }
  if (actual.deepgramDurationMs != null) {
    lines.push({
      item: "deepgram",
      label: "對照轉錄（Deepgram Nova-3）",
      detail: `${formatMinutes(actual.deepgramDurationMs / 60_000)} 音訊`,
      meta: { minutes: actual.deepgramDurationMs / 60_000 },
      amountMicros: deepgramCostMicros(actual.deepgramDurationMs, rates),
    });
  }
  for (const c of actual.architect ?? []) {
    const u = c.usage;
    const inTok = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    lines.push({
      item: "architect",
      label: `架構與查核（${c.model}）`,
      detail: `${formatTokens(inTok)} 輸入 + ${formatTokens(u.output_tokens)} 輸出 tokens`,
      meta: { inputTokens: inTok, outputTokens: u.output_tokens, model: c.model },
      // Phase 25: a Gemini blueprint rides the same line (input/output tokens only) at its Gemini rate
      amountMicros: isGeminiModel(c.model) ? Math.round(inTok * geminiRate(c.model).input + u.output_tokens * geminiRate(c.model).output) : claudeCostMicros(u, c.model, rates),
    });
  }
  if (actual.writer) {
    const w = actual.writer;
    const claudeWriter = isClaudeModel(w.model);
    lines.push({
      item: "writer",
      label: `文字撰寫（${claudeWriter ? claudeLabel(w.model) : "Gemini"}）`,
      detail: `${formatTokens(w.inputTokens)} 輸入 + ${formatTokens(w.outputTokens)} 輸出 tokens`,
      meta: { inputTokens: w.inputTokens, outputTokens: w.outputTokens, model: w.model },
      amountMicros: claudeWriter ? claudeCostMicros(writerClaudeUsage(w), w.model, rates) : Math.round(w.inputTokens * geminiRate(w.model).input + w.outputTokens * geminiRate(w.model).output),
    });
  }
  if (actual.verify) {
    const v = actual.verify;
    lines.push({
      item: "verify",
      label: "名詞查核（Gemini＋Google 搜尋）",
      detail: `${formatTokens(v.inputTokens)} 輸入 + ${formatTokens(v.outputTokens)} 輸出 tokens，${v.searchQueries} 次搜尋`,
      meta: { inputTokens: v.inputTokens, outputTokens: v.outputTokens, model: v.model },
      amountMicros: verifyCostMicros(v),
    });
  }
  for (const c of actual.claude ?? []) {
    const u = c.usage;
    lines.push({
      item: "claude",
      label: `Claude（${c.model}）`,
      detail: `${formatTokens(u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0))} 輸入 + ${formatTokens(u.output_tokens)} 輸出 tokens`,
      meta: { inputTokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), outputTokens: u.output_tokens, model: c.model },
      amountMicros: claudeCostMicros(u, c.model, rates),
    });
  }
  if (actual.hosted) {
    lines.push({ item: "hosting", label: "分享網址與託管", detail: "R2 儲存 + 短網址", amountMicros: rates.hostingFlat });
  }
  lines.push({ item: "tip", label: "雜支", detail: "每份固定", amountMicros: rates.tip });
  const subtotalMicros = lines.reduce((a, l) => a + l.amountMicros, 0);
  const totalMicros = Math.min(subtotalMicros, capMicros);
  return { lines, subtotalMicros, totalMicros, capMicros, absorbedMicros: subtotalMicros - totalMicros };
}

/** Phase 26: a Claude writer's usage back in Messages API shape (inputTokens includes the cached tokens) */
export function writerClaudeUsage(w: { inputTokens: number; outputTokens: number; cacheCreationTokens?: number; cacheReadTokens?: number }): ClaudeUsage {
  const cc = w.cacheCreationTokens ?? 0;
  const cr = w.cacheReadTokens ?? 0;
  return { input_tokens: Math.max(0, w.inputTokens - cc - cr), output_tokens: w.outputTokens, cache_creation_input_tokens: cc, cache_read_input_tokens: cr };
}

/**
 * How much of a one-off Checkout payment to refund after settlement. Stripe keeps a fixed fee on every
 * charge, so a payment lifted to the floor is not refunded below the floor (explained in the receipt).
 */
export function checkoutRefundCents(paidCents: number, totalMicros: number, rates: Rates = DEFAULT_RATES): number {
  const owed = Math.max(microsToCentsCeil(totalMicros), microsToCentsCeil(rates.stripeFloor));
  return Math.max(0, paidCents - owed);
}

// ───────────────────────── formatting ─────────────────────────

export function formatUsd(micros: number, opts: { precise?: boolean } = {}): string {
  const usd = micros / MICROS_PER_USD;
  if (opts.precise || (usd > 0 && usd < 0.01)) return `US$${usd.toFixed(4)}`;
  return `US$${usd.toFixed(2)}`;
}

export function formatTwd(micros: number, rate: number): string {
  const twd = (micros / MICROS_PER_USD) * rate;
  return `≈ NT$${twd < 10 ? twd.toFixed(1) : Math.round(twd).toLocaleString("en-US")}`;
}

/** Compact TWD cost display without the leading "≈ " (e.g. "NT$4.5" or "NT$32"). */
export function formatTwdAmount(micros: number, rate: number): string {
  const twd = (micros / MICROS_PER_USD) * rate;
  if (twd <= 0) return "NT$0";
  if (twd < 10) return `NT$${Math.max(0.1, Math.round(twd * 10) / 10).toFixed(1)}`;
  return `NT$${Math.round(twd).toLocaleString("en-US")}`;
}

export function formatMinutes(minutes: number): string {
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${Math.max(m, minutes > 0 ? 1 : 0)} 分鐘`;
  return m === 0 ? `${h} 小時` : `${h} 小時 ${m} 分`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** Apply PRICE_* env overrides (USD values) on top of defaults. Invalid values are ignored. */
export function ratesFromEnv(env: Record<string, unknown>): Rates {
  const num = (k: string): number | undefined => {
    const v = env[k];
    if (typeof v !== "string" || v.trim() === "") return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const r: Rates = { ...DEFAULT_RATES, claude: { ...DEFAULT_RATES.claude } };
  const soniox = num("PRICE_SONIOX_USD_PER_HOUR");
  if (soniox != null) r.sonioxPerMinute = (soniox / 60) * MICROS_PER_USD;
  const tip = num("PRICE_TIP_USD");
  if (tip != null) r.tip = tip * MICROS_PER_USD;
  const host = num("PRICE_HOSTING_USD");
  if (host != null) r.hostingFlat = host * MICROS_PER_USD;
  const dg = num("PRICE_DEEPGRAM_USD_PER_MIN");
  if (dg != null) r.deepgramPerMinute = dg * MICROS_PER_USD;
  return r;
}
