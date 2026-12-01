/**
 * Public pricing, refund/terms and privacy copy (Phase 15 §4, NewebPay store review). Bilingual,
 * visible without signing in or uploading. Prices are the quote engine's real 1-hour estimates
 * (shared/pricing.ts, standard depth, USD→TWD at 32); every run still shows its own estimate and
 * cap first. Headings never end with a period (tests/unit/legal.test.ts).
 */
export interface LegalSection {
  heading: string;
  /** paragraphs; a string starting with "- " is rendered as a bullet */
  body: string[];
  table?: { head: [string, string]; rows: [string, string][] };
}
export interface LegalDoc {
  title: string;
  lede: string;
  updated: string;
  sections: LegalSection[];
}
type Locale = "zh-TW" | "en";

export const SUPPORT_EMAIL = "support@inkspool.app";
export const BILLING_EMAIL = "billing@inkspool.app";
export const MIN_CHARGE_TWD = 30;
export const TOPUP_PACKS_TWD = [100, 300, 500] as const;
// 1-hour examples below = quote-engine estimates (2026-12-02, Gemini 4 Hydrogen writer, blueprint sized from a measured 68-min run)

const PRICING: Record<Locale, LegalDoc> = {
  "zh-TW": {
    title: "收費標準（新台幣）",
    lede: "用多少付多少。每次開始前都會先列出預估金額和上限，實際收費不會超過上限。",
    updated: "2026 年 12 月 2 日更新",
    sections: [
      {
        heading: "單次付款",
        body: [
          `每次最低 NT$${MIN_CHARGE_TWD}。付款後依實際用量結算，用不到最低金額或用不到上限的部分，自動轉入你的錢包餘額，下次可以直接使用。`,
          "工作失敗不收費，已付的金額全數退回或轉入錢包。",
        ],
      },
      {
        heading: "一小時錄音的參考價",
        body: ["以下是標準篇幅、沒有附簡報和照片時的預估。實際金額依錄音長度、簡報頁數與照片數量而定，以開始前畫面顯示的預估與上限為準。"],
        table: {
          head: ["版型", "約略金額"],
          rows: [
            ["完整逐字稿", "約 NT$15（單次付款以 NT$30 計，差額轉入錢包）"],
            ["精美圖文紀錄・樸素一點", "約 NT$60–70"],
            ["精美圖文紀錄・精緻一點", "約 NT$70–80"],
          ],
        },
      },
      {
        heading: "錢包儲值",
        body: [`- 儲值方案：${TOPUP_PACKS_TWD.map((n) => `NT$${n}`).join("、")}`, "- 餘額沒有使用期限", "- 不會自動續扣或自動儲值", "用錢包付款時沒有最低金額，直接扣除實際用量。"],
      },
      {
        heading: "付款方式",
        body: ["透過藍新金流（NewebPay）付款，可用的付款方式以結帳頁實際顯示為準。墨軸不經手、也不保存你的卡號。"],
      },
    ],
  },
  en: {
    title: "Pricing (New Taiwan dollars)",
    lede: "Pay only for what you use. Every run shows its estimate and a cap first, and you are never charged above the cap.",
    updated: "Updated 2 December 2026",
    sections: [
      {
        heading: "One-off payment",
        body: [
          `Minimum NT$${MIN_CHARGE_TWD} per payment. After the run we settle the actual usage; anything below the minimum or below the cap is added to your wallet balance for next time.`,
          "Failed jobs are free: the full amount is refunded or credited to your wallet.",
        ],
      },
      {
        heading: "Typical price for a one-hour recording",
        body: ["Standard length, no slides or photos. The real amount depends on duration, slides and photos; the estimate and cap shown before each run are what apply."],
        table: {
          head: ["Edition", "Approximate price"],
          rows: [
            ["Full transcript", "about NT$15 (a one-off payment is NT$30; the difference goes to your wallet)"],
            ["Illustrated record, clean", "about NT$60–70"],
            ["Illustrated record, crafted", "about NT$70–80"],
          ],
        },
      },
      {
        heading: "Wallet top-ups",
        body: [`- Packs: ${TOPUP_PACKS_TWD.map((n) => `NT$${n}`).join(" / ")}`, "- The balance never expires", "- No automatic renewal or automatic top-up", "Paying from the wallet has no minimum; only the actual usage is deducted."],
      },
      {
        heading: "Payment methods",
        body: ["Payments are processed by NewebPay (藍新金流); the available methods are the ones shown on the checkout page. Inkspool never handles or stores your card number."],
      },
    ],
  },
};

