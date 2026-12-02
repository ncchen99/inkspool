/**
 * Phase 17 §2.2: four real Inkspool records from public talks, rendered once with the production
 * pipeline and served as static, sandboxed files from public/showcase/<slug>/ (zero API cost per
 * visit). The home wall shows crops of their own sections (scripts/showcase-slices.mjs), so visitors see
 * the real art direction. Titles are the records' own.
 */
export interface Showcase {
  slug: string;
  title: { "zh-TW": string; en: string };
  genre: { "zh-TW": string; en: string };
  /** source length, mm:ss or h:mm:ss */
  duration: string;
  /** frame tone behind the cover while it loads (the record's paper colour) */
  paper: string;
  source: string;
}

export const SHOWCASES: Showcase[] = [
  {
    slug: "naval",
    title: { "zh-TW": "活在未來：一年 10 萬美元 token、開源模型與 AI 焦慮", en: "Living in the future: US$100k of tokens a year, open models and AI anxiety" },
    genre: { "zh-TW": "Podcast・英文", en: "Podcast · English" },
    duration: "1:07:54",
    paper: "#F6F1EA",
    source: "https://youtu.be/6m-ZZBCiiEE",
  },
  {
    slug: "threshold-happiness",
    title: { "zh-TW": "楊士毅：鏤空自己，讓光穿透", en: "Yang Shih-yi: hollow yourself out and let the light through" },
    genre: { "zh-TW": "訪談・中文", en: "Interview · Mandarin" },
    duration: "55:11",
    paper: "#F8F1E6",
    source: "https://www.youtube.com/watch?v=islq4j6ijeo",
  },
  {
    slug: "inner-wealth",
    title: { "zh-TW": "從 ETF 到命定之書：愛瑞克談內在成就", en: "From ETFs to a book of calling: Erick on inner achievement" },
    genre: { "zh-TW": "Podcast・中文・靜態畫面", en: "Podcast · Mandarin · still frame" },
    duration: "33:51",
    paper: "#F7F1E6",
    source: "https://www.youtube.com/watch?v=I0yK93XlfVU",
  },
  {
    slug: "ai-capital",
    title: { "zh-TW": "誰在押誰？一張圖看懂 AI 巨頭的資本混戰", en: "Who is betting on whom? The AI giants' capital war in one map" },
    genre: { "zh-TW": "影片解說・中文・動態畫面", en: "Video explainer · Mandarin · moving visuals" },
    duration: "19:28",
    paper: "#F6F7F3",
    source: "https://youtu.be/OcKl98ZQbMQ",
  },
];

export const showcaseHref = (slug: string) => `/showcase/${slug}/`;
