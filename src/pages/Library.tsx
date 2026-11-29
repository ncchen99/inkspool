import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { Badge, Button, Confirm, Empty, Spinner, useToast } from "../components/ui";
import { IconDownload, IconFolder, IconFolderPlus, IconPackage, IconDoc, IconSearch, IconEdit, IconTrash, IconCheck, IconClose } from "../components/icons";
import { api, errorMessage } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import type { FolderColor, FolderDTO, RecordDTO } from "../../shared/types";

const COLORS: FolderColor[] = ["ink", "vermilion", "cobalt", "sage", "amber", "brass"];
const COLOR_LABEL: Record<FolderColor, string> = { ink: "墨", vermilion: "朱", cobalt: "鈷藍", sage: "綠", amber: "琥珀", brass: "銅" };
const MODE_LABEL = { editorial: "精美圖文", minutes: "會議紀錄", transcript: "逐字稿" } as const;
const dateFmt = new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "short", day: "numeric" });

export function Library() {
  const { me } = useSession();
  const { search, navigate } = useRouter();
  const toast = useToast();
  const folder = search.get("folder");
  const [q, setQ] = useState(search.get("q") ?? "");
  const [records, setRecords] = useState<RecordDTO[] | null>(null);
  const [folders, setFolders] = useState<FolderDTO[]>([]);
  const [unfiled, setUnfiled] = useState(0);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<FolderColor>("vermilion");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleting, setDeleting] = useState<FolderDTO | null>(null);

  const loadFolders = useCallback(() => api<{ folders: FolderDTO[]; unfiledCount: number }>("/api/folders").then((r) => (setFolders(r.folders), setUnfiled(r.unfiledCount))), []);
  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);
  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams();
      if (folder) p.set("folder", folder);
      if (q.trim()) p.set("q", q.trim());
      api<{ records: RecordDTO[] }>(`/api/records?${p.toString()}`).then((r) => setRecords(r.records)).catch((e) => toast({ tone: "error", text: errorMessage(e) }));
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [folder, q, toast]);

  const createFolder = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      await api("/api/folders", { json: { name: newName.trim(), color: newColor } });
      setNewName("");
      setCreating(false);
      await loadFolders();
    } catch (err) {
      toast({ tone: "error", text: errorMessage(err) });
    }
  };

  const rename = async (f: FolderDTO) => {
    try {
      await api(`/api/folders/${f.id}`, { method: "PATCH", json: { name: renameValue } });
      setRenaming(null);
      await loadFolders();
    } catch (err) {
      toast({ tone: "error", text: errorMessage(err) });
    }
  };

  const removeFolder = async (f: FolderDTO) => {
    try {
      await api(`/api/folders/${f.id}`, { method: "DELETE" });
      if (folder === f.id) navigate("/library");
      await loadFolders();
      toast({ tone: "success", text: `已刪除「${f.name}」，裡面的記錄移到未分類` });
    } catch (err) {
      toast({ tone: "error", text: errorMessage(err) });
    }
  };

  const active = folders.find((f) => f.id === folder);
  const title = active ? active.name : folder === "none" ? "未分類" : "全部記錄";
  const total = folders.reduce((a, f) => a + f.recordCount, 0) + unfiled;

  return (
    <Shell>
      <div className="library">
        <aside className="lib-side" aria-label="資料夾">
          <nav className="folder-nav">
            <Link to="/library" className={`folder-link${!folder ? " is-active" : ""}`}>
              <IconDoc size={18} /> 全部記錄 <span className="mono count">{total}</span>
            </Link>
            <Link to="/library?folder=none" className={`folder-link${folder === "none" ? " is-active" : ""}`}>
              <IconFolder size={18} /> 未分類 <span className="mono count">{unfiled}</span>
            </Link>
            <div className="folder-heading">
              <span>資料夾</span>
              <button className="icon-btn" aria-label="新增資料夾" onClick={() => setCreating((v) => !v)} data-testid="new-folder">
                <IconFolderPlus size={18} />
              </button>
            </div>
            {creating && (
              <form className="folder-form" onSubmit={createFolder}>
                <input className="input" autoFocus placeholder="資料夾名稱" value={newName} maxLength={40} onChange={(e) => setNewName(e.target.value)} aria-label="資料夾名稱" data-testid="folder-name" />
                <div className="swatches" role="radiogroup" aria-label="顏色">
                  {COLORS.map((c) => (
                    <button key={c} type="button" role="radio" aria-checked={newColor === c} aria-label={COLOR_LABEL[c]} className={`swatch swatch-${c}${newColor === c ? " is-on" : ""}`} onClick={() => setNewColor(c)} />
                  ))}
                </div>
                <Button type="submit" size="sm" variant="primary" disabled={!newName.trim()}>
                  建立
                </Button>
              </form>
            )}
            {folders.map((f) =>
              renaming === f.id ? (
                <form key={f.id} className="folder-form inline" onSubmit={(e) => (e.preventDefault(), void rename(f))}>
                  <input className="input" autoFocus value={renameValue} maxLength={40} onChange={(e) => setRenameValue(e.target.value)} aria-label="新名稱" />
                  <button className="icon-btn" type="submit" aria-label="儲存">
                    <IconCheck size={18} />
                  </button>
                  <button className="icon-btn" type="button" aria-label="取消" onClick={() => setRenaming(null)}>
                    <IconClose size={18} />
                  </button>
                </form>
              ) : (
                <div key={f.id} className={`folder-link has-actions${folder === f.id ? " is-active" : ""}`}>
                  <Link to={`/library?folder=${f.id}`} className="folder-main">
                    <span className={`dot dot-${f.color}`} aria-hidden="true" />
                    <span className="folder-name">{f.name}</span>
                    <span className="mono count">{f.recordCount}</span>
                  </Link>
                  <span className="folder-actions">
                    <button className="icon-btn" aria-label={`重新命名 ${f.name}`} onClick={() => (setRenaming(f.id), setRenameValue(f.name))}>
                      <IconEdit size={16} />
                    </button>
                    <button className="icon-btn" aria-label={`刪除 ${f.name}`} onClick={() => setDeleting(f)}>
                      <IconTrash size={16} />
                    </button>
                  </span>
                </div>
              ),
            )}
          </nav>
          {!me?.user && (
            <p className="lib-guest-note">
              這些記錄目前只存在這個瀏覽器。<Link to="/login?redirect=/library">登入</Link>後會自動歸到你的帳號，換裝置也看得到。
            </p>
          )}
        </aside>

        <section className="lib-main" aria-labelledby="lib-title">
          <div className="lib-head">
            <h1 id="lib-title" className="page-title">
              {title}
            </h1>
            <a className="btn btn-secondary btn-md" href="/api/library/export.zip" download>
              <IconDownload size={18} />
              <span>匯出全部</span>
            </a>
          </div>
          <label className="search">
            <IconSearch size={18} />
            <input type="search" placeholder="搜尋標題、摘要、標籤" value={q} onChange={(e) => setQ(e.target.value)} aria-label="搜尋記錄" data-testid="library-search" />
          </label>
          {!records ? (
            <div className="center-pad">
              <Spinner />
            </div>
          ) : records.length === 0 ? (
            <Empty art={<Moku state="idle" size={110} decorative />} title={q ? "找不到符合的記錄" : "這裡還沒有記錄"} action={!q && <Link to="/" className="btn btn-primary btn-md"><span>上傳第一段錄音</span></Link>}>
              {q ? "換個關鍵字試試。三個字以上的詞會搜尋全文。" : "錄音整理好之後會出現在這裡。"}
            </Empty>
          ) : (
            <ul className="record-list">
              {records.map((r) => (
                <li key={r.id}>
                  <Link to={`/records/${r.id}`} className="record-row" data-testid="record-row">
                    <span className="record-icon">{r.kind === "pack" ? <IconPackage size={22} /> : <IconDoc size={22} />}</span>
                    <span className="record-main">
                      <span className="record-title">{r.title}</span>
                      {r.summary && <span className="record-summary">{r.summary}</span>}
                      <span className="record-meta">
                        <span>{dateFmt.format(r.createdAt)}</span>
                        <span>{r.kind === "pack" ? "素材包" : MODE_LABEL[r.mode]}</span>
                        {r.tags.slice(0, 3).map((t) => (
                          <span key={t} className="tag">
                            {t}
                          </span>
                        ))}
                      </span>
                    </span>
                    <span className="record-badges">
                      {r.shortUrl && <Badge tone={r.visibility === "public" ? "cobalt" : "ink"}>{r.visibility === "public" ? "公開" : "已分享"}</Badge>}
                      {r.discrepancyCount > 0 && <Badge tone="amber">{r.discrepancyCount} 處待確認</Badge>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <Confirm open={!!deleting} title={`刪除「${deleting?.name}」？`} body="資料夾裡的記錄不會被刪除，會移到未分類。" confirmLabel="刪除資料夾" danger onConfirm={() => (deleting && void removeFolder(deleting), setDeleting(null))} onCancel={() => setDeleting(null)} />
    </Shell>
  );
}
