import type { LineItem, Quote, Receipt } from "../../shared/pricing";
import { canonicalClaudeModel, formatTokens, formatTwd, formatTwdAmount, formatUsd } from "../../shared/pricing";
import { formatMinutesL, useI18n } from "../lib/i18n";
import { CropMarks } from "./ui";

function useLineText() {
  const { t, locale } = useI18n();
  return (item: LineItem, meta: { minutes?: number; inputTokens?: number; outputTokens?: number; model?: string }, transcriptMode = false, hybrid = false) => {
    const label = item === "claude" ? t(transcriptMode ? "ledger.item.claudeIndex" : hybrid ? "ledger.item.claudeDesign" : "ledger.item.claude") + (meta.model && !canonicalClaudeModel(meta.model).startsWith("claude-opus-5-5") ? ` · ${meta.model}` : "") : t(`ledger.item.${item}`);
    let detail = "";
    if ((item === "soniox" || item === "gemini" || item === "deepgram") && meta.minutes != null) detail = t("ledger.detail.audio", { duration: formatMinutesL(locale, meta.minutes) });
    else if ((item === "claude" || item === "writer" || item === "architect" || item === "verify") && meta.inputTokens != null) detail = t("ledger.detail.tokens", { in: formatTokens(meta.inputTokens), out: formatTokens(meta.outputTokens ?? 0) });
    else if (item === "hosting") detail = t("ledger.detail.hosting");
    else if (item === "tip") detail = t("ledger.detail.tip");
    return { label, detail };
  };
}

/** Itemised bill in the voice of a printshop receipt: two columns, mono numbers, totals rule. */
export function QuoteLedger({ quote, rate, transcriptMode = false, free = false }: { quote: Quote; rate: number; transcriptMode?: boolean; free?: boolean }) {
  const { t, locale } = useI18n();
  const text = useLineText();
  const twd = quote.pay ? quote.pay.currency === "twd" : locale === "zh-TW";
  const twdCeil = (micros: number) => Math.ceil(Math.round((micros / 1_000_000) * rate * 100) / 100);
  return (
    <div className="ledger" aria-label={t("ledger.aria")}>
      {/* one number: free in tipping mode (with transparent AI cost aside), else the estimate */}
      <div className="ledger-total">
        {free ? (
          <>
            <span className="ledger-big">{t("ledger.free")}</span>
            <small className="num ledger-cap">{t("ledger.freeCostAside", { amount: twd ? formatTwdAmount(quote.estimateMicros, rate) : formatUsd(quote.estimateMicros) })}</small>
          </>
        ) : (
          <>
            <span className="num ledger-big">{twd ? t("ledger.approx", { amount: `NT$${twdCeil(quote.estimateMicros)}` }) : formatUsd(quote.estimateMicros)}</span>
            <small className="num ledger-cap">{t("ledger.capShort", { amount: twd ? `NT$${twdCeil(quote.capMicros)}` : formatUsd(quote.capMicros) })}</small>
          </>
        )}
      </div>
      <details className="ledger-details" data-testid="ledger-details">
        <summary>{t("ledger.details")}</summary>
        <div className="ledger-sub">
          <span>{t("ledger.estimate")}</span>
          <span className="num">{formatUsd(quote.estimateMicros)}</span>
        </div>
        {!free && (
          <div className="ledger-sub">
            <span>{t("ledger.capLong")}</span>
            <span className="num">
              {formatUsd(quote.capMicros)} {locale === "zh-TW" && <small>{formatTwd(quote.capMicros, rate)}</small>}
            </span>
          </div>
        )}
        <ul className="ledger-lines">
          {quote.lines.map((l) => {
            const meta = l.item === "claude" ? { inputTokens: quote.claude?.inputTokens, outputTokens: quote.claude?.outputEstimate } : l.item === "writer" ? { inputTokens: quote.writer?.inputTokens, outputTokens: quote.writer?.outputEstimate } : l.item === "architect" ? { inputTokens: quote.architect?.inputTokens, outputTokens: quote.architect?.outputEstimate } : { minutes: quote.audioMinutes };
            const { label, detail } = text(l.item, meta, transcriptMode, !!quote.writer);
            return (
              <li key={l.item}>
                <span className="ledger-label">
                  {label}
                  {detail && <small>{detail}</small>}
                </span>
                <span className="ledger-amount">
                  <span className="num">{formatUsd(l.estimateMicros)}</span>
                  {!free && formatUsd(l.capMicros) !== formatUsd(l.estimateMicros) && <small className="num">{t("ledger.capOf", { amount: formatUsd(l.capMicros) })}</small>}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="ledger-note">{free ? t("ledger.noteFree") : t("ledger.note")}</p>
      </details>
    </div>
  );
}

export function ReceiptLedger({ receipt, rate, paidVia }: { receipt: Receipt; rate: number; paidVia?: string | null }) {
  const { t } = useI18n();
  const text = useLineText();
  const isFree = paidVia === "free";
  return (
    <div className="ledger receipt">
      <CropMarks />
      <ul className="ledger-lines">
        {receipt.lines.map((l, i) => {
          const { label, detail } = text(l.item, l.meta ?? {}, false, receipt.lines.some((x) => x.item === "writer"));
          return (
            <li key={`${l.item}-${i}`}>
              <span className="ledger-label">
                {label}
                {detail && <small>{detail}</small>}
              </span>
              <span className="num">{formatUsd(l.amountMicros, { precise: l.amountMicros < 10_000 })}</span>
            </li>
          );
        })}
      </ul>
      <div className="ledger-total">
        <span>{isFree ? t("ledger.actualCost") : t("ledger.actual")}</span>
        <span className="num ledger-big">{isFree ? formatTwdAmount(receipt.totalMicros, rate) : formatUsd(receipt.totalMicros)}</span>
      </div>
      <div className="ledger-sub">
        <span>{isFree ? t("ledger.usdRef") : t("ledger.twd")}</span>
        <span className="num">{isFree ? formatUsd(receipt.totalMicros) : formatTwd(receipt.totalMicros, rate)}</span>
      </div>
      {!isFree && receipt.absorbedMicros > 0 && <p className="ledger-note">{t("ledger.absorbed", { amount: formatUsd(receipt.absorbedMicros) })}</p>}
      {paidVia === "free" && <p className="ledger-note">{t("ledger.paidFree")}</p>}
      {paidVia === "checkout" && <p className="ledger-note">{t("ledger.refundedCheckout")}</p>}
      {paidVia === "wallet" && <p className="ledger-note">{t("ledger.paidWallet")}</p>}
    </div>
  );
}
