import "../styles/editor.css";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { RecordDTO } from "../../shared/types";
import { formatTwd, formatUsd } from "../../shared/pricing";
import { api, ApiError, errorText, getCsrf } from "../lib/api";
import { clearAiDraft, readAiDraft, writeAiDraft } from "../lib/draftStore";
import { dateFormatter, useI18n } from "../lib/i18n";
import { resizeImage } from "../lib/upload";
import { useSession } from "../lib/session";
import { useFrameScrollShift } from "../lib/frameScroll";
import { Badge, Button, Drawer, Spinner, useToast } from "../components/ui";
import {
  IconAlignCenter, IconAlignLeft, IconAlignRight, IconBold, IconChecklist, IconChevronDown, IconCode, IconEdit, IconEye, IconHighlight,
  IconHistory, IconImage, IconItalic, IconLink, IconList, IconListNumbered, IconPlus, IconQuote, IconRedo, IconSend, IconSparkle,
  IconStrike, IconTable, IconUnderline, IconUndo, IconWidth, IconClose, IconUpload,
} from "../components/icons";
import { Menu, type EditorSlots } from "./Record";

interface EditorState {
  rev: number;
  currentVersion: number;
  publishedVersion: number | null;
  dirty: boolean;
  unpublished: boolean;
  owedMicros: number;
  walletMicros: number;
  record: RecordDTO;
}
interface Heading {
  key: string;
  text: string;
  level: number;
}
interface Selection {
  rect: { x: number; y: number; w: number; h: number };
  /** bubble position in viewport coordinates, computed when the selection arrives */
  top: number;
  left: number;
  text: string;
  blockId: string | null;
  formats: Record<string, boolean | string>;
}
interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  scope: "block" | "document";
  content: string;
  version: number | null;
  costMicros: number;
  status: "ok" | "failed";
  selectedText?: string | null;
  createdAt: number;
}
interface Revision {
  id: string;
  version: number;
  source: "initial" | "manual" | "ai" | "restore";
  summary: string;
  costMicros: number;
  createdAt: number;
}

type SaveStatus = "saved" | "pending" | "saving" | "error";
const SAVE_KEY: Record<SaveStatus, string> = { saved: "editor.saved", pending: "editor.pending", saving: "editor.saving", error: "editor.saveError" };

const HIGHLIGHTS = [
  { key: "amber", value: "#F6DFA8" },
  { key: "sage", value: "#CDE8D8" },
  { key: "cobalt", value: "#D6E0F7" },
  { key: "vermilion", value: "#F6D2C8" },
];
const INKS = [
  { key: "ink", value: "#171614" },
  { key: "vermilion", value: "#B23A1E" },
  { key: "cobalt", value: "#2554C7" },
  { key: "sage", value: "#256B4C" },
];
const CHIPS_BLOCK = ["shorten", "tone", "chart", "todo"];
const CHIPS_DOC = ["addendum", "todo", "chapter2", "table"];

