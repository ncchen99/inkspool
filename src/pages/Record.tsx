import { useEffect, useRef, useState, type ReactNode } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { ReceiptLedger } from "../components/CostLedger";
import { TipStrip } from "../components/TipStrip";
import { ShareDrawer } from "../components/ShareDrawer";
import { ReportDrawer } from "../components/ReportDrawer";
import { Button, Confirm, Drawer, Empty, Spinner, useToast } from "../components/ui";
import { IconAlert, IconChevronDown, IconCopy, IconDownload, IconFolder, IconLink, IconMore, IconPrint, IconShield, IconTrash } from "../components/icons";
import { api, ApiError, errorText } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { dateFormatter, useI18n } from "../lib/i18n";
import { formatBytes } from "../../shared/files";
import { formatPayAmount, formatUsd, type PayAdvice } from "../../shared/pricing";
import type { Receipt } from "../../shared/pricing";
import type { FolderDTO, RecordDTO } from "../../shared/types";

interface RecordResponse {
  record: RecordDTO;
  receipt: Receipt | null;
  paymentMethod: string | null;
  tips?: { total: number; currency: "twd" | "usd" };
  audioDeletion: { at: number; verified?: boolean } | null;
  /** present while the record is an unpaid generate-then-pay preview */
  unlock?: { totalMicros: number; pay: PayAdvice } | null;
}

/** Slim bottom bar on an unpaid preview: the exact amount and one action. */
function UnlockBar({ recordId, unlock, onUnlocked }: { recordId: string; unlock: { totalMicros: number; pay: PayAdvice }; onUnlocked: () => void }) {
  const { t } = useI18n();
  const { me, refresh } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const wallet = !!me?.user && me.user.walletBalanceMicros >= unlock.totalMicros;
  const unlockNow = async () => {
    setBusy(true);
    try {
      const r = await api<{ status: string; checkoutUrl?: string }>(`/api/records/${recordId}/unlock`, { json: { payment: wallet ? "wallet" : "checkout" } });
      if (r.checkoutUrl) window.location.assign(r.checkoutUrl);
      else {
        void refresh();
        toast({ tone: "success", text: t("unlock.done") });
        onUnlocked();
      }
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
      setBusy(false);
    }
  };
  return (
    <div className="unlock-bar" role="region" aria-label={t("unlock.aria")} data-testid="unlock-bar">
      <span className="unlock-copy">
        <strong className="num">{wallet ? formatUsd(unlock.totalMicros, { precise: true }) : formatPayAmount(unlock.pay.currency, unlock.pay.amount)}</strong>
        <small>{t("unlock.note")}</small>
      </span>
      <Button variant="primary" loading={busy} disabled={!wallet && !me?.features.stripe} onClick={() => void unlockNow()} data-testid="unlock-btn">
        {t("unlock.cta")}
      </Button>
    </div>
  );
}

