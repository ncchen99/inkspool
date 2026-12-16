import { useEffect, type RefObject } from "react";

/** How narrow the screen must be before the record header scrolls away with the article. */
const NARROW = "(max-width: 640px)";

/**
 * On a phone, the record header (title, date, badges) scrolls up with the article instead of staying pinned.
 * The record is in a sandboxed iframe that scrolls by itself, so the viewer posts its scroll offset
 * (`{ source: "inkspool-view", type: "scroll", y }`) and this slides `.doc-bar` up by that much via `--doc-bar-shift`.
 * Only messages from this page's own iframe count; a bad value just leaves the header where it is.
 */
export function useFrameScrollShift(frameRef: RefObject<HTMLIFrameElement | null>, docRef: RefObject<HTMLElement | null>, enabled = true) {
  useEffect(() => {
    const doc = docRef.current;
    if (!enabled) {
      doc?.style.removeProperty("--doc-bar-shift");
      return;
    }
    const mq = window.matchMedia(NARROW);
    let y = 0;
    let shifted: HTMLElement | null = null;
    const apply = () => {
      const el = docRef.current;
      if (!el) return;
      shifted = el;
      const bar = el.querySelector<HTMLElement>(".doc-bar");
      const max = bar ? bar.offsetHeight : 0;
      const shift = mq.matches ? Math.min(Math.max(y, 0), max) : 0;
      el.style.setProperty("--doc-bar-shift", `${shift}px`);
    };
    const onMessage = (e: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || e.source !== frame.contentWindow) return;
      const m = e.data as { source?: unknown; type?: unknown; y?: unknown } | null;
      if (!m || m.source !== "inkspool-view" || m.type !== "scroll" || typeof m.y !== "number" || !Number.isFinite(m.y)) return;
      y = m.y;
      apply();
    };
    window.addEventListener("message", onMessage);
    mq.addEventListener("change", apply);
    return () => {
      window.removeEventListener("message", onMessage);
      mq.removeEventListener("change", apply);
      shifted?.style.removeProperty("--doc-bar-shift");
    };
  }, [frameRef, docRef, enabled]);
}