export function RecordEditor({ record, onRecordChange, slots }: { record: RecordDTO; onRecordChange: (r: RecordDTO) => void; slots: EditorSlots }) {
  const toast = useToast();
  const { t } = useI18n();
  const { me, refresh } = useSession();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [mode, setMode] = useState<"view" | "edit">("view");
  const docRef = useRef<HTMLDivElement>(null);
  useFrameScrollShift(frameRef, docRef, mode === "view");
  const [frameKey, setFrameKey] = useState(0);
  const [state, setState] = useState<EditorState | null>(null);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [title, setTitle] = useState(record.title);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [sel, setSel] = useState<Selection | null>(null);
  const [wide, setWide] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [target, setTarget] = useState<{ blockId: string; text: string } | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("https://");
  const [tableOpen, setTableOpen] = useState(false);
  const [tableSize, setTableSize] = useState({ rows: 3, cols: 3 });
  const imageInput = useRef<HTMLInputElement>(null);
  const revRef = useRef(0);
  const queue = useRef<{ html: string; checkpoint: boolean } | null>(null);
  const inflight = useRef(false);

  const loadState = useCallback(async () => {
    const s = await api<EditorState>(`/api/records/${record.id}/editor`);
    revRef.current = s.rev;
    setState(s);
    return s;
  }, [record.id]);
  useEffect(() => {
    let alive = true;
    api<EditorState>(`/api/records/${record.id}/editor`)
      .then((s) => {
        if (!alive) return;
        revRef.current = s.rev;
        setState(s);
      })
      .catch((e) => toast({ tone: "error", text: errorText(e, t) }));
    return () => {
      alive = false;
    };
  }, [record.id, toast, t]);

  const send = useCallback((msg: Record<string, unknown>) => frameRef.current?.contentWindow?.postMessage({ source: "inkspool-app", ...msg }, "*"), []);

  const pump = useCallback(async () => {
    if (inflight.current || !queue.current) return;
    const job = queue.current;
    queue.current = null;
    inflight.current = true;
    setStatus("saving");
    try {
      const s = await api<EditorState>(`/api/records/${record.id}/content`, { method: "PUT", json: { article: job.html, title, baseRev: revRef.current, checkpoint: job.checkpoint } });
      revRef.current = s.rev;
      setState(s);
      onRecordChange(s.record);
      setStatus(queue.current ? "pending" : "saved");
      if (job.checkpoint) toast({ tone: "success", text: t("editor.savedVersion", { v: s.currentVersion }) });
    } catch (e) {
      setStatus("error");
      toast({ tone: "error", text: errorText(e, t), action: e instanceof ApiError && e.code === "stale_rev" ? { label: t("editor.reload"), onClick: () => window.location.reload() } : undefined });
    } finally {
      inflight.current = false;
      if (queue.current) void pump();
    }
  }, [record.id, title, onRecordChange, toast, t]);

  // messages from the sandboxed editor document
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const m = e.data as { source?: string; type?: string } & Record<string, unknown>;
      if (m?.source !== "inkspool-editor") return;
      switch (m.type) {
        case "ready":
          setHeadings((m.headings as Heading[]) ?? []);
          send({ type: "width", wide });
          if (target) send({ type: "mark-block", id: target.blockId });
          break;
        case "dirty":
          setStatus((s) => (s === "saving" ? s : "pending"));
          break;
        case "content": {
          setHeadings((m.headings as Heading[]) ?? []);
          const html = String(m.html);
          const checkpoint = !!m.checkpoint || !!queue.current?.checkpoint;
          if (m.keepalive && !inflight.current) {
            const payload = JSON.stringify({ article: html, title, baseRev: revRef.current, checkpoint });
            // Browsers cap fetch({ keepalive: true }) at 64 KiB; use keepalive when within budget, else normal pump.
            if (new Blob([payload]).size <= 60_000) {
              const headers: Record<string, string> = { "Content-Type": "application/json" };
              const csrf = getCsrf();
              if (csrf) headers["X-Inkspool-CSRF"] = csrf;
              void fetch(`/api/records/${record.id}/content`, { method: "PUT", headers, body: payload, credentials: "same-origin", keepalive: true }).catch(() => undefined);
              break;
            }
          }
          queue.current = { html, checkpoint };
          void pump();
          break;
        }
        case "selection":
          if (m.collapsed) setSel(null);
          else {
            const rect = m.rect as Selection["rect"];
            const fr = frameRef.current.getBoundingClientRect();
            setSel({
              rect,
              top: Math.min(window.innerHeight - 56, Math.max(fr.top + 8, fr.top + rect.y - 54)),
              left: Math.max(12, Math.min(fr.left + rect.x + rect.w / 2 - 280, window.innerWidth - 572)),
              text: String(m.text ?? ""),
              blockId: (m.blockId as string) ?? null,
              formats: (m.formats as Selection["formats"]) ?? {},
            });
          }
          break;
        case "ask-ai":
          setTarget({ blockId: String(m.blockId), text: String(m.text ?? "") });
          setAiOpen(true);
          send({ type: "mark-block", id: m.blockId });
          break;
        case "request-link":
          setLinkOpen(true);
          break;
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [send, pump, wide, target, record.id, title]);

  // Flush unsaved title / editor changes when the page hides or unloads.
  useEffect(() => {
    if (mode !== "edit") return;
    const flush = () => {
      if (status === "pending" || title !== record.title) send({ type: "flush", keepalive: true });
    };
    const onVis = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [mode, status, title, record.title, send]);

  const exec = (cmd: string, value?: string) => send({ type: "exec", cmd, value });

  const switchMode = (next: "view" | "edit") => {
    if (next === mode) return;
    if (mode === "edit") {
      send({ type: "flush" });
      setTimeout(() => void api(`/api/records/${record.id}/checkpoint`, { json: { summary: t("history.manual") } }).then(() => loadState()).catch(() => undefined), 400);
      setSel(null);
    }
    setMode(next);
    setFrameKey((k) => k + 1);
  };

  const reloadDoc = async () => {
    setSel(null);
    await loadState();
    setFrameKey((k) => k + 1);
  };

  const uploadImage = async (file: File) => {
    try {
      const { blob } = await resizeImage(file, 1800);
      const res = await fetch(`/api/records/${record.id}/assets`, { method: "POST", body: blob, headers: { "Content-Type": blob.type, "X-Inkspool-CSRF": getCsrf() }, credentials: "same-origin" });
      const body = (await res.json()) as { id?: string; src?: string; error?: { message: string } };
      if (!res.ok || !body.id) throw new Error(body.error?.message ?? t("errors.generic"));
      send({ type: "insert-image", id: body.id, src: body.src, alt: file.name.replace(/\.[^.]+$/, "") });
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
    }
  };

  const republish = async () => {
    try {
      send({ type: "flush" });
      await new Promise((r) => setTimeout(r, 300));
      const r = await api<EditorState & { url: string }>(`/api/records/${record.id}/republish`, { json: {} });
      revRef.current = r.rev;
      setState(r);
      onRecordChange(r.record);
      toast({ tone: "success", text: t("editor.republished") });
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
    }
  };

  const askAiOnSelection = () => {
    if (!sel?.blockId) return toast({ tone: "info", text: t("editor.selectText") });
    setTarget({ blockId: sel.blockId, text: sel.text });
    setAiOpen(true);
    send({ type: "mark-block", id: sel.blockId });
  };

  const unpublished = state?.unpublished || (record.hostedSlug && status !== "saved");

  return (
    <div className="doc editor" ref={docRef}>
      <header className="doc-bar">
        <div className="doc-bar-start">
          {mode === "edit" ? (
            <input className="doc-title-input" value={title} maxLength={120} aria-label={t("editor.titleAria")} onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== record.title && send({ type: "flush" })} data-testid="title-input" />
          ) : (
            <h1 className="doc-title" title={record.title}>
              {record.title}
            </h1>
          )}
          <div className="doc-meta">
            {slots.meta}
            {mode === "edit" && (
              <span className={`save-status is-${status}`} role="status" data-testid="save-status">
                {status === "saving" && <span className="spinner" aria-hidden="true" />}
                {t(SAVE_KEY[status])}
              </span>
            )}
            {state && <span className="mono version-tag">v{state.currentVersion}</span>}
          </div>
        </div>
        <div className="doc-bar-end">
          {record.hostedSlug && unpublished && (
            <Button variant="secondary" icon={<IconUpload size={18} />} onClick={() => void republish()} data-testid="republish">
              {t("editor.republish")}
            </Button>
          )}
          <button className="ghost-btn" onClick={() => setHistoryOpen(true)} aria-label={t("editor.history")} title={t("editor.history")} data-testid="history-btn">
            <IconHistory size={18} />
          </button>
          {slots.actions}
          {/* one toggle: shows the mode you can switch TO */}
          <button className="quiet-btn mode-toggle" onClick={() => switchMode(mode === "view" ? "edit" : "view")} aria-pressed={mode === "edit"} data-testid={mode === "view" ? "mode-edit" : "mode-view"}>
            {mode === "view" ? <IconEdit size={16} /> : <IconEye size={16} />}
            <span>{mode === "view" ? t("editor.edit") : t("editor.view")}</span>
          </button>
        </div>
      </header>

      {mode === "edit" && (
        <div className="format-bar" role="toolbar" aria-label={t("editor.formatAria")} title={t("editor.hint")}>
          <Menu label={headings.find((h) => h.level === 2)?.text.slice(0, 10) || t("editor.sections")} testId="toc-menu">
            {(close) =>
              headings.length ? (
                headings.map((h) => (
                  <button key={h.key} role="menuitem" className={`menu-item toc-l${h.level}`} onClick={() => (close(), send({ type: "scroll-to", key: h.key }))}>
                    {h.text || t("editor.untitled")}
                  </button>
                ))
              ) : (
                <span className="menu-label">{t("editor.noHeadings")}</span>
              )
            }
          </Menu>
          <StyleMenu onPick={(tag) => exec("formatBlock", tag)} />
          <span className="tb-sep" />
          <ToolButton label={wide ? t("editor.widthNormal") : t("editor.widthWide")} onClick={() => (setWide(!wide), send({ type: "width", wide: !wide }))} pressed={wide}>
            <IconWidth size={18} />
          </ToolButton>
          <div className="tb-insert">
            <Menu label={t("editor.insert")} icon={<IconPlus size={16} />} testId="insert-menu">
              {(close) => (
                <>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), setTableOpen(true))}>
                    <IconTable size={18} /> {t("editor.table")}
                  </button>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), imageInput.current?.click())}>
                    <IconImage size={18} /> {t("editor.image")}
                  </button>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), send({ type: "insert-checklist" }))}>
                    <IconChecklist size={18} /> {t("editor.checklist")}
                  </button>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), exec("insertUnorderedList"))}>
                    <IconList size={18} /> {t("editor.bulletList")}
                  </button>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), send({ type: "insert-callout" }))}>
                    <IconQuote size={18} /> {t("editor.callout")}
                  </button>
                </>
              )}
            </Menu>
          </div>
          <span className="tb-sep" />
          <ToolButton label={t("editor.undo")} onClick={() => exec("undo")}>
            <IconUndo size={18} />
          </ToolButton>
          <ToolButton label={t("editor.redo")} onClick={() => exec("redo")}>
            <IconRedo size={18} />
          </ToolButton>
          <input ref={imageInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => e.target.files?.[0] && (void uploadImage(e.target.files[0]), (e.target.value = ""))} />
        </div>
      )}

      {tableOpen && (
        <div className="tb-pop" role="dialog" aria-label={t("editor.tableAria")}>
          <label>
            {t("editor.rows")}
            <input type="number" min={1} max={20} value={tableSize.rows} onChange={(e) => setTableSize({ ...tableSize, rows: Number(e.target.value) })} className="input" />
          </label>
          <label>
            {t("editor.cols")}
            <input type="number" min={1} max={8} value={tableSize.cols} onChange={(e) => setTableSize({ ...tableSize, cols: Number(e.target.value) })} className="input" />
          </label>
          <Button size="sm" variant="primary" onClick={() => (send({ type: "insert-table", ...tableSize }), setTableOpen(false))}>
            {t("common.insert")}
          </Button>
          <button className="icon-btn" aria-label={t("common.cancel")} onClick={() => setTableOpen(false)}>
            <IconClose size={16} />
          </button>
        </div>
      )}

      <div className={`doc-body${aiOpen ? " with-ai" : ""}`}>
        <iframe
          key={`${mode}-${frameKey}`}
          ref={frameRef}
          className="doc-frame"
          title={record.title}
          src={mode === "edit" ? `/r/${record.id}/edit?k=${frameKey}` : `/r/${record.id}/view?k=${frameKey}`}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals"
          referrerPolicy="no-referrer"
          data-testid={mode === "edit" ? "editor-frame" : "record-frame"}
        />
        {!aiOpen && (
          <button className="ai-fab" onClick={() => setAiOpen(true)} aria-label={t("editor.aiRevise")} data-testid="ai-toggle">
            <IconSparkle size={18} />
            <span className="ai-fab-label">{t("editor.aiRevise")}</span>
          </button>
        )}
        {aiOpen && (
          <AiPanel
            recordId={record.id}
            target={target}
            clearTarget={() => (setTarget(null), send({ type: "mark-block", id: null }))}
            onApplied={async () => {
              await reloadDoc();
              void refresh();
            }}
            onClose={() => setAiOpen(false)}
            rate={me?.usdTwdRate ?? 32}
            state={state}
          />
        )}
      </div>

      {mode === "edit" && sel && (
        <div className="bubble" style={{ top: sel.top, left: sel.left }} role="toolbar" aria-label={t("editor.bubbleAria")} onMouseDown={(e) => e.preventDefault()} data-testid="bubble">
          <button className="bubble-ai" onClick={askAiOnSelection} data-testid="bubble-ai">
            <IconSparkle size={16} /> {t("editor.askAi")}
          </button>
          <span className="tb-sep" />
          <StyleMenu compact onPick={(tag) => exec("formatBlock", tag)} />
          <ToolButton label={t("editor.bold")} pressed={!!sel.formats.bold} onClick={() => exec("bold")} testId="bubble-bold">
            <IconBold size={16} />
          </ToolButton>
          <ToolButton label={t("editor.italic")} pressed={!!sel.formats.italic} onClick={() => exec("italic")}>
            <IconItalic size={16} />
          </ToolButton>
          <ToolButton label={t("editor.underline")} pressed={!!sel.formats.underline} onClick={() => exec("underline")}>
            <IconUnderline size={16} />
          </ToolButton>
          <ToolButton label={t("editor.strike")} pressed={!!sel.formats.strikeThrough} onClick={() => exec("strikeThrough")}>
            <IconStrike size={16} />
          </ToolButton>
          <ToolButton label={t("editor.code")} onClick={() => exec("code")}>
            <IconCode size={16} />
          </ToolButton>
          <Swatches onHighlight={(c) => exec("hiliteColor", c)} onInk={(c) => exec("foreColor", c)} />
          <ToolButton label={t("editor.list")} pressed={!!sel.formats.insertUnorderedList} onClick={() => exec("insertUnorderedList")}>
            <IconList size={16} />
          </ToolButton>
          <ToolButton label={t("editor.numbered")} pressed={!!sel.formats.insertOrderedList} onClick={() => exec("insertOrderedList")}>
            <IconListNumbered size={16} />
          </ToolButton>
          <ToolButton label={t("editor.alignLeft")} onClick={() => exec("justifyLeft")}>
            <IconAlignLeft size={16} />
          </ToolButton>
          <ToolButton label={t("editor.alignCenter")} pressed={!!sel.formats.justifyCenter} onClick={() => exec("justifyCenter")}>
            <IconAlignCenter size={16} />
          </ToolButton>
          <ToolButton label={t("editor.alignRight")} pressed={!!sel.formats.justifyRight} onClick={() => exec("justifyRight")}>
            <IconAlignRight size={16} />
          </ToolButton>
          <ToolButton label={t("editor.link")} onClick={() => setLinkOpen(true)}>
            <IconLink size={16} />
          </ToolButton>
          {linkOpen && (
            <form
              className="bubble-link"
              onSubmit={(e) => {
                e.preventDefault();
                if (/^(https?:\/\/|mailto:)/i.test(linkUrl)) exec("createLink", linkUrl);
                else toast({ tone: "error", text: t("editor.linkInvalid") });
                setLinkOpen(false);
              }}
            >
              <input className="input" autoFocus value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} aria-label={t("editor.linkAria")} onMouseDown={(e) => e.stopPropagation()} />
              <Button type="submit" size="sm" variant="primary">
                {t("common.apply")}
              </Button>
            </form>
          )}
        </div>
      )}

      <HistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        recordId={record.id}
        state={state}
        onRestored={async () => {
          await reloadDoc();
          toast({ tone: "success", text: t("editor.restored") });
        }}
      />
    </div>
  );
}