const TERMS: Record<Locale, LegalDoc> = {
  "zh-TW": {
    title: "退款政策與服務條款",
    lede: "墨軸（Inkspool）把錄音、簡報和照片整理成可分享的網頁紀錄。以下說明收費、退款和你的權利。",
    updated: "2026 年 12 月 2 日生效",
    sections: [
      {
        heading: "服務內容",
        body: ["你上傳錄音（可附簡報與照片），墨軸轉錄、交叉比對後產生網頁紀錄，供你下載、編輯與分享。原始錄音在轉錄完成後立即刪除。"],
      },
      {
        heading: "計費方式",
        body: ["每次開始前會顯示預估金額與上限，並以上限金額預先授權或扣款。完成後依實際用量結算，收費不會超過上限。收費標準請見「收費標準（新台幣）」頁。"],
      },
      {
        heading: "工作失敗：全額自動退款",
        body: ["因系統或服務商問題沒有完成的工作，不收任何費用，已付金額自動全數退回或轉入錢包。"],
      },
      {
        heading: "上限差額：自動退回",
        body: ["實際用量低於預先收取的上限時，差額自動退回或轉入你的錢包餘額，不需要另外申請。"],
      },
      {
        heading: "數位內容的退款",
        body: [
          "依《消費者保護法》第 19 條及《通訊交易解除權合理例外情事適用準則》，非以有形媒介提供之數位內容，一經提供或解鎖下載即完成給付，不適用七日無條件解除權。",
          `但以下情形可全額退款：重複扣款、系統錯誤、成品有明顯瑕疵或與預覽不符。請在付款後 7 天內寄信到 ${SUPPORT_EMAIL}，附上訂單編號與說明，確認後於 3–5 個工作天內退款。`,
        ],
      },
      {
        heading: "錢包餘額退款",
        body: [`未使用的錢包餘額可以申請退還，請寄信到 ${BILLING_EMAIL}，附上帳號 Email。退款會扣除銀行或金流業者的轉帳手續費（如有）。`],
      },
      {
        heading: "你的內容",
        body: ["你上傳的檔案與產生的紀錄屬於你。請只上傳你有權使用的內容，並取得錄音中其他人的同意。我們不會把你的內容拿去訓練模型。"],
      },
      {
        heading: "聯絡我們",
        body: [`- 客服：${SUPPORT_EMAIL}`, `- 帳務與爭議：${BILLING_EMAIL}`, "- 服務時間：週一至週五 10:00–18:00 台灣時間，1–2 個工作天內回覆"],
      },
    ],
  },
  en: {
    title: "Refund policy and terms of service",
    lede: "Inkspool (墨軸) turns recordings, slides and photos into shareable web records. This page explains charges, refunds and your rights.",
    updated: "Effective 2 December 2026",
    sections: [
      { heading: "The service", body: ["You upload a recording (optionally slides and photos); Inkspool transcribes and cross-checks it and produces a web record you can download, edit and share. The original audio is deleted as soon as transcription finishes."] },
      { heading: "How charges work", body: ["Before each run you see an estimate and a cap, and the cap is pre-authorised or charged. After the run we settle the actual usage and never charge more than the cap. See the Pricing page for rates."] },
      { heading: "Failed jobs: automatic full refund", body: ["If a job does not finish because of a system or provider problem, you pay nothing; the amount paid is refunded in full or credited to your wallet automatically."] },
      { heading: "Unused cap: automatic refund", body: ["When the actual usage is below the amount taken up front, the difference is refunded or credited to your wallet automatically. No request needed."] },
      {
        heading: "Refunds for digital content",
        body: [
          "Under Article 19 of Taiwan's Consumer Protection Act and its rules on reasonable exceptions, digital content not delivered on a tangible medium is fully supplied once it is provided or unlocked for download, so the 7-day cancellation right does not apply.",
          `We still refund in full for duplicate charges, system errors, or output that is clearly defective or does not match the preview. Email ${SUPPORT_EMAIL} within 7 days of payment with your order ID and a short description; once confirmed, the refund is processed within 3–5 business days.`,
        ],
      },
      { heading: "Refunds of wallet balance", body: [`Unused wallet balance can be refunded on request: email ${BILLING_EMAIL} from your account address. Any bank or payment-gateway transfer fee is deducted.`] },
      { heading: "Your content", body: ["Files you upload and records you generate belong to you. Only upload content you have the right to use, with the consent of the people in the recording. We never use your content to train models."] },
      { heading: "Contact", body: [`- Support: ${SUPPORT_EMAIL}`, `- Billing and disputes: ${BILLING_EMAIL}`, "- Hours: Monday–Friday 10:00–18:00 Taiwan time; replies within 1–2 business days"] },
    ],
  },
};

