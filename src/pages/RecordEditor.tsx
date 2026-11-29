import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { RecordDTO } from "../../shared/types";
import { formatTwd, formatUsd } from "../../shared/pricing";
import { api, ApiError, errorMessage, getCsrf } from "../lib/api";
import { resizeImage } from "../lib/upload";
import { useSession } from "../lib/session";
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
const SAVE_LABEL: Record<SaveStatus, string> = { saved: "已自動儲存", pending: "有變更", saving: "儲存中…", error: "儲存失敗" };
const SOURCE_LABEL: Record<Revision["source"], string> = { initial: "初版", manual: "手動", ai: "AI", restore: "還原" };
const HIGHLIGHTS = [
  { label: "琥珀標記", value: "#F6DFA8" },
  { label: "綠標記", value: "#CDE8D8" },
  { label: "鈷藍標記", value: "#D6E0F7" },
  { label: "朱紅標記", value: "#F6D2C8" },
];
const INKS = [
  { label: "墨色", value: "#171614" },
  { label: "朱紅", value: "#B23A1E" },
  { label: "鈷藍", value: "#2554C7" },
  { label: "綠", value: "#256B4C" },
];
const CHIPS_BLOCK = ["精簡這段文字", "修正語氣更自然", "把這段轉成圖表", "整理成待辦清單"];
const CHIPS_DOC = ["補上會後補充區塊", "整理成待辦清單", "把第二章改得更精簡", "加上一張比較表格"];
const timeFmt = new Intl.DateTimeFormat("zh-TW", { dateStyle: "short", timeStyle: "short" });

