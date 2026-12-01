/**
 * The Studio's 講者 field (`context.speakers`) end to end. People type either a label map
 * ("1=方方, 2=念誠") or just a roster ("Naval、Garry Tan、Daniel Francis"). Before Phase 12 only the
 * map form reached the models (via parseSpeakerMap); a plain roster was silently dropped, so the
 * writer and designer guessed names. Both prompts now get the raw roster plus the parsed map, and
 * the roster is the only source allowed to put a name on a person in a photo.
 */
import { parseSpeakerMap } from "../stt/segments";

export interface Roster {
  /** label → name pairs the user gave explicitly ("1=方方") */
  map: Map<string, string>;
  /** every name mentioned, in order (map values first, then free-form entries) */
  names: string[];
}

export function parseRoster(input: string | undefined | null): Roster {
  const raw = (input ?? "").trim();
  const map = parseSpeakerMap(raw);
  const names: string[] = [...map.values()];
  for (const part of raw.split(/[,，、;；\n]/)) {
    const p = part.trim();
    if (!p || /^\s*[A-Za-z0-9]{1,4}\s*[=:：]/.test(p)) continue; // already in the map
    const name = p.replace(/\s+/g, " ").slice(0, 60);
    if (!names.includes(name)) names.push(name);
  }
  return { map, names: names.slice(0, 20) };
}

/** Lines for a model's user turn. Empty roster → tell the model not to invent names. */
export function rosterLines(input: string | undefined | null, mapOverride?: Map<string, string>): string[] {
  const r = parseRoster(input);
  const map = mapOverride && mapOverride.size ? mapOverride : r.map;
  const lines: string[] = [];
  if (r.names.length) {
    lines.push(`- 與會者名單（使用者提供，以這個寫法為準）：${r.names.join("、")}`);
    if (map.size) lines.push(`- 講者標籤對應（使用者確認過）：${[...map].map(([k, v]) => `${k}=${v}`).join("、")}`);
    else lines.push("- 講者標籤對應：使用者只給了名單，沒有對應標籤。依稱呼、自我介紹和內容把標籤對到名單上的人；對不上的寫「一位來賓」或角色，並在「沒把握的地方」說明是推測。");
  } else {
    lines.push("- 與會者名單：（未提供）。只用錄音裡有人明確說出的名字，不要自己猜誰是誰；看不出來就用角色或「講者1」。");
  }
  return lines;
}

/**
 * Diarization can swap labels mid-recording (the Naval run: 講者2/講者3 traded identities at ~0:32),
 * so attribution is decided from anchors, per time window, never from the label alone.
 */
export const SPEAKER_MAP_RULES = `## 講者是誰：先建對照表
自動講者分離常出錯，同一個標籤中途可能換人，開場主持和來賓也可能被併成同一個標籤。動筆前用「錨點」建一張依時間分段的對照表：
- 錨點：自我指涉（「我那則推文」「我們公司」「我在 Microsoft 的時候」）、被點名（「Daniel，你…」）、開場介紹、說到自己的職位或作品。
- 每一段時間、每一個標籤，各自找錨點；檢查同一個標籤在後半段是不是換了人。
- 有錨點才寫名字。沒有錨點的句子寫「一位來賓」或角色，不要因為標籤相同就沿用前面的名字。名字和「需確認」標記不要同時用在同一句的歸屬上：沒把握就不寫名字。
- 歸屬是推測的，只在「關於這份記錄」說明一次判斷方式；正文直接寫名字，不要在每次提到時加「（推測）」之類的括號。`;

/** Photo-caption rule shared by both prompts (Phase 12: honest captions). */
export const PHOTO_CAPTION_RULES = `## 照片說明要誠實
- 圖片說明（label）裡如果有時間（例如「約 0:13:55」或檔名裡的 HHMMSS），圖說只能寫那個時間點前後逐字稿裡正在談的內容，並標出那個時間；不要把照片挪去配別的時段的話。
- 不要替照片裡的人指認身分。除非名字出現在與會者名單或補充說明裡，而且照片本身有可以核對的線索（名牌、衣服上的字、投影片上的講者名），才寫名字；否則寫「一位來賓」「主講人」或只描述畫面。
- 單人近景的照片，圖說不要寫出「那個時間點正在說話的人」的名字（說話的人不一定是畫面裡的人），寫「這時正在聊…」。
- 開頭的大圖也一樣，圖說描述它自己那個時間點，不要借別的時段的話。
- 照片放在它的時間點所屬的章節；同一個時段有好幾張，挑最能代表的一張，其他可以省略。
- 「關於這份記錄」加一句：照片呈現的是那個時刻，畫面裡的人不一定是當時說話的人。`;