const PRIVACY: Record<Locale, LegalDoc> = {
  "zh-TW": {
    title: "隱私權政策",
    lede: "我們只收集提供服務需要的資料，原始錄音轉錄完成後立即刪除。",
    updated: "2026 年 12 月 2 日生效",
    sections: [
      { heading: "我們收集的資料", body: ["- 登入用的 Email", "- 你上傳的錄音、簡報與照片，以及產生的逐字稿與紀錄", "- 付款與錢包紀錄（金額、時間、訂單編號）；卡號由藍新金流處理，墨軸不會取得"] },
      { heading: "使用方式", body: ["只用來提供轉錄、整理、排版、分享與客服，不用於廣告，也不出售給任何人。"] },
      {
        heading: "協助處理資料的服務商",
        body: [
          "- Cloudflare：網站代管、儲存與寄送登入信",
          "- Soniox 與 Google Gemini：語音轉錄與文字撰寫（付費方案，依其條款不拿客戶資料訓練）",
          "- Anthropic Claude：整理架構與排版",
          "- 藍新金流：付款",
          "轉錄完成後，我們會要求轉錄服務商刪除上傳的音檔。",
        ],
      },
      { heading: "保存期間", body: ["原始錄音在轉錄完成後立即刪除並留下刪除紀錄。逐字稿與紀錄保存到你刪除為止；付款紀錄依法令保存。"] },
      { heading: "Cookie 與統計", body: ["只使用維持登入所需的 Cookie，不使用廣告追蹤。網站可能使用不設 Cookie 的 Cloudflare 網站分析統計流量。"] },
      { heading: "你的權利", body: [`你可以隨時在紀錄庫刪除紀錄，或寫信到 ${SUPPORT_EMAIL} 要求查詢、更正或刪除你的資料與帳號。`] },
    ],
  },
  en: {
    title: "Privacy policy",
    lede: "We collect only what the service needs, and the original audio is deleted as soon as transcription finishes.",
    updated: "Effective 2 December 2026",
    sections: [
      { heading: "What we collect", body: ["- Your email address, for sign-in", "- The recordings, slides and photos you upload, and the transcripts and records produced", "- Payment and wallet records (amount, time, order ID); card numbers are handled by NewebPay and never reach Inkspool"] },
      { heading: "How we use it", body: ["Only to provide transcription, editing, layout, sharing and support. Never for advertising, and never sold."] },
      {
        heading: "Service providers",
        body: [
          "- Cloudflare: hosting, storage and sign-in email",
          "- Soniox and Google Gemini: transcription and writing (paid plans; under their terms customer data is not used for training)",
          "- Anthropic Claude: structure and layout",
          "- NewebPay: payments",
          "After transcription we ask the transcription providers to delete the uploaded audio.",
        ],
      },
      { heading: "Retention", body: ["Original audio is deleted right after transcription, with a deletion record. Transcripts and records are kept until you delete them; payment records are kept as the law requires."] },
      { heading: "Cookies and analytics", body: ["Only the cookie needed to keep you signed in; no advertising trackers. The site may use cookie-free Cloudflare Web Analytics for traffic statistics."] },
      { heading: "Your rights", body: [`Delete records any time from the library, or email ${SUPPORT_EMAIL} to access, correct or delete your data and account.`] },
    ],
  },
};

export const LEGAL = { pricing: PRICING, terms: TERMS, privacy: PRIVACY } as const;
export type LegalKind = keyof typeof LEGAL;
