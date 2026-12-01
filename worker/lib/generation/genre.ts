/**
 * Genre & tone adaptation (Phase 11). A record of a philosophical podcast should not look like
 * meeting minutes with an empty 「決議：無」 box, and a design review should not look like a magazine
 * essay. `guessGenre` gives the model a cheap, explainable prior from the title, notes and the
 * shape of the transcript (speaker balance, vocabulary); the model confirms or overrides it after
 * reading everything. `GENRE_GUIDE` and `ART_DIRECTION` are the shared prompt sections for both
 * the Gemini writer and the Claude designer / Claude-only writer.
 */
import type { Segment } from "../stt/types";

export const GENRES = ["meeting", "podcast", "lecture", "bookclub"] as const;
export type Genre = (typeof GENRES)[number];

export const GENRE_LABEL: Record<Genre, string> = {
  meeting: "會議",
  podcast: "訪談／Podcast",
  lecture: "講座／演講",
  bookclub: "讀書會／工作坊",
};

export interface GenreGuess {
  /** null when the signals are too weak; the model decides on its own */
  genre: Genre | null;
  scores: Record<Genre, number>;
  reasons: string[];
}

const TITLE_RULES: [Genre, RegExp][] = [
  ["bookclub", /讀書會|共讀|書會|book ?club|工作坊|workshop|reading group/i],
  ["podcast", /podcast|播客|訪談|專訪|對談|interview|episode|\bEP\.? ?\d|節目|naval|show\b/i],
  ["lecture", /講座|演講|演說|課程|上課|lecture|keynote|talk\b|seminar|研討|分享會|TED/i],
  ["meeting", /會議|週會|周會|例會|晨會|站會|檢討|討論會|meeting|standup|stand-up|sync|retro|kickoff|1:1|one-on-one|review/i],
];

const TEXT_RULES: [Genre, RegExp, number][] = [
  ["meeting", /待辦|負責|期限|截止|deadline|action item|下週.{0,6}(前|完成)|分工|排程|預算|上線|議程|決議|owner/gi, 1],
  ["bookclub", /這本書|那本書|作者|章節|第.{1,3}章|讀到|書裡|導讀|心得|下次讀/gi, 1],
  ["podcast", /podcast|episode|歡迎收聽|歡迎來到|我們的來賓|今天的來賓|our guest|welcome (back )?to|listeners|聽眾/gi, 2],
  ["lecture", /各位同學|同學們|今天要講|今天的主題|投影片|下一頁|這張 ?slide|questions\?|Q ?& ?A|提問時間|謝謝大家/gi, 1.5],
];

/** Cheap prior from title/notes/transcript shape. Never authoritative: the model reads everything. */
export function guessGenre(input: { title?: string; notes?: string; segments: Pick<Segment, "speaker" | "text" | "startMs" | "endMs">[] }): GenreGuess {
  const scores: Record<Genre, number> = { meeting: 0, podcast: 0, lecture: 0, bookclub: 0 };
  const reasons: string[] = [];
  const head = `${input.title ?? ""} ${input.notes ?? ""}`;
  for (const [g, re] of TITLE_RULES) {
    if (re.test(head)) {
      scores[g] += 4;
      reasons.push(`標題或說明提到${GENRE_LABEL[g]}`);
      break; // first (most specific) match wins
    }
  }
  const text = input.segments.map((s) => s.text).join("\n");
  const chars = Math.max(1, text.length);
  for (const [g, re, w] of TEXT_RULES) {
    const hits = text.match(re)?.length ?? 0;
    // per 10k characters, capped so one repeated word cannot dominate
    const v = Math.min(3, ((hits * 10_000) / chars) * 0.25) * w;
    if (v >= 0.5) reasons.push(`逐字稿常出現${GENRE_LABEL[g]}用語`);
    scores[g] += v;
  }
  // speaker shape: who holds the floor
  const talk = new Map<string, number>();
  for (const s of input.segments) talk.set(s.speaker ?? "?", (talk.get(s.speaker ?? "?") ?? 0) + Math.max(0, s.endMs - s.startMs));
  const total = [...talk.values()].reduce((a, b) => a + b, 0) || 1;
  const shares = [...talk.values()].map((v) => v / total).sort((a, b) => b - a);
  const speakers = shares.filter((s) => s >= 0.05).length;
  const top = shares[0] ?? 1;
  if (speakers <= 1 || top >= 0.85) {
    scores.lecture += 2;
    reasons.push("幾乎只有一個人在講");
  } else if (speakers <= 3 && top >= 0.55) {
    scores.podcast += 1.5;
    reasons.push(`${speakers} 個講者，一人講了 ${Math.round(top * 100)}%`);
  } else if (speakers >= 3 && top < 0.5) {
    scores.meeting += 1;
    scores.bookclub += 1;
    reasons.push(`${speakers} 個講者輪流發言`);
  }
  const ranked = (Object.entries(scores) as [Genre, number][]).sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  const genre = best![1] >= 2 && best![1] - second![1] >= 1 ? best![0] : null;
  return { genre, scores, reasons };
}

/** One line for the user turn: the prior and why, or "decide yourself". */
export function genreHintLine(g: GenreGuess): string {
  if (!g.genre) return "- 類型判斷：訊號不明顯，請讀完逐字稿自己判斷（會議／訪談／講座／讀書會）。";
  return `- 類型判斷（程式初判，僅供參考，讀完逐字稿可以推翻）：${GENRE_LABEL[g.genre]}。依據：${g.reasons.slice(0, 3).join("、")}。`;
}

