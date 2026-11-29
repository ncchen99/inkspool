import { useEffect, useRef, useState } from "react";
import { Badge, Button, Drawer, Segmented, TextInput, useToast } from "./ui";
import { IconCopy, IconExternal, IconLink } from "./icons";
import { api, errorMessage } from "../lib/api";
import { ogJpegBase64url, renderOgCard } from "../lib/ogCanvas";
import type { RecordDTO } from "../../shared/types";

export function ShareDrawer({ record, open, onClose, onChange }: { record: RecordDTO; open: boolean; onClose: () => void; onChange: (r: RecordDTO) => void }) {
  const toast = useToast();
  const [slug, setSlug] = useState(record.hostedSlug ?? "");
  const [visibility, setVisibility] = useState<"unlisted" | "public">(record.visibility === "public" ? "public" : "unlisted");
  const [check, setCheck] = useState<{ ok: boolean; reason?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!open || record.hostedSlug) return;
    void api<{ slug: string }>(`/api/records/${record.id}/slug-suggestion`).then((r) => setSlug((s) => s || r.slug));
  }, [open, record.id, record.hostedSlug]);

  useEffect(() => {
    if (!open || !slug) return;
    const t = setTimeout(() => void api<{ ok: boolean; reason?: string }>(`/api/slugs/check?slug=${encodeURIComponent(slug)}&record=${record.id}`).then(setCheck).catch(() => setCheck(null)), 300);
    return () => clearTimeout(t);
  }, [slug, open, record.id]);

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    void renderOgCard({ title: record.title, subtitle: record.summary, dateLabel: new Date(record.createdAt).toISOString().slice(0, 10), siteLabel: "墨軸 Inkspool" }, canvasRef.current);
  }, [open, record.title, record.summary, record.createdAt]);

  const publish = async () => {
    setBusy(true);
    try {
      const og = canvasRef.current ? await ogJpegBase64url(canvasRef.current) : null;
      const r = await api<{ url: string; record: RecordDTO }>(`/api/records/${record.id}/host`, { json: { slug, visibility, ogJpeg: og } });
      onChange(r.record);
      await navigator.clipboard?.writeText(r.url).catch(() => undefined);
      toast({ tone: "success", text: "已發布，網址已複製" });
    } catch (e) {
      toast({ tone: "error", text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const unhost = async () => {
    setBusy(true);
    try {
      await api(`/api/records/${record.id}/host`, { method: "DELETE" });
      onChange({ ...record, hostedSlug: null, shortUrl: null, visibility: "private" });
      toast({ tone: "success", text: "已取消分享，線上版本已刪除" });
    } catch (e) {
      toast({ tone: "error", text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const origin = window.location.origin;
  const slugCheck = slug ? check : null;
  return (
    <Drawer open={open} onClose={onClose} title="分享">
      <div className="stack">
        {record.shortUrl && (
          <div className="share-live">
            <Badge tone={record.visibility === "public" ? "cobalt" : "ink"}>{record.visibility === "public" ? "公開" : "知道網址的人可以看"}</Badge>
            <a href={record.shortUrl} target="_blank" rel="noopener noreferrer" className="share-url mono">
              {record.shortUrl.replace(/^https?:\/\//, "")} <IconExternal size={14} />
            </a>
            <Button size="sm" variant="quiet" icon={<IconCopy size={16} />} onClick={() => navigator.clipboard?.writeText(record.shortUrl!).then(() => toast({ tone: "success", text: "已複製" }))}>
              複製
            </Button>
          </div>
        )}
        <TextInput
          label="短網址"
          value={slug}
          onChange={(e) => setSlug(e.target.value.replace(/\s+/g, "-"))}
          hint={<span className="mono">{origin.replace(/^https?:\/\//, "")}/s/{slug || "…"}</span>}
          error={slugCheck && !slugCheck.ok ? slugCheck.reason : null}
          maxLength={64}
          spellCheck={false}
          autoCapitalize="off"
          data-testid="slug-input"
        />
        <Segmented label="誰可以看" value={visibility} onChange={setVisibility} options={[{ value: "unlisted", label: "知道網址的人" }, { value: "public", label: "公開（可被搜尋）" }]} />
        <figure className="og-preview">
          <canvas ref={canvasRef} width={1200} height={630} aria-label="分享卡片預覽" />
          <figcaption>貼到社群或聊天軟體時會顯示這張卡片。</figcaption>
        </figure>
        <p className="muted small">分享頁和你的帳號完全隔離：頁面裡的程式無法讀取登入狀態，也不能連網。</p>
      </div>
      <div className="drawer-actions">
        {record.hostedSlug && (
          <Button variant="danger" onClick={() => void unhost()} disabled={busy}>
            取消分享
          </Button>
        )}
        <Button variant="primary" icon={<IconLink size={18} />} loading={busy} disabled={!slug || (slugCheck != null && !slugCheck.ok)} onClick={() => void publish()} data-testid="publish">
          {record.hostedSlug ? "更新線上版" : "發布"}
        </Button>
      </div>
    </Drawer>
  );
}
