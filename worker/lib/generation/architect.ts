/**
 * Phase 25 (Option B): who writes the editorial blueprint.
 *
 *   BLUEPRINT_PROVIDER=gemini (default)  Gemini 4 Neon writes the single blueprint, the 24C window notes
 *                                        and the reduce, in the exact Markdown contract Claude used
 *                                        (same system prompts, same parsers). Any failure (no key,
 *                                        timeout, 429/5xx, safety block, truncation, bad format) falls
 *                                        back to Claude Sonnet for that one call, so a job never stalls.
 *   BLUEPRINT_PROVIDER=claude            the Phase 24 Opus blueprint, unchanged (instant rollback).
 *
 * Gemini usage is reported as ModelUsage { model: "gemini-4-neon", input/output tokens } so it rides the
 * existing architect receipt line (cost_events.item = claude_blueprint, meta_json.model = the Gemini id)
 * and finalize() prices it at the Gemini rate. Failed calls are never billed.
 */
import { GEMINI_BLUEPRINT, geminiBlueprintMaxTokens } from "../../../shared/pricing";
import { BLUEPRINT_SYSTEM, BlueprintFormatError, buildBlueprintUserText, parseBlueprint } from "./blueprint";
import { BLUEPRINT_REDUCE_SYSTEM, BLUEPRINT_WINDOW_SYSTEM, WindowFormatError, buildReduceUserText, parseBlueprintReduce, parseBlueprintWindow, windowUserNote, type WindowNotes } from "./blueprintMap";
import { countMockCall } from "./mock";
import { outputLanguage } from "./prompt";
import { apiErrorDetail } from "../jobs/diagnostics";
import { GenerationError, type BlueprintOutput, type GenerationInput, type HtmlGenerator, type ModelUsage } from "./types";

export interface BlueprintWindow {
  index: number;
  total: number;
  startMs: number;
  endMs: number;
}

export type BlueprintStage = "blueprint" | "blueprint-window" | "blueprint-reduce";

export interface Blueprinter {
  readonly name: string;
  blueprint(input: GenerationInput, maxTokens: number): Promise<BlueprintOutput>;
  blueprintWindow(input: GenerationInput, w: BlueprintWindow, maxTokens: number): Promise<BlueprintOutput>;
  blueprintReduce(input: GenerationInput, windows: WindowNotes[], maxTokens: number): Promise<BlueprintOutput>;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
const BASE = "https://generativelanguage.googleapis.com";

/** Gemini 4 Neon blueprint (generateContent, text in → Markdown out). Real network adapter. */
export class GeminiBlueprintGenerator implements Blueprinter {
  readonly name = "gemini-blueprint";
  constructor(
    private readonly apiKey: string,
    readonly model: string = GEMINI_BLUEPRINT.model,
    // Phase 23 lesson: never the bare global `fetch` called as `this.fetchImpl(...)` ("Illegal invocation" in Workers)
    private readonly fetchImpl: FetchLike = (i, init) => fetch(i, init),
    private readonly timeoutMs: number = GEMINI_BLUEPRINT.timeoutMs,
  ) {}

  async blueprint(input: GenerationInput, maxTokens: number): Promise<BlueprintOutput> {
    const r = await this.call(BLUEPRINT_SYSTEM, buildBlueprintUserText(input), geminiBlueprintMaxTokens("single", maxTokens), "medium", "編輯藍圖");
    try {
      return { text: parseBlueprint(r.text), usage: r.usage };
    } catch (err) {
      if (err instanceof BlueprintFormatError) throw new GenerationError(`Gemini 編輯藍圖不完整：${err.message}`, "format", false, r.usage);
      throw err;
    }
  }

  async blueprintWindow(input: GenerationInput, w: BlueprintWindow, maxTokens: number): Promise<BlueprintOutput> {
    const r = await this.call(BLUEPRINT_WINDOW_SYSTEM, `${buildBlueprintUserText(input)}\n\n${windowUserNote(w)}`, geminiBlueprintMaxTokens("window", maxTokens), "low", `藍圖第 ${w.index + 1} 段`);
    try {
      return { text: parseBlueprintWindow(r.text), usage: r.usage };
    } catch (err) {
      if (err instanceof WindowFormatError) throw new GenerationError(`Gemini 藍圖第 ${w.index + 1} 段格式不正確：${err.message}`, "format", true, r.usage);
      throw err;
    }
  }

  async blueprintReduce(input: GenerationInput, windows: WindowNotes[], maxTokens: number): Promise<BlueprintOutput> {
    const r = await this.call(BLUEPRINT_REDUCE_SYSTEM, buildReduceUserText(windows, input.context, outputLanguage(input.options.language)), geminiBlueprintMaxTokens("reduce", maxTokens), "medium", "合併藍圖");
    try {
      return { text: parseBlueprintReduce(r.text), usage: r.usage };
    } catch (err) {
      if (err instanceof WindowFormatError) throw new GenerationError(`Gemini 合併藍圖格式不正確：${err.message}`, "format", true, r.usage);
      throw err;
    }
  }

