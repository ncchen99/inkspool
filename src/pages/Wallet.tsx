import { useEffect, useState } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { TipStrip } from "../components/TipStrip";
import { Empty, Spinner, useToast } from "../components/ui";
import { IconDownload } from "../components/icons";
import { api, errorText } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { dateFormatter, useI18n } from "../lib/i18n";
import { formatPayAmount, formatTwd, formatTwdAmount, formatUsd } from "../../shared/pricing";
import type { LedgerEntryDTO } from "../../shared/types";

interface WalletResponse {
  /** legacy prepaid balance from before Inkspool became free (µ$) */
  balanceMicros: number;
  usage: { costMicros: number; jobs: number; revisionMicros: number };
  tips: { total: number; currency: "twd" | "usd" };
  ledger: LedgerEntryDTO[];
}

/**
 * Usage & tips: what this account's free use has cost in AI APIs, and a voluntary tip.
 * The old prepaid wallet only shows up when the account still has a balance or ledger rows from before.
 */
export function Wallet() {
  const { me, refresh } = useSession();
  const { search, navigate } = useRouter();
  const { t, locale } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<WalletResponse | null>(null);
  const [celebrate] = useState(() => search.get("topup") === "success" || Number(search.get("tipped") ?? "0") > 0);
  const dateFmt = dateFormatter(locale, { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => {
    if (!me?.user) return;
    api<WalletResponse>("/api/wallet")
      .then(setData)
      .catch((e) => toast({ tone: "error", text: errorText(e, t) }));
  }, [me?.user, toast, t]);

  useEffect(() => {
    const tp = search.get("topup");
    const tipped = Number(search.get("tipped") ?? "0");
    if (tipped > 0) {
      const currency = me?.features.paymentProvider === "stripe" ? "usd" : "twd";
      toast({ tone: "success", text: t("tip.thanksToast", { amount: formatPayAmount(currency, tipped) }) });
      navigate("/wallet", { replace: true });
    } else if (tp === "success") {
      toast({ tone: "success", text: t("wallet.topupOk") });
      void refresh();
      navigate("/wallet", { replace: true });
    } else if (tp === "cancelled") {
      toast({ tone: "info", text: t("wallet.topupCancel") });
      navigate("/wallet", { replace: true });
    }
  }, [search, toast, refresh, navigate, t, me?.features.paymentProvider]);

  if (!me)
    return (
      <Shell>
        <div className="center-pad">
          <Spinner />
        </div>
      </Shell>
    );
  if (!me.user)
    return (
      <Shell>
        <Empty
          art={<Moku state="idle" size={110} decorative />}
          title={t("wallet.loginTitle")}
          action={
            <Link to="/login?redirect=/wallet" className="btn btn-primary btn-md">
              <span>{t("nav.login")}</span>
            </Link>
          }
        >
          {t("wallet.loginBody")}
        </Empty>
      </Shell>
    );

  const twd = me.features.paymentProvider !== "stripe";
  const rate = me.usdTwdRate;
  const fmt = (m: number) => formatUsd(m, { precise: m !== 0 && m % 10_000 !== 0 });
  const cost = data?.usage.costMicros ?? 0;
  const costMain = !data ? "…" : twd ? formatTwdAmount(cost, rate) : formatUsd(cost);
  const costSub = data && cost > 0 ? (twd ? `≈ ${formatUsd(cost)}` : formatTwd(cost, rate)) : null;
  const legacy = !!data && (data.balanceMicros > 0 || data.ledger.length > 0);

  return (
    <Shell>
      <div className="wallet">
        <section className="usage-hero" aria-labelledby="usage-title">
          <Moku state={celebrate ? "celebrating" : "idle"} size={88} decorative />
          <div className="usage-copy">
            <h1 id="usage-title" className="usage-title">
              {t("wallet.title")}
            </h1>
            <p className="muted">{t("wallet.usageLabel")}</p>
            <p className="balance num" data-testid="usage-cost">
              {costMain}
            </p>
            {data && (
              <p className="muted usage-meta" data-testid="usage-meta">
                {costSub && <span className="mono">{costSub}</span>}
                <span>{data.usage.jobs > 0 ? t(data.usage.revisionMicros > 0 ? "wallet.usageMetaRevisions" : "wallet.usageMeta", { n: data.usage.jobs }) : t("wallet.usageNone")}</span>
              </p>
            )}
          </div>
        </section>

        <section className="wallet-tip" aria-labelledby="tip-title">
          <h2 id="tip-title" className="section-title">
            {t("wallet.tipTitle")}
          </h2>
          <p className="muted">{t(twd ? "wallet.tipBodyTwd" : "wallet.tipBody")}</p>
          <TipStrip variant="card" rate={rate} tippedTotal={data?.tips.total ?? 0} tippedCurrency={data?.tips.currency} returnTo="/wallet" />
          {!me.features.stripe && <p className="alert alert-info">{t("unavailable.payments")}</p>}
        </section>

        {legacy && data && (
          <section aria-labelledby="legacy-title" className="wallet-legacy" data-testid="wallet-legacy">
            <div className="rule-head">
              <h2 id="legacy-title">{t("wallet.legacyTitle")}</h2>
              <a className="btn btn-quiet btn-sm" href="/api/wallet/ledger.csv">
                <IconDownload size={16} />
                <span>{t("wallet.csv")}</span>
              </a>
            </div>
            <p className="legacy-balance">
              <span className="num" data-testid="wallet-balance">
                {fmt(data.balanceMicros)}
              </span>
              <span className="muted mono">{formatTwd(data.balanceMicros, rate)}</span>
            </p>
            <p className="muted">{t("wallet.legacyBody")}</p>
            {data.ledger.length > 0 && (
              <ul className="ledger-list" data-testid="ledger-list">
                {data.ledger.map((l) => {
                  const label = locale === "zh-TW" ? l.description : t(`wallet.type.${l.type}`);
                  return (
                    <li key={l.id} className="ledger-item">
                      <div className="ledger-main">
                        <span className="ledger-desc">{l.jobId ? <Link to={`/jobs/${l.jobId}`}>{label}</Link> : label}</span>
                        <span className="ledger-meta muted">
                          {t(`wallet.type.${l.type}`)} · {dateFmt.format(l.createdAt)}
                        </span>
                      </div>
                      <div className="ledger-nums">
                        <span className={`num ${l.amountMicros >= 0 ? "pos" : "neg"}`}>
                          {l.amountMicros >= 0 ? "+" : "−"}
                          {fmt(Math.abs(l.amountMicros))}
                        </span>
                        <span className="num muted ledger-after">{t("wallet.after", { amount: fmt(l.balanceAfterMicros) })}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
      </div>
    </Shell>
  );
}
