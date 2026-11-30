import { useEffect, useState } from "react";
import { Shell } from "../components/Shell";
import { Moku, type MokuState } from "../components/mascot/Moku";
import { ReceiptLedger } from "../components/CostLedger";
import { Badge, Button, Empty, Spinner, useToast } from "../components/ui";
import { IconAlert, IconArrowRight, IconCheck, IconShield } from "../components/icons";
import { api, ApiError, errorText } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { dateFormatter, hasKey, useI18n } from "../lib/i18n";
import { formatDuration } from "../../shared/files";
import type { JobDTO, JobStatus } from "../../shared/types";

const STAGES: { key: string; status: JobStatus }[] = [
  { key: "upload", status: "queued" },
  { key: "stt", status: "transcribing" },
  { key: "delete", status: "deleting_audio" },
  { key: "cross", status: "cross_checking" },
  { key: "gen", status: "generating" },
  { key: "done", status: "completed" },
];
const ORDER: JobStatus[] = STAGES.map((s) => s.status);

function mokuFor(s: JobStatus): MokuState {
  if (s === "failed") return "error";
  if (s === "completed") return "celebrating";
  if (s === "generating" || s === "cross_checking") return "typesetting";
  if (s === "transcribing" || s === "queued" || s === "deleting_audio") return "listening";
  return "idle";
}

export function JobPage({ id }: { id: string }) {
  const { search } = useRouter();
  const { me, refresh } = useSession();
  const { t, locale } = useI18n();
  const toast = useToast();
  const [job, setJob] = useState<JobDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timeFmt = dateFormatter(locale, { dateStyle: "medium", timeStyle: "medium" });

  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    const load = () =>
      api<JobDTO>(`/api/jobs/${id}`)
        .then((j) => !closed && setJob(j))
        .catch((e) => !closed && setError(e instanceof ApiError && e.status === 404 ? "notFound" : String(e?.message ?? e)));
    void load();
    if ("EventSource" in window) {
      es = new EventSource(`/api/jobs/${id}/events`);
      es.addEventListener("job", (e) => !closed && setJob(JSON.parse((e as MessageEvent).data) as JobDTO));
      es.onerror = () => {
        es?.close();
        if (!poll) poll = setInterval(load, 2500);
      };
    } else poll = setInterval(load, 2500);
    return () => {
      closed = true;
      es?.close();
      if (poll) clearInterval(poll);
    };
  }, [id]);

  useEffect(() => {
    if (job?.status === "completed" || job?.status === "failed") void refresh();
  }, [job?.status, refresh]);

  useEffect(() => {
    if (search.get("cancelled")) toast({ tone: "info", text: t("job.payCancelled") });
  }, [search, toast, t]);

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
              <li key={s.key} className={`stage is-${state}`} aria-current={state === "now" ? "step" : undefined}>
                <span className="stage-dot">{state === "done" ? <IconCheck size={14} /> : null}</span>
                <span className="stage-label">{t(`stages.${s.key}`)}</span>
                {s.key === "delete" && job.audioDeletedAt && <span className="stage-meta mono">{timeFmt.format(job.audioDeletedAt)}</span>}
              </li>
            );
          })}
        </ol>

        <div className="job-side">
          {job.audioDeletedAt && (
            <div className="deleted-badge" data-testid="audio-deleted">
              <IconShield size={22} />
              <div>
                <strong>{t("job.deletedTitle")}</strong>
                <span className="mono">{timeFmt.format(job.audioDeletedAt)}</span>
                <span className="muted">{t("job.deletedNote")}</span>
              </div>
            </div>
          )}
          {job.receipt && (
            <section aria-labelledby="receipt-title">
              <h2 id="receipt-title" className="section-title">
                {t("job.receiptTitle")}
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
