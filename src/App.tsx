import { RouterProvider, match, useRouter, Link } from "./lib/router";
import { SessionProvider } from "./lib/session";
import { I18nProvider, useI18n } from "./lib/i18n";
import { ToastProvider, Empty } from "./components/ui";
import { Shell } from "./components/Shell";
import { Moku } from "./components/mascot/Moku";
import { Spinner } from "./components/ui";
import { Studio } from "./pages/Studio";
import { lazy, Suspense, useEffect } from "react";

// The studio is the landing page and ships in the entry chunk; every other route is split out
// and prefetched when the browser is idle, so first visits download only what the studio needs.
const loaders = {
  job: () => import("./pages/Job"),
  record: () => import("./pages/Record"),
  editor: () => import("./pages/RecordEditor"),
  library: () => import("./pages/Library"),
  wallet: () => import("./pages/Wallet"),
  login: () => import("./pages/Login"),
  legal: () => import("./pages/Legal"),
};
const JobPage = lazy(() => loaders.job().then((m) => ({ default: m.JobPage })));
const RecordPage = lazy(() => loaders.record().then((m) => ({ default: m.RecordPage })));
const RecordEditor = lazy(() => loaders.editor().then((m) => ({ default: m.RecordEditor })));
const Library = lazy(() => loaders.library().then((m) => ({ default: m.Library })));
const Wallet = lazy(() => loaders.wallet().then((m) => ({ default: m.Wallet })));
const Login = lazy(() => loaders.login().then((m) => ({ default: m.Login })));
const LegalPage = lazy(() => loaders.legal().then((m) => ({ default: m.LegalPage })));

function RouteFallback() {
  return (
    <Shell>
      <div className="center-pad">
        <Spinner />
      </div>
    </Shell>
  );
}

function usePrefetchRoutes() {
  useEffect(() => {
    const idle = (cb: () => void) => ("requestIdleCallback" in window ? window.requestIdleCallback(cb, { timeout: 4000 }) : setTimeout(cb, 1500));
    idle(() => {
      for (const load of Object.values(loaders)) void load().catch(() => undefined);
    });
  }, []);
}

function NotFound() {
  const { t } = useI18n();
  return (
    <Shell>
      <Empty art={<Moku state="error" size={110} decorative />} title={t("notFound.title")} action={<Link to="/">{t("notFound.back")}</Link>}>
        {t("notFound.body")}
      </Empty>
    </Shell>
  );
}

function Routes() {
  const { path } = useRouter();
  usePrefetchRoutes();
  if (path === "/") return <Studio />;
  let m = match("/jobs/:id", path);
  if (m) return <JobPage key={m.id} id={m.id!} />;
  m = match("/records/:id", path);
  if (m) return <RecordPage key={m.id} id={m.id!} editor={(r, set, slots) => <RecordEditor record={r} onRecordChange={set} slots={slots} />} />;
  if (path === "/library") return <Library />;
  if (path === "/wallet") return <Wallet />;
  if (path === "/login") return <Login />;
  if (path === "/pricing" || path === "/terms" || path === "/privacy") return <LegalPage kind={path.slice(1) as "pricing" | "terms" | "privacy"} />;
  return <NotFound />;
}

export function App() {
  return (
    <I18nProvider>
      <RouterProvider>
        <SessionProvider>
          <ToastProvider>
            <Suspense fallback={<RouteFallback />}>
              <Routes />
            </Suspense>
          </ToastProvider>
        </SessionProvider>
      </RouterProvider>
    </I18nProvider>
  );
}
