/**
 * Public pricing, refund/terms and privacy copy (Phase 15 §4 NewebPay store review; tightened in
 * Phase 16 §1). Bilingual, visible without signing in. The three required disclosures stay intact:
 * TWD pricing, support contact & hours, refund policy. Prices are the quote engine's 1-hour
 * estimates (shared/pricing.ts, standard depth, USD→TWD at 32; tests/unit/legal.test.ts checks them).
 * Headings never end with a period.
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
export const TOPUP_PACKS_TWD = [100, 300, 500] as const;
// 1-hour examples below = quote-engine estimates (2026-12-04, Phase 25 Option B: Gemini 4 Neon blueprint, Opus design system,
// Sonnet sections and clean single pass): clean ≈ NT$55, crafted ≈ NT$92 (before: NT$74 / NT$118).
// 2026-12-12: the cross-check moved to Gemini 4 Hydrogen (Flash-Lite could not find its window in a long
// file), about NT$10 more per hour: transcript ≈ NT$28, clean ≈ NT$65, crafted ≈ NT$97.

const PRICING: Record<Locale, LegalDoc> = {
  "zh-TW": {
    title: "收費標準（新台幣）",
    lede: "目前免費生成、自由打賞。每次完成後會公開該次實際 AI 成本，你可以依心意隨喜支持。",
    updated: "2026 年 12 月 12 日更新",
    sections: [
      {
        heading: "免費使用與自由打賞",
        body: [
          "目前所有錄音整理、下載、編輯與分享皆免費使用，沒有最低消費，也不會自動續扣。",
          "紀錄完成後會顯示該次的實際 AI 成本；如果你覺得好用，可以直接點選 NT$10、NT$20、NT$50、NT$100 或自訂金額打賞支持我們。",
        ],
      },
      {
        heading: "一小時錄音的實際 AI 成本參考",
        body: ["標準篇幅、不附簡報和照片的估算，讓你了解我們實際支出的 API 成本。實際金額依長度與附件而定。"],
        table: {
          head: ["版型", "約略成本"],
          rows: [
            ["完整逐字稿", "約 NT$25–30"],
            ["圖文紀錄・樸素", "約 NT$60–70"],
            ["圖文紀錄・精緻", "約 NT$90–105"],
          ],
        },
      },
      {
        heading: "錢包儲值（既有餘額）",
        body: [`- 提供 ${TOPUP_PACKS_TWD.map((n) => `NT$${n}`).join("、")} 方案`, "- 餘額沒有使用期限", "- 不會自動續扣或自動儲值", "目前免費期間不會扣款，先前儲值的餘額隨時可申請退還。"],
      },
      { heading: "付款方式", body: ["透過藍新金流（NewebPay）付款，可用方式以結帳頁為準。墨軸不經手、不保存卡號。"] },
    ],
  },
  en: {
    title: "Pricing (New Taiwan dollars)",
    lede: "Free to use with voluntary tipping. We show the actual AI cost after every run; tip whatever you like if it helped.",
    updated: "Updated 12 December 2026",
    sections: [
      {
        heading: "Free generation & voluntary tipping",
        body: [
          "Generation, downloads, editing and sharing are free right now. No minimum, no subscription, and no automatic renewal.",
          "After each run we show our actual AI cost. If it was useful, you can tip NT$10, NT$20, NT$50, NT$100 or any custom amount.",
        ],
      },
      {
        heading: "Typical AI cost for a one-hour recording",
        body: ["Standard length, no slides or photos. Shared for transparency so you can see what each run costs us."],
        table: {
          head: ["Edition", "Approximate cost"],
          rows: [
            ["Full transcript", "about NT$25–30"],
            ["Illustrated record, clean", "about NT$60–70"],
            ["Illustrated record, crafted", "about NT$90–105"],
          ],
        },
      },
      {
        heading: "Wallet top-ups (existing balances)",
        body: [`- Packs of ${TOPUP_PACKS_TWD.map((n) => `NT$${n}`).join(" / ")}`, "- The balance never expires", "- No automatic renewal or automatic top-up", "Nothing is deducted while generation is free; existing balances can be refunded any time."],
      },
      { heading: "Payment methods", body: ["Processed by NewebPay (藍新金流); available methods are shown at checkout. Inkspool never handles or stores card numbers."] },
    ],
  },
};

const TERMS: Record<Locale, LegalDoc> = {
  "zh-TW": {
    title: "退款政策與服務條款",
    lede: "墨軸（Inkspool）把錄音、簡報和照片整理成可分享的網頁紀錄。",
    updated: "2026 年 12 月 2 日生效",
    sections: [
      { heading: "服務內容", body: ["你上傳錄音（可附簡報與照片），墨軸轉錄、比對後產生網頁紀錄，供你下載、編輯與分享。原始錄音轉錄完成後立即刪除。"] },
      { heading: "計費方式", body: ["開始前顯示預估與上限，並以上限金額預先授權或扣款，完成後依實際用量結算，不超過上限。費率見「收費標準（新台幣）」。"] },
      { heading: "工作失敗：全額自動退款", body: ["因系統或服務商問題沒有完成的工作不收費，已付金額自動全數退回或轉入錢包。"] },
      { heading: "上限差額：自動退回", body: ["實際用量低於上限時，差額自動退回或轉入錢包，不需申請。"] },
      {
        heading: "數位內容的退款",
        body: [
          "依《消費者保護法》第 19 條及《通訊交易解除權合理例外情事適用準則》，非以有形媒介提供之數位內容，一經提供或解鎖下載即完成給付，不適用七日解除權。",
          `重複扣款、系統錯誤、成品有明顯瑕疵或與預覽不符時可全額退款：請於付款後 7 天內寄信到 ${SUPPORT_EMAIL}，附訂單編號與說明，確認後 3–5 個工作天內退款。`,
        ],
      },
      { heading: "錢包餘額退款", body: [`未使用的餘額可申請退還：寄信到 ${BILLING_EMAIL} 並附帳號 Email，退款扣除銀行或金流轉帳手續費（如有）。`] },
      { heading: "你的內容", body: ["上傳的檔案與產生的紀錄屬於你。請只上傳你有權使用、並已取得錄音中其他人同意的內容。我們不拿你的內容訓練模型。"] },
      { heading: "聯絡我們", body: [`- 客服：${SUPPORT_EMAIL}`, `- 帳務與爭議：${BILLING_EMAIL}`, "- 週一至週五 10:00–18:00 台灣時間，1–2 個工作天內回覆"] },
    ],
  },
  en: {
    title: "Refund policy and terms of service",
    lede: "Inkspool (墨軸) turns recordings, slides and photos into shareable web records.",
    updated: "Effective 2 December 2026",
    sections: [
      { heading: "The service", body: ["You upload a recording (optionally slides and photos); Inkspool transcribes and cross-checks it and produces a web record you can download, edit and share. The original audio is deleted as soon as transcription finishes."] },
      { heading: "How charges work", body: ["Each run shows an estimate and a cap; the cap is pre-authorised or charged, and after the run we settle the actual usage, never above the cap. Rates are on the Pricing page."] },
      { heading: "Failed jobs: automatic full refund", body: ["If a job does not finish because of a system or provider problem, you pay nothing; the amount paid is refunded in full or credited to your wallet."] },
      { heading: "Unused cap: automatic refund", body: ["When actual usage is below the cap, the difference is refunded or credited to your wallet automatically."] },
      {
        heading: "Refunds for digital content",
        body: [
          "Under Article 19 of Taiwan's Consumer Protection Act and its rules on reasonable exceptions, digital content not delivered on a tangible medium is fully supplied once provided or unlocked for download, so the 7-day cancellation right does not apply.",
          `Duplicate charges, system errors and clearly defective output (or output that does not match the preview) are refunded in full: email ${SUPPORT_EMAIL} within 7 days of payment with your order ID; once confirmed, the refund is processed within 3–5 business days.`,
        ],
      },
      { heading: "Refunds of wallet balance", body: [`Unused wallet balance can be refunded: email ${BILLING_EMAIL} from your account address. Any bank or gateway transfer fee is deducted.`] },
      { heading: "Your content", body: ["Files you upload and records you generate belong to you. Only upload content you have the right to use, with the consent of the people recorded. We never train models on your content."] },
      { heading: "Contact", body: [`- Support: ${SUPPORT_EMAIL}`, `- Billing and disputes: ${BILLING_EMAIL}`, "- Monday–Friday 10:00–18:00 Taiwan time; replies within 1–2 business days"] },
    ],
  },
};

const PRIVACY: Record<Locale, LegalDoc> = {
  "zh-TW": {
    title: "隱私權政策",
    lede: "只收集提供服務需要的資料，原始錄音轉錄完成後立即刪除。",
    updated: "2026 年 12 月 2 日生效",
    sections: [
      { heading: "收集的資料", body: ["- 登入用的 Email", "- 你上傳的錄音、簡報、照片，以及產生的逐字稿與紀錄", "- 付款與錢包紀錄（金額、時間、訂單編號）；卡號由藍新金流處理，墨軸不會取得", "- 你在備註貼上的網址：墨軸伺服器會讀取該公開網頁的文字與圖片，只用在這份紀錄"] },
      { heading: "使用方式", body: ["只用於轉錄、整理、排版、分享與客服，不用於廣告，也不出售。"] },
      {
        heading: "協助處理的服務商",
        body: [
          "- Cloudflare：代管、儲存與寄送登入信",
          "- Soniox 與 Google Gemini：轉錄與撰寫（付費方案，依其條款不拿客戶資料訓練）",
          "- Anthropic Claude：整理架構與排版",
          "- 藍新金流：付款",
          "轉錄完成後，我們會要求轉錄服務商刪除上傳的音檔。",
        ],
      },
      { heading: "保存期間", body: ["原始錄音轉錄完成即刪除並留下紀錄；逐字稿與紀錄保存到你刪除為止；付款紀錄依法令保存。"] },
      { heading: "Cookie 與統計", body: ["只使用維持登入的 Cookie，不使用廣告追蹤；可能使用不設 Cookie 的 Cloudflare 網站分析。"] },
      { heading: "你的權利", body: [`可隨時在紀錄庫刪除紀錄，或寫信到 ${SUPPORT_EMAIL} 查詢、更正或刪除你的資料與帳號。`] },
    ],
  },
  en: {
    title: "Privacy policy",
    lede: "We collect only what the service needs; original audio is deleted as soon as transcription finishes.",
    updated: "Effective 2 December 2026",
    sections: [
      { heading: "What we collect", body: ["- Your email address, for sign-in", "- Recordings, slides and photos you upload, and the transcripts and records produced", "- Payment and wallet records (amount, time, order ID); card numbers are handled by NewebPay and never reach Inkspool", "- Links you paste into the note: Inkspool's server reads that public page's text and images, only for that record"] },
      { heading: "How we use it", body: ["Only for transcription, editing, layout, sharing and support. Never for advertising, never sold."] },
      {
        heading: "Service providers",
        body: [
          "- Cloudflare: hosting, storage and sign-in email",
          "- Soniox and Google Gemini: transcription and writing (paid plans; customer data is not used for training under their terms)",
          "- Anthropic Claude: structure and layout",
          "- NewebPay: payments",
          "After transcription we ask the transcription providers to delete the uploaded audio.",
        ],
      },
      { heading: "Retention", body: ["Original audio is deleted right after transcription, with a deletion record. Transcripts and records stay until you delete them; payment records are kept as the law requires."] },
      { heading: "Cookies and analytics", body: ["Only the sign-in cookie, no advertising trackers; the site may use cookie-free Cloudflare Web Analytics."] },
      { heading: "Your rights", body: [`Delete records any time from the library, or email ${SUPPORT_EMAIL} to access, correct or delete your data and account.`] },
    ],
  },
};

export const LEGAL = { pricing: PRICING, terms: TERMS, privacy: PRIVACY } as const;
export type LegalKind = keyof typeof LEGAL;
