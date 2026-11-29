import { useEffect, useState } from "react";
import { Badge, Drawer, Spinner } from "./ui";
import { api, errorMessage } from "../lib/api";

interface Item {
  id: string;
  startMs: number;
  category: "number" | "term" | "name" | "english" | "omission" | "wording" | "uncovered";
  severity: "high" | "medium" | "low";
  primary: string;
  secondary: string;
  context: string;
  inDecision: boolean;
}
interface Report {
  agreement: number | null;
  coverage: number | null;
  items: Item[];
  counts: { high: number; medium: number; low: number };
  skippedReason: string | null;
  glossary: { term: string; primaryCount: number; secondaryCount: number }[];
}

const CAT: Record<Item["category"], string> = { number: "數字", term: "專有名詞", name: "人名", english: "英文", omission: "漏句", wording: "用字", uncovered: "對照缺段" };
const ts = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export function ReportDrawer({ recordId, open, onClose }: { recordId: string; open: boolean; onClose: () => void }) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"high" | "all">("high");
  useEffect(() => {
    if (!open || report) return;
    api<Report>(`/api/records/${recordId}/report`).then(setReport).catch((e) => setError(errorMessage(e)));
  }, [open, recordId, report]);
  const items = report?.items.filter((i) => filter === "all" || i.severity === "high") ?? [];
  return (
    <Drawer open={open} onClose={onClose} title="比對與查證" width={480}>
      {error && <p className="alert alert-danger">{error}</p>}
      {!report && !error && <Spinner />}
      {report && (
        <div className="stack">
          {report.skippedReason ? (
            <p className="alert">{report.skippedReason}</p>
          ) : (
            <dl className="report-stats">
              <div>
                <dt>一致率</dt>
                <dd className="mono">{((report.agreement ?? 0) * 100).toFixed(1)}%</dd>
              </div>
              <div>
                <dt>需要確認</dt>
                <dd className="mono">{report.counts.high}</dd>
              </div>
              <div>
                <dt>其他差異</dt>
                <dd className="mono">{report.counts.medium + report.counts.low}</dd>
              </div>
            </dl>
          )}
          <p className="muted small">兩個轉錄引擎聽到不一樣的地方。記錄是照主引擎寫的；數字、人名、專有名詞不一致時，請對照錄音或與會者確認。</p>
          {report.items.length > 0 && (
            <div className="row">
              <button className={`chip-btn${filter === "high" ? " is-on" : ""}`} onClick={() => setFilter("high")}>
                需要確認（{report.counts.high}）
              </button>
              <button className={`chip-btn${filter === "all" ? " is-on" : ""}`} onClick={() => setFilter("all")}>
                全部（{report.items.length}）
              </button>
            </div>
          )}
          <ol className="report-list">
            {items.map((i) => (
              <li key={i.id}>
                <div className="report-row-head">
                  <span className="mono">{ts(i.startMs)}</span>
                  <Badge tone={i.severity === "high" ? "amber" : "ink"}>{CAT[i.category]}</Badge>
                  {i.inDecision && <Badge tone="vermilion">決策段</Badge>}
                </div>
                <div className="report-compare">
                  <span>
                    <small>主轉錄</small>
                    {i.primary || "（無）"}
                  </span>
                  <span>
                    <small>對照轉錄</small>
                    {i.secondary || "（沒有這段）"}
                  </span>
                </div>
                <p className="report-context">{i.context}</p>
              </li>
            ))}
          </ol>
          {report.items.length === 0 && !report.skippedReason && <p className="muted">兩份逐字稿沒有需要確認的差異。</p>}
        </div>
      )}
    </Drawer>
  );
}