function ToolButton({ label, children, onClick, pressed, testId }: { label: string; children: ReactNode; onClick: () => void; pressed?: boolean; testId?: string }) {
  return (
    <button type="button" className={`tool-btn${pressed ? " is-on" : ""}`} aria-label={label} title={label} aria-pressed={pressed} onClick={onClick} onMouseDown={(e) => e.preventDefault()} data-testid={testId}>
      {children}
    </button>
  );
}

function StyleMenu({ onPick, compact = false }: { onPick: (tag: string) => void; compact?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const items = [
    { tag: "p", label: t("editor.styleP") },
    { tag: "h1", label: t("editor.styleH1") },
    { tag: "h2", label: t("editor.styleH2") },
    { tag: "h3", label: t("editor.styleH3") },
    { tag: "blockquote", label: t("editor.styleQuote") },
  ];
  return (
    <div className="menu">
      <button type="button" className="tool-btn tool-text" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} onMouseDown={(e) => e.preventDefault()} title={t("editor.style")}>
        <span className="tt">TT</span>
        {!compact && <IconChevronDown size={14} />}
      </button>
      {open && (
        <div className="menu-pop menu-left" role="menu">
          {items.map((i) => (
            <button key={i.tag} role="menuitem" className={`menu-item style-${i.tag}`} onMouseDown={(e) => e.preventDefault()} onClick={() => (setOpen(false), onPick(i.tag))}>
              {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Swatches({ onHighlight, onInk }: { onHighlight: (c: string) => void; onInk: (c: string) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="menu">
      <button type="button" className="tool-btn" aria-label={t("editor.colors")} title={t("editor.colors")} aria-expanded={open} onClick={() => setOpen((v) => !v)} onMouseDown={(e) => e.preventDefault()} data-testid="bubble-color">
        <IconHighlight size={16} />
      </button>
      {open && (
        <div className="menu-pop menu-left swatch-pop" onMouseDown={(e) => e.preventDefault()}>
          <span className="menu-label">{t("editor.highlight")}</span>
          <div className="swatch-row">
            {HIGHLIGHTS.map((h) => (
              <button key={h.value} className="swatch-btn" style={{ background: h.value }} aria-label={t(`editor.hl.${h.key}`)} title={t(`editor.hl.${h.key}`)} onClick={() => (setOpen(false), onHighlight(h.value))} data-testid="swatch-highlight" />
            ))}
            <button className="swatch-btn swatch-none" aria-label={t("editor.clearHighlight")} title={t("editor.clearHighlight")} onClick={() => (setOpen(false), onHighlight("transparent"))} />
          </div>
          <span className="menu-label">{t("editor.inkColor")}</span>
          <div className="swatch-row">
            {INKS.map((h) => (
              <button key={h.value} className="swatch-btn swatch-ink" style={{ color: h.value }} aria-label={t(`editor.ink.${h.key}`)} title={t(`editor.ink.${h.key}`)} onClick={() => (setOpen(false), onInk(h.value))}>
                A
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AiPanel({ recordId, target, clearTarget, onApplied, onClose, rate, state }: { recordId: string; target: { blockId: string; text: string } | null; clearTarget: () => void; onApplied: () => Promise<void>; onClose: () => void; rate: number; state: EditorState | null }) {
  const toast = useToast();
  const { t } = useI18n();
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [input, setInput] = useState(() => readAiDraft(recordId));
  const [busy, setBusy] = useState(false);
  const [estimate, setEstimate] = useState<{ estimateMicros: number; cachedEstimateMicros: number; capMicros: number } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const scope = target ? "block" : "document";

  useEffect(() => {
    api<{ messages: ChatMessage[] }>(`/api/records/${recordId}/chat`).then((r) => setMessages(r.messages)).catch(() => setMessages([]));
  }, [recordId]);
  useEffect(() => {
    const q = new URLSearchParams({ scope, ...(target ? { block: target.blockId } : {}) });
    api<{ estimateMicros: number; cachedEstimateMicros: number; capMicros: number }>(`/api/records/${recordId}/chat/estimate?${q.toString()}`).then(setEstimate).catch(() => setEstimate(null));
  }, [recordId, scope, target]);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  const submit = async (text: string) => {
    const instruction = text.trim();
    if (!instruction || busy) return;
    setBusy(true);
    setInput("");
    clearAiDraft(recordId);
    setMessages((m) => [...(m ?? []), { id: `tmp-${Date.now()}`, role: "user", scope, content: instruction, version: null, costMicros: 0, status: "ok", selectedText: target?.text, createdAt: Date.now() }]);
    try {
      const r = await api<{ message: ChatMessage }>(`/api/records/${recordId}/chat`, { json: { scope, instruction, targetBlockId: target?.blockId ?? null, selectedText: target?.text ?? null } });
      setMessages((m) => [...(m ?? []), r.message]);
      await onApplied();
    } catch (e) {
      setMessages((m) => [...(m ?? []), { id: `err-${Date.now()}`, role: "assistant", scope, content: errorText(e, t), version: null, costMicros: 0, status: "failed", createdAt: Date.now() }]);
    } finally {
      setBusy(false);
    }
  };

  const undo = async (m: ChatMessage) => {
    if (!m.version || m.version < 2) return;
    try {
      await api(`/api/records/${recordId}/revisions/${m.version - 1}/restore`, { json: {} });
      await onApplied();
      toast({ tone: "success", text: t("ai.undone", { v: m.version - 1 }) });
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
    }
  };

  const followUp = (messages ?? []).some((m) => m.role === "assistant" && m.status === "ok");
  return (
    <aside className="ai-panel" aria-label={t("ai.panelAria")} data-testid="ai-panel">
      <header className="ai-head">
        <h2>
          <IconSparkle size={18} /> {t("ai.title")}
        </h2>
        <button className="icon-btn" onClick={onClose} aria-label={t("editor.chatClose")}>
          <IconClose size={18} />
        </button>
      </header>
      <ol className="ai-log" ref={listRef}>
        {messages === null && <Spinner />}
        {messages?.length === 0 && (
          <li className="ai-empty">
            <p>{t("ai.emptyShort")}</p>
            </li>
        )}
        {messages?.map((m) => (
          <li key={m.id} className={`ai-msg is-${m.role}${m.status === "failed" ? " is-failed" : ""}`}>
            {m.role === "user" ? (
              <>
                {m.scope === "block" && <span className="ai-scope">{m.selectedText ? t("ai.scopeSelectedQuote", { text: `${m.selectedText.slice(0, 40)}${m.selectedText.length > 40 ? "…" : ""}` }) : t("ai.scopeSelected")}</span>}
                <p>{m.content}</p>
              </>
            ) : (
              <>
                <p>{m.content}</p>
                {m.status === "ok" && (
                  <div className="ai-meta">
                    {m.version && <span className="mono">v{m.version}</span>}
                    <span className="mono" data-testid="ai-cost">
                      {formatUsd(m.costMicros, { precise: true })} · {formatTwd(m.costMicros, rate)}
                    </span>
                    {m.version && m.version > 1 && (
                      <button className="link-btn" onClick={() => void undo(m)} data-testid="ai-undo">
                        {t("ai.undo")}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </li>
        ))}
        {busy && (
          <li className="ai-msg is-assistant is-busy">
            <span className="spinner" aria-hidden="true" /> {t("ai.working")}
          </li>
        )}
      </ol>
      <div className="ai-compose">
        {target && (
          <div className="ai-target">
            <span>
              {t("ai.scopeSelectedQuote", { text: `${target.text.slice(0, 36)}${target.text.length > 36 ? "…" : ""}` })}
            </span>
            <button className="icon-btn" aria-label={t("ai.toDocument")} onClick={clearTarget}>
              <IconClose size={14} />
            </button>
          </div>
        )}
        <div className="ai-chips">
          {(target ? CHIPS_BLOCK : CHIPS_DOC).map((c) => (
            <button key={c} className="chip-btn" onClick={() => void submit(t(`ai.chips.${c}`))} disabled={busy}>
              {t(`ai.chips.${c}`)}
            </button>
          ))}
        </div>
        <form
          className="ai-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(input);
          }}
        >
          <textarea
            className="input"
            rows={3}
            placeholder={target ? t("ai.phBlock") : t("ai.phDoc")}
            value={input}
            maxLength={2000}
            onChange={(e) => {
              setInput(e.target.value);
              writeAiDraft(recordId, e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit(input);
            }}
            aria-label={t("ai.inputAria")}
            data-testid="ai-input"
          />
          <Button type="submit" variant="primary" icon={<IconSend size={16} />} loading={busy} disabled={!input.trim()} data-testid="ai-send">
            {t("ai.send")}
          </Button>
        </form>
        {estimate && (
          <p className="ai-estimate mono">
            {t("ai.estimateFree", { est: formatUsd(followUp ? estimate.cachedEstimateMicros : estimate.estimateMicros, { precise: true }) })}
            {state && state.owedMicros > 0 && <Badge tone="amber">{t("ai.owed", { amount: formatUsd(state.owedMicros, { precise: true }) })}</Badge>}
          </p>
        )}
      </div>
    </aside>
  );
}

function HistoryDrawer({ open, onClose, recordId, state, onRestored }: { open: boolean; onClose: () => void; recordId: string; state: EditorState | null; onRestored: () => Promise<void> }) {
  const toast = useToast();
  const { t, locale } = useI18n();
  const timeFmt = dateFormatter(locale, { dateStyle: "medium", timeStyle: "short" });
  const [data, setData] = useState<{ currentVersion: number; publishedVersion: number | null; revisions: Revision[] } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    api<typeof data>(`/api/records/${recordId}/revisions`).then(setData).catch((e) => toast({ tone: "error", text: errorText(e, t) }));
  }, [open, recordId, toast, t, state?.currentVersion]);
  const restore = async (v: number) => {
    setBusy(v);
    try {
      await api(`/api/records/${recordId}/revisions/${v}/restore`, { json: {} });
      await onRestored();
      onClose();
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Drawer open={open} onClose={onClose} title={t("history.title")}>
      {!data ? (
        <Spinner />
      ) : (
        <ol className="history" data-testid="history-list">
          {data.revisions.map((r) => (
            <li key={r.id} className={r.version === data.currentVersion ? "is-current" : ""}>
              <div className="history-head">
                <span className="mono history-v">v{r.version}</span>
                <Badge tone={r.source === "ai" ? "cobalt" : r.source === "restore" ? "amber" : "ink"}>{t(`history.${r.source}`)}</Badge>
                {r.version === data.currentVersion && <Badge tone="sage">{t("history.current")}</Badge>}
                {r.version === data.publishedVersion && <Badge tone="vermilion">{t("history.live")}</Badge>}
              </div>
              <p>{r.summary || t("history.noSummary")}</p>
              <div className="history-foot">
                <span className="muted small">{timeFmt.format(r.createdAt)}</span>
                {r.costMicros > 0 && <span className="mono small">{formatUsd(r.costMicros, { precise: true })}</span>}
                {r.version !== data.currentVersion && (
                  <Button size="sm" variant="quiet" loading={busy === r.version} onClick={() => void restore(r.version)}>
                    {t("history.restoreBtn")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Drawer>
  );
}
