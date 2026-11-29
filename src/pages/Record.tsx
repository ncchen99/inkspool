import { useEffect, useRef, useState, type ReactNode } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { ReceiptLedger } from "../components/CostLedger";
import { ShareDrawer } from "../components/ShareDrawer";
import { ReportDrawer } from "../components/ReportDrawer";
import { Badge, Button, Confirm, Drawer, Empty, Spinner, useToast } from "../components/ui";
import { IconAlert, IconChevronDown, IconCopy, IconDownload, IconFolder, IconLink, IconPrint, IconShield, IconTrash } from "../components/icons";
import { api, ApiError, errorMessage } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { formatBytes } from "../../shared/files";
import type { Receipt } from "../../shared/pricing";
import type { FolderDTO, RecordDTO } from "../../shared/types";

interface RecordResponse {
  record: RecordDTO;
  receipt: Receipt | null;
  paymentMethod: string | null;
  audioDeletion: { at: number; verified?: boolean } | null;
}

export function Menu({ label, icon, children, testId }: { label: string; icon?: ReactNode; children: (close: () => void) => ReactNode; testId?: string }) {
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
      <button className="btn btn-secondary btn-md" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid={testId}>
        {icon}
        <span>{label}</span>
        <IconChevronDown size={16} />
      </button>
      {open && (
        <div className="menu-pop" role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

const dateFmt = new Intl.DateTimeFormat("zh-TW", { dateStyle: "medium", timeStyle: "short" });

export interface EditorSlots {
  meta: ReactNode;
  actions: ReactNode;
  openShare: () => void;
  openReport: () => void;
}

export function RecordPage({ id, editor }: { id: string; editor?: (r: RecordDTO, setRecord: (r: RecordDTO) => void, slots: EditorSlots) => ReactNode }) {
  const { me } = useSession();
  const { navigate } = useRouter();
  const toast = useToast();
  const [data, setData] = useState<RecordResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [share, setShare] = useState(false);
  const [report, setReport] = useState(false);
  const [receipt, setReceipt] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [folders, setFolders] = useState<FolderDTO[]>([]);
  const [prompt, setPrompt] = useState<string | null>(null);

  useEffect(() => {
    api<RecordResponse>(`/api/records/${id}`)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError && e.status === 404 ? "找不到這份記錄。可能是在別的瀏覽器建立的，登入後再看看。" : errorMessage(e)));
    api<{ folders: FolderDTO[] }>("/api/folders").then((r) => setFolders(r.folders)).catch(() => undefined);
  }, [id]);

  useEffect(() => {
    if (data?.record.kind === "pack") api<{ prompt: string }>(`/api/records/${id}/prompt`).then((r) => setPrompt(r.prompt)).catch(() => setPrompt(""));
  }, [data?.record.kind, id]);

  if (error) return <Shell><Empty art={<Moku state="error" size={110} decorative />} title="打不開這份記錄" action={<Link to="/library">回到記錄庫</Link>}>{error}</Empty></Shell>;
  if (!data) return <Shell><div className="center-pad"><Spinner /></div></Shell>;

  const r = data.record;
  const setRecord = (rec: RecordDTO) => setData({ ...data, record: rec });

  const moveTo = async (folderId: string | null) => {
    try {
      const res = await api<{ record: RecordDTO }>(`/api/records/${r.id}`, { method: "PATCH", json: { folderId } });
      setRecord(res.record);
      toast({ tone: "success", text: folderId ? `已移到「${folders.find((f) => f.id === folderId)?.name}」` : "已移出資料夾" });
    } catch (e) {
      toast({ tone: "error", text: errorMessage(e) });
    }
  };

  const del = async () => {
    try {
      await api(`/api/records/${r.id}`, { method: "DELETE" });
      toast({ tone: "success", text: "記錄已刪除" });
      navigate("/library");
    } catch (e) {
      toast({ tone: "error", text: errorMessage(e) });
    }
  };

  const meta = (
    <div className="doc-meta">
      <span>{dateFmt.format(r.createdAt)}</span>
      {data.audioDeletion && (
        <Badge tone="sage" icon={<IconShield size={14} />}>
          原始音檔已刪除・{dateFmt.format(data.audioDeletion.at)}
        </Badge>
      )}
      {r.discrepancyCount > 0 && (
        <button className="badge badge-amber badge-btn" onClick={() => setReport(true)}>
          <IconAlert size={14} />
          {r.discrepancyCount} 處需要確認
        </button>
      )}
      {r.shortUrl && <Badge tone={r.visibility === "public" ? "cobalt" : "ink"}>{r.visibility === "public" ? "公開" : "已分享"}</Badge>}
    </div>
  );

  const actions = (
    <>
      <Menu label="下載" icon={<IconDownload size={18} />} testId="download-menu">
        {(close) => (
          <>
            {r.kind === "html" && (
              <a role="menuitem" className="menu-item" href={`/api/records/${r.id}/download.html`} onClick={close} download>
                <IconDownload size={18} /> HTML 離線檔
              </a>
            )}
            {r.kind === "html" && (
              <a role="menuitem" className="menu-item" href={`/r/${r.id}/print`} target="_blank" rel="noopener" onClick={close}>
                <IconPrint size={18} /> PDF（列印另存）
              </a>
            )}
            {r.kind === "pack" && (
              <a role="menuitem" className="menu-item" href={`/api/records/${r.id}/pack.zip`} onClick={close}>
                <IconDownload size={18} /> 素材包 .zip
              </a>
            )}
            <a role="menuitem" className="menu-item" href={`/api/records/${r.id}/transcript.md`} onClick={close}>
              <IconDownload size={18} /> 逐字稿 .md
            </a>
          </>
        )}
      </Menu>
      {r.kind === "html" && (
        <Button variant="secondary" icon={<IconLink size={18} />} onClick={() => setShare(true)} data-testid="share-btn">
          {r.hostedSlug ? "分享設定" : "分享"}
        </Button>
      )}
      <Menu label="更多" testId="more-menu">
        {(close) => (
          <>
            <button role="menuitem" className="menu-item" onClick={() => (close(), setReport(true))}>
              <IconAlert size={18} /> 比對與查證
            </button>
            {data.receipt && (
              <button role="menuitem" className="menu-item" onClick={() => (close(), setReceipt(true))}>
                <IconDownload size={18} /> 收據
              </button>
            )}
            <div className="menu-sep" role="separator" />
            <span className="menu-label">移到資料夾</span>
            {folders.map((f) => (
              <button key={f.id} role="menuitemradio" aria-checked={r.folderId === f.id} className="menu-item" onClick={() => (close(), void moveTo(f.id))}>
                <IconFolder size={18} /> {f.name}
              </button>
            ))}
            {r.folderId && (
              <button role="menuitem" className="menu-item" onClick={() => (close(), void moveTo(null))}>
                移出資料夾
              </button>
            )}
            <div className="menu-sep" role="separator" />
            <button role="menuitem" className="menu-item menu-danger" onClick={() => (close(), setConfirmDelete(true))}>
              <IconTrash size={18} /> 刪除記錄
            </button>
          </>
        )}
      </Menu>
    </>
  );

  return (
    <Shell wide>
      {editor && r.kind === "html" ? (
        editor(r, setRecord, { meta, actions, openShare: () => setShare(true), openReport: () => setReport(true) })
      ) : (
        <div className="doc">
          <header className="doc-bar">
            <div className="doc-bar-start">
              <h1 className="doc-title">{r.title}</h1>
              {meta}
            </div>
            <div className="doc-bar-end">{actions}</div>
          </header>
          {r.kind === "html" ? (
            <iframe className="doc-frame" title={r.title} src={`/r/${r.id}/view`} sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" data-testid="record-frame" />
          ) : (
            <div className="pack-view">
              <Moku state="ready" size={120} decorative />
              <h2>素材包準備好了</h2>
              <p className="muted">裡面有兩份逐字稿、比對報告、簡報文字、照片和調好的提示詞（{formatBytes(r.sizeBytes)}）。下載後照 PROMPT.md 的步驟貼給你的 AI。</p>
              <div className="row">
                <a className="btn btn-primary btn-lg" href={`/api/records/${r.id}/pack.zip`}>
                  <IconDownload size={18} />
                  <span>下載素材包</span>
                </a>
                <Button size="lg" icon={<IconCopy size={18} />} disabled={!prompt} onClick={() => prompt && navigator.clipboard?.writeText(prompt).then(() => toast({ tone: "success", text: "提示詞已複製" }))}>
                  複製提示詞
                </Button>
              </div>
              {prompt && (
                <details className="prompt-preview">
                  <summary>看提示詞內容</summary>
                  <pre>{prompt}</pre>
                </details>
              )}
            </div>
          )}
        </div>
      )}
      <ShareDrawer record={r} open={share} onClose={() => setShare(false)} onChange={setRecord} />
      <ReportDrawer recordId={r.id} open={report} onClose={() => setReport(false)} />
      <Drawer open={receipt} onClose={() => setReceipt(false)} title="收據">
        {data.receipt && <ReceiptLedger receipt={data.receipt} rate={me?.usdTwdRate ?? 32} paidVia={data.paymentMethod} />}
      </Drawer>
      <Confirm open={confirmDelete} title="刪除這份記錄？" body="記錄、逐字稿、比對報告和分享網址都會一起刪除，無法復原。" confirmLabel="刪除" danger onConfirm={() => (setConfirmDelete(false), void del())} onCancel={() => setConfirmDelete(false)} />
    </Shell>
  );
}

export type { RecordResponse };
