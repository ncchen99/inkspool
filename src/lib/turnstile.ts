/**
 * Cloudflare Turnstile, only when the server announces a site key (features.turnstileSiteKey).
 * Without one this module is never touched, so local dev, E2E and deployments without keys behave
 * exactly as before. The widget mounts inline above the Start button in "interaction-only"
 * appearance: most visitors never see it; when Cloudflare wants a tap, an inline prompt guides them.
 */
export type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id: string) => void;
};

export type TurnstileState = "loading" | "ready" | "interactive" | "error";
export type TurnstileErrorKind = "load_failed" | "timeout" | "failed" | "expired";

export class TurnstileError extends Error {
  constructor(
    readonly kind: TurnstileErrorKind,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "TurnstileError";
  }
}

export interface TurnstileWidget {
  /** Wait for a valid single-use token. Resolves immediately if ready; retries if previously failed or consumed. */
  getToken: (timeoutMs?: number) => Promise<string>;
  /** Reset the widget to mint a fresh single-use token (e.g. after a failed /start). */
  reset: () => void;
  /** Tear down the widget and reject any pending waiter. */
  destroy: () => void;
}

export interface MountTurnstileOptions {
  siteKey: string;
  lang: string;
  onState?: (state: TurnstileState, error?: TurnstileError) => void;
  /** Maximum transient error-callback events to let Turnstile auto-retry before failing (default 2). */
  maxAutoRetries?: number;
  /** Script load timeout in ms (default 20_000). */
  loadTimeoutMs?: number;
}

const ONLOAD_CALLBACK = "__inkspoolTurnstileOnLoad";
const SCRIPT = `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=${ONLOAD_CALLBACK}`;
const DEFAULT_LOAD_TIMEOUT_MS = 20_000;
const POST_ONLOAD_GRACE_MS = 3_000;
const DEFAULT_TOKEN_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_AUTO_RETRIES = 2;
const RETRY_INTERVAL_MS = 2_000;

/** Configuration / domain errors that auto-retrying cannot resolve. */
const NON_RECOVERABLE_CODES = new Set(["110100", "110110", "110200", "110420", "110430"]);

function isNonRecoverableError(code: string | undefined): boolean {
  if (!code) return false;
  return NON_RECOVERABLE_CODES.has(code) || /^400\d{3}$/.test(code);
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
    [ONLOAD_CALLBACK]?: () => void;
  }
}

let loading: Promise<TurnstileApi> | null = null;

/** Load Cloudflare Turnstile via the official `?render=explicit&onload=...` contract. */
export function loadTurnstile(timeoutMs = DEFAULT_LOAD_TIMEOUT_MS): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const s = document.createElement("script");

    const cleanup = () => {
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      delete window[ONLOAD_CALLBACK];
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      s.remove();
      loading = null;
      reject(new TurnstileError("load_failed", message));
    };

    const succeed = () => {
      if (settled) return;
      if (!window.turnstile) {
        fail("turnstile unavailable");
        return;
      }
      settled = true;
      cleanup();
      loading = null;
      resolve(window.turnstile);
    };

    const timer = setTimeout(() => fail("turnstile load timeout"), timeoutMs);
    window[ONLOAD_CALLBACK] = () => succeed();

    s.src = SCRIPT;
    s.async = true;
    s.onload = () => {
      if (settled) return;
      if (window.turnstile) {
        succeed();
        return;
      }
      graceTimer = setTimeout(() => (window.turnstile ? succeed() : fail("turnstile unavailable")), POST_ONLOAD_GRACE_MS);
    };
    s.onerror = () => fail("turnstile script failed to load");
    document.head.appendChild(s);
  });
  return loading;
}

