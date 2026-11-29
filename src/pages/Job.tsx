import { useEffect, useState } from "react";
import { Shell } from "../components/Shell";
import { Moku, type MokuState } from "../components/mascot/Moku";
import { ReceiptLedger } from "../components/CostLedger";
import { Badge, Button, Empty, Spinner, useToast } from "../components/ui";
import { IconAlert, IconArrowRight, IconCheck, IconShield } from "../components/icons";
import { api, ApiError, errorMessage } from "../lib/api";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { formatDuration } from "../../shared/files";
import type { JobDTO, JobStatus } from "../../shared/types";

const STAGES: { key: string; label: string; statuses: JobStatus[] }[] = [
  { key: "upload", label: "上傳完成", statuses: ["queued"] },
  { key: "stt", label: "雙引擎轉錄", statuses: ["transcribing"] },
  { key: "delete", label: "刪除原始音檔", statuses: ["deleting_audio"] },
  { key: "cross", label: "交叉比對", statuses: ["cross_checking"] },
  { key: "gen", label: "Claude 排版繪圖", statuses: ["generating"] },
  { key: "done", label: "完成", statuses: ["completed"] },
];
const ORDER: JobStatus[] = ["queued", "transcribing", "deleting_audio", "cross_checking", "generating", "completed"];

function mokuFor(s: JobStatus): MokuState {
  if (s === "failed") return "error";
  if (s === "completed") return "celebrating";
  if (s === "generating" || s === "cross_checking") return "typesetting";
  if (s === "transcribing" || s === "queued" || s === "deleting_audio") return "listening";
  return "idle";
}

const timeFmt = new Intl.DateTimeFormat("zh-TW", { dateStyle: "medium", timeStyle: "medium" });

export function JobPage({ id }: { id: string }) {
  const { search } = useRouter();
  const { me, refresh } = useSession();
  const toast = useToast();
  const [job, setJob] = useState<JobDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    const load = () =>
      api<JobDTO>(`/api/jobs/${id}`)
        .then((j) => !closed && setJob(j))
        .catch((e) => !closed && setError(e instanceof ApiError && e.status === 404 ? "找不到這個工作。可能是在別的瀏覽器建立的，登入後再看看。" : errorMessage(e)));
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
    if (search.get("cancelled")) toast({ tone: "info", text: "付款沒有完成，可以回到新記錄重新選擇付款方式。" });
  }, [search, toast]);

  if (error) return <Shell><Empty art={<Moku state="error" size={110} decorative />} title="打不開這個工作" action={<Link to="/">回到新記錄</Link>}>{error}</Empty></Shell>;
  if (!job) return <Shell><div className="center-pad"><Spinner /></div></Shell>;

  const idx = ORDER.indexOf(job.status);
  const failed = job.status === "failed";
  const audioMs = job.uploads.filter((u) => u.kind === "audio").reduce((a, u) => a + (u.durationMs ?? 0), 0);

  return (
    <Shell>
      <div className="job-layout">
        <section className="job-stage" aria-live="polite">
          <Moku state={mokuFor(job.status)} size={150} />
          <h1 className="job-title">{failed ? "這次沒有完成" : job.status === "completed" ? "記錄排好了" : job.status === "awaiting_payment" ? "等待付款" : job.stageDetail ?? "處理中"}</h1>
          <p className="job-sub">
            {failed ? job.errorMessage : job.status === "completed" ? "可以打開預覽、下載離線檔或產生分享網址。" : job.status === "awaiting_payment" ? "付款完成後會自動開始。" : `錄音 ${formatDuration(audioMs)}。可以關掉這頁，回來時進度還在。`}
          </p>
          {job.status === "completed" && job.recordId && (
            <Link to={`/records/${job.recordId}`} className="btn btn-primary btn-lg" data-testid="open-record">
              <span>打開記錄</span>
              <IconArrowRight size={18} />
            </Link>
          )}
          {failed && (
            <div className="row">
              <Link to="/" className="btn btn-primary btn-md">
                <span>重新上傳</span>
              </Link>
              <Badge tone="sage" icon={<IconCheck size={14} />}>
                {job.paymentStatus === "refunded" ? "已全額退款" : "這次不收費"}
              </Badge>
            </div>
          )}
        </section>

        <ol className="stage-track" aria-label="處理進度">
          {STAGES.map((s) => {
            const sIdx = ORDER.indexOf(s.statuses[0]!);
            const state = failed ? (sIdx < idx || idx < 0 ? "done" : "todo") : sIdx < idx ? "done" : sIdx === idx ? (s.key === "done" ? "done" : "now") : "todo";
            return (
              <li key={s.key} className={`stage is-${state}`} aria-current={state === "now" ? "step" : undefined}>
                <span className="stage-dot">{state === "done" ? <IconCheck size={14} /> : null}</span>
                <span className="stage-label">{s.label}</span>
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
                <strong>原始音檔已刪除</strong>
                <span className="mono">{timeFmt.format(job.audioDeletedAt)}</span>
                <span className="muted">刪除後再次確認儲存空間裡沒有留下副本，記錄在稽核日誌。</span>
              </div>
            </div>
          )}
          {job.receipt && (
            <section aria-labelledby="receipt-title">
              <h2 id="receipt-title" className="section-title">
                收據
              </h2>
              <ReceiptLedger receipt={job.receipt} rate={me?.usdTwdRate ?? 32} paidVia={job.paymentMethod} />
            </section>
          )}
          {job.status === "awaiting_payment" && (
            <p className="alert alert-info">
              <IconAlert size={18} /> 如果付款視窗被關掉了，回到新記錄重新開始即可，這筆不會被收費。
            </p>
          )}
          <details className="event-log">
            <summary>處理紀錄（{job.events.length}）</summary>
            <ol>
              {job.events.map((e, i) => (
                <li key={i}>
                  <span className="mono">{new Date(e.createdAt).toLocaleTimeString("zh-TW")}</span> {e.message}
                </li>
              ))}
            </ol>
          </details>
          {job.status === "draft" && (
            <Button variant="secondary" onClick={() => api(`/api/jobs/${id}/cancel`, { method: "POST", json: {} }).then(() => toast({ tone: "success", text: "已取消並刪除上傳的檔案" }))}>
              取消這個工作
            </Button>
          )}
        </div>
      </div>
    </Shell>
  );
}
