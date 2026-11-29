import type { Quote, Receipt } from "../../shared/pricing";
import { formatTwd, formatUsd } from "../../shared/pricing";
import { CropMarks } from "./ui";

/** Itemised bill in the voice of a printshop receipt: two columns, mono numbers, totals rule. */
export function QuoteLedger({ quote, rate }: { quote: Quote; rate: number }) {
  return (
    <div className="ledger" aria-label="費用估算">
      <ul className="ledger-lines">
        {quote.lines.map((l) => (
          <li key={l.item}>
            <span className="ledger-label">
              {l.label}
              <small>{l.detail}</small>
            </span>
            <span className="ledger-amount">
              <span className="num">{formatUsd(l.estimateMicros)}</span>
              {formatUsd(l.capMicros) !== formatUsd(l.estimateMicros) && <small className="num">上限 {formatUsd(l.capMicros)}</small>}
            </span>
          </li>
        ))}
      </ul>
      <div className="ledger-total">
        <span>預估</span>
        <span className="num ledger-big">{formatUsd(quote.estimateMicros)}</span>
      </div>
      <div className="ledger-sub">
        <span>最多（報價上限）</span>
        <span className="num">
          {formatUsd(quote.capMicros)} <small>{formatTwd(quote.capMicros, rate)}</small>
        </span>
      </div>
      <p className="ledger-note">跑完只收實際金額，不會超過上限。沒有完成的工作不收費。</p>
    </div>
  );
}

export function ReceiptLedger({ receipt, rate, paidVia }: { receipt: Receipt; rate: number; paidVia?: string | null }) {
  return (
    <div className="ledger receipt">
      <CropMarks />
      <ul className="ledger-lines">
        {receipt.lines.map((l, i) => (
          <li key={`${l.item}-${i}`}>
            <span className="ledger-label">
              {l.label}
              <small>{l.detail}</small>
            </span>
            <span className="num">{formatUsd(l.amountMicros, { precise: l.amountMicros < 10_000 })}</span>
          </li>
        ))}
      </ul>
      <div className="ledger-total">
        <span>實際費用</span>
        <span className="num ledger-big">{formatUsd(receipt.totalMicros)}</span>
      </div>
      <div className="ledger-sub">
        <span>台幣參考</span>
        <span className="num">{formatTwd(receipt.totalMicros, rate)}</span>
      </div>
      {receipt.absorbedMicros > 0 && <p className="ledger-note">實際用量超過報價上限 {formatUsd(receipt.absorbedMicros)}，這部分由墨軸吸收。</p>}
      {paidVia === "checkout" && <p className="ledger-note">單次付款多付的部分已自動退回原付款方式（Stripe 最低 US$0.50 的手續費部分不退）。</p>}
      {paidVia === "wallet" && <p className="ledger-note">已從錢包扣除實際金額，預留的差額已釋放。</p>}
    </div>
  );
}
