import { useEffect, useState } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { Button, Empty, Spinner, useToast } from "../components/ui";
import { IconDownload, IconWallet } from "../components/icons";
import { api, errorText } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { dateFormatter, useI18n } from "../lib/i18n";
import { formatPayAmount, formatTwd, formatUsd } from "../../shared/pricing";
import type { LedgerEntryDTO } from "../../shared/types";

export function Wallet() {
  const { me, refresh } = useSession();
  const { search, navigate } = useRouter();
  const { t, locale } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<{ balanceMicros: number; topupOptionsCents: number[]; topupCurrency?: "twd" | "usd"; ledger: LedgerEntryDTO[] } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [celebrate] = useState(() => search.get("topup") === "success");
  const dateFmt = dateFormatter(locale, { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => {
    if (!me?.user) return;
    api<typeof data>("/api/wallet")
      .then(setData)
      .catch((e) => toast({ tone: "error", text: errorText(e, t) }));
  }, [me?.user, toast, t]);

  useEffect(() => {
    const tp = search.get("topup");
    if (tp === "success") {
      toast({ tone: "success", text: t("wallet.topupOk") });
      void refresh();
      navigate("/wallet", { replace: true });
    } else if (tp === "cancelled") {
      toast({ tone: "info", text: t("wallet.topupCancel") });
      navigate("/wallet", { replace: true });
    }
  }, [search, toast, refresh, navigate, t]);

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

  const topup = async (cents: number) => {
    setBusy(cents);
    try {
      const r = await api<{ checkoutUrl: string }>("/api/wallet/topup", { json: { cents, returnTo: search.get("return") ?? "/wallet" } });
      window.location.assign(r.checkoutUrl);
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
      setBusy(null);
    }
  };
  const fmt = (m: number) => formatUsd(m, { precise: m !== 0 && m % 10_000 !== 0 });

  return (
    <Shell>
      <div className="wallet">
        <section className="wallet-balance" aria-labelledby="bal-title">
          <Moku state={celebrate ? "celebrating" : "idle"} size={96} decorative />
          <div>
            <h1 id="bal-title" className="sr-only">
              {t("wallet.title")}
            </h1>
            <p className="muted">{t("wallet.balance")}</p>
            <p className="balance num" data-testid="wallet-balance">
              {data ? fmt(data.balanceMicros) : "…"}
            </p>
            {data && <p className="muted mono">{formatTwd(data.balanceMicros, me.usdTwdRate)}</p>}
          </div>
        </section>
        <section aria-labelledby="topup-title" className="topup">
          <h2 id="topup-title" className="section-title">
            {t("wallet.topupTitle")}
          </h2>
          <p className="muted">{t(data?.topupCurrency === "twd" ? "wallet.topupBodyTwd" : "wallet.topupBody")}</p>
          <div className="topup-options">
            {(data?.topupOptionsCents ?? []).map((c) => (
              <Button key={c} variant="secondary" size="lg" icon={<IconWallet size={18} />} loading={busy === c} disabled={busy != null || !me.features.stripe} onClick={() => void topup(c)} data-testid={`topup-${c}`}>
                {formatPayAmount(data?.topupCurrency ?? "usd", c)}
              </Button>
            ))}
          </div>
          {!me.features.stripe && <p className="alert alert-info">{t("unavailable.payments")}</p>}
        </section>
        <section aria-labelledby="ledger-title">
          <div className="rule-head">
            <h2 id="ledger-title">{t("wallet.ledgerTitle")}</h2>
            <a className="btn btn-quiet btn-sm" href="/api/wallet/ledger.csv">
              <IconDownload size={16} />
              <span>{t("wallet.csv")}</span>
            </a>
          </div>
          {!data ? (
            <Spinner />
          ) : data.ledger.length === 0 ? (
            <p className="muted">{t("wallet.empty")}</p>
          ) : (
            <div className="table-wrap">
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th scope="col">{t("wallet.colTime")}</th>
                    <th scope="col">{t("wallet.colType")}</th>
                    <th scope="col">{t("wallet.colDesc")}</th>
                    <th scope="col" className="num-col">
                      {t("wallet.colAmount")}
                    </th>
                    <th scope="col" className="num-col">
                      {t("wallet.colBalance")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.ledger.map((l) => (
                    <tr key={l.id}>
                      <td className="nowrap">{dateFmt.format(l.createdAt)}</td>
                      <td>{t(`wallet.type.${l.type}`)}</td>
                      <td>{l.jobId ? <Link to={`/jobs/${l.jobId}`}>{locale === "zh-TW" ? l.description : t(`wallet.type.${l.type}`)}</Link> : locale === "zh-TW" ? l.description : t(`wallet.type.${l.type}`)}</td>
                      <td className={`num num-col ${l.amountMicros >= 0 ? "pos" : "neg"}`}>
                        {l.amountMicros >= 0 ? "+" : "−"}
                        {fmt(Math.abs(l.amountMicros))}
                      </td>
                      <td className="num num-col">{fmt(l.balanceAfterMicros)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </Shell>
  );
}
