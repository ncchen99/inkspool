/**
 * Cloudflare Turnstile, only when the server announces a site key (features.turnstileSiteKey).
 * Without one this module is never touched, so local dev, E2E and deployments without keys behave
 * exactly as before. The widget runs in "interaction-only" appearance: most visitors never see it;
 * when Cloudflare wants a click, a small panel appears at the bottom of the screen.
 */
type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  remove: (id: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile unavailable")));
    s.onerror = () => {
      loading = null;
      reject(new Error("turnstile unavailable"));
    };
    document.head.appendChild(s);
  });
  return loading;
}

/** One fresh token per start. Rejects after two minutes without a result. */
export async function turnstileToken(siteKey: string, lang: string): Promise<string> {
  const api = await loadTurnstile();
  const host = document.createElement("div");
  host.setAttribute("data-testid", "turnstile");
  host.style.cssText = "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:1000";
  document.body.appendChild(host);
  let widget = "";
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("turnstile timeout")), 120_000);
      widget = api.render(host, {
        sitekey: siteKey,
        action: "free_start",
        appearance: "interaction-only",
        language: lang === "en" ? "en" : "zh-tw",
        callback: (token: string) => {
          clearTimeout(timer);
          resolve(token);
        },
        "error-callback": () => {
          clearTimeout(timer);
          reject(new Error("turnstile failed"));
        },
        "expired-callback": () => {
          clearTimeout(timer);
          reject(new Error("turnstile expired"));
        },
      });
    });
  } finally {
    if (widget) api.remove(widget);
    host.remove();
  }
}
