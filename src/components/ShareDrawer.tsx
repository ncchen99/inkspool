import { useEffect, useRef, useState } from "react";
import { Badge, Button, Drawer, Segmented, TextInput, useToast } from "./ui";
import { IconCopy, IconExternal, IconLink } from "./icons";
import { api, errorText } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { ogJpegBase64url, renderOgCard } from "../lib/ogCanvas";
import type { RecordDTO } from "../../shared/types";

export function ShareDrawer({ record, open, onClose, onChange }: { record: RecordDTO; open: boolean; onClose: () => void; onChange: (r: RecordDTO) => void }) {
  const toast = useToast();
  const { t } = useI18n();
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
    const tm = setTimeout(() => void api<{ ok: boolean; reason?: string }>(`/api/slugs/check?slug=${encodeURIComponent(slug)}&record=${record.id}`).then(setCheck).catch(() => setCheck(null)), 300);
    return () => clearTimeout(tm);
  }, [slug, open, record.id]);

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    void renderOgCard({ title: record.title, subtitle: record.summary, dateLabel: new Date(record.createdAt).toISOString().slice(0, 10), siteLabel: `Inkspool ${t("meta.brandZh")}` }, canvasRef.current);
  }, [open, record.title, record.summary, record.createdAt, t]);

  const publish = async () => {
    setBusy(true);
    try {
      const og = canvasRef.current ? await ogJpegBase64url(canvasRef.current) : null;
      const r = await api<{ url: string; record: RecordDTO }>(`/api/records/${record.id}/host`, { json: { slug, visibility, ogJpeg: og } });
      onChange(r.record);
      await navigator.clipboard?.writeText(r.url).catch(() => undefined);
      toast({ tone: "success", text: t("share.published") });
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
    } finally {
      setBusy(false);
    }
  };

  const unhost = async () => {
    setBusy(true);
    try {
      await api(`/api/records/${record.id}/host`, { method: "DELETE" });
      onChange({ ...record, hostedSlug: null, shortUrl: null, visibility: "private" });
      toast({ tone: "success", text: t("share.unpublished") });
    } catch (e) {
      toast({ tone: "error", text: errorText(e, t) });
    } finally {
      setBusy(false);
    }
  };

  const origin = window.location.origin;
  const slugCheck = slug ? check : null;
  return (
    <Drawer open={open} onClose={onClose} title={t("share.title")}>
      <div className="stack">
        {record.shortUrl && (
          <div className="share-live">
            <Badge tone={record.visibility === "public" ? "cobalt" : "ink"}>{record.visibility === "public" ? t("record.public") : t("share.unlistedBadge")}</Badge>
            <a href={record.shortUrl} target="_blank" rel="noopener noreferrer" className="share-url mono">
              {record.shortUrl.replace(/^https?:\/\//, "")} <IconExternal size={14} />
            </a>
            <Button size="sm" variant="quiet" icon={<IconCopy size={16} />} onClick={() => navigator.clipboard?.writeText(record.shortUrl!).then(() => toast({ tone: "success", text: t("common.copied") }))}>
              {t("common.copy")}
            </Button>
          </div>
        )}
        <TextInput
          label={t("share.link")}
          value={slug}
          onChange={(e) => setSlug(e.target.value.replace(/\s+/g, "-"))}
          hint={<span className="mono">{origin.replace(/^https?:\/\//, "")}/s/{slug || "…"}</span>}
          error={slugCheck && !slugCheck.ok ? (slugCheck.reason ? t("errors.slug_taken") : null) : null}
          maxLength={64}
          spellCheck={false}
          autoCapitalize="off"
          data-testid="slug-input"
        />
        <Segmented label={t("share.who")} value={visibility} onChange={setVisibility} options={[{ value: "unlisted", label: t("share.unlisted") }, { value: "public", label: t("share.publicIndexed") }]} />
        <figure className="og-preview">
          <canvas ref={canvasRef} width={1200} height={630} aria-label={t("share.cardAria")} />
          <figcaption>{t("share.cardCaption")}</figcaption>
        </figure>
        <p className="muted small">{t("share.isolation")}</p>
      </div>
      <div className="drawer-actions">
        {record.hostedSlug && (
          <Button variant="danger" onClick={() => void unhost()} disabled={busy}>
            {t("share.unpublish")}
          </Button>
        )}
        <Button variant="primary" icon={<IconLink size={18} />} loading={busy} disabled={!slug || (slugCheck != null && !slugCheck.ok)} onClick={() => void publish()} data-testid="publish">
          {record.hostedSlug ? t("share.update") : t("share.publish")}
        </Button>
      </div>
    </Drawer>
  );
}
