import { useEffect, useState } from "react";
import { Badge, Drawer, Spinner } from "./ui";
import { api, errorText } from "../lib/api";
import { useI18n } from "../lib/i18n";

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
}

const ts = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export function ReportDrawer({ recordId, open, onClose }: { recordId: string; open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"high" | "all">("high");
  useEffect(() => {
    if (!open || report) return;
    api<Report>(`/api/records/${recordId}/report`).then(setReport).catch((e) => setError(errorText(e, t)));
  }, [open, recordId, report, t]);
  const items = report?.items.filter((i) => filter === "all" || i.severity === "high") ?? [];
  return (
    <Drawer open={open} onClose={onClose} title={t("report.title")} width={480}>
      {error && <p className="alert alert-danger">{error}</p>}
      {!report && !error && <Spinner />}
      {report && (
        <div className="stack">
          {report.skippedReason ? (
            <p className="alert">{report.skippedReason}</p>
          ) : (
            <dl className="report-stats">
              <div>
                <dt>{t("report.agreement")}</dt>
                <dd className="mono">{((report.agreement ?? 0) * 100).toFixed(1)}%</dd>
              </div>
              <div>
                <dt>{t("report.toCheck")}</dt>
                <dd className="mono">{report.counts.high}</dd>
              </div>
              <div>
                <dt>{t("report.other")}</dt>
                <dd className="mono">{report.counts.medium + report.counts.low}</dd>
              </div>
            </dl>
          )}
          <p className="muted small">{t("report.explain")}</p>
          {report.items.length > 0 && (
            <div className="row">
              <button className={`chip-btn${filter === "high" ? " is-on" : ""}`} onClick={() => setFilter("high")}>
                {t("report.filterHigh", { n: report.counts.high })}
              </button>
              <button className={`chip-btn${filter === "all" ? " is-on" : ""}`} onClick={() => setFilter("all")}>
                {t("report.filterAll", { n: report.items.length })}
              </button>
            </div>
          )}
          <ol className="report-list">
            {items.map((i) => (
              <li key={i.id}>
                <div className="report-row-head">
                  <span className="mono">{ts(i.startMs)}</span>
                  <Badge tone={i.severity === "high" ? "amber" : "ink"}>{t(`report.cat.${i.category}`)}</Badge>
                  {i.inDecision && <Badge tone="vermilion">{t("report.decision")}</Badge>}
                </div>
                <div className="report-compare">
                  <span>
                    <small>{t("report.primary")}</small>
                    {i.primary || t("report.none")}
                  </span>
                  <span>
                    <small>{t("report.secondary")}</small>
                    {i.secondary || t("report.missing")}
                  </span>
                </div>
                <p className="report-context">{i.context}</p>
              </li>
            ))}
          </ol>
          {report.items.length === 0 && !report.skippedReason && <p className="muted">{t("report.clean")}</p>}
        </div>
      )}
    </Drawer>
  );
}
