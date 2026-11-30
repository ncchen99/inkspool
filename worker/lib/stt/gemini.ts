import { toTaiwanTraditional } from "./opencc";
import { fixedLength } from "./multipart";
import { formatTimestamp, parseTimestamp } from "./segments";
import {
  ProviderError,
  providerFailure,
  type AudioSource,
  type FetchLike,
  type PollResult,
  type ProviderHandle,
  type STTProvider,
  type Segment,
  type TranscribeOptions,
  type Transcript,
} from "./types";

const BASE = "https://generativelanguage.googleapis.com";
export const GEMINI_WINDOW_MS = 120 * 60 * 1000;

interface GeminiUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  promptTokensDetails?: { modality: string; tokenCount: number }[];
}

export const GEMINI_SCHEMA = {
  type: "OBJECT",
  properties: {
    segments: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          start: { type: "STRING", description: "HH:MM:SS from the beginning of the recording" },
          speaker: { type: "STRING", description: "A, B, C … consistent across the recording" },
          text: { type: "STRING" },
        },
        required: ["start", "text"],
      },
    },
  },
  required: ["segments"],
};

/**
 * Least thinking a model accepts. Gemini 2.x takes `thinkingBudget: 0`; Gemini 3.x rejects it with a
 * bare 400 "invalid argument" and wants `thinkingLevel` (Flash-Lite supports "minimal", Flash "low").
 */
export function thinkingOff(model: string): { thinkingBudget: number } | { thinkingLevel: "minimal" | "low" } {
  if (/^gemini-2\./.test(model)) return { thinkingBudget: 0 };
  return /lite/.test(model) ? { thinkingLevel: "minimal" } : { thinkingLevel: "low" };
}

export function windowPrompt(startMs: number, endMs: number, opts: TranscribeOptions): string {
  const lines = [
    `請逐字轉錄這段錄音裡從 ${formatTimestamp(startMs)} 到 ${formatTimestamp(endMs)} 的內容，範圍外的部分不要寫。`,
    "每一段的 start 用 H:MM:SS，從錄音開頭算起。講者用 A、B、C 標示，同一個人前後要一致。",
    "中文用台灣繁體中文，英文、人名、產品名照原文。不要摘要、不要潤飾、不要刪掉口語。",
    "聽不清楚的地方寫 [聽不清]，不要猜。",
  ];
  if (opts.topic) lines.push(`錄音主題：${opts.topic}`);
  if (opts.speakers.length) lines.push(`可能出現的講者：${opts.speakers.join("、")}`);
  if (opts.terms.length) lines.push(`專有名詞（照這個寫法）：${opts.terms.slice(0, 120).join("、")}`);
  return lines.join("\n");
}

/**
 * Gemini 2.5 Flash as the secondary engine. The file is streamed into the Files API (resumable
 * protocol), then transcribed in ≤ 120-minute windows so each JSON response fits the output limit.
 * Thinking is disabled (thinkingBudget 0) so we pay only for transcript tokens.
 */
export class GeminiProvider implements STTProvider {
  readonly engine = "gemini" as const;
  readonly role = "secondary" as const;
  private readonly fetch: FetchLike;

  constructor(
    private readonly apiKey: string,
    readonly model = "gemini-2.5-flash",
    fetchImpl?: FetchLike,
  ) {
    this.fetch = fetchImpl ?? ((i, init) => fetch(i, init));
  }

