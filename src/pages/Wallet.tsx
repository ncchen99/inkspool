import { useEffect, useState } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { TipStrip } from "../components/TipStrip";
import { Empty, Spinner, useToast } from "../components/ui";
import { api, errorText } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { useI18n } from "../lib/i18n";
import { formatPayAmount, formatTwd, formatTwdAmount, formatUsd } from "../../shared/pricing";

interface WalletResponse {
  usage: { costMicros: number; jobs: number; revisionMicros: number };
  tips: { total: number; currency: "twd" | "usd" };
}

/**
 * Support Inkspool: what Inkspool has paid in AI costs for this account's free use, and a voluntary tip.
 * (Still at /wallet so old links and payment return paths keep working. Nobody has a prepaid balance, so none is shown.)
 */
export function Wallet() {
  const { me, refresh } = useSession();
  const { search, navigate } = useRouter();
  const { t } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<WalletResponse | null>(null);
  const [celebrate] = useState(() => search.get("topup") === "success" || Number(search.get("tipped") ?? "0") > 0);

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
  const cost = data?.usage.costMicros ?? 0;
  const costMain = !data ? "…" : twd ? formatTwdAmount(cost, rate) : formatUsd(cost);
  const costSub = data && cost > 0 ? (twd ? `≈ ${formatUsd(cost)}` : formatTwd(cost, rate)) : null;

  return (
    <Shell>
      <div className="wallet">
        <header className="support-head">
          <Moku state={celebrate ? "celebrating" : "idle"} size={88} decorative />
          <div>
            <h1 className="usage-title">{t("wallet.title")}</h1>
            <p className="muted support-lede">{t("wallet.lede")}</p>
          </div>
        </header>

        <section className="usage-card" aria-labelledby="usage-label">
          <p id="usage-label" className="usage-label">
            {t("wallet.usageLabel")}
          </p>
          <p className="balance num" data-testid="usage-cost">
            {costMain}
          </p>
          {data && (
            <p className="muted usage-meta" data-testid="usage-meta">
              <span>{data.usage.jobs > 0 ? t(data.usage.revisionMicros > 0 ? "wallet.usageMetaRevisions" : "wallet.usageMeta", { n: data.usage.jobs }) : t("wallet.usageNone")}</span>
              {costSub && <span className="mono">{costSub}</span>}
            </p>
          )}
          {data && data.usage.jobs > 0 && <p className="usage-how">{t("wallet.usageHow")}</p>}
        </section>

        <section className="wallet-tip" aria-labelledby="tip-title">
          <h2 id="tip-title" className="section-title">
            {t("wallet.tipTitle")}
          </h2>
          <p className="muted">{t(twd ? "wallet.tipBodyTwd" : "wallet.tipBody")}</p>
          <TipStrip variant="card" rate={rate} tippedTotal={data?.tips.total ?? 0} tippedCurrency={data?.tips.currency} returnTo="/wallet" />
          {!me.features.stripe && <p className="alert alert-info">{t("unavailable.payments")}</p>}
        </section>
      </div>
    </Shell>
  );
}
