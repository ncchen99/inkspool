import { useEffect, useState, type ReactNode } from "react";
import { Link, useRouter } from "../lib/router";
import { useSession } from "../lib/session";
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
    if (theme === "system") {
      delete root.dataset.theme;
      try {
        localStorage.removeItem("inkspool-theme");
      } catch {
        /* private mode */
      }
    } else {
      root.dataset.theme = theme;
      try {
        localStorage.setItem("inkspool-theme", theme);
      } catch {
        /* private mode */
      }
    }
  }, [theme]);
  return [theme, setTheme];
}

export function Wordmark() {
  return (
    <span className="wordmark">
      <span className="wordmark-latin">
        Inkspo<span className="wordmark-reel" aria-hidden="true" />l
      </span>
      <span className="wordmark-cjk">墨軸</span>
      <span className="sr-only">Inkspool 墨軸</span>
    </span>
  );
}

export function Shell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const { me } = useSession();
  const { path } = useRouter();
  const [theme, setTheme] = useTheme();
  const dark = theme === "dark" || (theme === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const nav = [
    { to: "/", label: "新記錄" },
    { to: "/library", label: "記錄庫" },
  ];
  return (
    <div className={`shell${wide ? " shell-wide" : ""}`}>
      <a className="skip-link" href="#main">
        跳到主要內容
      </a>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="墨軸 Inkspool 首頁">
          <Wordmark />
        </Link>
        <nav className="topnav" aria-label="主要導覽">
          {nav.map((n) => (
            <Link key={n.to} to={n.to} className={`topnav-link${(n.to === "/" ? path === "/" : path.startsWith(n.to)) ? " is-active" : ""}`} aria-current={(n.to === "/" ? path === "/" : path.startsWith(n.to)) ? "page" : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="topbar-end">
          {me?.user ? (
            <Link to="/wallet" className={`wallet-chip${path.startsWith("/wallet") ? " is-active" : ""}`} aria-label={`錢包，餘額 ${formatUsd(me.user.walletBalanceMicros)}`}>
              <IconWallet size={18} />
              <span className="mono">{formatUsd(me.user.walletBalanceMicros)}</span>
            </Link>
          ) : (
            <Link to={`/login?redirect=${encodeURIComponent(path)}`} className="topnav-link">
              登入
            </Link>
          )}
          <button className="icon-btn" onClick={() => setTheme(dark ? "light" : "dark")} aria-label={dark ? "切換成淺色" : "切換成深色"} title={dark ? "淺色" : "深色"}>
            {dark ? <IconSun /> : <IconMoon />}
          </button>
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        {children}
      </main>
      <footer className="colophon">
        <span>墨軸 Inkspool・原始錄音處理完立即刪除・你的記錄屬於你</span>
        {me?.mock && <span className="badge badge-amber">測試模式：外部服務皆為模擬</span>}
      </footer>
    </div>
  );
}
