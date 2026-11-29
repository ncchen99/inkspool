import { useEffect, useState } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { Button, Empty, Spinner, useToast } from "../components/ui";
import { IconDownload, IconWallet } from "../components/icons";
import { api, errorMessage } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { formatTwd, formatUsd } from "../../shared/pricing";
import type { LedgerEntryDTO } from "../../shared/types";

const TYPE_LABEL: Record<LedgerEntryDTO["type"], string> = { topup: "儲值", hold: "預留", release: "釋放預留", debit: "扣款", refund: "退回", adjustment: "調整" };
const dateFmt = new Intl.DateTimeFormat("zh-TW", { dateStyle: "medium", timeStyle: "short" });

export function Wallet() {
  const { me, refresh } = useSession();
  const { search, navigate } = useRouter();
  const toast = useToast();
  const [data, setData] = useState<{ balanceMicros: number; topupOptionsCents: number[]; ledger: LedgerEntryDTO[] } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [celebrate] = useState(() => search.get("topup") === "success");

  useEffect(() => {
    if (!me?.user) return;
    api<typeof data>("/api/wallet").then(setData).catch((e) => toast({ tone: "error", text: errorMessage(e) }));
  }, [me?.user, toast]);

  useEffect(() => {
    const t = search.get("topup");
    if (t === "success") {
      toast({ tone: "success", text: "儲值完成" });
      void refresh();
      navigate("/wallet", { replace: true });
    } else if (t === "cancelled") {
      toast({ tone: "info", text: "儲值沒有完成，沒有扣款" });
      navigate("/wallet", { replace: true });
    }
  }, [search, toast, refresh, navigate]);

  if (!me) return <Shell><div className="center-pad"><Spinner /></div></Shell>;
  if (!me.user)
    return (
      <Shell>
        <Empty art={<Moku state="idle" size={110} decorative />} title="錢包需要登入" action={<Link to="/login?redirect=/wallet" className="btn btn-primary btn-md"><span>登入</span></Link>}>
          把餘額綁在帳號上，清除瀏覽器資料也不會不見。
        </Empty>
      </Shell>
    );

  const topup = async (cents: number) => {
    setBusy(cents);
    try {
      const r = await api<{ checkoutUrl: string }>("/api/wallet/topup", { json: { cents, returnTo: search.get("return") ?? "/wallet" } });
      window.location.assign(r.checkoutUrl);
    } catch (e) {
      toast({ tone: "error", text: errorMessage(e) });
      setBusy(null);
    }
  };

  return (
    <Shell>
      <div className="wallet">
        <section className="wallet-balance" aria-labelledby="bal-title">
          <Moku state={celebrate ? "celebrating" : "idle"} size={96} decorative />
          <div>
            <h1 id="bal-title" className="sr-only">
              錢包
            </h1>
            <p className="muted">錢包餘額</p>
            <p className="balance num" data-testid="wallet-balance">
              {data ? formatUsd(data.balanceMicros, { precise: data.balanceMicros > 0 && data.balanceMicros % 10_000 !== 0 }) : "…"}
            </p>
            {data && <p className="muted mono">{formatTwd(data.balanceMicros, me.usdTwdRate)}</p>}
          </div>
        </section>
        <section aria-labelledby="topup-title" className="topup">
          <h2 id="topup-title" className="section-title">
            儲值
          </h2>
          <p className="muted">永不過期，不會自動續費。每份記錄只扣實際金額，可以隨時下載明細。</p>
          <div className="topup-options">
            {(data?.topupOptionsCents ?? [300, 500, 1000]).map((c) => (
              <Button key={c} variant="secondary" size="lg" icon={<IconWallet size={18} />} loading={busy === c} disabled={busy != null} onClick={() => void topup(c)} data-testid={`topup-${c}`}>
                US${c / 100}
              </Button>
            ))}
          </div>
        </section>
        <section aria-labelledby="ledger-title">
          <div className="rule-head">
            <h2 id="ledger-title">明細</h2>
            <a className="btn btn-quiet btn-sm" href="/api/wallet/ledger.csv">
              <IconDownload size={16} />
              <span>下載 CSV</span>
            </a>
          </div>
          {!data ? (
            <Spinner />
          ) : data.ledger.length === 0 ? (
            <p className="muted">還沒有任何紀錄。</p>
          ) : (
            <div className="table-wrap">
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th scope="col">時間</th>
                    <th scope="col">類型</th>
                    <th scope="col">說明</th>
                    <th scope="col" className="num-col">金額</th>
                    <th scope="col" className="num-col">餘額</th>
                  </tr>
                </thead>
                <tbody>
                  {data.ledger.map((l) => (
                    <tr key={l.id}>
                      <td className="nowrap">{dateFmt.format(l.createdAt)}</td>
                      <td>{TYPE_LABEL[l.type]}</td>
                      <td>{l.jobId ? <Link to={`/jobs/${l.jobId}`}>{l.description}</Link> : l.description}</td>
                      <td className={`num num-col ${l.amountMicros >= 0 ? "pos" : "neg"}`}>{l.amountMicros >= 0 ? "+" : "−"}{formatUsd(Math.abs(l.amountMicros), { precise: Math.abs(l.amountMicros) % 10_000 !== 0 })}</td>
                      <td className="num num-col">{formatUsd(l.balanceAfterMicros, { precise: l.balanceAfterMicros % 10_000 !== 0 })}</td>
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
