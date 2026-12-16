import type { JobStatus } from "../../shared/types";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { Badge, Button, Confirm, Empty, Spinner, useToast } from "../components/ui";
import { IconDownload, IconFolder, IconFolderPlus, IconPackage, IconDoc, IconSearch, IconEdit, IconTrash, IconCheck, IconClose } from "../components/icons";
import { api, errorText } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { dateFormatter, useI18n } from "../lib/i18n";
import type { FolderColor, FolderDTO, RecordDTO } from "../../shared/types";

const COLORS: FolderColor[] = ["ink", "vermilion", "cobalt", "sage", "amber", "brass"];

const STAGE_KEY: Partial<Record<JobStatus, string>> = { queued: "upload", transcribing: "stt", deleting_audio: "delete", cross_checking: "cross", generating: "gen" };

export function Library() {
  const { me } = useSession();
  const { search, navigate } = useRouter();
  const { t, locale } = useI18n();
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
  const dateFmt = dateFormatter(locale, { year: "numeric", month: "short", day: "numeric" });

  const loadFolders = useCallback(() => api<{ folders: FolderDTO[]; unfiledCount: number }>("/api/folders").then((r) => (setFolders(r.folders), setUnfiled(r.unfiledCount))), []);
  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);
  useEffect(() => {
    const tm = setTimeout(
      () => {
        const p = new URLSearchParams();
        if (folder) p.set("folder", folder);
        if (q.trim()) p.set("q", q.trim());
        api<{ records: RecordDTO[] }>(`/api/records?${p.toString()}`)
          .then((r) => setRecords(r.records))
          .catch((e) => toast({ tone: "error", text: errorText(e, t) }));
      },
      q ? 250 : 0,
    );
    return () => clearTimeout(tm);
  }, [folder, q, toast, t]);

  const createFolder = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      await api("/api/folders", { json: { name: newName.trim(), color: newColor } });
      setNewName("");
      setCreating(false);
      await loadFolders();
    } catch (err) {
      toast({ tone: "error", text: errorText(err, t) });
    }
  };

  const rename = async (f: FolderDTO) => {
    try {
      await api(`/api/folders/${f.id}`, { method: "PATCH", json: { name: renameValue } });
      setRenaming(null);
      await loadFolders();
    } catch (err) {
      toast({ tone: "error", text: errorText(err, t) });
    }
  };

  const removeFolder = async (f: FolderDTO) => {
    try {
      await api(`/api/folders/${f.id}`, { method: "DELETE" });
      if (folder === f.id) navigate("/library");
      await loadFolders();
      toast({ tone: "success", text: t("library.folderDeleted", { name: f.name }) });
    } catch (err) {
      toast({ tone: "error", text: errorText(err, t) });
    }
  };

  const active = folders.find((f) => f.id === folder);
  const title = active ? active.name : folder === "none" ? t("library.unfiled") : t("library.all");
  const total = folders.reduce((a, f) => a + f.recordCount, 0) + unfiled;

  return (
    <Shell>
      <div className="library">
        <aside className="lib-side" aria-label={t("library.folders")}>
          <nav className="folder-nav">
            <Link to="/library" className={`folder-link${!folder ? " is-active" : ""}`}>
              <IconDoc size={18} /> {t("library.all")} <span className="mono count">{total}</span>
            </Link>
            <Link to="/library?folder=none" className={`folder-link${folder === "none" ? " is-active" : ""}`}>
              <IconFolder size={18} /> {t("library.unfiled")} <span className="mono count">{unfiled}</span>
            </Link>
            <div className="folder-heading">
              <span>{t("library.folders")}</span>
              <button className="icon-btn" aria-label={t("library.newFolder")} onClick={() => setCreating((v) => !v)} data-testid="new-folder">
                <IconFolderPlus size={18} />
              </button>
            </div>
            {creating && (
              <form className="folder-form" onSubmit={createFolder}>
                <input className="input" autoFocus placeholder={t("library.folderName")} value={newName} maxLength={40} onChange={(e) => setNewName(e.target.value)} aria-label={t("library.folderName")} data-testid="folder-name" />
                <div className="swatches" role="radiogroup" aria-label={t("library.color")}>
                  {COLORS.map((c) => (
                    <button key={c} type="button" role="radio" aria-checked={newColor === c} aria-label={t(`library.colors.${c}`)} className={`swatch swatch-${c}${newColor === c ? " is-on" : ""}`} onClick={() => setNewColor(c)} />
                  ))}
                </div>
                <Button type="submit" size="sm" variant="primary" disabled={!newName.trim()} data-testid="folder-create">
                  {t("common.create")}
                </Button>
              </form>
            )}
            {folders.map((f) =>
              renaming === f.id ? (
                <form key={f.id} className="folder-form inline" onSubmit={(e) => (e.preventDefault(), void rename(f))}>
                  <input className="input" autoFocus value={renameValue} maxLength={40} onChange={(e) => setRenameValue(e.target.value)} aria-label={t("library.newName")} />
                  <button className="icon-btn" type="submit" aria-label={t("common.save")}>
                    <IconCheck size={18} />
                  </button>
                  <button className="icon-btn" type="button" aria-label={t("common.cancel")} onClick={() => setRenaming(null)}>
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
                    <button className="icon-btn" aria-label={t("library.rename", { name: f.name })} onClick={() => (setRenaming(f.id), setRenameValue(f.name))}>
                      <IconEdit size={16} />
                    </button>
                    <button className="icon-btn" aria-label={t("library.deleteFolder", { name: f.name })} onClick={() => setDeleting(f)}>
                      <IconTrash size={16} />
                    </button>
                  </span>
                </div>
              ),
            )}
          </nav>
          {total > 0 && (
            <a className="lib-export" href="/api/library/export.zip" download data-testid="export-all">
              <IconDownload size={16} />
              <span>{t("library.exportAll")}</span>
              <span className="lib-export-hint">{t("library.exportHint")}</span>
            </a>
          )}
          {!me?.user && (
            <p className="lib-guest-note">
              {t("library.guestNote")} <Link to="/login?redirect=/library">{t("library.guestLogin")}</Link> {t("library.guestNoteAfter")}
            </p>
          )}
        </aside>

        <section className="lib-main" aria-labelledby="lib-title">
          {/* The sidebar already shows which folder is open, so the heading is for screen readers only. */}
          <h1 id="lib-title" className="sr-only">
            {title}
          </h1>
          {(me?.activeJobs?.length ?? 0) > 0 && (
            <section className="lib-running" aria-labelledby="lib-running-title" data-testid="library-running">
              <h2 id="lib-running-title" className="lib-running-title">
                {t("library.running")}
              </h2>
              <ul>
                {me!.activeJobs!.map((j) => (
                  <li key={j.id}>
                    <Link to={`/jobs/${j.id}`} className="lib-running-row" data-testid="running-row">
                      <span className="job-pill-dot" aria-hidden="true" />
                      <span className="lib-running-name">{j.title || t("library.untitledJob")}</span>
                      <span className="lib-running-stage">{t(`stages.${STAGE_KEY[j.status] ?? "gen"}`)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <label className="search">
            <IconSearch size={18} />
            <input type="search" placeholder={t("library.search")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("library.searchAria")} data-testid="library-search" />
          </label>
          {!records ? (
            <div className="center-pad">
              <Spinner />
            </div>
          ) : records.length === 0 ? (
            <Empty
              art={<Moku state="idle" size={110} decorative />}
              title={q ? t("library.noResultsTitle") : t("library.emptyTitle")}
              action={
                !q && (
                  <Link to="/" className="btn btn-primary btn-md">
                    <span>{t("library.firstUpload")}</span>
                  </Link>
                )
              }
            >
              {q ? t("library.noResults") : t("library.empty")}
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
                        <span>{r.kind === "pack" ? t("library.pack") : t(`library.modes.${r.mode}`)}</span>
                        {r.tags.slice(0, 3).map((tag) => (
                          <span key={tag} className="tag">
                            {tag}
                          </span>
                        ))}
                      </span>
                    </span>
                    <span className="record-badges">
                      {r.shortUrl && <Badge tone={r.visibility === "public" ? "cobalt" : "ink"}>{r.visibility === "public" ? t("record.public") : t("record.shared")}</Badge>}
                      {r.discrepancyCount > 0 && <Badge tone="amber">{t("library.pending", { n: r.discrepancyCount })}</Badge>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <Confirm
        open={!!deleting}
        title={t("library.deleteFolderTitle", { name: deleting?.name ?? "" })}
        body={t("library.deleteFolderBody")}
        confirmLabel={t("library.deleteFolderBtn")}
        danger
        onConfirm={() => (deleting && void removeFolder(deleting), setDeleting(null))}
        onCancel={() => setDeleting(null)}
      />
    </Shell>
  );
}
