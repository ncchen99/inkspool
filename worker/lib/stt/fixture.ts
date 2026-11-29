/**
 * Deterministic fixture conversation used by mock mode (local dev, CI, E2E). A two-person planning
 * meeting in Taiwan Mandarin with English terms, names, numbers and decisions — the same shape of
 * content real recordings have, so the cross-reference engine and generator exercise real paths.
 */
export interface FixtureTurn {
  /** seconds from start */
  t: number;
  speaker: "1" | "2";
  text: string;
}

export const FIXTURE_TURNS: FixtureTurn[] = [
  { t: 2, speaker: "1", text: "好，那我們開始。今天主要想定三件事：讀書會的網站要不要搬到 Cloudflare、三月的分享主題，還有誰負責錄音整理。" },
  { t: 16, speaker: "2", text: "我先講網站。現在放在朋友的主機上，每個月大概三百塊，但上次掛了兩天都沒人發現。" },
  { t: 29, speaker: "1", text: "對，那次方方還以為是她的網路壞掉。" },
  { t: 35, speaker: "2", text: "哈哈，對。所以我覺得搬到 Cloudflare Workers 合理，靜態頁面幾乎免費，也不用自己顧機器。" },
  { t: 48, speaker: "1", text: "我同意。那念誠你可以先做一個測試版嗎？不用全部搬，先把首頁和活動列表放上去。" },
  { t: 58, speaker: "2", text: "可以，我三月十五號前弄好，到時候在群組貼連結給大家看。" },
  { t: 70, speaker: "1", text: "好，網站就這樣定了。第二件事是三月的主題，上次有人提議讀《原子習慣》，也有人想聊 AI agent。" },
  { t: 84, speaker: "2", text: "我比較想聊 agent，因為最近大家工作上都在用，但很多人其實不知道怎麼評估它做得好不好。" },
  { t: 97, speaker: "1", text: "可是上次投票，原子習慣是十二票，agent 只有七票。" },
  { t: 106, speaker: "2", text: "那要不要折衷？三月讀原子習慣，四月再做 agent 的實作分享，讓有興趣的人先準備。" },
  { t: 118, speaker: "1", text: "這個好。四月那場我們可以請 Wendy 來，她在公司導入過 Claude 做客服。" },
  { t: 129, speaker: "2", text: "我會問她，不過她四月可能出國，我不確定她時間。" },
  { t: 137, speaker: "1", text: "那這個先標成待確認。第三件事，錄音整理。之前都是我手打重點，一場要花三個小時。" },
  { t: 150, speaker: "2", text: "我最近試了一個流程：用 Soniox 轉逐字稿，再用另一個引擎對照，最後讓 Claude 排成網頁。一小時的錄音成本不到一美元。" },
  { t: 165, speaker: "1", text: "不到一美元？那比我的時薪便宜太多了。" },
  { t: 171, speaker: "2", text: "而且原始錄音處理完就刪掉，大家比較不會擔心隱私。" },
  { t: 180, speaker: "1", text: "好，那錄音整理就交給你。每場結束後一週內把網頁發到群組。" },
  { t: 191, speaker: "2", text: "沒問題。不過有一個問題還沒解決：要不要把逐字稿全文公開？有些人講話比較隨興。" },
  { t: 203, speaker: "1", text: "我覺得全文先不要公開，只放重點和決定。逐字稿放在只有成員看得到的地方。" },
  { t: 214, speaker: "2", text: "那要先問一下大家的意見，下次聚會再決定。" },
  { t: 221, speaker: "1", text: "好。最後提醒一下，場地費從下個月開始漲到每人一百五十元。" },
  { t: 231, speaker: "2", text: "了解，我會更新在網站上。那今天就到這裡。" },
];

export const FIXTURE_DURATION_MS = 240_000;

/**
 * The secondary engine's version: same speech, with the kinds of disagreements real engines have
 * (name homophone, misheard number, split English term, dropped clause).
 */
export const FIXTURE_SECONDARY_EDITS: [string, string][] = [
  ["念誠你可以", "念成你可以"],
  ["三月十五號前", "三月五號前"],
  ["Cloudflare Workers", "Cloud Flare Workers"],
  ["agent 只有七票", "agent 只有十票"],
  ["請 Wendy 來", "請溫蒂來"],
  ["用 Soniox 轉逐字稿", "用 Sonics 轉逐字稿"],
];