interface Waiter {
  resolve: (token: string) => void;
  reject: (err: TurnstileError) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Mount a Turnstile widget inside `container` and preload a token in the background.
 * Keeps the widget alive across transient mobile errors so Cloudflare's built-in auto-retry
 * and interactive fallback can complete instead of being torn down on the first error event.
 */
export function mountTurnstile(container: HTMLElement, opts: MountTurnstileOptions): TurnstileWidget {
  let destroyed = false;
  let api: TurnstileApi | null = null;
  let widgetId = "";
  let token: string | null = null;
  let state: TurnstileState = "loading";
  let errorAttempts = 0;
  let initPromise: Promise<void> | null = null;
  const waiters = new Set<Waiter>();

  const setState = (next: TurnstileState, err?: TurnstileError) => {
    state = next;
    if (!destroyed) opts.onState?.(next, err);
  };

  const rejectAllWaiters = (err: TurnstileError) => {
    for (const w of waiters) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    waiters.clear();
  };

  const deliverToken = (tok: string) => {
    const first = waiters.values().next().value as Waiter | undefined;
    if (first) {
      waiters.delete(first);
      clearTimeout(first.timer);
      token = null;
      setState("ready");
      first.resolve(tok);
      // Tokens are single-use: if another caller is still queued, mint a fresh one immediately.
      if (waiters.size > 0) reset();
      return;
    }
    token = tok;
    setState("ready");
  };

  const renderWidget = (loaded: TurnstileApi) => {
    api = loaded;
    errorAttempts = 0;
    token = null;
    setState("loading");
    widgetId = loaded.render(container, {
      sitekey: opts.siteKey,
      action: "free_start",
      appearance: "interaction-only",
      language: opts.lang === "en" ? "en" : "zh-tw",
      retry: "auto",
      "retry-interval": RETRY_INTERVAL_MS,
      "refresh-expired": "manual",
      callback: (tok: string) => {
        if (destroyed) return;
        errorAttempts = 0;
        deliverToken(tok);
      },
      "before-interactive-callback": () => {
        if (destroyed) return;
        setState("interactive");
      },
      "after-interactive-callback": () => {
        if (destroyed) return;
        if (state === "interactive") setState(token ? "ready" : "loading");
      },
      "error-callback": (rawCode?: string | number) => {
        if (destroyed) return true;
        const code = rawCode != null ? String(rawCode) : undefined;
        errorAttempts += 1;
        const maxRetries = opts.maxAutoRetries ?? DEFAULT_MAX_AUTO_RETRIES;
        if (!isNonRecoverableError(code) && errorAttempts <= maxRetries) {
          console.warn("[turnstile] transient error, allowing auto-retry", { code, attempt: errorAttempts, maxRetries });
          return false;
        }
        console.warn("[turnstile] verification failed", { code, attempts: errorAttempts });
        token = null;
        const err = new TurnstileError("failed", code ? `turnstile failed (${code})` : "turnstile failed", code);
        setState("error", err);
        rejectAllWaiters(err);
        return true;
      },
      "expired-callback": () => {
        if (destroyed) return;
        token = null;
        errorAttempts = 0;
        setState("loading");
        if (api && widgetId) {
          try {
            api.reset(widgetId);
          } catch (e) {
            console.warn("[turnstile] reset after expiry failed", e);
          }
        }
      },
    });
  };

  const ensureInitialized = (): Promise<void> => {
    if (destroyed) return Promise.reject(new TurnstileError("failed", "turnstile destroyed"));
    if (widgetId) return Promise.resolve();
    initPromise ??= loadTurnstile(opts.loadTimeoutMs)
      .then((loaded) => {
        if (destroyed) return;
        renderWidget(loaded);
      })
      .catch((err: unknown) => {
        initPromise = null;
        const te = err instanceof TurnstileError ? err : new TurnstileError("load_failed", err instanceof Error ? err.message : "turnstile unavailable");
        console.warn("[turnstile] load failed", { kind: te.kind, message: te.message });
        setState("error", te);
        rejectAllWaiters(te);
        throw te;
      });
    return initPromise;
  };

  const reset = () => {
    if (destroyed) return;
    token = null;
    errorAttempts = 0;
    if (api && widgetId) {
      setState("loading");
      try {
        api.reset(widgetId);
        return;
      } catch (e) {
        console.warn("[turnstile] reset failed, re-rendering", e);
        try {
          api.remove(widgetId);
        } catch {
          /* ignore */
        }
        widgetId = "";
      }
    }
    initPromise = null;
    void ensureInitialized().catch(() => undefined);
  };

  const getToken = async (timeoutMs = DEFAULT_TOKEN_TIMEOUT_MS): Promise<string> => {
    if (destroyed) throw new TurnstileError("failed", "turnstile destroyed");
    if (token) {
      const tok = token;
      token = null;
      return tok;
    }
    if (state === "error") {
      if (api && widgetId) {
        reset();
      } else {
        initPromise = null;
        await ensureInitialized();
      }
    } else if (!widgetId) {
      await ensureInitialized();
    } else if (state === "ready") {
      // Token was already consumed earlier; mint a fresh one.
      reset();
    }
    if (destroyed) throw new TurnstileError("failed", "turnstile destroyed");
    if (token) {
      const tok = token;
      token = null;
      return tok;
    }
    return await new Promise<string>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          waiters.delete(waiter);
          reject(new TurnstileError("timeout", "turnstile timeout"));
        }, timeoutMs),
      };
      waiters.add(waiter);
    });
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    rejectAllWaiters(new TurnstileError("failed", "turnstile destroyed"));
    if (api && widgetId) {
      try {
        api.remove(widgetId);
      } catch {
        /* ignore */
      }
    }
    widgetId = "";
    token = null;
    api = null;
    initPromise = null;
  };

  void ensureInitialized().catch(() => undefined);
  return { getToken, reset, destroy };
}
