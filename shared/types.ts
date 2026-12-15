import type { ChartDensity, CraftLevel, Depth, Mode, PaymentProvider, Quote, Receipt, SecondaryEngine } from "./pricing";

export type OwnerType = "user" | "guest";
export type UploadKind = "audio" | "slides" | "slide_image" | "photo";
export type OutputLanguage = "zh-TW" | "en" | "auto";

export type JobStatus =
  | "draft"
  | "awaiting_payment"
  | "queued"
  | "transcribing"
  | "cross_checking"
  | "generating"
  | "deleting_audio"
  | "completed"
  | "failed"
  | "cancelled";

export interface JobOptions {
  depth: Depth;
  chartDensity: ChartDensity;
  attachTranscript: boolean;
  useSlides: boolean;
  language: OutputLanguage;
  host: boolean;
  /** client-side speech conditioning before upload (docs/AUDIO_ENHANCEMENT_SPEC.md) */
  enhanceAudio: boolean;
  /** 樸素一點 (clean) vs 精緻一點 (crafted) */
  craftLevel: CraftLevel;
}

export const DEFAULT_JOB_OPTIONS: JobOptions = {
  depth: "standard",
  chartDensity: "balanced",
  attachTranscript: true,
  useSlides: true,
  language: "zh-TW",
  host: false,
  enhanceAudio: true,
  craftLevel: "crafted",
};

export interface JobContext {
  title: string;
  /** e.g. "1=方方, 2=念誠" */
  speakers: string;
  /** comma or newline separated glossary for STT biasing */
  terms: string;
  notes: string;
  eventDate?: string;
}

export const EMPTY_CONTEXT: JobContext = { title: "", speakers: "", terms: "", notes: "" };

export interface UploadDTO {
  id: string;
  kind: UploadKind;
  filename: string;
  sizeBytes: number;
  contentType: string;
  status: "pending" | "uploading" | "complete" | "aborted" | "deleted";
  durationMs: number | null;
}

export interface JobEventDTO {
  stage: string;
  message: string;
  createdAt: number;
}

export interface JobDTO {
  id: string;
  mode: Mode;
  byoai: boolean;
  status: JobStatus;
  progress: number;
  stageDetail: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  options: JobOptions;
  context: JobContext;
  audioDurationMs: number;
  quote: Quote | null;
  receipt: Receipt | null;
  paymentMethod: "wallet" | "checkout" | "free" | null;
  paymentStatus: string;
  recordId: string | null;
  tips?: { total: number; currency: "twd" | "usd" };
  audioDeletedAt: number | null;
  uploads: UploadDTO[];
  events: JobEventDTO[];
  secondary: SecondaryEngine;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
}

export interface UploadPartDTO {
  n: number;
  etag: string;
}

export interface DraftResponse {
  draft: JobDTO | null;
  quote: Quote | null;
  /** True when at least one audio file in this draft was auto-deleted by the 6-hour privacy sweep. */
  audioExpired: boolean;
}

export type Visibility = "private" | "unlisted" | "public";
export type FolderColor = "ink" | "vermilion" | "cobalt" | "sage" | "amber" | "brass";

export interface RecordDTO {
  id: string;
  kind: "html" | "pack";
  mode: Mode;
  title: string;
  summary: string;
  tags: string[];
  language: string;
  folderId: string | null;
  visibility: Visibility;
  hostedSlug: string | null;
  shortUrl: string | null;
  sizeBytes: number;
  discrepancyCount: number;
  jobId: string | null;
  audioDeletedAt: number | null;
  hasOg: boolean;
  /** 'unpaid' = generate-then-pay preview, locked until paid */
  paymentStatus: "unpaid" | "paid";
  createdAt: number;
  updatedAt: number;
}

export interface FolderDTO {
  id: string;
  name: string;
  color: FolderColor;
  position: number;
  recordCount: number;
}

export interface MeDTO {
  user: { id: string; email: string; displayName: string | null; walletBalanceMicros: number } | null;
  guest: { id: string } | null;
  csrf: string;
  mock: boolean;
  /** `stripe` = payments available with the active provider (name kept for compatibility) */
  features: { google: boolean; stripe: boolean; secondary: SecondaryEngine; paymentProvider?: PaymentProvider; /** enabled NewebPay methods, e.g. ["Apple Pay","card"] */ payMethods?: string[]; /** Cloudflare Turnstile site key when free starts need a human check */ turnstileSiteKey?: string };
  usdTwdRate: number;
  /** Phase 23: this session's jobs still running in the background (newest first, at most 5) */
  activeJobs?: ActiveJobDTO[];
}

export interface ActiveJobDTO {
  id: string;
  title: string | null;
  status: JobStatus;
  createdAt: number;
}

/** Statuses that are still working after payment (the background-job pill and the library show these). */
export const ACTIVE_JOB_STATUSES: JobStatus[] = ["queued", "transcribing", "deleting_audio", "cross_checking", "generating"];

export interface LedgerEntryDTO {
  id: string;
  type: "topup" | "hold" | "release" | "debit" | "refund" | "adjustment";
  amountMicros: number;
  balanceAfterMicros: number;
  description: string;
  jobId: string | null;
  createdAt: number;
}

export interface ApiError {
  error: { code: string; message: string };
}