/** Dropdown menu. `iconOnly` renders a borderless 32 px ghost button with the label as tooltip + aria-label. */
export function Menu({ label, icon, children, testId, iconOnly = false }: { label: string; icon?: ReactNode; children: (close: () => void) => ReactNode; testId?: string; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      {iconOnly ? (
        <button className="ghost-btn" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((v) => !v)} data-testid={testId}>
          {icon}
        </button>
      ) : (
        <button className="btn btn-secondary btn-md" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid={testId}>
          {icon}
          <span>{label}</span>
          <IconChevronDown size={16} />
        </button>
      )}
      {open && (
        <div className="menu-pop" role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export interface EditorSlots {
  meta: ReactNode;
  actions: ReactNode;
  tipBar?: ReactNode;
  openShare: () => void;
  openReport: () => void;
}

export function RecordPage({ id, editor }: { id: string; editor?: (r: RecordDTO, setRecord: (r: RecordDTO) => void, slots: EditorSlots) => ReactNode }) {
  const { me } = useSession();
  const { navigate, search } = useRouter();
  const { t, locale } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<RecordResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [share, setShare] = useState(false);
  const [report, setReport] = useState(false);
  const [receipt, setReceipt] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [folders, setFolders] = useState<FolderDTO[]>([]);
  const [prompt, setPrompt] = useState<string | null>(null);
  const dateFmt = dateFormatter(locale, { dateStyle: "medium", timeStyle: "short" });

  const [rev, setRev] = useState(0);
  const [tipDismissed, setTipDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(`inkspool-tip-dismissed:${id}`) === "1";
    } catch {
      return false;
    }
  });
  const dismissTip = () => {
    setTipDismissed(true);
    try {
      sessionStorage.setItem(`inkspool-tip-dismissed:${id}`, "1");
    } catch {
      /* private mode */
    }
  };
  useEffect(() => {
    if (search.get("unlocked") === "1") {
      toast({ tone: "success", text: t("unlock.done") });
      navigate(`/records/${id}`, { replace: true });
    }
    const tipped = Number(search.get("tipped") ?? "0");
    if (tipped > 0) {
      const currency = me?.features.paymentProvider === "stripe" ? "usd" : "twd";
      toast({ tone: "success", text: t("tip.thanksToast", { amount: formatPayAmount(currency, tipped) }) });
      navigate(`/records/${id}`, { replace: true });
    }
  }, [search, id, navigate, toast, t, me?.features.paymentProvider]);
  useEffect(() => {
    api<RecordResponse>(`/api/records/${id}`)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError && e.status === 404 ? "notFound" : String(e?.message ?? e)));
    api<{ folders: FolderDTO[] }>("/api/folders")
      .then((r) => setFolders(r.folders))
      .catch(() => undefined);
  }, [id, rev]);

  useEffect(() => {
    if (data?.record.kind === "pack")
      api<{ prompt: string }>(`/api/records/${id}/prompt`)
        .then((r) => setPrompt(r.prompt))
        .catch(() => setPrompt(""));
  }, [data?.record.kind, id]);

  if (error)
    return (
      <Shell>
        <Empty art={<Moku state="error" size={110} decorative />} title={t("record.notFoundTitle")} action={<Link to="/library">{t("record.backLibrary")}</Link>}>
          {error === "notFound" ? t("record.notFound") : error}
        </Empty>
      </Shell>
    );
  if (!data)
    return (
      <Shell>
        <div className="center-pad">
          <Spinner />
        </div>
      </Shell>
    );

  const r = data.record;
  const setRecord = (rec: RecordDTO) => setData({ ...data, record: rec });

  const moveTo = async (folderId: string | null) => {
    try {
      const res = await api<{ record: RecordDTO }>(`/api/records/${r.id}`, { method: "PATCH", json: { folderId } });
      setRecord(res.record);
      toast({ tone: "success", text: folderId ? t("record.moved", { name: folders.find((f) => f.id === folderId)?.name ?? "" }) : t("record.movedOut") });
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
    }
  };

  const del = async () => {
    try {
      await api(`/api/records/${r.id}`, { method: "DELETE" });
      toast({ tone: "success", text: t("record.deleted") });
      navigate("/library");
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
    }
  };

  const meta = (
    <div className="doc-meta">
      <span>{dateFmt.format(r.createdAt)}</span>
      {data.audioDeletion && (
        <span className="meta-icon meta-sage" role="img" tabIndex={0} title={t("record.audioDeleted", { date: dateFmt.format(data.audioDeletion.at) })} aria-label={t("record.audioDeleted", { date: dateFmt.format(data.audioDeletion.at) })} data-testid="audio-deleted-indicator">
          <IconShield size={15} />
        </span>
      )}
      {r.discrepancyCount > 0 && (
        <button className="quiet-chip" onClick={() => setReport(true)} title={t("record.needCheck", { n: r.discrepancyCount })} aria-label={t("record.needCheck", { n: r.discrepancyCount })} data-testid="need-check">
          <IconAlert size={13} />
          <span className="num">{r.discrepancyCount}</span>
        </button>
      )}
      {r.shortUrl && <span className="quiet-chip is-static">{r.visibility === "public" ? t("record.public") : t("record.shared")}</span>}
    </div>
  );

  const unpaid = r.paymentStatus === "unpaid" && !!data.unlock;
  const tipBar = !unpaid && !tipDismissed && data.receipt ? (
    <TipStrip
      variant="bar"
      costMicros={data.receipt.totalMicros}
      rate={me?.usdTwdRate ?? 32}
      recordId={r.id}
      jobId={r.jobId ?? undefined}
      tippedTotal={data.tips?.total ?? 0}
      tippedCurrency={data.tips?.currency}
      onOpenReceipt={() => setReceipt(true)}
      onDismiss={dismissTip}
    />
  ) : null;
  const actions = unpaid ? null : (
    <>
      <Menu label={t("record.download")} icon={<IconDownload size={18} />} testId="download-menu" iconOnly>
        {(close) => (
          <>
            {r.kind === "html" && (
              <a role="menuitem" className="menu-item" href={`/api/records/${r.id}/download.html`} onClick={close} download>
                <IconDownload size={18} /> {t("record.downloadHtml")}
              </a>
            )}
            {r.kind === "html" && (
              <a role="menuitem" className="menu-item" href={`/r/${r.id}/print`} target="_blank" rel="noopener" onClick={close}>
                <IconPrint size={18} /> {t("record.downloadPdf")}
              </a>
            )}
            {r.kind === "pack" && (
              <a role="menuitem" className="menu-item" href={`/api/records/${r.id}/pack.zip`} onClick={close}>
                <IconDownload size={18} /> {t("record.downloadPack")}
              </a>
            )}
            <a role="menuitem" className="menu-item" href={`/api/records/${r.id}/transcript.md`} onClick={close}>
              <IconDownload size={18} /> {t("record.downloadTranscript")}
            </a>
          </>
        )}
      </Menu>
      {r.kind === "html" && (
        <button className="quiet-btn" onClick={() => setShare(true)} data-testid="share-btn">
          <IconLink size={16} />
          <span>{r.hostedSlug ? t("record.shareSettings") : t("record.share")}</span>
        </button>
      )}
      <Menu label={t("record.more")} icon={<IconMore size={18} />} testId="more-menu" iconOnly>
        {(close) => (
          <>
            <button role="menuitem" className="menu-item" onClick={() => (close(), setReport(true))}>
              <IconAlert size={18} /> {t("record.verify")}
            </button>
            {data.receipt && (
              <button role="menuitem" className="menu-item" onClick={() => (close(), setReceipt(true))}>
                <IconDownload size={18} /> {data.paymentMethod === "free" ? t("record.costAndTip") : t("record.receipt")}
              </button>
            )}
            <div className="menu-sep" role="separator" />
            <span className="menu-label">{t("record.moveTo")}</span>
            {folders.map((f) => (
              <button key={f.id} role="menuitemradio" aria-checked={r.folderId === f.id} className="menu-item" onClick={() => (close(), void moveTo(f.id))}>
                <IconFolder size={18} /> {f.name}
              </button>
            ))}
            {r.folderId && (
              <button role="menuitem" className="menu-item" onClick={() => (close(), void moveTo(null))}>
                {t("record.moveOut")}
              </button>
            )}
            <div className="menu-sep" role="separator" />
            <button role="menuitem" className="menu-item menu-danger" onClick={() => (close(), setConfirmDelete(true))}>
              <IconTrash size={18} /> {t("record.delete")}
            </button>
          </>
        )}
      </Menu>
    </>
  );

  return (
    <Shell wide>
      {unpaid ? (
        <div className="doc doc-unpaid">
          <header className="doc-bar">
            <div className="doc-bar-start">
              <h1 className="doc-title" title={r.title}>
                {r.title}
              </h1>
              <div className="doc-meta">
                <span className="quiet-chip is-static" data-testid="preview-chip">{t("unlock.chip")}</span>
              </div>
            </div>
          </header>
          <iframe className="doc-frame" title={r.title} src={`/r/${r.id}/view`} sandbox="allow-scripts" referrerPolicy="no-referrer" data-testid="record-frame" />
          <UnlockBar recordId={r.id} unlock={data.unlock!} onUnlocked={() => setRev((n) => n + 1)} />
        </div>
      ) : editor && r.kind === "html" ? (
        editor(r, setRecord, { meta, actions, tipBar, openShare: () => setShare(true), openReport: () => setReport(true) })
      ) : (
        <div className="doc">
          <header className="doc-bar">
            <div className="doc-bar-start">
              <h1 className="doc-title" title={r.title}>
                {r.title}
              </h1>
              {meta}
            </div>
            <div className="doc-bar-end">{actions}</div>
          </header>
          {tipBar}
          {r.kind === "html" ? (
            <iframe className="doc-frame" title={r.title} src={`/r/${r.id}/view`} sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" data-testid="record-frame" />
          ) : (
            <div className="pack-view">
              <Moku state="ready" size={120} decorative />
              <h2>{t("record.packTitle")}</h2>
              <p className="muted">{t("record.packBody", { size: formatBytes(r.sizeBytes) })}</p>
              <div className="row">
                <a className="btn btn-primary btn-lg" href={`/api/records/${r.id}/pack.zip`} data-testid="pack-download">
                  <IconDownload size={18} />
                  <span>{t("record.packDownload")}</span>
                </a>
                <Button size="lg" icon={<IconCopy size={18} />} disabled={!prompt} onClick={() => prompt && navigator.clipboard?.writeText(prompt).then(() => toast({ tone: "success", text: t("record.promptCopied") }))}>
                  {t("record.copyPrompt")}
                </Button>
              </div>
              {prompt && (
                <details className="prompt-preview">
                  <summary>{t("record.viewPrompt")}</summary>
                  <pre>{prompt}</pre>
                </details>
              )}
            </div>
          )}
        </div>
      )}
      <ShareDrawer record={r} open={share} onClose={() => setShare(false)} onChange={setRecord} />
      <ReportDrawer recordId={r.id} open={report} onClose={() => setReport(false)} />
      <Drawer open={receipt} onClose={() => setReceipt(false)} title={data.paymentMethod === "free" ? t("record.costAndTip") : t("record.receipt")}>
        {data.receipt && (
          <div className="receipt-drawer">
            <ReceiptLedger receipt={data.receipt} rate={me?.usdTwdRate ?? 32} paidVia={data.paymentMethod} />
            <TipStrip
              variant="card"
              costMicros={data.receipt.totalMicros}
              rate={me?.usdTwdRate ?? 32}
              recordId={r.id}
              jobId={r.jobId ?? undefined}
              tippedTotal={data.tips?.total ?? 0}
              tippedCurrency={data.tips?.currency}
            />
          </div>
        )}
      </Drawer>
      <Confirm open={confirmDelete} title={t("record.deleteTitle")} body={t("record.deleteBody")} confirmLabel={t("record.delete")} danger onConfirm={() => (setConfirmDelete(false), void del())} onCancel={() => setConfirmDelete(false)} />
    </Shell>
  );
}

export type { RecordResponse };
