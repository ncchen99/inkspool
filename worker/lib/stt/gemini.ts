import { GEMINI_WINDOW_MINUTES } from "../../../shared/pricing";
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
export const GEMINI_WINDOW_MS = GEMINI_WINDOW_MINUTES * 60 * 1000;
/** Resumable-upload chunk: 16 MiB (a multiple of 256 KiB). Files up to this size go in one request. */
export const GEMINI_UPLOAD_CHUNK = 16 * 1024 * 1024;

/**
 * Chunks of an AudioSource in order: R2 ranged reads when available, else one stream sliced as it
 * arrives (tests, local sources). Only ever holds one chunk in memory.
 */
export function chunkReader(src: AudioSource): (offset: number, length: number) => Promise<Uint8Array> {
  if (src.readRange) return (o, l) => src.readRange!(o, l);
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let carry: Uint8Array = new Uint8Array(0);
  let at = 0;
  return async (offset, length) => {
    if (offset !== at) throw new Error("chunks must be read in order");
    reader ??= (await src.open()).getReader();
    const out = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      if (!carry.length) {
        const { value, done } = await reader.read();
        if (done) throw new Error("audio ended early");
        carry = value;
      }
      const take = Math.min(carry.length, length - filled);
      out.set(carry.subarray(0, take), filled);
      carry = carry.subarray(take);
      filled += take;
    }
    at += length;
    return out;
  };
}
/** Windows transcribed at once: fast enough for a 4-hour file, gentle on per-key rate limits. */
export const GEMINI_WINDOW_CONCURRENCY = 3;

/** A last window shorter than this is merged into the previous one. */
export const GEMINI_TAIL_MERGE_MS = 3 * 60 * 1000;

/** [start, end) windows covering the recording; one open-ended window when the duration is unknown. */
export function geminiWindows(durationMs: number, windowMs = GEMINI_WINDOW_MS): [number, number][] {
  if (durationMs <= 0) return [[0, windowMs]];
  const out: [number, number][] = [];
  for (let s = 0; s < durationMs; s += windowMs) out.push([s, Math.min(durationMs, s + windowMs)]);
  // Every call bills the whole file's audio, so a short tail joins the window before it.
  const last = out[out.length - 1]!;
  if (out.length > 1 && last[1] - last[0] < GEMINI_TAIL_MERGE_MS) {
    out.pop();
    out[out.length - 1]![1] = last[1];
  }
  return out;
}

/** Run tasks with at most `limit` in flight, keeping results in input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const norm = (t: string) => t.replace(/[\s，。、！？,.!?「」"'…]/g, "").toLowerCase();

/**
 * Merge per-window segments in timestamp order. Neighbouring windows may both transcribe the few
 * seconds around a boundary (each is allowed ±5 s), so a segment within 8 s of an earlier one whose
 * text is the same (or contained in it) is dropped. End times are filled from the next start.
 */
export function mergeWindowSegments(perWindow: Segment[][], durationMs: number): Segment[] {
  const all = perWindow.flat().sort((a, b) => a.startMs - b.startMs);
  const out: Segment[] = [];
  for (const seg of all) {
    const n = norm(seg.text);
    const dup = out.slice(-6).some((o) => {
      if (Math.abs(o.startMs - seg.startMs) > 8_000) return false;
      const m = norm(o.text);
      return m === n || (n.length >= 4 && m.includes(n)) || (m.length >= 4 && n.includes(m));
    });
    if (!dup) out.push({ ...seg });
  }
  for (let i = 0; i < out.length; i++) out[i]!.endMs = out[i + 1]?.startMs ?? Math.max(out[i]!.startMs, durationMs);
  return out;
}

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
 * Gemini (Flash-Lite in production) as the secondary engine. The file is streamed once into the Files
 * API (resumable protocol); every 15-minute window then references the same file URI, up to
 * GEMINI_WINDOW_CONCURRENCY at a time, so each JSON response stays well under the output limit.
 * Gemini can't clip audio parts (video_metadata offsets are video-only), so each call bills the whole
 * file's audio tokens — priced in geminiCostMicros. Thinking is minimal: we pay for transcript tokens.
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
    // Phase 23: resumable upload in chunks. One request with the whole body hit HTTP 413 at 169 MB
    // (an 88-minute recording); every chunk but the last is a multiple of 256 KiB, the last finalizes.
    let res: Response | null = null;
    const chunks = src.sizeBytes <= GEMINI_UPLOAD_CHUNK ? null : chunkReader(src);
    for (let offset = 0; offset < src.sizeBytes || offset === 0; ) {
      const len = Math.min(GEMINI_UPLOAD_CHUNK, src.sizeBytes - offset);
      const last = offset + len >= src.sizeBytes;
      const body = chunks ? await chunks(offset, len) : null;
      res = await this.fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Length": String(len), "X-Goog-Upload-Offset": String(offset), "X-Goog-Upload-Command": last ? "upload, finalize" : "upload" },
        body: body ?? fixedLength(await src.open(), src.sizeBytes),
        ...(body ? {} : { duplex: "half" }),
      } as RequestInit);
      if (!res.ok) throw await providerFailure("gemini", last ? "upload" : `upload chunk at ${offset}`, res);
      if (last) break;
      await res.body?.cancel();
      offset += len;
    }
    const file = ((await res!.json()) as { file: { name: string; uri: string; mimeType?: string } }).file;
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
    const convert = await toTaiwanTraditional();
    const results = await mapLimit(geminiWindows(durationMs), GEMINI_WINDOW_CONCURRENCY, ([ws, we]) => this.transcribeWindow(handle, ws, we, opts));
    const warnings = results.flatMap((r) => r.warning ? [r.warning] : []);
    const segments = mergeWindowSegments(
      results.map((r) => r.segments.map((seg) => ({ ...seg, text: convert(seg.text) }))),
      durationMs,
    );
    return {
      engine: "gemini",
      model: this.model,
      segments,
      durationMs,
      usage: {
        kind: "gemini",
        audioTokens: results.reduce((a, r) => a + r.audioTokens, 0),
        textTokens: results.reduce((a, r) => a + r.textTokens, 0),
        outputTokens: results.reduce((a, r) => a + r.outputTokens, 0),
        durationMs,
      },
      warnings,
    };
  }

  private async transcribeWindow(handle: ProviderHandle, ws: number, we: number, opts: TranscribeOptions) {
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
    const cand = body.candidates?.[0];
    const text = cand?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    return {
      segments: parseGeminiSegments(text, ws, we),
      audioTokens: audio,
      textTokens: Math.max(0, (u.promptTokenCount ?? 0) - audio),
      outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
      warning: cand?.finishReason === "MAX_TOKENS" ? `Gemini 在 ${formatTimestamp(ws)} 起的區段輸出被截斷` : null,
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
