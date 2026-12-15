import type Anthropic from "@anthropic-ai/sdk";

/** The SDK is ~1.4 MB of source: load it on first use, not on every Worker cold start (Phase 16 perf M5). */
import type * as AnthropicSdk from "@anthropic-ai/sdk";
type AnthropicModule = typeof AnthropicSdk;
let sdk: Promise<AnthropicModule> | null = null;
export const loadAnthropic = (): Promise<AnthropicModule> => (sdk ??= import("@anthropic-ai/sdk"));
import { formatMinutes } from "../../../shared/pricing";
import { reportToMarkdown } from "../crossref/reconcile";
import { compactLines } from "../stt/segments";
import { GenerationFormatError, parseEditorialOutput, parseEditorialOutputLenient, parseTranscriptIndex } from "./parse";
import { genreHintLine, guessGenre } from "./genre";
import { outputLanguage } from "./prompt";
import { anthropicClientOptions, type ClaudeClientOptions } from "./bedrock";
import { BLUEPRINT_SYSTEM, BlueprintFormatError, blueprintBlock, buildBlueprintUserText, parseBlueprint } from "./blueprint";
import { DESIGN_SYSTEM_PROMPT, SYSTEM_PROMPT, TRANSCRIPT_INDEX_SYSTEM, buildUserText, modeInstruction, type PromptOptions } from "./prompt";
import { WRITER_SCRATCH_SYSTEM, WRITER_SYSTEM, buildDesignUserText, buildWriterUserText, craftInstruction } from "./hybrid";
import { GenerationError, type EditorialOutput, type GenerationInput, type HtmlGenerator, type IndexOutput, type ModelUsage } from "./types";
import type { BlueprintOutput, ManuscriptOutput } from "./types";
import { BLUEPRINT_REDUCE_SYSTEM, BLUEPRINT_WINDOW_SYSTEM, WindowFormatError, buildReduceUserText, parseBlueprintReduce, parseBlueprintWindow, windowUserNote, type WindowNotes } from "./blueprintMap";
import { buildDesignSystemContent, buildSectionContent, parseDesignSystem, parseSection, type DesignSystemOutput, type DesignSystemTask, type SectionOutput, type SectionTask } from "./sections";

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface UsageWithIterations {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  iterations?: { type?: string; model?: string; input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }[] | null;
}

/** Price every model that ran: with server-side fallbacks a turn may be served by two models. */
export function usageByModel(model: string, usage: UsageWithIterations): ModelUsage[] {
  const iters = Array.isArray(usage.iterations) ? usage.iterations.filter((x) => x && x.model) : [];
  if (iters.length > 0) {
    return iters.map((it) => ({
      model: it.model!,
      usage: {
        input_tokens: it.input_tokens ?? 0,
        output_tokens: it.output_tokens ?? 0,
        cache_creation_input_tokens: it.cache_creation_input_tokens ?? 0,
        cache_read_input_tokens: it.cache_read_input_tokens ?? 0,
      },
    }));
  }
  return [
    {
      model,
      usage: {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
        cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
      },
    },
  ];
}

export function promptOptions(input: GenerationInput): PromptOptions {
  return {
    mode: input.mode === "minutes" ? "minutes" : "editorial",
    depth: input.options.depth,
    chartDensity: input.options.chartDensity,
    language: input.options.language,
    useSlides: input.options.useSlides && !!input.slidesText,
    hasPhotos: input.images.some((i) => i.kind === "photo"),
    hasSecondary: !!input.secondary && input.secondary.segments.length > 0,
  };
}

export function buildEditorialContent(input: GenerationInput): Anthropic.Beta.Messages.BetaContentBlockParam[] {
  // hybrid: design from Gemini's manuscript; otherwise Claude writes and designs (craft level either way)
  const text = input.manuscript
    ? buildDesignUserText({ ...input, manuscript: input.manuscript }, modeInstruction(promptOptions(input)))
    : `${craftInstruction(input.options.craftLevel)}

${buildClaudeOnlyText(input)}${input.blueprint ? `\n\n${blueprintBlock(input.blueprint)}\n上面是總編輯查核過的藍圖：講者歸屬、章節和事實照藍圖寫，文字由你直接撰寫並排版。` : ""}`;
  const blocks: Anthropic.Beta.Messages.BetaContentBlockParam[] = [{ type: "text", text }];
  if (input.repairNotes) blocks.push({ type: "text", text: input.repairNotes });
  for (const img of input.images) {
    blocks.push({ type: "text", text: `asset id: ${img.id}` });
    blocks.push({ type: "image", source: { type: "base64", media_type: img.mime, data: img.base64 } });
  }
  return blocks;
}

