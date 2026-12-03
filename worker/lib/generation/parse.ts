import { z } from "zod";
import { cleanText } from "../security/escape";

export const MetaSchema = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().max(600).default(""),
  tags: z.array(z.string().max(40)).max(12).default([]),
  ogDescription: z.string().max(300).default(""),
  eventDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional()
    .catch(null),
  speakers: z.record(z.string(), z.string().max(60)).optional().catch({}),
  genre: z.enum(["meeting", "podcast", "lecture", "bookclub"]).optional().catch(undefined),
  chapters: z
    .array(z.object({ start: z.string().max(12), title: z.string().max(120) }))
    .max(80)
    .optional()
    .catch([]),
});
export type GenerationMeta = z.infer<typeof MetaSchema>;

export interface ParsedGeneration {
  meta: GenerationMeta;
  style: string;
  article: string;
}

export class GenerationFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationFormatError";
  }
}

function parseJsonLoose(raw: string): unknown {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    const m = /\{[\s\S]*\}/.exec(trimmed);
    if (!m) throw new GenerationFormatError("meta JSON missing");
    return JSON.parse(m[0]);
  }
}

export function normaliseMeta(raw: unknown): GenerationMeta {
  const parsed = MetaSchema.safeParse(raw);
  if (!parsed.success) throw new GenerationFormatError(`meta invalid: ${parsed.error.issues[0]?.message ?? "unknown"}`);
  const m = parsed.data;
  return {
    ...m,
    title: cleanText(m.title, 120),
    summary: cleanText(m.summary, 300),
    ogDescription: cleanText(m.ogDescription || m.summary, 160),
    tags: [...new Set(m.tags.map((t) => cleanText(t, 24)).filter(Boolean))].slice(0, 8),
  };
}

/** Parse the three tagged sections of an editorial generation. */
export function parseEditorialOutput(text: string): ParsedGeneration {
  const meta = /<inkspool-meta>([\s\S]*?)<\/inkspool-meta>/i.exec(text);
  if (!meta) throw new GenerationFormatError("missing <inkspool-meta>");
  const style = /<inkspool-style>([\s\S]*?)<\/inkspool-style>/i.exec(text)?.[1] ?? "";
  const start = text.search(/<article\b[^>]*class=["'][^"']*ink-record/i);
  if (start < 0) throw new GenerationFormatError("missing <article class=\"ink-record\">");
  const end = text.lastIndexOf("</article>");
  if (end < start) throw new GenerationFormatError("article not closed (output may have been truncated)");
  return { meta: normaliseMeta(parseJsonLoose(meta[1]!)), style: style.trim(), article: text.slice(start, end + "</article>".length) };
}

/**
 * Phase 24A: an answer cut off at max_tokens still has its meta and style; close the article so the
 * QA gate can measure what's missing and the repair step can ask for exactly that.
 */
export function parseEditorialOutputLenient(text: string): ParsedGeneration & { closed: boolean } {
  try {
    return { ...parseEditorialOutput(text), closed: true };
  } catch (err) {
    if (!(err instanceof GenerationFormatError) || !/not closed/.test(err.message)) throw err;
    const meta = /<inkspool-meta>([\s\S]*?)<\/inkspool-meta>/i.exec(text)!;
    const style = /<inkspool-style>([\s\S]*?)<\/inkspool-style>/i.exec(text)?.[1] ?? "";
    const start = text.search(/<article\b[^>]*class=["'][^"']*ink-record/i);
    // drop a half-written tag at the very end, then close the article
    const body = text.slice(start).replace(/<[^>]*$/, "");
    return { meta: normaliseMeta(parseJsonLoose(meta[1]!)), style: style.trim(), article: `${body}\n</article>`, closed: false };
  }
}

export function parseTranscriptIndex(text: string): GenerationMeta {
  return normaliseMeta(parseJsonLoose(text));
}
