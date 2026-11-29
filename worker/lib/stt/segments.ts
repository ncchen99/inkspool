import type { Segment, Transcript, TranscriptToken } from "./types";

/** Group timed tokens into speaker turns (same rule as the reference soniox_transcribe.py). */
export function tokensToSegments(tokens: TranscriptToken[]): Segment[] {
  const out: Segment[] = [];
  for (const t of tokens) {
    const last = out[out.length - 1];
    if (last && last.speaker === t.speaker) {
      last.text += t.text;
      last.endMs = Math.max(last.endMs, t.endMs);
    } else {
      out.push({ startMs: t.startMs, endMs: t.endMs, speaker: t.speaker, text: t.text });
    }
  }
  for (const s of out) s.text = s.text.trim();
  return out.filter((s) => s.text.length > 0);
}

export function offsetTranscript(t: Transcript, offsetMs: number): Transcript {
  if (offsetMs === 0) return t;
  return {
    ...t,
    segments: t.segments.map((s) => ({ ...s, startMs: s.startMs + offsetMs, endMs: s.endMs + offsetMs })),
    tokens: t.tokens?.map((k) => ({ ...k, startMs: k.startMs + offsetMs, endMs: k.endMs + offsetMs })),
  };
}

/** Concatenate per-file transcripts in upload order, shifting times by the running duration. */
export function mergeTranscripts(parts: Transcript[]): Transcript | null {
  if (parts.length === 0) return null;
  let offset = 0;
  const shifted = parts.map((p) => {
    const s = offsetTranscript(p, offset);
    offset += p.durationMs;
    return s;
  });
  const first = shifted[0]!;
  const usage =
    first.usage.kind === "gemini"
      ? shifted.reduce(
          (acc, p) =>
            p.usage.kind === "gemini"
              ? { ...acc, audioTokens: acc.audioTokens + p.usage.audioTokens, textTokens: acc.textTokens + p.usage.textTokens, outputTokens: acc.outputTokens + p.usage.outputTokens, durationMs: acc.durationMs + p.usage.durationMs }
              : acc,
          { kind: "gemini" as const, audioTokens: 0, textTokens: 0, outputTokens: 0, durationMs: 0 },
        )
      : { kind: "audio_ms" as const, durationMs: offset };
  return {
    engine: first.engine,
    model: first.model,
    segments: shifted.flatMap((p) => p.segments),
    tokens: first.tokens ? shifted.flatMap((p) => p.tokens ?? []) : undefined,
    durationMs: offset,
    usage,
    warnings: shifted.flatMap((p) => p.warnings),
  };
}

export function formatTimestamp(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function parseTimestamp(input: string): number | null {
  const m = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?\s*$/.exec(input);
  if (!m) return null;
  const h = Number(m[1] ?? 0);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  if (min > 59 && m[1] != null) return null;
  if (sec > 59) return null;
  return ((h * 60 + min) * 60 + sec) * 1000 + (m[4] ? Number(m[4].padEnd(3, "0")) : 0);
}

/** Parse "1=方方, 2=念誠" into a speaker map. */
export function parseSpeakerMap(input: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of input.split(/[,，、\n]/)) {
    const m = /^\s*([A-Za-z0-9]{1,4})\s*[=:：]\s*(.{1,40}?)\s*$/.exec(part);
    if (m) map.set(m[1]!.toUpperCase(), m[2]!);
  }
  return map;
}

export function speakerName(speaker: string | null, names: Map<string, string>): string {
  if (speaker == null) return "講者";
  return names.get(speaker.toUpperCase()) ?? `講者${speaker}`;
}

const BACKCHANNEL = /[\s，。？！、嗯對哦啊哎耶喔欸呃好,.?!]/g;

/** Compact transcript for reading/LLM input: drops backchannels, merges same-speaker turns. */
export function compactLines(segments: Segment[], names: Map<string, string>): string {
  const merged: Segment[] = [];
  for (const s of segments) {
    if (s.text.replace(BACKCHANNEL, "").length <= 1) continue;
    const last = merged[merged.length - 1];
    if (last && last.speaker === s.speaker) {
      last.text += s.text;
      last.endMs = s.endMs;
    } else merged.push({ ...s });
  }
  return merged.map((s) => `[${formatTimestamp(s.startMs)}]${speakerName(s.speaker, names)}：${s.text}`).join("\n");
}

export function parseTerms(input: string): string[] {
  return [...new Set(input.split(/[,，、\n]/).map((t) => t.trim()).filter((t) => t.length > 0 && t.length <= 60))].slice(0, 200);
}
