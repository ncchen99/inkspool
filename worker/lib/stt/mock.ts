import { FIXTURE_DURATION_MS, FIXTURE_SECONDARY_EDITS, FIXTURE_TURNS } from "./fixture";
import { tokensToSegments } from "./segments";
import type { AudioSource, PollResult, ProviderHandle, STTProvider, TranscribeOptions, Transcript, TranscriptToken } from "./types";

/** Split text into display tokens: CJK per char, Latin words with their trailing space. */
function splitTokens(text: string): string[] {
  return text.match(/[A-Za-z0-9'’.-]+\s*|\s+|./gu) ?? [];
}

/**
 * Phase 24B: a long test upload (≥ 2× the 4-minute fixture) stretches the fixture's timeline to the
 * upload's duration, so a long recording exercises the sectioned harness end to end in mock mode.
 */
function stretch(durationMs: number): number {
  return durationMs >= FIXTURE_DURATION_MS * 2 ? durationMs / FIXTURE_DURATION_MS : 1;
}

function fixtureTokens(k0 = 1): TranscriptToken[] {
  const tokens: TranscriptToken[] = [];
  FIXTURE_TURNS.forEach((turn, i) => {
    const next = (FIXTURE_TURNS[i + 1]?.t ?? FIXTURE_DURATION_MS / 1000) * k0;
    const t0 = turn.t * k0;
    const parts = splitTokens(turn.text);
    const span = (next - t0) * 1000 - 400;
    parts.forEach((p, k) => {
      const start = Math.round(t0 * 1000 + (span * k) / parts.length);
      tokens.push({ text: p, startMs: start, endMs: start + Math.round(span / parts.length), speaker: turn.speaker, language: /[A-Za-z]/.test(p) ? "en" : "zh", confidence: 0.97 });
    });
  });
  return tokens;
}

/**
 * Deterministic providers for INKSPOOL_MOCK_EXTERNAL=1. They honour the same submit/poll/collect/
 * cleanup lifecycle, including one "pending" poll, so the Workflow polling loop is exercised.
 */
export class MockSTTProvider implements STTProvider {
  readonly engine;
  readonly model;
  private polls = new Map<string, number>();
  readonly cleaned: string[] = [];

  constructor(readonly role: "primary" | "secondary") {
    this.engine = role === "primary" ? ("mock-primary" as const) : ("mock-secondary" as const);
    this.model = role === "primary" ? "mock-soniox" : "mock-gemini";
  }

  async submit(src: AudioSource, _opts: TranscribeOptions): Promise<ProviderHandle> {
    // Read a little of the stream so the R2 read path is exercised end to end.
    const reader = (await src.open()).getReader();
    await reader.read();
    await reader.cancel();
    return { engine: this.engine, id: `mock-${this.role}-${src.uploadId}`, data: { durationMs: src.durationMs ?? FIXTURE_DURATION_MS } };
  }

  async poll(handle: ProviderHandle): Promise<PollResult> {
    const n = (this.polls.get(handle.id) ?? 0) + 1;
    this.polls.set(handle.id, n);
    return n < 2 ? { state: "pending", detail: "processing" } : { state: "ready" };
  }

  async collect(handle: ProviderHandle): Promise<Transcript> {
    const durationMs = Number(handle.data.durationMs) || FIXTURE_DURATION_MS;
    if (this.role === "primary") {
      const tokens = fixtureTokens(stretch(durationMs));
      return { engine: this.engine, model: this.model, tokens, segments: tokensToSegments(tokens), durationMs, usage: { kind: "audio_ms", durationMs }, warnings: [] };
    }
    const segments = FIXTURE_TURNS.map((turn, i) => {
      let text = turn.text;
      for (const [from, to] of FIXTURE_SECONDARY_EDITS) text = text.replace(from, to);
      if (i === 17) text = text.replace("有些人講話比較隨興。", "");
      const k = stretch(durationMs);
      return { startMs: Math.round(turn.t * k * 1000) + 600, endMs: Math.round((FIXTURE_TURNS[i + 1]?.t ?? 240) * k * 1000), speaker: turn.speaker === "1" ? "A" : "B", text };
    });
    const seconds = durationMs / 1000;
    return {
      engine: this.engine,
      model: this.model,
      segments,
      durationMs,
      usage: { kind: "gemini", audioTokens: Math.ceil(seconds * 32), textTokens: 600, outputTokens: 1_800, durationMs },
      warnings: [],
    };
  }

  async cleanup(handle: ProviderHandle): Promise<void> {
    this.cleaned.push(handle.id);
  }
}