/** Structure per genre. Shared by the Gemini writer and the Claude-only path. */
export const GENRE_GUIDE = `# 先判斷類型，再決定結構
讀完逐字稿後判斷這是哪一種錄音，結構跟著類型走。不要把每一份錄音都套進會議紀錄的格子：沒有決議的場合就不要放「定了什麼」「待辦」「負責人」，更不要寫「無」。
- 會議（決策、分工、進度）：三十秒版本＝聊了什麼／定了什麼／還沒定什麼。依主題分章，最後是「進度」：定下來的事、要做的事（誰提議、負責人、期限照實寫）、待解決的問題。
- 訪談／Podcast（一兩位來賓分享想法、世界觀、經驗）：三十秒版本＝核心主張／幾個關鍵觀念／值得帶走的問題。章節照時間順序走（對談本身有推進，打散會讓讀者對不上錄音），每章約涵蓋 5–12 分鐘，章名說出那段在談什麼，章名後標起訖時間。同一個話題後面又繞回來，就在後面的章節寫「0:38 又繞回這題」，不要把它搬到前面。每章像一篇短文：主張是什麼、怎麼推論、用了什麼例子和比喻、別人怎麼追問或反駁。原話是主角：引句先寫中文意思，英文原句放在下一行，只翻譯引用的那一句。可以有「名詞與觀念」小辭典、「延伸思考」幾個問題給讀者。不要有進度、待辦、負責人。
- 講座／演講（一位主講，有架構地講一個主題）：三十秒版本＝主旨／主要論點／最有用的例子。章節跟著講者的論證順序（通常就是時間順序，章名後標起訖時間），保留例子、數據、投影片對照；有問答就獨立一章「現場問答」，一問一答寫清楚。結尾可以有「重點回顧」。
- 讀書會／工作坊（多人圍繞一本書或一個題目交流）：三十秒版本＝讀了什麼／大家怎麼看／接下來。依問題或觀點分章，寫清楚誰提了什麼看法、哪裡有分歧；有下次要讀的書、分工或練習，才放「接下來」。
混合型（例如會議裡請了講者分享）照比重大的那種寫，另一種的部分用一章交代。`;

/** Visual direction that follows the source's tone and the uploaded photos' palette. */
export const ART_DIRECTION = `## 依內容調整視覺（每份記錄都要自己的 art direction）
基礎樣式只是預設值，不要交一份「換了幾個色碼的預設樣板」。分三步：
1. 選一個基調：在 <article class="ink-record" data-mood="…"> 設 data-mood。基礎樣式內建四套完整的視覺系統（底色、文字色、行高、版心、引句、照片外框、圖表線條都不同，亮暗兩種模式都已確認對比）：broadsheet（會議：清爽紙白、功能性雙色）、nocturne（訪談／Podcast：深夜對談、溫暖低光、大型引句、照片滿版）、lecture（講座：冷白講義、結構清楚的層級、像黑板的圖解）、reading-room（讀書會：書頁暖色、書摘式引文）。照類型和語氣選最接近的一套。
2. 從素材調色：<inkspool-style> 第一行寫一段註解 /* direction: 三個詞描述氣氛; colors: #色碼←取自照片裡的什麼東西, … */，接著用 :root{…} 和 @media (prefers-color-scheme:dark){:root{…}} 覆寫變數，讓這份記錄跟它的照片長得像同一個世界。可以覆寫：--paper、--surface、--ink、--muted、--rule、--vermilion / --vermilion-ink（主強調色與它的文字色）、--cobalt（次強調色）、--measure（內文欄寬，760–800px 之間）、--leading（行高）、--pull-size（大型引句字級）、--photo-frame（照片外框）、--chart-rule（圖表線寬）。至少改一個非顏色的變數。
3. 克制：沉思型的訪談只用一個強調色，其他靠深淺和留白。強調色只拿來標重點，不要每個元素都上色。
- 取色：有照片或簡報時，從裡面取 2–3 個顏色（主色調、光線的冷暖、一個點綴色）當強調色和底色的方向；沒有圖片就依語氣選。文字和底色的對比至少 4.5:1，暗色模式另外調一組，強調色在兩種模式都要看得清楚。
- 語氣對應（舉例，不是公式）：沉思、哲學性的訪談 → 安靜的深色或霧面紙色、單一低彩度強調色、較大的行高與段距、大型引句（pull quote）跨欄排出、照片做滿版或細框加說明；決策型會議 → 清爽的紙白、功能性的雙色、表格和狀態標記清楚；學術講座 → 結構感強的版面、章節編號感用細線和層級表現（不要 01/02/03）、圖解像黑板或講義；讀書會 → 溫暖的紙色、書頁感的引文、觀點對照的雙欄。
- 一致性：邊線粗細、圓角、引句樣式、照片外框、SVG 圖的線條粗細和配色都用同一套變數，讓整份看起來是同一位美術設計做的。SVG 的顏色寫 var(--…)，不要寫死色碼。
- 寬窄節奏：內文欄之外，重要的照片、比較表、SVG 圖可以加 class="wide"（約 1000px）跳出內文欄，整篇最多一兩處 class="bleed"（滿版）。只加在 <article> 的直接子元素上；不要給直接子元素設左右 margin（用 margin-top／margin-bottom），版心置中由基礎樣式處理。
- 照片當成這場活動的現場照：挑最清楚、最能代表該段內容的放，配一句說明對應哪一段；不要把所有照片排成一面牆。
- 仍然不要紫色漸層、玻璃霧化、漸層文字、emoji、等大卡片牆。`;
