import { toTaiwanTraditional } from "./opencc";
import { fixedLength } from "./multipart";
import {
  ProviderError,
  providerFailure,
  type AudioSource,
  type FetchLike,
  type PollResult,
  type ProviderHandle,
  type STTProvider,
  type TranscribeOptions,
  type Transcript,
} from "./types";

const API = "https://api.deepgram.com/v1/listen";

/** Deepgram Nova-3 pre-recorded API, pluggable alternative secondary engine. Synchronous request. */
export class DeepgramProvider implements STTProvider {
  readonly engine = "deepgram" as const;
  readonly role = "secondary" as const;
  private readonly fetch: FetchLike;

  constructor(
    private readonly apiKey: string,
    readonly model = "nova-3",
    fetchImpl?: FetchLike,
  ) {
    this.fetch = fetchImpl ?? ((i, init) => fetch(i, init));
  }

  async submit(src: AudioSource): Promise<ProviderHandle> {
    return { engine: "deepgram", id: src.uploadId, data: {} };
  }

  async poll(): Promise<PollResult> {
    return { state: "ready" };
  }

  buildUrl(opts: TranscribeOptions): string {
    const q = new URLSearchParams({ model: this.model, diarize: "true", smart_format: "true", punctuate: "true", utterances: "true", language: "multi", mip_opt_out: "true" });
    for (const term of opts.terms.slice(0, 50)) q.append("keyterm", term);
    return `${API}?${q.toString()}`;
  }

  async collect(_handle: ProviderHandle, src: AudioSource, opts: TranscribeOptions): Promise<Transcript> {
    const init: RequestInit = src.signedUrl
      ? { method: "POST", headers: { Authorization: `Token ${this.apiKey}`, "Content-Type": "application/json" }, body: JSON.stringify({ url: src.signedUrl }) }
      : {
          method: "POST",
          headers: { Authorization: `Token ${this.apiKey}`, "Content-Type": src.mimeType, "Content-Length": String(src.sizeBytes) },
          body: fixedLength(await src.open(), src.sizeBytes),
        };
    // @ts-expect-error — Node/undici needs duplex for streaming bodies; workerd ignores it
    if (!src.signedUrl) init.duplex = "half";
    const res = await this.fetch(this.buildUrl(opts), init);
    if (!res.ok) throw await providerFailure("deepgram", "listen", res);
    const body = (await res.json()) as {
      metadata?: { duration?: number };
      results?: { utterances?: { start: number; end: number; speaker?: number; transcript: string }[] };
    };
    const utterances = body.results?.utterances;
    if (!Array.isArray(utterances)) throw new ProviderError("deepgram", "Deepgram 回傳格式不正確", null, true);
    const convert = await toTaiwanTraditional();
    const durationMs = Math.round((body.metadata?.duration ?? 0) * 1000);
    return {
      engine: "deepgram",
      model: this.model,
      segments: utterances
        .filter((u) => u.transcript.trim())
        .map((u) => ({ startMs: Math.round(u.start * 1000), endMs: Math.round(u.end * 1000), speaker: u.speaker == null ? null : String.fromCharCode(65 + (u.speaker % 26)), text: convert(u.transcript.trim()) })),
      durationMs,
      usage: { kind: "audio_ms", durationMs },
      warnings: [],
    };
  }

  async cleanup(): Promise<void> {
    // Requests are sent with mip_opt_out=true, so Deepgram does not retain the audio after responding.
  }
}
