import { useEffect, useState, type ReactNode } from "react";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { useI18n, type Locale } from "../lib/i18n";
import { formatUsd } from "../../shared/pricing";
import { IconMoon, IconSun, IconWallet } from "./icons";

type Theme = "light" | "dark" | "system";

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const t = localStorage.getItem("inkspool-theme");
      return t === "light" || t === "dark" ? t : "system";
    } catch {
      return "system";
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    try {
      if (theme === "system") {
        delete root.dataset.theme;
        localStorage.removeItem("inkspool-theme");
      } else {
        root.dataset.theme = theme;
        localStorage.setItem("inkspool-theme", theme);
      }
    } catch {
      /* private mode */
    }
  }, [theme]);
  return [theme, setTheme];
}

export function Wordmark() {
  const { t } = useI18n();
  return (
    <span className="wordmark" aria-hidden="true">
      <img className="wordmark-mark" src="/favicon.svg" alt="" width={28} height={28} />
      <span className="wordmark-latin">Inkspool</span>
      <span className="wordmark-cjk" lang="zh-Hant">
        {t("meta.brandZh")}
      </span>
    </span>
  );
}

function LangSwitch() {
  const { locale, setLocale, t } = useI18n();
  const opts: { value: Locale; label: string }[] = [
    { value: "zh-TW", label: t("lang.zh") },
    { value: "en", label: t("lang.en") },
  ];
  return (
    <div className="lang-switch" role="radiogroup" aria-label={t("lang.label")} data-testid="lang-switch">
      {opts.map((o) => (
        <button key={o.value} role="radio" aria-checked={locale === o.value} className={locale === o.value ? "is-on" : ""} onClick={() => setLocale(o.value)} lang={o.value === "zh-TW" ? "zh-Hant" : "en"}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Shell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const { me } = useSession();
  const { path } = useRouter();
  const { t } = useI18n();
  const [theme, setTheme] = useTheme();
  const dark = theme === "dark" || (theme === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const nav = [
    { to: "/", label: t("nav.new") },
    { to: "/library", label: t("nav.library") },
  ];
  useEffect(() => {
    document.title = t("meta.docTitle");
  }, [t]);
  return (
    <div className={`shell${wide ? " shell-wide" : ""}`}>
      <a className="skip-link" href="#main">
        {t("nav.skip")}
      </a>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Inkspool">
          <Wordmark />
        </Link>
        <nav className="topnav" aria-label={t("nav.main")}>
          {nav.map((n) => {
            const active = n.to === "/" ? path === "/" : path.startsWith(n.to);
            return (
              <Link key={n.to} to={n.to} className={`topnav-link${active ? " is-active" : ""}${n.to === "/" ? " topnav-home" : ""}`} aria-current={active ? "page" : undefined}>
                {n.label}
              </Link>
            );
          })}
        </nav>
        <div className="topbar-end">
          {me?.user ? (
            <Link to="/wallet" className={`wallet-chip${path.startsWith("/wallet") ? " is-active" : ""}`} aria-label={t("nav.walletAria", { amount: formatUsd(me.user.walletBalanceMicros) })}>
              <IconWallet size={18} />
              <span className="mono">{formatUsd(me.user.walletBalanceMicros)}</span>
            </Link>
          ) : (
            <Link to={`/login?redirect=${encodeURIComponent(path)}`} className="topnav-link">
              {t("nav.login")}
            </Link>
          )}
          <LangSwitch />
          <button className="icon-btn" onClick={() => setTheme(dark ? "light" : "dark")} aria-label={dark ? t("theme.toLight") : t("theme.toDark")} title={dark ? t("theme.toLight") : t("theme.toDark")}>
            {dark ? <IconSun /> : <IconMoon />}
          </button>
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        {children}
      </main>
      <footer className="colophon" data-testid="site-footer">
        <div className="colophon-left">
          <p className="colophon-brand">
            <img src="/favicon.svg" alt="" width={18} height={18} />
            <span>
              Inkspool <span lang="zh-Hant">{t("meta.brandZh")}</span>
            </span>
          </p>
          <address className="colophon-contact">
            <span>
              {t("footer.support")} <a href="mailto:support@inkspool.app">support@inkspool.app</a>
            </span>
            <span>
              {t("footer.billing")} <a href="mailto:billing@inkspool.app">billing@inkspool.app</a>
            </span>
            <span>{t("footer.hours")}</span>
            <span>{t("footer.reply")}</span>
          </address>
        </div>
        <div className="colophon-right">
          <nav className="colophon-links" aria-label={t("legal.navAria")}>
            <Link to="/pricing">{t("footer.pricing")}</Link>
            <Link to="/terms">{t("footer.terms")}</Link>
            <Link to="/privacy">{t("footer.privacy")}</Link>
          </nav>
          <span className="colophon-copy">© 2026 Inkspool</span>
          {me?.mock && <span className="badge badge-amber">{t("footer.mock")}</span>}
        </div>
      </footer>
    </div>
  );
}
