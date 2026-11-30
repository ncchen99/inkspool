import { WRITER_MODELS } from "../../shared/pricing";
import { GeminiManuscriptWriter, MockManuscriptWriter, type ManuscriptWriter } from "./generation/hybrid";
import { ConfigError, config, type Env } from "../env";
import { DeepgramProvider } from "./stt/deepgram";
import { GeminiProvider } from "./stt/gemini";
import { MockSTTProvider } from "./stt/mock";
import { SonioxProvider } from "./stt/soniox";
import type { STTProvider } from "./stt/types";
import { ClaudeGenerator } from "./generation/claude";
import { MockGenerator } from "./generation/mock";
import type { HtmlGenerator } from "./generation/types";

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
  if (!env.ANTHROPIC_API_KEY) throw new ConfigError("ANTHROPIC_API_KEY 未設定，只能使用素材包模式");
  return new ClaudeGenerator(env.ANTHROPIC_API_KEY);
}

/** Stage-1 manuscript writer for the hybrid pipeline, or null for Claude-only generation. */
export function manuscriptWriter(env: Env): ManuscriptWriter | null {
  const cfg = config(env);
  if (cfg.writer !== "gemini") return null;
  if (cfg.mock) return new MockManuscriptWriter();
  // preferred writer first, then the remaining fallbacks (e.g. 3.8-flash under load → 3.5-flash-lite)
  return env.GEMINI_API_KEY ? new GeminiManuscriptWriter(env.GEMINI_API_KEY, [cfg.writerModel, ...WRITER_MODELS.filter((m) => m !== cfg.writerModel)]) : null;
}

export function canGenerate(env: Env): boolean {
  return config(env).mock || !!env.ANTHROPIC_API_KEY;
}

export function canTranscribe(env: Env): boolean {
  return config(env).mock || !!env.SONIOX_API_KEY;
}
