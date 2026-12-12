import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { useI18n, type Locale } from "../lib/i18n";
import { formatUsd } from "../../shared/pricing";
import { IconGlobe, IconMoon, IconSun, IconWallet } from "./icons";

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

const darkQuery = () => window.matchMedia?.("(prefers-color-scheme: dark)");
/** the OS colour scheme, live: the sun/moon follows a system switch while the page is open */
function useSystemDark(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const q = darkQuery();
      q?.addEventListener("change", cb);
      return () => q?.removeEventListener("change", cb);
    },
    () => !!darkQuery()?.matches,
  );
}

/** One globe button; a small menu of the two languages (menuitemradio), arrows / Escape / outside click. */
function LangMenu() {
  const { locale, setLocale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const opts: { value: Locale; label: string; lang: string }[] = [
    { value: "zh-TW", label: t("lang.zh"), lang: "zh-Hant" },
    { value: "en", label: t("lang.en"), lang: "en" },
  ];
  const items = () => [...(root.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? [])];
  useEffect(() => {
    if (!open) return;
    (items().find((el) => el.getAttribute("aria-checked") === "true") ?? items()[0])?.focus();
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const close = (focusButton: boolean) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  };
  const onMenuKey = (e: KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "Tab") setOpen(false);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      list[(at + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      list[e.key === "Home" ? 0 : list.length - 1]?.focus();
    }
  };
  const current = opts.find((o) => o.value === locale)!;
  return (
    <div className="lang-menu" ref={root}>
      <button
        ref={button}
        type="button"
        className="icon-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="lang-menu-list"
        aria-label={`${t("lang.label")}: ${current.label}`}
        title={t("lang.label")}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        data-testid="lang-switch"
      >
        <IconGlobe />
      </button>
      {open && (
        <div id="lang-menu-list" className="lang-pop" role="menu" aria-label={t("lang.label")} onKeyDown={onMenuKey}>
          {opts.map((o) => (
            <button
              key={o.value}
              type="button"
              role="menuitemradio"
              aria-checked={locale === o.value}
              tabIndex={-1}
              lang={o.lang}
              className={`lang-item${locale === o.value ? " is-on" : ""}`}
              onClick={() => {
                setLocale(o.value);
                close(true);
              }}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Phase 23: a quiet pill while this session has jobs running and you're not on that job's page.
 * One job opens it; several open the library, where running jobs sit on top.
 */
function ActiveJobPill() {
  const { me, refresh } = useSession();
  const { path } = useRouter();
  const { t } = useI18n();
  const here = /^\/jobs\/([^/]+)/.exec(path)?.[1];
  const jobs = (me?.activeJobs ?? []).filter((j) => j.id !== here);
  const running = (me?.activeJobs?.length ?? 0) > 0;
  useEffect(() => {
    if (!running) return;
    const tick = () => document.visibilityState === "visible" && void refresh();
    const id = setInterval(tick, 15_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [running, refresh]);
  if (!jobs.length) return null;
  return (
    <Link to={jobs.length === 1 ? `/jobs/${jobs[0]!.id}` : "/library"} className="job-pill" data-testid="job-pill">
      <span className="job-pill-dot" aria-hidden="true" />
      <span>{t("jobPill.label", { n: jobs.length })}</span>
      <span className="job-pill-go">{t("jobPill.go")}</span>
    </Link>
  );
}

export function Shell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const { me } = useSession();
  const { path } = useRouter();
  const { t } = useI18n();
  const [theme, setTheme] = useTheme();
  const systemDark = useSystemDark();
  const dark = theme === "dark" || (theme === "system" && systemDark);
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
              {me.user.walletBalanceMicros > 0 && <span className="mono">{formatUsd(me.user.walletBalanceMicros)}</span>}
            </Link>
          ) : (
            <Link to={`/login?redirect=${encodeURIComponent(path)}`} className="topnav-link">
              {t("nav.login")}
            </Link>
          )}
          <LangMenu />
          <button className="icon-btn" onClick={() => setTheme(dark ? "light" : "dark")} aria-label={dark ? t("theme.toLight") : t("theme.toDark")} title={dark ? t("theme.toLight") : t("theme.toDark")}>
            {dark ? <IconSun /> : <IconMoon />}
          </button>
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        {children}
      </main>
      <ActiveJobPill />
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
