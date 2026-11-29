import { RouterProvider, match, useRouter, Link } from "./lib/router";
import { SessionProvider } from "./lib/session";
import { ToastProvider, Empty } from "./components/ui";
import { Shell } from "./components/Shell";
import { Moku } from "./components/mascot/Moku";
import { Studio } from "./pages/Studio";
import { JobPage } from "./pages/Job";
import { RecordPage } from "./pages/Record";
import { RecordEditor } from "./pages/RecordEditor";
import { Library } from "./pages/Library";
import { Wallet } from "./pages/Wallet";
import { Login } from "./pages/Login";

function Routes() {
  const { path } = useRouter();
  if (path === "/") return <Studio />;
  let m = match("/jobs/:id", path);
  if (m) return <JobPage key={m.id} id={m.id!} />;
  m = match("/records/:id", path);
  if (m) return <RecordPage key={m.id} id={m.id!} editor={(r, set, slots) => <RecordEditor record={r} onRecordChange={set} slots={slots} />} />;
  if (path === "/library") return <Library />;
  if (path === "/wallet") return <Wallet />;
  if (path === "/login") return <Login />;
  return (
    <Shell>
      <Empty art={<Moku state="error" size={110} decorative />} title="找不到這頁" action={<Link to="/">回到墨軸首頁</Link>}>
        網址可能打錯了，或這頁已經移走。
      </Empty>
    </Shell>
  );
}

export function App() {
  return (
    <RouterProvider>
      <SessionProvider>
        <ToastProvider>
          <Routes />
        </ToastProvider>
      </SessionProvider>
    </RouterProvider>
  );
}
