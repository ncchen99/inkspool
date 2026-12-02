/**
 * Phase 18 §2: ultra-lean proper-noun verification between the blueprint and the writer.
 *
 * Stage 1 (Claude blueprint) lists up to 8 names / books / products / companies that sound garbled or
 * unverified in the transcript, one line of context each (「## 待查證名詞」). This module sends ONLY
 * those lines (~500 input tokens, never the transcript) to one gemini-4-hydrogen call with Google
 * Search grounding and returns a spelling map. The map may only fix how a name is spelled: anything
 * that looks like an added claim (long text, sentences, numbers that weren't there) is dropped, and
 * the writer is told to change spellings only. Any failure → skip silently (the blueprint stands).
 */
import { GROUNDING_QUERY_MICROS, VERIFY_BUDGET } from "../../../shared/pricing";
import type { FetchLike } from "../stt/types";

export { GROUNDING_QUERY_MICROS };

export const VERIFY_MODEL = VERIFY_BUDGET.model;
export const MAX_ENTITIES = 8;

export interface UncertainEntity {
  term: string;
  context: string;
}
export interface VerifiedSpelling {
  heard: string;
  verified: string;
}
export interface VerifyUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  searchQueries: number;
}
export interface VerifyResult {
  spellings: VerifiedSpelling[];
  usage: VerifyUsage;
}

/** Lines under 「## 待查證名詞」 in the blueprint: `名詞 | context: 一行脈絡` (context optional). */
export function parseUncertainEntities(blueprint: string): UncertainEntity[] {
  const m = /^##\s*待查證名詞\s*\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/m.exec(blueprint);
  if (!m) return [];
  const out: UncertainEntity[] = [];
  const seen = new Set<string>();
  for (const raw of m[1]!.split("\n")) {
    const line = raw.replace(/^\s*[-*•]\s*/, "").trim();
    if (!line || /^(無|none|（無）)$/i.test(line)) continue;
    const [termPart, ...rest] = line.split("|");
    const term = termPart!.trim().replace(/^[「『"]|[」』"]$/g, "").slice(0, 60);
    const context = rest.join("|").replace(/^\s*(context|脈絡)\s*[:：]\s*/i, "").trim().slice(0, 120);
    if (term.length < 2 || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    out.push({ term, context });
    if (out.length >= MAX_ENTITIES) break;
  }
  return out;
}

export function verifyPrompt(items: UncertainEntity[]): string {
  return [
    "下面是一場錄音的語音辨識結果裡，可能聽錯拼法的專有名詞（人名、書名、產品、公司），每個附一行脈絡。",
    "請用 Google 搜尋確認每個名詞正確的寫法。規則：",
    "- 只修正拼寫：例如音近聽錯的人名、書名、公司名。不要加任何說明、評論、職稱、年份或其他資訊。",
    "- 搜不到、或不確定是不是同一個對象，就照原樣回傳，confident 設 false。",
    "- 書名、作品名用該作品在台灣通行的正式名稱；人名用本人慣用的原文寫法。",
    '只輸出 JSON：{"items":[{"heard":"原本的寫法","verified":"正確寫法","confident":true}]}',
    "",
    ...items.map((x, i) => `${i + 1}. ${x.term}${x.context ? ` | 脈絡：${x.context}` : ""}`),
  ].join("\n");
}

function parseJsonLoose(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) return null;
    try {
      return JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
}

/**
 * Keep only spelling-level fixes for terms we actually asked about: same rough length, no sentence
 * punctuation, no digits that weren't in the heard form, not identical.
 */
export function acceptSpellings(items: UncertainEntity[], raw: unknown): VerifiedSpelling[] {
  const list = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(list)) return [];
  const asked = new Map(items.map((x) => [x.term.toLowerCase(), x.term]));
  const out: VerifiedSpelling[] = [];
  for (const it of list) {
    if (!it || typeof it !== "object") continue;
    const { heard, verified, confident } = it as { heard?: unknown; verified?: unknown; confident?: unknown };
    if (typeof heard !== "string" || typeof verified !== "string" || confident !== true) continue;
    const term = asked.get(heard.trim().toLowerCase());
    const v = verified.trim();
    if (!term || !v || v === term) continue;
    if (v.length > Math.max(40, term.length * 3) || /[。！？!?;；\n]|\s—\s|https?:/.test(v)) continue;
    if (/\d/.test(v) && !/\d/.test(term)) continue;
    out.push({ heard: term, verified: v });
  }
  return out;
}

/** What the writer receives: a tiny map, spelling only. */
export function spellingBlock(spellings: VerifiedSpelling[]): string {
  if (!spellings.length) return "";
  return [
    "# 名詞拼寫查核（已用搜尋確認，只改拼寫）",
    "藍圖和逐字稿裡左邊的寫法是語音辨識聽錯的，成稿一律用右邊的正確寫法。這只是拼寫更正，不要因此加入任何新的事實或說明。",
    ...spellings.map((s) => `- ${s.heard} → ${s.verified}`),
  ].join("\n");
}

/** One grounded call. Returns null on any failure or when there is nothing to check. */
export async function verifyEntities(apiKey: string, items: UncertainEntity[], fetchImpl: FetchLike = (i, init) => fetch(i, init), timeoutMs = 45_000): Promise<VerifyResult | null> {
  if (!items.length || !apiKey) return null;
  try {
    const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${VERIFY_MODEL}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: verifyPrompt(items.slice(0, MAX_ENTITIES)) }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0, maxOutputTokens: VERIFY_BUDGET.outputMax, thinkingConfig: { thinkingLevel: "low" } },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] }; groundingMetadata?: { webSearchQueries?: string[] } }[];
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; toolUsePromptTokenCount?: number };
    };
    const cand = body.candidates?.[0];
    const text = cand?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    const u = body.usageMetadata ?? {};
    return {
      spellings: acceptSpellings(items, parseJsonLoose(text)),
      usage: {
        model: VERIFY_MODEL,
        inputTokens: (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0),
        outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
        searchQueries: cand?.groundingMetadata?.webSearchQueries?.length ?? 0,
      },
    };
  } catch {
    return null;
  }
}
