import { useEffect, useState } from "react";
import { Shell } from "../components/Shell";
import { Moku, type MokuState } from "../components/mascot/Moku";
import { ReceiptLedger } from "../components/CostLedger";
import { TipStrip } from "../components/TipStrip";
import { Badge, Button, Empty, Spinner, useToast } from "../components/ui";
import { IconAlert, IconArrowRight, IconCheck } from "../components/icons";
import { api, ApiError, errorText } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { hasKey, useI18n } from "../lib/i18n";
import { formatDuration } from "../../shared/files";
import { formatPayAmount } from "../../shared/pricing";
import { ACTIVE_JOB_STATUSES, type JobDTO, type JobStatus } from "../../shared/types";

const STAGES: { key: string; status: JobStatus }[] = [
  { key: "upload", status: "queued" },
  { key: "stt", status: "transcribing" },
  { key: "delete", status: "deleting_audio" },
  { key: "cross", status: "cross_checking" },
  { key: "gen", status: "generating" },
  { key: "done", status: "completed" },
];
const ORDER: JobStatus[] = STAGES.map((s) => s.status);
const TERMINAL: JobStatus[] = ["completed", "failed", "cancelled"];

function mokuFor(s: JobStatus): MokuState {
  if (s === "failed") return "error";
  if (s === "completed") return "celebrating";
  if (s === "generating" || s === "cross_checking") return "typesetting";
  if (s === "transcribing" || s === "queued" || s === "deleting_audio") return "listening";
  return "idle";
}