function buildClaudeOnlyText(input: GenerationInput): string {
  return buildUserText({
    options: promptOptions(input),
    context: input.context,
    speakerMap: input.speakerNames,
    primaryCompact: compactLines(input.primary.segments, input.speakerNames),
    secondaryCompact: input.secondary ? compactLines(input.secondary.segments, new Map()) : null,
    reportMarkdown: reportToMarkdown(input.report, input.speakerNames),
    slidesText: input.options.useSlides ? input.slidesText : null,
    assets: input.images.map((i) => ({ id: i.id, kind: i.kind, label: i.label })),
    genreHint: genreHintLine(guessGenre({ title: input.context.title, notes: input.context.notes, segments: input.primary.segments })),
    durationLabel: formatMinutes(input.primary.durationMs / 60_000),
  });
}

/**
 * Claude Messages API (streaming, adaptive thinking, effort high) with server-side refusal
 * fallbacks. Real network adapter — never used when INKSPOOL_MOCK_EXTERNAL=1.
 */
export class ClaudeGenerator implements HtmlGenerator {
  readonly name = "claude";
  private clientP: Promise<Anthropic> | null = null;

  private readonly opts: ClaudeClientOptions;

  /** a bare API key (direct Anthropic) or client options from claudeClientOptions (Anthropic or Bedrock) */
  constructor(opts: ClaudeClientOptions | string, fetchImpl?: FetchLike) {
    this.opts = typeof opts === "string" ? anthropicClientOptions(opts, fetchImpl) : opts;
  }

  private client(): Promise<Anthropic> {
    const o = this.opts;
    return (this.clientP ??= loadAnthropic().then(({ default: A }) => new A({ apiKey: o.apiKey, maxRetries: 2, timeout: 30 * 60 * 1000, ...(o.baseURL ? { baseURL: o.baseURL } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) })));
  }

