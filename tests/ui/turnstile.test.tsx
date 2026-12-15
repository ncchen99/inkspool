import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTurnstile, mountTurnstile, TurnstileError, type TurnstileApi, type TurnstileState } from "../../src/lib/turnstile";

type RenderOpts = {
  sitekey: string;
  action: string;
  appearance: string;
  language: string;
  retry: string;
  "retry-interval": number;
  "refresh-expired": string;
  callback: (token: string) => void;
  "before-interactive-callback": () => void;
  "after-interactive-callback": () => void;
  "error-callback": (code?: string | number) => boolean;
  "expired-callback": () => void;
};

function mockTurnstileApi() {
  let nextId = 1;
  let lastOpts: RenderOpts | null = null;
  const reset = vi.fn();
  const remove = vi.fn();
  const render = vi.fn((_el: HTMLElement, opts: Record<string, unknown>) => {
    lastOpts = opts as unknown as RenderOpts;
    return `widget-${nextId++}`;
  });
  const api: TurnstileApi = { render, reset, remove };
  return { api, render, reset, remove, get opts() { return lastOpts!; } };
}

describe("Turnstile client loader and inline widget lifecycle", () => {
  beforeEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    delete window.turnstile;
    delete window.__inkspoolTurnstileOnLoad;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete window.turnstile;
    delete window.__inkspoolTurnstileOnLoad;
  });

  it("loads api.js with ?render=explicit&onload=... and recovers cleanly after a load error", async () => {
    const first = loadTurnstile();
    const s1 = document.head.querySelector("script")!;
    expect(s1.src).toBe("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__inkspoolTurnstileOnLoad");
    expect(typeof window.__inkspoolTurnstileOnLoad).toBe("function");

    s1.onerror?.(new Event("error"));
    await expect(first).rejects.toMatchObject({ name: "TurnstileError", kind: "load_failed" });
    expect(document.head.querySelector("script")).toBeNull();

    // Subsequent attempt retries cleanly and resolves via the official onload callback.
    const mock = mockTurnstileApi();
    const second = loadTurnstile();
    const s2 = document.head.querySelector("script")!;
    expect(s2).not.toBeNull();
    window.turnstile = mock.api;
    window.__inkspoolTurnstileOnLoad?.();
    await expect(second).resolves.toBe(mock.api);
    expect(window.__inkspoolTurnstileOnLoad).toBeUndefined();
  });

  it("resets loading state on load timeout so a later attempt can succeed", async () => {
    vi.useFakeTimers();
    const first = loadTurnstile(500);
    const rejection = expect(first).rejects.toMatchObject({ name: "TurnstileError", kind: "load_failed" });
    await vi.advanceTimersByTimeAsync(500);
    await rejection;
    expect(document.head.querySelector("script")).toBeNull();

    const mock = mockTurnstileApi();
    window.turnstile = mock.api;
    await expect(loadTurnstile(500)).resolves.toBe(mock.api);
  });

  it("preloads a token, serves it immediately on getToken, and resets for a fresh single-use token on second request", async () => {
    const mock = mockTurnstileApi();
    window.turnstile = mock.api;
    const host = document.createElement("div");
    const states: TurnstileState[] = [];
    const widget = mountTurnstile(host, { siteKey: "site-1", lang: "zh-TW", onState: (s) => states.push(s) });

    await Promise.resolve();
    expect(mock.render).toHaveBeenCalledTimes(1);
    expect(mock.opts.appearance).toBe("interaction-only");
    expect(mock.opts.action).toBe("free_start");
    expect(mock.opts.language).toBe("zh-tw");
    expect(mock.opts.retry).toBe("auto");
    expect(mock.opts["refresh-expired"]).toBe("manual");

    mock.opts.callback("tok-1");
    expect(states.at(-1)).toBe("ready");
    await expect(widget.getToken()).resolves.toBe("tok-1");

    // Asking for another token automatically resets because Turnstile tokens are single-use.
    const second = widget.getToken();
    expect(mock.reset).toHaveBeenCalledWith("widget-1");
    mock.opts.callback("tok-2");
    await expect(second).resolves.toBe("tok-2");

    widget.destroy();
    expect(mock.remove).toHaveBeenCalledWith("widget-1");
  });

  it("keeps the widget alive on transient mobile errors so auto-retry can succeed without failing first click", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const mock = mockTurnstileApi();
    window.turnstile = mock.api;
    const host = document.createElement("div");
    const widget = mountTurnstile(host, { siteKey: "site-1", lang: "zh-TW", maxAutoRetries: 2 });

    await Promise.resolve();
    const pending = widget.getToken();

    // First two transient Android/WebView errors return false so Cloudflare auto-retries; widget stays mounted.
    expect(mock.opts["error-callback"]("300010")).toBe(false);
    expect(mock.opts["error-callback"]("600010")).toBe(false);
    expect(mock.remove).not.toHaveBeenCalled();

    mock.opts.callback("tok-after-retry");
    await expect(pending).resolves.toBe("tok-after-retry");
    expect(warn).toHaveBeenCalledTimes(2);

    widget.destroy();
  });

  it("fails fast on non-recoverable errors (110200) and resets cleanly on next getToken attempt", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const mock = mockTurnstileApi();
    window.turnstile = mock.api;
    const host = document.createElement("div");
    const states: TurnstileState[] = [];
    const widget = mountTurnstile(host, { siteKey: "site-1", lang: "en", onState: (s) => states.push(s) });

    await Promise.resolve();
    const first = widget.getToken();
    expect(mock.opts["error-callback"]("110200")).toBe(true);
    await expect(first).rejects.toBeInstanceOf(TurnstileError);
    await expect(first).rejects.toMatchObject({ kind: "failed", code: "110200" });
    expect(states.at(-1)).toBe("error");

    // Next click resets the widget and waits for a fresh token.
    const retry = widget.getToken();
    expect(mock.reset).toHaveBeenCalledWith("widget-1");
    mock.opts.callback("tok-recovered");
    await expect(retry).resolves.toBe("tok-recovered");

    widget.destroy();
  });

  it("tracks interactive prompts and automatically resets when a cached token expires", async () => {
    const mock = mockTurnstileApi();
    window.turnstile = mock.api;
    const host = document.createElement("div");
    const states: TurnstileState[] = [];
    const widget = mountTurnstile(host, { siteKey: "site-1", lang: "zh-TW", onState: (s) => states.push(s) });

    await Promise.resolve();
    mock.opts["before-interactive-callback"]();
    expect(states.at(-1)).toBe("interactive");

    mock.opts["after-interactive-callback"]();
    expect(states.at(-1)).toBe("loading");

    mock.opts.callback("tok-old");
    expect(states.at(-1)).toBe("ready");

    // Token expires before the user taps Start -> auto-resets and clears stale token.
    mock.opts["expired-callback"]();
    expect(mock.reset).toHaveBeenCalledWith("widget-1");
    expect(states.at(-1)).toBe("loading");

    const pending = widget.getToken();
    mock.opts.callback("tok-fresh");
    await expect(pending).resolves.toBe("tok-fresh");

    widget.destroy();
  });

  it("handles destroy() called while api.js is still loading (React StrictMode cleanup)", async () => {
    const mock = mockTurnstileApi();
    const host = document.createElement("div");
    const widget = mountTurnstile(host, { siteKey: "site-1", lang: "zh-TW" });

    widget.destroy();
    window.turnstile = mock.api;
    window.__inkspoolTurnstileOnLoad?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(mock.render).not.toHaveBeenCalled();
  });
});
