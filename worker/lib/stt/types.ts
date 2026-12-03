export type Engine = "soniox" | "gemini" | "deepgram" | "mock-primary" | "mock-secondary";

export interface TranscriptToken {
  text: string;
  startMs: number;
  endMs: number;
  speaker: string | null;
  language: string | null;
  confidence: number | null;
}

export interface Segment {
  startMs: number;
  endMs: number;
  speaker: string | null;
  text: string;
}

export type EngineUsage =
  | { kind: "audio_ms"; durationMs: number }
  | { kind: "gemini"; audioTokens: number; textTokens: number; outputTokens: number; durationMs: number };

export interface Transcript {
  engine: Engine;
  model: string;
  segments: Segment[];
  /** word/sub-word tokens with timing (primary engine only) */
  tokens?: TranscriptToken[];
  durationMs: number;
  usage: EngineUsage;
  warnings: string[];
}

export interface AudioSource {
  uploadId: string;
  filename: string;
  /** detected MIME type (sniffed server-side) */
  mimeType: string;
  sizeBytes: number;
  durationMs: number | null;
  open(): Promise<ReadableStream<Uint8Array>>;
  /** a byte range (R2 ranged get); providers that upload in chunks use it instead of one long stream */
  readRange?(offset: number, length: number): Promise<Uint8Array>;
  /** short-lived signed URL providers can fetch directly, when the app is publicly reachable */
  signedUrl?: string;
}

export interface TranscribeOptions {
  languageHints: string[];
  terms: string[];
  speakers: string[];
  topic: string;
}

/** JSON-serialisable so Workflow steps can persist it between retries. */
export interface ProviderHandle {
  engine: Engine;
  id: string;
  data: Record<string, string | number | boolean | null>;
}

export type PollResult = { state: "pending"; detail?: string } | { state: "ready" } | { state: "error"; message: string; retryable: boolean };

export interface STTProvider {
  readonly engine: Engine;
  readonly model: string;
  readonly role: "primary" | "secondary";
  submit(src: AudioSource, opts: TranscribeOptions): Promise<ProviderHandle>;
  poll(handle: ProviderHandle): Promise<PollResult>;
  collect(handle: ProviderHandle, src: AudioSource, opts: TranscribeOptions): Promise<Transcript>;
  /** delete every copy of the audio and transcript the provider holds (privacy promise) */
  cleanup(handle: ProviderHandle): Promise<void>;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export class ProviderError extends Error {
  constructor(
    readonly engine: Engine,
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export async function providerFailure(engine: Engine, action: string, res: Response): Promise<ProviderError> {
  let body = "";
  try {
    body = (await res.text()).slice(0, 300);
  } catch {
    /* ignore */
  }
  const retryable = res.status === 408 || res.status === 409 || res.status === 429 || res.status >= 500;
  return new ProviderError(engine, `${engine} ${action} failed (${res.status}): ${body}`, res.status, retryable);
}
