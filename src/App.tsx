import { RouterProvider, match, useRouter, Link } from "./lib/router";
import { SessionProvider } from "./lib/session";
import { I18nProvider, useI18n } from "./lib/i18n";
import { ToastProvider, Empty } from "./components/ui";
import { Shell } from "./components/Shell";
import { Moku } from "./components/mascot/Moku";
import { Spinner } from "./components/ui";
import { Studio } from "./pages/Studio";
import { lazy, Suspense, useEffect } from "react";
import { LazyMotion } from "motion/react";

// motion features (springs, presence, layout) load after first paint; m.* components animate once they arrive
const motionFeatures = () => import("./lib/motionFeatures").then((m) => m.default);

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

/** /showcase/<slug> without the trailing slash: hand over to the static, sandboxed record. */
function ShowcaseRedirect({ slug }: { slug: string }) {
  useEffect(() => {
    if (/^[a-z0-9-]{1,40}$/.test(slug)) window.location.replace(`/showcase/${slug}/`);
  }, [slug]);
  return <RouteFallback />;
}

function Routes() {
  const { path } = useRouter();
  usePrefetchRoutes();
  if (path === "/") return <Studio />;
  const sc = match("/showcase/:slug", path);
  if (sc) return <ShowcaseRedirect slug={sc.slug!} />;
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
            <LazyMotion features={motionFeatures} strict>
              <Suspense fallback={<RouteFallback />}>
                <Routes />
              </Suspense>
            </LazyMotion>
          </ToastProvider>
        </SessionProvider>
      </RouterProvider>
    </I18nProvider>
  );
}