export function RecordEditor({ record, onRecordChange, slots }: { record: RecordDTO; onRecordChange: (r: RecordDTO) => void; slots: EditorSlots }) {
  const toast = useToast();
  const { me, refresh } = useSession();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [mode, setMode] = useState<"view" | "edit">("view");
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
      .catch((e) => toast({ tone: "error", text: errorMessage(e) }));
    return () => {
      alive = false;
    };
  }, [record.id, toast]);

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
      if (job.checkpoint) toast({ tone: "success", text: `已存成 v${s.currentVersion}` });
    } catch (e) {
      setStatus("error");
      toast({ tone: "error", text: errorMessage(e), action: e instanceof ApiError && e.code === "stale_rev" ? { label: "重新載入", onClick: () => window.location.reload() } : undefined });
    } finally {
      inflight.current = false;
      if (queue.current) void pump();
    }
  }, [record.id, title, onRecordChange, toast]);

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
        case "content":
          setHeadings((m.headings as Heading[]) ?? []);
          queue.current = { html: String(m.html), checkpoint: !!m.checkpoint || !!queue.current?.checkpoint };
          void pump();
          break;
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
  }, [send, pump, wide, target]);

  const exec = (cmd: string, value?: string) => send({ type: "exec", cmd, value });

  const switchMode = (next: "view" | "edit") => {
    if (next === mode) return;
    if (mode === "edit") {
      send({ type: "flush" });
      setTimeout(() => void api(`/api/records/${record.id}/checkpoint`, { json: { summary: "手動修改" } }).then(() => loadState()).catch(() => undefined), 400);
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
      if (!res.ok || !body.id) throw new Error(body.error?.message ?? "上傳失敗");
      send({ type: "insert-image", id: body.id, src: body.src, alt: file.name.replace(/\.[^.]+$/, "") });
    } catch (e) {
      toast({ tone: "error", text: errorMessage(e) });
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
      toast({ tone: "success", text: "線上版已更新，網址不變" });
    } catch (e) {
      toast({ tone: "error", text: errorMessage(e) });
    }
  };

  const askAiOnSelection = () => {
    if (!sel?.blockId) return toast({ tone: "info", text: "請選取段落裡的文字" });
    setTarget({ blockId: sel.blockId, text: sel.text });
    setAiOpen(true);
    send({ type: "mark-block", id: sel.blockId });
  };

  const unpublished = state?.unpublished || (record.hostedSlug && status !== "saved");

  return (
    <div className="doc editor">
      <header className="doc-bar">
        <div className="doc-bar-start">
          {mode === "edit" ? (
            <input className="doc-title-input" value={title} maxLength={120} aria-label="記錄標題" onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== record.title && send({ type: "flush" })} data-testid="title-input" />
          ) : (
            <h1 className="doc-title">{record.title}</h1>
          )}
          <div className="doc-meta">
            {slots.meta}
            {mode === "edit" && (
              <span className={`save-status is-${status}`} role="status" data-testid="save-status">
                {status === "saving" && <span className="spinner" aria-hidden="true" />}
                {SAVE_LABEL[status]}
              </span>
            )}
            {state && <span className="mono version-tag">v{state.currentVersion}</span>}
          </div>
        </div>
        <div className="doc-bar-end">
          <Button variant={aiOpen ? "primary" : "secondary"} icon={<IconSparkle size={18} />} onClick={() => setAiOpen((v) => !v)} data-testid="ai-toggle">
            {aiOpen ? "關閉對話" : "開始對話"}
          </Button>
          {record.hostedSlug && unpublished && (
            <Button variant="secondary" icon={<IconUpload size={18} />} onClick={() => void republish()} data-testid="republish">
              更新線上版
            </Button>
          )}
          <Button variant="quiet" icon={<IconHistory size={18} />} onClick={() => setHistoryOpen(true)} aria-label="版本紀錄" data-testid="history-btn">
            <span className="hide-sm">版本紀錄</span>
          </Button>
          {slots.actions}
          <div className="mode-pill" role="radiogroup" aria-label="模式">
            <button role="radio" aria-checked={mode === "view"} className={mode === "view" ? "is-on" : ""} onClick={() => switchMode("view")}>
              <IconEye size={16} /> 檢視
            </button>
            <button role="radio" aria-checked={mode === "edit"} className={mode === "edit" ? "is-on" : ""} onClick={() => switchMode("edit")} data-testid="mode-edit">
              <IconEdit size={16} /> 編輯
            </button>
          </div>
        </div>
      </header>

      {mode === "edit" && (
        <div className="format-bar" role="toolbar" aria-label="格式">
          <Menu label={headings.find((h) => h.level === 2)?.text.slice(0, 10) || "章節"} testId="toc-menu">
            {(close) =>
              headings.length ? (
                headings.map((h) => (
                  <button key={h.key} role="menuitem" className={`menu-item toc-l${h.level}`} onClick={() => (close(), send({ type: "scroll-to", key: h.key }))}>
                    {h.text || "（無標題）"}
                  </button>
                ))
              ) : (
                <span className="menu-label">沒有標題</span>
              )
            }
          </Menu>
          <StyleMenu onPick={(tag) => exec("formatBlock", tag)} />
          <span className="tb-sep" />
          <ToolButton label={wide ? "標準閱讀寬度" : "寬版"} onClick={() => (setWide(!wide), send({ type: "width", wide: !wide }))} pressed={wide}>
            <IconWidth size={18} />
          </ToolButton>
          <div className="tb-insert">
            <Menu label="插入" icon={<IconPlus size={16} />} testId="insert-menu">
              {(close) => (
                <>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), setTableOpen(true))}>
                    <IconTable size={18} /> 表格
                  </button>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), imageInput.current?.click())}>
                    <IconImage size={18} /> 圖片
                  </button>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), send({ type: "insert-checklist" }))}>
                    <IconChecklist size={18} /> 待辦清單
                  </button>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), exec("insertUnorderedList"))}>
                    <IconList size={18} /> 項目清單
                  </button>
                  <button role="menuitem" className="menu-item" onClick={() => (close(), send({ type: "insert-callout" }))}>
                    <IconQuote size={18} /> 重點提醒框
                  </button>
                </>
              )}
            </Menu>
          </div>
          <span className="tb-sep" />
          <ToolButton label="復原（⌘Z）" onClick={() => exec("undo")}>
            <IconUndo size={18} />
          </ToolButton>
          <ToolButton label="重做（⇧⌘Z）" onClick={() => exec("redo")}>
            <IconRedo size={18} />
          </ToolButton>
          <span className="tb-hint">手動編輯免費・⌘S 存成新版本</span>
          <input ref={imageInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => e.target.files?.[0] && (void uploadImage(e.target.files[0]), (e.target.value = ""))} />
        </div>
      )}

      {tableOpen && (
        <div className="tb-pop" role="dialog" aria-label="插入表格">
          <label>
            列
            <input type="number" min={1} max={20} value={tableSize.rows} onChange={(e) => setTableSize({ ...tableSize, rows: Number(e.target.value) })} className="input" />
          </label>
          <label>
            欄
            <input type="number" min={1} max={8} value={tableSize.cols} onChange={(e) => setTableSize({ ...tableSize, cols: Number(e.target.value) })} className="input" />
          </label>
          <Button size="sm" variant="primary" onClick={() => (send({ type: "insert-table", ...tableSize }), setTableOpen(false))}>
            插入
          </Button>
          <button className="icon-btn" aria-label="取消" onClick={() => setTableOpen(false)}>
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
        <div className="bubble" style={{ top: sel.top, left: sel.left }} role="toolbar" aria-label="選取文字的格式" onMouseDown={(e) => e.preventDefault()} data-testid="bubble">
          <button className="bubble-ai" onClick={askAiOnSelection} data-testid="bubble-ai">
            <IconSparkle size={16} /> 請 AI 修改
          </button>
          <span className="tb-sep" />
          <StyleMenu compact onPick={(tag) => exec("formatBlock", tag)} />
          <ToolButton label="粗體" pressed={!!sel.formats.bold} onClick={() => exec("bold")} testId="bubble-bold">
            <IconBold size={16} />
          </ToolButton>
          <ToolButton label="斜體" pressed={!!sel.formats.italic} onClick={() => exec("italic")}>
            <IconItalic size={16} />
          </ToolButton>
          <ToolButton label="底線" pressed={!!sel.formats.underline} onClick={() => exec("underline")}>
            <IconUnderline size={16} />
          </ToolButton>
          <ToolButton label="刪除線" pressed={!!sel.formats.strikeThrough} onClick={() => exec("strikeThrough")}>
            <IconStrike size={16} />
          </ToolButton>
          <ToolButton label="行內程式碼" onClick={() => exec("code")}>
            <IconCode size={16} />
          </ToolButton>
          <Swatches onHighlight={(c) => exec("hiliteColor", c)} onInk={(c) => exec("foreColor", c)} />
          <ToolButton label="項目清單" pressed={!!sel.formats.insertUnorderedList} onClick={() => exec("insertUnorderedList")}>
            <IconList size={16} />
          </ToolButton>
          <ToolButton label="編號清單" pressed={!!sel.formats.insertOrderedList} onClick={() => exec("insertOrderedList")}>
            <IconListNumbered size={16} />
          </ToolButton>
          <ToolButton label="靠左" onClick={() => exec("justifyLeft")}>
            <IconAlignLeft size={16} />
          </ToolButton>
          <ToolButton label="置中" pressed={!!sel.formats.justifyCenter} onClick={() => exec("justifyCenter")}>
            <IconAlignCenter size={16} />
          </ToolButton>
          <ToolButton label="靠右" pressed={!!sel.formats.justifyRight} onClick={() => exec("justifyRight")}>
            <IconAlignRight size={16} />
          </ToolButton>
          <ToolButton label="連結（⌘K）" onClick={() => setLinkOpen(true)}>
            <IconLink size={16} />
          </ToolButton>
          {linkOpen && (
            <form
              className="bubble-link"
              onSubmit={(e) => {
                e.preventDefault();
                if (/^(https?:\/\/|mailto:)/i.test(linkUrl)) exec("createLink", linkUrl);
                else toast({ tone: "error", text: "連結要以 https:// 或 mailto: 開頭" });
                setLinkOpen(false);
              }}
            >
              <input className="input" autoFocus value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} aria-label="連結網址" onMouseDown={(e) => e.stopPropagation()} />
              <Button type="submit" size="sm" variant="primary">
                套用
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
          toast({ tone: "success", text: "已還原，原本的版本仍留在紀錄裡" });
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
  const [open, setOpen] = useState(false);
  const items = [
    { tag: "p", label: "內文" },
    { tag: "h1", label: "標題 H1" },
    { tag: "h2", label: "標題 H2" },
    { tag: "h3", label: "標題 H3" },
    { tag: "blockquote", label: "引言" },
  ];
  return (
    <div className="menu">
      <button type="button" className="tool-btn tool-text" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} onMouseDown={(e) => e.preventDefault()} title="文字樣式">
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
  const [open, setOpen] = useState(false);
  return (
    <div className="menu">
      <button type="button" className="tool-btn" aria-label="顏色與標記" title="顏色與標記" aria-expanded={open} onClick={() => setOpen((v) => !v)} onMouseDown={(e) => e.preventDefault()} data-testid="bubble-color">
        <IconHighlight size={16} />
      </button>
      {open && (
        <div className="menu-pop menu-left swatch-pop" onMouseDown={(e) => e.preventDefault()}>
          <span className="menu-label">標記</span>
          <div className="swatch-row">
            {HIGHLIGHTS.map((h) => (
              <button key={h.value} className="swatch-btn" style={{ background: h.value }} aria-label={h.label} title={h.label} onClick={() => (setOpen(false), onHighlight(h.value))} data-testid="swatch-highlight" />
            ))}
            <button className="swatch-btn swatch-none" aria-label="清除標記" title="清除標記" onClick={() => (setOpen(false), onHighlight("transparent"))} />
          </div>
          <span className="menu-label">文字顏色</span>
          <div className="swatch-row">
            {INKS.map((h) => (
              <button key={h.value} className="swatch-btn swatch-ink" style={{ color: h.value }} aria-label={h.label} title={h.label} onClick={() => (setOpen(false), onInk(h.value))}>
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
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [input, setInput] = useState("");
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
    setMessages((m) => [...(m ?? []), { id: `tmp-${Date.now()}`, role: "user", scope, content: instruction, version: null, costMicros: 0, status: "ok", selectedText: target?.text, createdAt: Date.now() }]);
    try {
      const r = await api<{ message: ChatMessage }>(`/api/records/${recordId}/chat`, { json: { scope, instruction, targetBlockId: target?.blockId ?? null, selectedText: target?.text ?? null } });
      setMessages((m) => [...(m ?? []), r.message]);
      await onApplied();
    } catch (e) {
      setMessages((m) => [...(m ?? []), { id: `err-${Date.now()}`, role: "assistant", scope, content: errorMessage(e), version: null, costMicros: 0, status: "failed", createdAt: Date.now() }]);
    } finally {
      setBusy(false);
    }
  };

  const undo = async (m: ChatMessage) => {
    if (!m.version || m.version < 2) return;
    try {
      await api(`/api/records/${recordId}/revisions/${m.version - 1}/restore`, { json: {} });
      await onApplied();
      toast({ tone: "success", text: `已還原到 v${m.version - 1}` });
    } catch (e) {
      toast({ tone: "error", text: errorMessage(e) });
    }
  };

  const followUp = (messages ?? []).some((m) => m.role === "assistant" && m.status === "ok");
  return (
    <aside className="ai-panel" aria-label="請 AI 持續修改" data-testid="ai-panel">
      <header className="ai-head">
        <h2>
          <IconSparkle size={18} /> 請 AI 修改
        </h2>
        <button className="icon-btn" onClick={onClose} aria-label="關閉對話">
          <IconClose size={18} />
        </button>
      </header>
      <ol className="ai-log" ref={listRef}>
        {messages === null && <Spinner />}
        {messages?.length === 0 && (
          <li className="ai-empty">
            <p>選取一段文字或圖表後按「請 AI 修改」，只會改那一段；沒有選取時，修改會套用到整份文件。</p>
            <p className="muted small">每次修改都會存成新版本，可以一鍵還原。手動編輯永遠免費。</p>
          </li>
        )}
        {messages?.map((m) => (
          <li key={m.id} className={`ai-msg is-${m.role}${m.status === "failed" ? " is-failed" : ""}`}>
            {m.role === "user" ? (
              <>
                {m.scope === "block" && <span className="ai-scope">針對選取的段落{m.selectedText ? `：「${m.selectedText.slice(0, 40)}${m.selectedText.length > 40 ? "…" : ""}」` : ""}</span>}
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
                        還原此修改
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
            <span className="spinner" aria-hidden="true" /> 修改中…
          </li>
        )}
      </ol>
      <div className="ai-compose">
        {target && (
          <div className="ai-target">
            <span>
              針對選取的段落：「{target.text.slice(0, 36)}
              {target.text.length > 36 ? "…" : ""}」
            </span>
            <button className="icon-btn" aria-label="改成整份文件" onClick={clearTarget}>
              <IconClose size={14} />
            </button>
          </div>
        )}
        <div className="ai-chips">
          {(target ? CHIPS_BLOCK : CHIPS_DOC).map((c) => (
            <button key={c} className="chip-btn" onClick={() => void submit(c)} disabled={busy}>
              {c}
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
            placeholder={target ? "想怎麼改這一段？" : "想怎麼改整份文件？例如：補上會後補充，力文也寫了十幾張私人卡"}
            value={input}
            maxLength={2000}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit(input);
            }}
            aria-label="修改指示"
            data-testid="ai-input"
          />
          <Button type="submit" variant="primary" icon={<IconSend size={16} />} loading={busy} disabled={!input.trim()} data-testid="ai-send">
            送出
          </Button>
        </form>
        {estimate && (
          <p className="ai-estimate mono">
            這次約 {formatUsd(followUp ? estimate.cachedEstimateMicros : estimate.estimateMicros, { precise: true })}（最多 {formatUsd(estimate.capMicros, { precise: true })}），只收 Claude 實際費用
            {state && state.owedMicros > 0 && <Badge tone="amber">未付 {formatUsd(state.owedMicros, { precise: true })}</Badge>}
          </p>
        )}
      </div>
    </aside>
  );
}

function HistoryDrawer({ open, onClose, recordId, state, onRestored }: { open: boolean; onClose: () => void; recordId: string; state: EditorState | null; onRestored: () => Promise<void> }) {
  const toast = useToast();
  const [data, setData] = useState<{ currentVersion: number; publishedVersion: number | null; revisions: Revision[] } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    api<typeof data>(`/api/records/${recordId}/revisions`).then(setData).catch((e) => toast({ tone: "error", text: errorMessage(e) }));
  }, [open, recordId, toast, state?.currentVersion]);
  const restore = async (v: number) => {
    setBusy(v);
    try {
      await api(`/api/records/${recordId}/revisions/${v}/restore`, { json: {} });
      await onRestored();
      onClose();
    } catch (e) {
      toast({ tone: "error", text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Drawer open={open} onClose={onClose} title="版本紀錄">
      {!data ? (
        <Spinner />
      ) : (
        <ol className="history" data-testid="history-list">
          {data.revisions.map((r) => (
            <li key={r.id} className={r.version === data.currentVersion ? "is-current" : ""}>
              <div className="history-head">
                <span className="mono history-v">v{r.version}</span>
                <Badge tone={r.source === "ai" ? "cobalt" : r.source === "restore" ? "amber" : "ink"}>{SOURCE_LABEL[r.source]}</Badge>
                {r.version === data.currentVersion && <Badge tone="sage">目前版本</Badge>}
                {r.version === data.publishedVersion && <Badge tone="vermilion">線上版</Badge>}
              </div>
              <p>{r.summary || "（沒有說明）"}</p>
              <div className="history-foot">
                <span className="muted small">{timeFmt.format(r.createdAt)}</span>
                {r.costMicros > 0 && <span className="mono small">{formatUsd(r.costMicros, { precise: true })}</span>}
                {r.version !== data.currentVersion && (
                  <Button size="sm" variant="quiet" loading={busy === r.version} onClick={() => void restore(r.version)}>
                    還原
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