export function JobPage({ id }: { id: string }) {
  const { search, navigate } = useRouter();
  const { me, refresh } = useSession();
  const { t, locale } = useI18n();
  const toast = useToast();
  const [job, setJob] = useState<JobDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conn, setConn] = useState<"ok" | "retrying" | "offline">("ok");

  // Phase 23: phones drop the event stream when locked or backgrounded. Reconnect with backoff
  // (1 → 2 → 4 → 8 s), and on wake / pageshow / online snap to the latest state first. A job that
  // finished while the page was away opens its record; a calm note appears only after 3 s of trouble.
  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let slowTimer: ReturnType<typeof setTimeout> | null = null;
    let retry = 0;
    let current: JobDTO | null = null;
    let away = false;
    const done = (j: JobDTO | null) => !!j && TERMINAL.includes(j.status);
    const healthy = () => {
      retry = 0;
      if (slowTimer) clearTimeout(slowTimer);
      slowTimer = null;
      setConn("ok");
    };
    const trouble = () => {
      if (!slowTimer) slowTimer = setTimeout(() => !closed && setConn(navigator.onLine === false ? "offline" : "retrying"), 3000);
    };
    const apply = (j: JobDTO) => {
      const wasRunning = !!current && !done(current);
      current = j;
      setJob(j);
      if (done(j)) {
        es?.close();
        es = null;
        // finished while the phone was locked or the stream was down: go straight to the record
        if (j.status === "completed" && j.recordId && wasRunning && away) navigate(`/records/${j.recordId}`);
      }
    };
    const schedule = (fn: () => void) => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(fn, Math.min(8000, 1000 * 2 ** retry++));
    };
    const load = async (): Promise<boolean> => {
      try {
        const j = await api<JobDTO>(`/api/jobs/${id}`);
        if (closed) return false;
        apply(j);
        healthy();
        return true;
      } catch (e) {
        if (closed) return false;
        if (e instanceof ApiError && e.status === 404) {
          setError("notFound");
          return false;
        }
        trouble();
        return false;
      }
    };
    const open = () => {
      if (closed || es || done(current)) return;
      if (!("EventSource" in window)) {
        poll ??= setInterval(() => void load(), 2500);
        return;
      }
      es = new EventSource(`/api/jobs/${id}/events`);
      es.onopen = healthy;
      es.addEventListener("job", (e) => {
        if (closed) return;
        apply(JSON.parse((e as MessageEvent).data) as JobDTO);
        away = false;
        healthy();
      });
      es.onerror = () => {
        es?.close();
        es = null;
        if (closed || done(current)) return;
        away = true;
        trouble();
        schedule(() => void load().then((ok) => (ok ? open() : es || schedule(reconnect))));
      };
    };
    const reconnect = () => void load().then((ok) => (ok ? open() : schedule(reconnect)));
    const wake = () => {
      if (closed || document.visibilityState === "hidden") return;
      retry = 0;
      es?.close();
      es = null;
      void load().then((ok) => (ok ? open() : schedule(reconnect)));
    };
    const hide = () => {
      if (document.visibilityState === "hidden") away = true;
    };
    void load().then((ok) => (ok ? open() : schedule(reconnect)));
    document.addEventListener("visibilitychange", hide);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("online", wake);
    return () => {
      closed = true;
      es?.close();
      if (poll) clearInterval(poll);
      if (retryTimer) clearTimeout(retryTimer);
      if (slowTimer) clearTimeout(slowTimer);
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("online", wake);
    };
  }, [id, navigate]);

  useEffect(() => {
    if (job?.status === "completed" || job?.status === "failed") void refresh();
  }, [job?.status, refresh]);

  useEffect(() => {
    if (search.get("cancelled")) toast({ tone: "info", text: t("job.payCancelled") });
    const tipped = Number(search.get("tipped") ?? "0");
    if (tipped > 0) {
      const currency = me?.features.paymentProvider === "stripe" ? "usd" : "twd";
      toast({ tone: "success", text: t("tip.thanksToast", { amount: formatPayAmount(currency, tipped) }) });
      navigate(`/jobs/${id}`, { replace: true });
    }
  }, [search, toast, t, navigate, id, me?.features.paymentProvider]);

  if (error)
    return (
      <Shell>
        <Empty art={<Moku state="error" size={110} decorative />} title={t("job.notFoundTitle")} action={<Link to="/">{t("job.backNew")}</Link>}>
          {error === "notFound" ? t("job.notFound") : error}
        </Empty>
      </Shell>
    );
  if (!job)
    return (
      <Shell>
        <div className="center-pad">
          <Spinner />
          {conn !== "ok" && (
            <p className="conn-note" role="status" data-testid="reconnecting">
              {t(conn === "offline" ? "job.offline" : "job.reconnecting")}
            </p>
          )}
        </div>
      </Shell>
    );

  const idx = ORDER.indexOf(job.status);
  const failed = job.status === "failed";
  const audioMs = job.uploads.filter((u) => u.kind === "audio").reduce((a, u) => a + (u.durationMs ?? 0), 0);
  const title = failed ? t("job.failedTitle") : job.status === "completed" ? t("job.doneTitle") : job.status === "awaiting_payment" ? t("job.waitingPayTitle") : t("job.processingTitle");
  const sub = failed ? (locale === "zh-TW" && job.errorMessage) || (job.errorCode && hasKey(`jobErrors.${job.errorCode}`) ? t(`jobErrors.${job.errorCode}`) : t("job.failedGeneric")) : job.status === "completed" ? t("job.doneSub") : job.status === "awaiting_payment" ? t("job.waitingPaySub") : t("job.processingSub", { duration: formatDuration(audioMs) });

  return (
    <Shell>
      <div className="job-layout">
        <section className="job-stage" aria-live="polite">
          <Moku state={mokuFor(job.status)} size={150} />
          <h1 className="job-title">{title}</h1>
          <p className="job-sub">{sub}</p>
          {job.status === "completed" && job.recordId && (
            <Link to={`/records/${job.recordId}`} className="btn btn-primary btn-lg" data-testid="open-record">
              <span>{t("job.open")}</span>
              <IconArrowRight size={18} />
            </Link>
          )}
          {conn !== "ok" && !TERMINAL.includes(job.status) && (
            <p className="conn-note" role="status" data-testid="reconnecting">
              {t(conn === "offline" ? "job.offline" : "job.reconnecting")}
            </p>
          )}
          {ACTIVE_JOB_STATUSES.includes(job.status) && (
            <p className="job-background" data-testid="job-background">
              <span>{t("job.background")}</span>
              <Link to="/">{t("job.startAnother")}</Link>
            </p>
          )}
          {failed && (
            <div className="row">
              <Link to="/" className="btn btn-primary btn-md">
                <span>{t("job.reupload")}</span>
              </Link>
              <Badge tone="sage" icon={<IconCheck size={14} />}>
                {job.paymentStatus === "refunded" ? t("job.refunded") : t("job.notCharged")}
              </Badge>
            </div>
          )}
        </section>

        <ol className="stage-track" aria-label={t("job.trackAria")}>
          {STAGES.map((s) => {
            const sIdx = ORDER.indexOf(s.status);
            const state = failed ? (sIdx < idx || idx < 0 ? "done" : "todo") : sIdx < idx ? "done" : sIdx === idx ? (s.key === "done" ? "done" : "now") : "todo";
            return (
              <li key={s.key} className={`stage is-${state}`} aria-current={state === "now" ? "step" : undefined} data-testid={`stage-${s.key}`}>
                <span className="stage-dot">{state === "done" ? <IconCheck size={14} /> : null}</span>
                <span className="stage-label">{t(`stages.${s.key}`)}</span>
                {state === "now" && s.key === "gen" && sectionLine(job.stageDetail, t) ? (
                  <span className="stage-sub" data-testid="stage-section">
                    {sectionLine(job.stageDetail, t)}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>

        <div className="job-side">
          {job.status === "completed" && job.receipt && (
            <TipStrip
              variant="card"
              costMicros={job.receipt.totalMicros}
              rate={me?.usdTwdRate ?? 32}
              recordId={job.recordId ?? undefined}
              jobId={job.id}
              tippedTotal={job.tips?.total ?? 0}
              tippedCurrency={job.tips?.currency}
            />
          )}
          {job.receipt && (
            <section aria-labelledby="receipt-title">
              <h2 id="receipt-title" className="section-title">
                {job.paymentMethod === "free" ? t("job.costTitle") : t("job.receiptTitle")}
              </h2>
              <ReceiptLedger receipt={job.receipt} rate={me?.usdTwdRate ?? 32} paidVia={job.paymentMethod} />
            </section>
          )}
          {job.status === "awaiting_payment" && (
            <p className="alert alert-info">
              <IconAlert size={18} /> {t("job.payClosed")}
            </p>
          )}
          <details className="event-log">
            <summary>{t("job.logTitle", { n: job.events.length })}</summary>
            <ol>
              {job.events.map((e, i) => (
                <li key={i}>
                  <span className="mono">{new Date(e.createdAt).toLocaleTimeString(locale === "zh-TW" ? "zh-TW" : "en-US")}</span> {t(`stages.${stageKey(e.stage)}`) !== `stages.${stageKey(e.stage)}` && locale === "en" ? t(`stages.${stageKey(e.stage)}`) : e.message}
                </li>
              ))}
            </ol>
          </details>
          {job.status === "draft" && (
            <Button variant="secondary" onClick={() => api(`/api/jobs/${id}/cancel`, { method: "POST", json: {} }).then(() => toast({ tone: "success", text: t("job.cancelled") })).catch((e) => toast({ tone: "error", text: errorText(e, t) }))}>
              {t("job.cancel")}
            </Button>
          )}
        </div>
      </div>
    </Shell>
  );
}

function stageKey(status: string): string {
  return STAGES.find((s) => s.status === status)?.key ?? status;
}

/** Phase 24B: the pipeline's per-section stage detail, shown in the UI language */
function sectionLine(detail: string | null | undefined, t: (key: string, vars?: Record<string, string | number>) => string): string | null {
  // the worker writes "...N\uFF0FM \u6BB5" while writing and "...N\uFF0FM \u7AE0" while laying out (escaped: no CJK in UI code)
  const m = /(\d+)\uFF0F(\d+) (\u6BB5|\u7AE0)$/.exec(detail ?? "");
  if (!m) return null;
  return t(m[3] === "\u6BB5" ? "job.sectionWriting" : "job.sectionDesigning", { n: m[1]!, total: m[2]! });
}
