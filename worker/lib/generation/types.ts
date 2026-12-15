import type { WindowNotes } from "./blueprintMap";
import type { DesignSystemOutput, DesignSystemTask, SectionOutput, SectionTask } from "./sections";
import type { ClaudeUsage, Mode } from "../../../shared/pricing";
import type { JobContext, JobOptions } from "../../../shared/types";
import type { DiscrepancyReport } from "../crossref/reconcile";
import type { Transcript } from "../stt/types";
import type { GenerationMeta } from "./parse";

export interface GenerationImage {
  id: string;
  kind: "photo" | "slide_image" | "pptx_media";
  label: string;
  mime: "image/jpeg" | "image/png" | "image/webp";
  base64: string;
}

export interface GenerationInput {
  mode: Mode;
  options: JobOptions;
  context: JobContext;
  primary: Transcript;
  secondary: Transcript | null;
  report: DiscrepancyReport;
  speakerNames: Map<string, string>;
  slidesText: string | null;
  images: GenerationImage[];
  model: string;
  maxTokens: number;
  /** stage-1 editorial blueprint from the Claude architect (verified facts, speaker map, plan) */
  blueprint?: string | null;
  /** Phase 24A: the QA gate's defect list for the single repair pass (appended to the design prompt) */
  repairNotes?: string | null;
  /** Phase 24B: section writer instructions (appended to the writer's user turn) */
  sectionNote?: string | null;
  /** Phase 22: `<reference_pages>` block from URLs in the note line (blueprint + writer) */
  references?: string | null;
  /** Phase 18: verified proper-noun spellings (spellingBlock) from the grounded check, for writer and designer */
  spellings?: string | null;
  /** stage-2 prose from the writer (Gemini, or Claude in Phase 26); when present Claude designs instead of writing */
  manuscript?: string | null;
}

export interface ModelUsage {
  model: string;
  usage: ClaudeUsage;
}

export interface EditorialOutput {
  meta: GenerationMeta;
  style: string;
  article: string;
  usage: ModelUsage[];
  /** Phase 24A: "max_tokens" when the answer was cut off (the article is closed by the lenient parser) */
  stopReason?: string;
}

export interface IndexOutput {
  meta: GenerationMeta;
  usage: ModelUsage[];
}

/** Phase 26: a raw prose manuscript from a Claude writer call (the writer strips and checks it) */
export interface ManuscriptOutput {
  text: string;
  usage: ModelUsage[];
  stopReason: string;
}

export interface BlueprintOutput {
  text: string;
  usage: ModelUsage[];
}

export interface HtmlGenerator {
  readonly name: string;
  /** stage 1 of the three-stage pipeline: the fact-checked editorial blueprint */
  blueprint(input: GenerationInput, maxTokens: number): Promise<BlueprintOutput>;
  editorial(input: GenerationInput): Promise<EditorialOutput>;
  transcriptIndex(input: GenerationInput): Promise<IndexOutput>;
  /** Phase 24B: the shared design system for a sectioned record (effort high) */
  designSystem?(input: GenerationInput, task: DesignSystemTask): Promise<DesignSystemOutput>;
  /** Phase 24B: one section's chapters, reading the cached design-system prefix (effort medium) */
  renderSection?(input: GenerationInput, task: SectionTask): Promise<SectionOutput>;
  /** Phase 24C: blueprint notes for one 30-minute window (input.primary is the window's slice) */
  blueprintWindow?(input: GenerationInput, w: { index: number; total: number; startMs: number; endMs: number }, maxTokens: number): Promise<BlueprintOutput>;
  /** Phase 26: the prose manuscript (the writer stage) on Claude */
  manuscript?(input: GenerationInput, maxTokens: number, feedback?: string): Promise<ManuscriptOutput>;
  /** Phase 24C: the global blocks (speaker map, title, 30-second version, …) over every window's notes */
  blueprintReduce?(input: GenerationInput, windows: WindowNotes[], maxTokens: number): Promise<BlueprintOutput>;
}

export class GenerationError extends Error {
  model?: string;
  status?: number;
  constructor(
    message: string,
    readonly code: "refusal" | "truncated" | "format" | "api",
    readonly retryable: boolean,
    readonly usage: ModelUsage[] = [],
  ) {
    super(message);
    this.name = "GenerationError";
  }
}