  private async call(system: string, user: string, maxOutputTokens: number, thinkingLevel: "low" | "medium", what: string): Promise<{ text: string; usage: ModelUsage[] }> {
    // build the body outside the try: a prompt bug must surface as itself, not as a network failure
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens, thinkingConfig: { thinkingLevel } },
    });
    let res: Response;
    try {
      res = await this.fetchImpl(`${BASE}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": this.apiKey, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      const name = cause instanceof Error ? cause.name : "Error";
      throw new GenerationError(name === "TimeoutError" || name === "AbortError" ? `Gemini ${what}逾時（${this.model}）` : `Gemini ${what}請求失敗（${this.model}：${name}）`, "api", true);
    }
    if (!res.ok) {
      const detail = await apiErrorDetail(res);
      const err = new GenerationError(`Gemini ${what}失敗（${this.model} ${res.status}）${detail ? `：${detail}` : ""}`, "api", res.status === 429 || res.status >= 500);
      err.model = this.model;
      err.status = res.status;
      throw err;
    }
    const out = (await res.json()) as {
      promptFeedback?: { blockReason?: string };
      candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
    };
    const u = out.usageMetadata ?? {};
    const usage: ModelUsage[] = [{ model: this.model, usage: { input_tokens: u.promptTokenCount ?? 0, output_tokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }];
    const cand = out.candidates?.[0];
    const finish = cand?.finishReason ?? "";
    if (out.promptFeedback?.blockReason || /SAFETY|PROHIBITED|BLOCKLIST|RECITATION/.test(finish)) throw new GenerationError(`Gemini 拒絕處理這段內容（${out.promptFeedback?.blockReason ?? finish}）`, "refusal", false, usage);
    const text = (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
    // a blueprint cut off by the cap silently drops the end of the recording: reject it (Claude takes over)
    if (finish === "MAX_TOKENS") throw new GenerationError(`Gemini ${what}超過長度上限`, "truncated", false, usage);
    if (!text.trim()) throw new GenerationError(`Gemini 沒有回傳${what}`, "format", true, usage);
    return { text, usage };
  }
}

/** The Claude blueprint (Phase 13/24C) pinned to one model: Opus on rollback, Sonnet as Gemini's fallback. */
export class ClaudeBlueprinter implements Blueprinter {
  readonly name: string;
  constructor(
    private readonly gen: HtmlGenerator,
    readonly model: string,
  ) {
    this.name = `${gen.name}-blueprint`;
  }
  blueprint(input: GenerationInput, maxTokens: number) {
    return this.gen.blueprint({ ...input, model: this.model }, maxTokens);
  }
  blueprintWindow(input: GenerationInput, w: BlueprintWindow, maxTokens: number) {
    if (!this.gen.blueprintWindow) throw new GenerationError("這個生成器不支援分段藍圖", "api", false);
    return this.gen.blueprintWindow({ ...input, model: this.model }, w, maxTokens);
  }
  blueprintReduce(input: GenerationInput, windows: WindowNotes[], maxTokens: number) {
    if (!this.gen.blueprintReduce) throw new GenerationError("這個生成器不支援合併藍圖", "api", false);
    return this.gen.blueprintReduce({ ...input, model: this.model }, windows, maxTokens);
  }
}

/** Primary first; on any failure (not billed) the fallback runs the same call. */
export class FallbackBlueprinter implements Blueprinter {
  readonly name: string;
  constructor(
    readonly primary: Blueprinter,
    readonly fallback: Blueprinter,
    private readonly onFallback?: (stage: BlueprintStage, err: unknown) => void | Promise<void>,
  ) {
    this.name = `${primary.name}→${fallback.name}`;
  }
  private async run<T>(stage: BlueprintStage, a: () => Promise<T>, b: () => Promise<T>): Promise<T> {
    try {
      return await a();
    } catch (err) {
      await Promise.resolve(this.onFallback?.(stage, err)).catch(() => undefined);
      return b();
    }
  }
  blueprint(input: GenerationInput, maxTokens: number) {
    return this.run("blueprint", () => this.primary.blueprint(input, maxTokens), () => this.fallback.blueprint(input, maxTokens));
  }
  blueprintWindow(input: GenerationInput, w: BlueprintWindow, maxTokens: number) {
    return this.run("blueprint-window", () => this.primary.blueprintWindow(input, w, maxTokens), () => this.fallback.blueprintWindow(input, w, maxTokens));
  }
  blueprintReduce(input: GenerationInput, windows: WindowNotes[], maxTokens: number) {
    return this.run("blueprint-reduce", () => this.primary.blueprintReduce(input, windows, maxTokens), () => this.fallback.blueprintReduce(input, windows, maxTokens));
  }
}

/**
 * INKSPOOL_MOCK_EXTERNAL=1 stand-in for the Gemini blueprint: the mock Claude notes, billed as the Gemini
 * model. `[mock:gemini-blueprint-fail]` in the note line exercises the Claude fallback.
 */
export class MockGeminiBlueprinter implements Blueprinter {
  readonly name = "mock-gemini-blueprint";
  constructor(
    private readonly gen: HtmlGenerator,
    readonly model: string = GEMINI_BLUEPRINT.model,
  ) {}
  private check(input: GenerationInput, stage: BlueprintStage) {
    countMockCall(input, `gemini-${stage}`);
    if (input.context.notes.includes("[mock:gemini-blueprint-fail]")) throw new GenerationError(`mock Gemini ${stage} 503`, "api", true);
  }
  blueprint(input: GenerationInput, maxTokens: number) {
    this.check(input, "blueprint");
    return this.gen.blueprint({ ...input, model: this.model }, maxTokens);
  }
  blueprintWindow(input: GenerationInput, w: BlueprintWindow, maxTokens: number) {
    this.check(input, "blueprint-window");
    return this.gen.blueprintWindow!({ ...input, model: this.model }, w, maxTokens);
  }
  blueprintReduce(input: GenerationInput, windows: WindowNotes[], maxTokens: number) {
    this.check(input, "blueprint-reduce");
    return this.gen.blueprintReduce!({ ...input, model: this.model }, windows, maxTokens);
  }
}
