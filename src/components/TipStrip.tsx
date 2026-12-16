import { useState, type FormEvent } from "react";
import { api, errorText } from "../lib/api";
import { useSession } from "../lib/session";
import { useI18n } from "../lib/i18n";
import { useToast } from "./ui";
import { IconClose } from "./icons";
import { formatPayAmount, formatTwdAmount, formatUsd, TIP_MAX_TWD, TIP_MIN_TWD, TIP_MIN_USD_CENTS, TIP_PRESETS_TWD, TIP_PRESETS_USD_CENTS } from "../../shared/pricing";

export interface TipStripProps {
  costMicros?: number | null;
  rate: number;
  recordId?: string;
  jobId?: string;
  tippedTotal?: number;
  tippedCurrency?: "twd" | "usd";
  variant?: "bar" | "card";
  /** a general tip (no record or job) from the usage page returns there after payment */
  returnTo?: "/wallet";
  onOpenReceipt?: () => void;
  onDismiss?: () => void;
}

/**
 * Quiet, one-click voluntary tipping control.
 * Shows what the run actually cost in AI APIs; clicking any preset jumps straight to NewebPay.
 */
export function TipStrip({ costMicros, rate, recordId, jobId, tippedTotal = 0, tippedCurrency, variant = "bar", returnTo, onOpenReceipt, onDismiss }: TipStripProps) {
  const { me } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState<number | "custom" | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customVal, setCustomVal] = useState("");
  const [tipAgain, setTipAgain] = useState(false);

  const currency: "twd" | "usd" = tippedCurrency ?? (me?.features.paymentProvider === "stripe" ? "usd" : "twd");
  const isTwd = currency === "twd";
  const presets = isTwd ? TIP_PRESETS_TWD : TIP_PRESETS_USD_CENTS;
  const canPay = me?.features.stripe !== false;
  const costText = costMicros != null && costMicros > 0 ? (isTwd ? formatTwdAmount(costMicros, rate) : formatUsd(costMicros)) : null;

  const sendTip = async (amount: number, key: number | "custom") => {
    if (busy !== null) return;
    setBusy(key);
    try {
      const r = await api<{ checkoutUrl: string }>("/api/tips", {
        json: {
          amount,
          ...(recordId ? { recordId } : {}),
          ...(jobId ? { jobId } : {}),
          ...(returnTo ? { returnTo } : {}),
        },
      });
      window.location.assign(r.checkoutUrl);
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
      setBusy(null);
    }
  };

  const submitCustom = (e: FormEvent) => {
    e.preventDefault();
    const raw = Number(customVal.trim());
    const amount = isTwd ? Math.round(raw) : Math.round(raw * 100);
    const min = isTwd ? TIP_MIN_TWD : TIP_MIN_USD_CENTS;
    const max = isTwd ? TIP_MAX_TWD : 500_000;
    if (!Number.isFinite(raw) || amount < min || amount > max) {
      toast({ tone: "error", text: t("tip.badAmount") });
      return;
    }
    void sendTip(amount, "custom");
  };

  const alreadyTipped = tippedTotal > 0 && !tipAgain;
  const costEl = costText ? (
    onOpenReceipt ? (
      <button type="button" className="tip-cost-btn" onClick={onOpenReceipt} data-testid="tip-cost">
        {t("tip.cost", { amount: costText })}
      </button>
    ) : (
      <span className="tip-cost" data-testid="tip-cost">
        {t("tip.cost", { amount: costText })}
      </span>
    )
  ) : null;

  return (
    <div className={`tip-strip tip-${variant}`} role="region" aria-label={t("tip.aria")} data-testid="tip-strip">
      <div className="tip-copy">
        {costEl}
        {alreadyTipped ? (
          <span className="tip-thanks" data-testid="tip-thanks">
            {t("tip.thanked", { amount: formatPayAmount(currency, tippedTotal) })}
          </span>
        ) : (
          canPay && <span className="tip-prompt">{t("tip.prompt")}</span>
        )}
      </div>

      {canPay && (
        <div className="tip-actions">
          {alreadyTipped ? (
            <button type="button" className="tip-pill" onClick={() => setTipAgain(true)} data-testid="tip-again">
              {t("tip.again")}
            </button>
          ) : (
            <>
              {presets.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  className="tip-pill num"
                  disabled={busy !== null}
                  onClick={() => void sendTip(amt, amt)}
                  data-testid={`tip-${amt}`}
                >
                  {busy === amt ? <span className="spinner" aria-hidden="true" /> : formatPayAmount(currency, amt)}
                </button>
              ))}
              {customOpen ? (
                <form className="tip-custom" onSubmit={submitCustom}>
                  <span className="tip-prefix num">{isTwd ? "NT$" : "US$"}</span>
                  <input
                    className="tip-input num"
                    type="number"
                    inputMode="numeric"
                    min={isTwd ? TIP_MIN_TWD : 1}
                    max={isTwd ? TIP_MAX_TWD : 5000}
                    step={1}
                    autoFocus
                    placeholder={isTwd ? "30" : "2"}
                    value={customVal}
                    aria-label={t("tip.customAria")}
                    onChange={(e) => setCustomVal(e.target.value)}
                    onKeyDown={(e) => e.key === "Escape" && setCustomOpen(false)}
                    data-testid="tip-custom-input"
                  />
                  <button type="submit" className="tip-pill tip-pill-go" disabled={busy !== null || !customVal.trim()} data-testid="tip-custom-submit">
                    {busy === "custom" ? <span className="spinner" aria-hidden="true" /> : t("tip.send")}
                  </button>
                </form>
              ) : (
                <button type="button" className="tip-pill tip-pill-quiet" disabled={busy !== null} onClick={() => setCustomOpen(true)} data-testid="tip-custom-open">
                  {t("tip.custom")}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {onDismiss && (
        <button type="button" className="tip-close" onClick={onDismiss} aria-label={t("common.close")} title={t("common.close")} data-testid="tip-dismiss">
          <IconClose size={14} />
        </button>
      )}
    </div>
  );
}