  async submit(src: AudioSource): Promise<ProviderHandle> {
    const start = await this.fetch(`${BASE}/upload/v1beta/files`, {
      method: "POST",
      headers: {
        "x-goog-api-key": this.apiKey,
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(src.sizeBytes),
        "X-Goog-Upload-Header-Content-Type": src.mimeType,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: `inkspool-${src.uploadId}` } }),
    });
    if (!start.ok) throw await providerFailure("gemini", "upload start", start);
    const uploadUrl = start.headers.get("x-goog-upload-url");
    if (!uploadUrl || !uploadUrl.startsWith(`${BASE}/`)) throw new ProviderError("gemini", "Gemini 沒有回傳有效的上傳網址", null, true);
    const res = await this.fetch(uploadUrl, {
      method: "POST",
      headers: { "Content-Length": String(src.sizeBytes), "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize" },
      body: fixedLength(await src.open(), src.sizeBytes),
      // @ts-expect-error — Node/undici needs duplex for streaming bodies; workerd ignores it
      duplex: "half",
    });
    if (!res.ok) throw await providerFailure("gemini", "upload", res);
    const file = ((await res.json()) as { file: { name: string; uri: string; mimeType?: string } }).file;
    if (!/^files\/[A-Za-z0-9_-]+$/.test(file.name)) throw new ProviderError("gemini", "Gemini 檔案名稱格式不正確", null, false);
    return { engine: "gemini", id: file.name, data: { uri: file.uri, mimeType: file.mimeType ?? src.mimeType } };
  }

  async poll(handle: ProviderHandle): Promise<PollResult> {
    const res = await this.fetch(`${BASE}/v1beta/${handle.id}`, { headers: { "x-goog-api-key": this.apiKey } });
    if (!res.ok) throw await providerFailure("gemini", "file status", res);
    const f = (await res.json()) as { state?: string; error?: { message?: string } };
    if (f.state === "ACTIVE") return { state: "ready" };
    if (f.state === "FAILED") return { state: "error", message: f.error?.message ?? "Gemini 無法處理這個音檔", retryable: false };
    return { state: "pending", detail: f.state };
  }

  async collect(handle: ProviderHandle, src: AudioSource, opts: TranscribeOptions): Promise<Transcript> {
    const durationMs = src.durationMs ?? 0;
    const windows: [number, number][] = [];
    if (durationMs <= 0) windows.push([0, GEMINI_WINDOW_MS]);
    else for (let s = 0; s < durationMs; s += GEMINI_WINDOW_MS) windows.push([s, Math.min(durationMs, s + GEMINI_WINDOW_MS)]);

    const convert = await toTaiwanTraditional();
    const segments: Segment[] = [];
    let audioTokens = 0;
    let textTokens = 0;
    let outputTokens = 0;
    const warnings: string[] = [];

    for (const [ws, we] of windows) {
      const res = await this.fetch(`${BASE}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ file_data: { mime_type: handle.data.mimeType, file_uri: handle.data.uri } }, { text: windowPrompt(ws, we, opts) }] }],
          generationConfig: {
            temperature: 0,
            maxOutputTokens: 65_536,
            responseMimeType: "application/json",
            responseSchema: GEMINI_SCHEMA,
            thinkingConfig: thinkingOff(this.model),
          },
        }),
      });
      if (!res.ok) throw await providerFailure("gemini", "generateContent", res);
      const body = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
        usageMetadata?: GeminiUsage;
      };
      const u = body.usageMetadata ?? {};
      const audio = u.promptTokensDetails?.find((d) => d.modality === "AUDIO")?.tokenCount ?? 0;
      audioTokens += audio;
      textTokens += Math.max(0, (u.promptTokenCount ?? 0) - audio);
      outputTokens += (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
      const cand = body.candidates?.[0];
      if (cand?.finishReason === "MAX_TOKENS") warnings.push(`Gemini 在 ${formatTimestamp(ws)} 起的區段輸出被截斷`);
      const text = cand?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      for (const seg of parseGeminiSegments(text, ws, we)) segments.push({ ...seg, text: convert(seg.text) });
    }
    segments.sort((a, b) => a.startMs - b.startMs);
    for (let i = 0; i < segments.length; i++) segments[i]!.endMs = segments[i + 1]?.startMs ?? Math.max(segments[i]!.startMs, durationMs);
    return {
      engine: "gemini",
      model: this.model,
      segments,
      durationMs,
      usage: { kind: "gemini", audioTokens, textTokens, outputTokens, durationMs },
      warnings,
    };
  }

  async cleanup(handle: ProviderHandle): Promise<void> {
    const res = await this.fetch(`${BASE}/v1beta/${handle.id}`, { method: "DELETE", headers: { "x-goog-api-key": this.apiKey } });
    if (!res.ok && res.status !== 404) throw await providerFailure("gemini", "delete file", res);
  }
}

/** Tolerant parse of the JSON response; drops segments outside the window and malformed times. */
export function parseGeminiSegments(text: string, windowStart: number, windowEnd: number): Segment[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) return [];
    try {
      parsed = JSON.parse(m[0]);
    } catch {
      return [];
    }
  }
  const list = (parsed as { segments?: unknown }).segments;
  if (!Array.isArray(list)) return [];
  const out: Segment[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const { start, speaker, text: t } = item as { start?: unknown; speaker?: unknown; text?: unknown };
    if (typeof t !== "string" || !t.trim()) continue;
    const ms = typeof start === "string" ? parseTimestamp(start) : null;
    if (ms == null) continue;
    if (ms < windowStart - 5_000 || ms > windowEnd + 5_000) continue;
    out.push({ startMs: ms, endMs: ms, speaker: typeof speaker === "string" && speaker.trim() ? speaker.trim().slice(0, 8) : null, text: t.trim() });
  }
  return out;
}
