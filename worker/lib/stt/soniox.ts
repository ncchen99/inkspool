import { toTaiwanTraditional } from "./opencc";
import { streamingMultipart } from "./multipart";
import { tokensToSegments } from "./segments";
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
  type TranscriptToken,
} from "./types";

const API = "https://api.soniox.com/v1";

interface SonioxToken {
  text: string;
  start_ms: number;
  end_ms: number;
  speaker?: string | number | null;
  language?: string | null;
  confidence?: number | null;
}

/**
 * Soniox async STT (primary engine). Mirrors the proven flow in
 * ~/.claude/skills/recording-to-notes-page/scripts/soniox_transcribe.py:
 * upload file → create transcription (diarization + language ID + context terms) → poll →
 * fetch tokens → delete file and transcription. Output is normalised to Taiwan Traditional (s2twp).
 */
export class SonioxProvider implements STTProvider {
  readonly engine = "soniox" as const;
  readonly role = "primary" as const;
  private readonly fetch: FetchLike;

  constructor(
    private readonly apiKey: string,
    readonly model = "stt-async-v6",
    fetchImpl?: FetchLike,
  ) {
    this.fetch = fetchImpl ?? ((i, init) => fetch(i, init));
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}`, ...extra };
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetch(`${API}${path}`, {
      method,
      headers: this.headers(body !== undefined ? { "Content-Type": "application/json" } : {}),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw await providerFailure("soniox", `${method} ${path.split("/").slice(0, 2).join("/")}`, res);
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  buildContext(opts: TranscribeOptions): Record<string, unknown> {
    const general: { key: string; value: string }[] = [{ key: "language", value: "台灣中文夾雜英文" }];
    if (opts.topic) general.push({ key: "topic", value: opts.topic.slice(0, 200) });
    if (opts.speakers.length) general.push({ key: "speakers", value: opts.speakers.join("、").slice(0, 300) });
    const ctx: Record<string, unknown> = { general };
    if (opts.terms.length) ctx.terms = opts.terms.slice(0, 200);
    return ctx;
  }

  async submit(src: AudioSource, opts: TranscribeOptions): Promise<ProviderHandle> {
    let fileId: string | null = null;
    let audioUrl: string | null = null;
    if (src.signedUrl) {
      audioUrl = src.signedUrl;
    } else {
      const mp = streamingMultipart({ field: "file", filename: src.filename, mimeType: src.mimeType, size: src.sizeBytes, stream: await src.open() });
      const res = await this.fetch(`${API}/files`, {
        method: "POST",
        headers: this.headers({ "Content-Type": mp.contentType, "Content-Length": String(mp.length) }),
        body: mp.body,
        // @ts-expect-error — Node/undici needs duplex for streaming bodies; workerd ignores it
        duplex: "half",
      });
      if (!res.ok) throw await providerFailure("soniox", "file upload", res);
      fileId = ((await res.json()) as { id: string }).id;
    }
    const job = await this.json<{ id: string }>("POST", "/transcriptions", {
      model: this.model,
      ...(fileId ? { file_id: fileId } : { audio_url: audioUrl }),
      language_hints: opts.languageHints.length ? opts.languageHints : ["zh", "en"],
      enable_speaker_diarization: true,
      enable_language_identification: true,
      context: this.buildContext(opts),
    });
    return { engine: "soniox", id: job.id, data: { fileId } };
  }

  async poll(handle: ProviderHandle): Promise<PollResult> {
    const st = await this.json<{ status: string; error_message?: string }>("GET", `/transcriptions/${encodeURIComponent(handle.id)}`);
    if (st.status === "completed") return { state: "ready" };
    if (st.status === "error") return { state: "error", message: st.error_message ?? "Soniox 轉錄失敗", retryable: false };
    return { state: "pending", detail: st.status };
  }

  async collect(handle: ProviderHandle): Promise<Transcript> {
    const id = encodeURIComponent(handle.id);
    const meta = await this.json<{ audio_duration_ms?: number }>("GET", `/transcriptions/${id}`);
    const tr = await this.json<{ tokens?: SonioxToken[] }>("GET", `/transcriptions/${id}/transcript`);
    if (!Array.isArray(tr.tokens)) throw new ProviderError("soniox", "Soniox 回傳的逐字稿格式不正確", null, true);
    const convert = await toTaiwanTraditional();
    const tokens: TranscriptToken[] = tr.tokens.map((t) => ({
      text: convert(t.text),
      startMs: t.start_ms,
      endMs: t.end_ms,
      speaker: t.speaker == null ? null : String(t.speaker),
      language: t.language ?? null,
      confidence: t.confidence ?? null,
    }));
    const lastEnd = tokens.reduce((m, t) => Math.max(m, t.endMs), 0);
    const durationMs = meta.audio_duration_ms && meta.audio_duration_ms > 0 ? meta.audio_duration_ms : lastEnd;
    return {
      engine: "soniox",
      model: this.model,
      tokens,
      segments: tokensToSegments(tokens),
      durationMs,
      usage: { kind: "audio_ms", durationMs },
      warnings: tokens.length === 0 ? ["Soniox 沒有辨識出任何語音"] : [],
    };
  }

  async cleanup(handle: ProviderHandle): Promise<void> {
    const del = async (path: string) => {
      const res = await this.fetch(`${API}${path}`, { method: "DELETE", headers: this.headers() });
      if (!res.ok && res.status !== 404) throw await providerFailure("soniox", "cleanup", res);
    };
    await del(`/transcriptions/${encodeURIComponent(handle.id)}`);
    const fileId = handle.data.fileId;
    if (typeof fileId === "string" && fileId) await del(`/files/${encodeURIComponent(fileId)}`);
  }
}
