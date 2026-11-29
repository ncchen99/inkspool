import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { MeDTO } from "../../shared/types";
import { fetchMe } from "./api";

interface SessionState {
  me: MeDTO | null;
  error: string | null;
  refresh: () => Promise<MeDTO | null>;
}

const Ctx = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      const m = await fetchMe();
      setMe(m);
      setError(null);
      return m;
    } catch (e) {
      setError(e instanceof Error ? e.message : "無法連線");
      return null;
    }
  }, []);
  useEffect(() => {
    let alive = true;
    fetchMe()
      .then((m) => alive && setMe(m))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : "無法連線"));
    return () => {
      alive = false;
    };
  }, []);
  return <Ctx.Provider value={{ me, error, refresh }}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}
