import { useEffect } from "react";
import { Shell } from "../components/Shell";
import { useI18n } from "../lib/i18n";
import { Link } from "../lib/router";
import { LEGAL, type LegalKind } from "../content/legal";

/** /pricing, /terms, /privacy: public, no sign-in, bilingual (Phase 15 §4). */
export function LegalPage({ kind }: { kind: LegalKind }) {
  const { locale, t } = useI18n();
  const doc = LEGAL[kind][locale === "en" ? "en" : "zh-TW"];
  useEffect(() => {
    document.title = `${doc.title} · Inkspool ${t("meta.brandZh")}`;
  }, [doc.title, t]);
  return (
    <Shell>
      <article className="legal" data-testid={`legal-${kind}`}>
        <h1>{doc.title}</h1>
        <p className="legal-lede">{doc.lede}</p>
        <p className="legal-updated">{doc.updated}</p>
        {doc.sections.map((s) => {
          const bullets = s.body.filter((b) => b.startsWith("- "));
          const paras = s.body.filter((b) => !b.startsWith("- "));
          return (
            <section key={s.heading}>
              <h2>{s.heading}</h2>
              {bullets.length > 0 && (
                <ul>
                  {bullets.map((b) => (
                    <li key={b}>{b.slice(2)}</li>
                  ))}
                </ul>
              )}
              {paras.map((p) => (
                <p key={p}>{p}</p>
              ))}
              {s.table && (
                <table className="legal-table">
                  <thead>
                    <tr>
                      <th scope="col">{s.table.head[0]}</th>
                      <th scope="col">{s.table.head[1]}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.table.rows.map(([a, b]) => (
                      <tr key={a}>
                        <td>{a}</td>
                        <td className="num">{b}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          );
        })}
        <nav className="legal-nav" aria-label={t("legal.navAria")}>
          {(["pricing", "terms", "privacy"] as const)
            .filter((k) => k !== kind)
            .map((k) => (
              <Link key={k} to={`/${k}`}>
                {t(`legal.link.${k}`)}
              </Link>
            ))}
        </nav>
      </article>
    </Shell>
  );
}