  private async run(model: string, maxTokens: number, system: string, content: Anthropic.Beta.Messages.BetaContentBlockParam[], effort: "low" | "medium" | "high") {
    try {
      const stream = (await this.client()).beta.messages.stream({
        model,
        max_tokens: maxTokens,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content }],
        thinking: { type: "adaptive" },
        output_config: { effort },
        // server-side refusal fallbacks exist on the Claude API only (not on Bedrock)
        ...(this.opts.provider === "bedrock" ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
      });
      const final = await stream.finalMessage();
      const usage = usageByModel(final.model, final.usage as unknown as UsageWithIterations);
      const text = final.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      return { final, usage, text };
    } catch (err) {
      if (err instanceof GenerationError) throw err;
      const { default: A } = await loadAnthropic();
      const tag = (g: GenerationError, status?: number) => {
        g.model = model;
        if (typeof status === "number") g.status = status;
        return g;
      };
      if (err instanceof A.RateLimitError) throw tag(new GenerationError("Claude 目前忙碌（rate limit）", "api", true), err.status);
      if (err instanceof A.AuthenticationError || err instanceof A.PermissionDeniedError) throw tag(new GenerationError("Claude API 金鑰無效或沒有權限", "api", false), err.status);
      if (err instanceof A.BadRequestError) {
        const nested = (err.error as { error?: { message?: unknown }; message?: unknown } | undefined);
        const detail = typeof nested?.error?.message === "string" ? nested.error.message : typeof nested?.message === "string" ? nested.message : err.message;
        throw tag(new GenerationError(`Claude 拒絕了請求（${err.status ?? 400}）：${detail.slice(0, 300)}`, "api", false), err.status ?? 400);
      }
      if (err instanceof A.InternalServerError || err instanceof A.APIConnectionError) throw tag(new GenerationError("Claude 暫時無法連線", "api", true), err instanceof A.APIError ? err.status : undefined);
      if (err instanceof A.APIError) throw tag(new GenerationError(`Claude API 錯誤（${err.status ?? "?"}）`, "api", (err.status ?? 500) >= 500), err.status);
      throw err;
    }
  }

  /** Stage 1: the fact-checked editorial blueprint (notes, not HTML), effort medium. */
  async blueprint(input: GenerationInput, maxTokens: number): Promise<BlueprintOutput> {
    // effort medium (Phase 17 §1.3): at low the notes turned into terse literal shorthand ("住在未來")
    // that the writer copied verbatim; medium keeps nuanced phrasing. Notes stay compact (see BLUEPRINT_SYSTEM).
    const { final, usage, text } = await this.run(input.model, maxTokens, BLUEPRINT_SYSTEM, [{ type: "text", text: buildBlueprintUserText(input) }], "medium");
    if (final.stop_reason === "refusal") throw new GenerationError("Claude 拒絕處理這段內容", "refusal", false, usage);
    // a blueprint cut off by the token cap silently drops the end of the recording (Naval v2 lost its
    // last 9 minutes and the glossary this way): reject it so the job falls back instead
    if (final.stop_reason === "max_tokens") throw new GenerationError("編輯藍圖超過長度上限，內容不完整", "truncated", false, usage);
    try {
      return { text: parseBlueprint(text), usage };
    } catch (err) {
      if (err instanceof BlueprintFormatError) throw new GenerationError(`編輯藍圖不完整：${err.message}`, "format", false, usage);
      throw err;
    }
  }

  /**
   * Phase 26: the prose manuscript on Claude — the Gemini writer's prompts unchanged (WRITER_SYSTEM to
   * expand a blueprint, WRITER_SCRATCH_SYSTEM without one). Effort low to expand (the blueprint already
   * holds the plan, as Gemini's thinkingLevel low), medium from scratch. The caller checks the length.
   */
  async manuscript(input: GenerationInput, maxTokens: number, feedback?: string): Promise<ManuscriptOutput> {
    const user = buildWriterUserText(input) + (feedback ? `\n\n# 上一版太短\n${feedback}。請照逐字稿把漏掉的例子、數字、對話補回來，整份重交。` : "");
    const { final, usage, text } = await this.run(input.model, maxTokens, input.blueprint ? WRITER_SYSTEM : WRITER_SCRATCH_SYSTEM, [{ type: "text", text: user }], input.blueprint ? "low" : "medium");
    if (final.stop_reason === "refusal") throw new GenerationError("Claude 拒絕處理這段內容", "refusal", false, usage);
    return { text, usage, stopReason: final.stop_reason ?? "end_turn" };
  }

  async editorial(input: GenerationInput): Promise<EditorialOutput> {
    // three-stage design gets the lean design prompt; Claude-only / fallback keeps the full one
    const { final, usage, text } = await this.run(input.model, input.maxTokens, input.manuscript && input.blueprint ? DESIGN_SYSTEM_PROMPT : SYSTEM_PROMPT, buildEditorialContent(input), "high");
    if (final.stop_reason === "refusal") throw new GenerationError("Claude 拒絕處理這段內容", "refusal", false, usage);
    if (final.stop_reason === "max_tokens") {
      // Phase 24A: hand the partial answer to the QA gate (it repairs once) instead of failing the job
      try {
        const partial = parseEditorialOutputLenient(text);
        return { meta: partial.meta, style: partial.style, article: partial.article, usage, stopReason: "max_tokens" };
      } catch {
        throw new GenerationError("輸出超過長度上限，記錄不完整", "truncated", false, usage);
      }
    }
    try {
      const parsed = parseEditorialOutput(text);
      return { ...parsed, usage, stopReason: final.stop_reason ?? "end_turn" };
    } catch (err) {
      if (err instanceof GenerationFormatError) throw new GenerationError(`Claude 的輸出格式不正確：${err.message}`, "format", true, usage);
      throw err;
    }
  }

  /** Phase 24C: one 30-minute window of the blueprint (effort medium) */
  async blueprintWindow(input: GenerationInput, w: { index: number; total: number; startMs: number; endMs: number }, maxTokens: number): Promise<BlueprintOutput> {
    const text0 = `${buildBlueprintUserText(input)}\n\n${windowUserNote(w)}`;
    const { final, usage, text } = await this.run(input.model, maxTokens, BLUEPRINT_WINDOW_SYSTEM, [{ type: "text", text: text0 }], "medium");
    if (final.stop_reason === "refusal") throw new GenerationError("Claude 拒絕處理這段內容", "refusal", false, usage);
    if (final.stop_reason === "max_tokens") throw new GenerationError(`藍圖第 ${w.index + 1} 段超過長度上限`, "truncated", false, usage);
    try {
      return { text: parseBlueprintWindow(text), usage };
    } catch (err) {
      if (err instanceof WindowFormatError) throw new GenerationError(`藍圖第 ${w.index + 1} 段格式不正確：${err.message}`, "format", true, usage);
      throw err;
    }
  }

  /** Phase 24C: speaker map, title, 30-second version and closing blocks over every window (effort medium) */
  async blueprintReduce(input: GenerationInput, windows: WindowNotes[], maxTokens: number): Promise<BlueprintOutput> {
    const content = buildReduceUserText(windows, input.context, outputLanguage(input.options.language));
    const { final, usage, text } = await this.run(input.model, maxTokens, BLUEPRINT_REDUCE_SYSTEM, [{ type: "text", text: content }], "medium");
    if (final.stop_reason === "refusal") throw new GenerationError("Claude 拒絕處理這段內容", "refusal", false, usage);
    try {
      return { text: parseBlueprintReduce(text), usage };
    } catch (err) {
      if (err instanceof WindowFormatError) throw new GenerationError(`合併藍圖格式不正確：${err.message}`, "format", true, usage);
      throw err;
    }
  }

  /** Phase 24B: meta + all CSS + layout contract + header and 30-second version (effort high, ≤ 12k) */
  async designSystem(input: GenerationInput, task: DesignSystemTask): Promise<DesignSystemOutput> {
    const { final, usage, text } = await this.run(input.model, task.maxTokens, DESIGN_SYSTEM_PROMPT, buildDesignSystemContent(input, task), "high");
    if (final.stop_reason === "refusal") throw new GenerationError("Claude 拒絕處理這段內容", "refusal", false, usage);
    // Phase 24D: thinking can use the whole budget before any text; say so (and retry) instead of "format"
    if (final.stop_reason === "max_tokens" && !/<\/inkspool-style>/i.test(text)) throw new GenerationError("版面系統超過長度上限", "truncated", true, usage);
    try {
      return { ...parseDesignSystem(text), usage, stopReason: final.stop_reason ?? "end_turn" };
    } catch (err) {
      if (err instanceof GenerationFormatError) throw new GenerationError(`版面系統格式不正確：${err.message}`, "format", true, usage);
      throw err;
    }
  }

  /** Phase 24B: one section, same system prompt + cached shared block, effort medium (≤ 10k) */
  async renderSection(input: GenerationInput, task: SectionTask): Promise<SectionOutput> {
    const { final, usage, text } = await this.run(input.model, task.maxTokens, DESIGN_SYSTEM_PROMPT, buildSectionContent(task), "medium");
    if (final.stop_reason === "refusal") throw new GenerationError("Claude 拒絕處理這段內容", "refusal", false, usage);
    const truncated = final.stop_reason === "max_tokens";
    try {
      return { html: parseSection(text, truncated), usage, stopReason: final.stop_reason ?? "end_turn" };
    } catch (err) {
      if (err instanceof GenerationFormatError) throw new GenerationError(`第 ${task.index + 1} 段排版格式不正確：${err.message}`, "format", true, usage);
      throw err;
    }
  }

  async transcriptIndex(input: GenerationInput): Promise<IndexOutput> {
    const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [
      {
        type: "text",
        text: [
          input.context.title ? `活動名稱：${input.context.title}` : "",
          input.speakerNames.size ? `講者對應：${[...input.speakerNames].map(([k, v]) => `${k}=${v}`).join("、")}` : "",
          `輸出語言：${outputLanguage(input.options.language)}`,
          "<transcript>",
          compactLines(input.primary.segments, input.speakerNames),
          "</transcript>",
        ]
          .filter(Boolean)
          .join("\n"),
      },
    ];
    const { final, usage, text } = await this.run(input.model, input.maxTokens, TRANSCRIPT_INDEX_SYSTEM, content, "medium");
    if (final.stop_reason === "refusal") throw new GenerationError("Claude 拒絕處理這段內容", "refusal", false, usage);
    try {
      return { meta: parseTranscriptIndex(text), usage };
    } catch (err) {
      if (err instanceof GenerationFormatError) throw new GenerationError(`Claude 的輸出格式不正確：${err.message}`, "format", true, usage);
      throw err;
    }
  }
}
