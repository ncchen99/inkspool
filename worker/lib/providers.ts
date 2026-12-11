import { usesProWriter, writerChain, type CraftLevel, type WriterTask } from "../../shared/pricing";
import { ClaudeManuscriptWriter, GeminiManuscriptWriter, MockManuscriptWriter, type ManuscriptWriter } from "./generation/hybrid";
import { ConfigError, config, type Env } from "../env";
import { DeepgramProvider } from "./stt/deepgram";
import { GeminiProvider } from "./stt/gemini";
import { MockSTTProvider } from "./stt/mock";
import { SonioxProvider } from "./stt/soniox";
import type { STTProvider } from "./stt/types";
import { ClaudeGenerator } from "./generation/claude";
import { anthropicClientOptions, bedrockClientOptions, type ClaudeClientOptions } from "./generation/bedrock";
import { MockGenerator } from "./generation/mock";
import type { HtmlGenerator } from "./generation/types";
import { ClaudeBlueprinter, FallbackBlueprinter, GeminiBlueprintGenerator, MockGeminiBlueprinter, type BlueprintStage, type Blueprinter } from "./generation/architect";

/**
 * Provider selection. INKSPOOL_MOCK_EXTERNAL=1 → deterministic mocks for every external API.
 * Otherwise the real adapters are used, and missing keys fail fast with a clear ConfigError
 * (except the secondary engine, which degrades to Soniox-only and is then never priced).
 */
const mockPrimary = new WeakMap<object, MockSTTProvider>();
const mockSecondary = new WeakMap<object, MockSTTProvider>();

export function primaryProvider(env: Env): STTProvider {
  const cfg = config(env);
  if (cfg.mock) {
    let p = mockPrimary.get(env);
    if (!p) mockPrimary.set(env, (p = new MockSTTProvider("primary")));
    return p;
  }
  if (!env.SONIOX_API_KEY) throw new ConfigError("SONIOX_API_KEY 未設定，無法轉錄");
  return new SonioxProvider(env.SONIOX_API_KEY, cfg.sonioxModel);
}

export function secondaryProvider(env: Env): STTProvider | null {
  const cfg = config(env);
  if (cfg.secondary === "none") return null;
  if (cfg.mock) {
    let p = mockSecondary.get(env);
    if (!p) mockSecondary.set(env, (p = new MockSTTProvider("secondary")));
    return p;
  }
  if (cfg.secondary === "gemini") return new GeminiProvider(env.GEMINI_API_KEY!, cfg.geminiModel);
  return new DeepgramProvider(env.DEEPGRAM_API_KEY!, cfg.deepgramModel);
}

export function generator(env: Env): HtmlGenerator {
  const cfg = config(env);
  if (cfg.mock) return new MockGenerator();
  const opts = claudeClientOptions(env);
  if (!opts) throw new ConfigError("ANTHROPIC_API_KEY（或 Bedrock 設定）未設定，只能使用素材包模式");
  return new ClaudeGenerator(opts);
}

/**
 * Phase 25: the blueprint stage. Option B (BLUEPRINT_PROVIDER=gemini, the default): Gemini 4 Neon, each
 * call falling back to Claude Sonnet (cfg.sectionModel) on any failure. BLUEPRINT_PROVIDER=claude, or no
 * GEMINI_API_KEY: Claude only, on cfg.blueprintModel (Opus on rollback, Sonnet when the key is missing).
 */
export function architect(env: Env, onFallback?: (stage: BlueprintStage, err: unknown) => void | Promise<void>): Blueprinter {
  const cfg = config(env);
  const gen = generator(env);
  if (cfg.blueprintProvider !== "gemini") return new ClaudeBlueprinter(gen, cfg.blueprintModel);
  const gemini = cfg.mock ? new MockGeminiBlueprinter(gen, cfg.blueprintModel) : new GeminiBlueprintGenerator(env.GEMINI_API_KEY!, cfg.blueprintModel);
  return new FallbackBlueprinter(gemini, new ClaudeBlueprinter(gen, cfg.sectionModel), onFallback);
}

/**
 * The prose writer, or null for Claude-only. Gemini: 4 Neon for the crafted tier and for a whole
 * article from scratch; 4 Hydrogen expands the blueprint on the clean tier (Phase 17 §1.3).
 * Phase 26 (WRITER_PROVIDER=claude): one Claude model (CLAUDE_WRITER_MODEL, default Sonnet 5.5) for every tier.
 */
export function manuscriptWriter(env: Env, task: WriterTask = "expand", craft: CraftLevel = "crafted"): ManuscriptWriter | null {
  const cfg = config(env);
  if (cfg.writer === "claude") return cfg.mock ? new MockManuscriptWriter(task, cfg.claudeWriterModel) : new ClaudeManuscriptWriter(generator(env), cfg.claudeWriterModel);
  if (cfg.writer !== "gemini") return null;
  const chain = writerChain(usesProWriter(task, craft) ? cfg.proWriterModel : cfg.writerModel, task, craft);
  if (cfg.mock) return new MockManuscriptWriter(task, chain[0]);
  return env.GEMINI_API_KEY ? new GeminiManuscriptWriter(env.GEMINI_API_KEY, chain) : null;
}

/**
 * Phase 18 §3: which API serves Claude (blueprint, design, editor revisions). Bedrock when
 * CLAUDE_PROVIDER=bedrock and AWS_REGION + a Bedrock API key or SigV4 keys are set; otherwise the
 * direct Anthropic API (the default). null when neither is configured.
 */
export function claudeClientOptions(env: Env): ClaudeClientOptions | null {
  const cfg = config(env);
  if (cfg.bedrock) return bedrockClientOptions(cfg.bedrock);
  return env.ANTHROPIC_API_KEY ? anthropicClientOptions(env.ANTHROPIC_API_KEY) : null;
}

export function canGenerate(env: Env): boolean {
  return config(env).mock || !!claudeClientOptions(env);
}

export function canTranscribe(env: Env): boolean {
  return config(env).mock || !!env.SONIOX_API_KEY;
}
