import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { SHOWCASES, showcaseHref } from "../content/showcase";
import STRIPS from "../content/showcaseStrips.json";
import { useI18n } from "../lib/i18n";

/**
 * Phase 20 §4: the homepage centrepiece — the four showcase records as whole, unbroken documents drifting
 * upward in staggered columns. Each record lives in exactly one column, so nothing on screen is ever
 * shown twice. CSS drives the loop (every column is rendered twice, so -50% is seamless); hover, focus
 * or touch eases a column to a stop, and a click anywhere on a document opens its record. Reduced
 * motion: the same columns, still.
 */
type Slug = keyof typeof STRIPS;
const WIDE: Slug[][] = [["naval"], ["ryo-lu", "ai-capital"], ["threshold-happiness", "inner-wealth"]];
const NARROW: Slug[][] = [
  ["ryo-lu", "inner-wealth", "ai-capital"],
  ["naval", "threshold-happiness"],
];

const wideQuery = () => window.matchMedia("(min-width: 900px)");
function useWide(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const q = wideQuery();
      q.addEventListener("change", cb);
      return () => q.removeEventListener("change", cb);
    },
    () => wideQuery().matches,
  );
}

/** how far ahead of the visible window (px) tiles are requested, so a drifting column never shows a blank */
const AHEAD = 1400;

function Column({ slugs, index }: { slugs: Slug[]; index: number }) {
  const { t, locale } = useI18n();
  const track = useRef<HTMLDivElement>(null);
  const raf = useRef(0);

  // native lazy loading can't look past the wall's clipped edge, so load what is about to drift in
  useEffect(() => {
    const tr = track.current;
    if (!tr) return;
    const load = () => {
      const wall = tr.closest(".wall")!.getBoundingClientRect();
      for (const img of tr.querySelectorAll<HTMLImageElement>("img[data-src]")) {
        const r = img.getBoundingClientRect();
        if (r.top > wall.bottom + AHEAD || r.bottom < wall.top - 200) continue;
        img.src = img.dataset.src!;
        delete img.dataset.src;
      }
    };
    load();
    const id = setInterval(load, 1500);
    return () => clearInterval(id);
  }, []);

  /** ease the loop's playback rate instead of freezing it mid-frame */
  const glide = useCallback((to: 0 | 1) => {
    const a = track.current?.getAnimations?.()[0];
    if (!a) return;
    cancelAnimationFrame(raf.current);
    const from = a.playbackRate;
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 380);
      a.updatePlaybackRate(from + (to - from) * k);
      if (k < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  /** keyboard focus: stop at once and show the start of the document just below the top fade */
  const reveal = (el: HTMLElement) => {
    const tr = track.current;
    const a = tr?.getAnimations?.()[0];
    const dur = Number(a?.effect?.getComputedTiming().duration ?? 0);
    if (!tr || !a || !dur) return;
    cancelAnimationFrame(raf.current);
    a.updatePlaybackRate(0);
    const half = tr.scrollHeight / 2;
    const clear = (tr.closest<HTMLElement>(".wall")?.clientHeight ?? 0) * 0.14;
    // the column is doubled, so wrap into [0, half): the first document is shown via its second copy
    a.currentTime = ((((el.offsetTop - clear) % half) + half) % half / half) * dur;
  };

  return (
    <div className="wall-col" onPointerEnter={() => glide(0)} onPointerLeave={() => glide(1)} onPointerCancel={() => glide(1)}>
      <div
        ref={track}
        className={`wall-track wall-track-${index}`}
        onFocus={(e) => {
          if (!e.target.matches(":focus-visible")) return;
          reveal(e.target);
        }}
        onBlur={() => glide(1)}
      >
        {[0, 1].map((copy) =>
          slugs.map((slug) => {
            const s = SHOWCASES.find((x) => x.slug === slug)!;
            const { w, tiles } = STRIPS[slug];
            return (
              <a
                key={`${copy}-${slug}`}
                href={showcaseHref(slug)}
                className="wall-doc"
                style={{ background: s.paper }}
                aria-hidden={copy ? true : undefined}
                tabIndex={copy ? -1 : undefined}
                aria-label={copy ? undefined : t("gallery.open", { title: s.title[locale] })}
                data-slug={slug}
                data-testid={copy ? undefined : "wall-doc"}
                draggable={false}
              >
                {tiles.map((h, i) => (
                  <img key={i} data-src={`/showcase/${slug}/strip-${String(i).padStart(2, "0")}.webp`} alt="" width={w} height={h} style={{ aspectRatio: `${w} / ${h}` }} decoding="async" draggable={false} />
                ))}
              </a>
            );
          }),
        )}
      </div>
    </div>
  );
}

export function Gallery() {
  const { t } = useI18n();
  const wide = useWide();
  return (
    <section className={`wall${wide ? " is-wide" : ""}`} aria-label={t("gallery.aria")} data-testid="wall">
      {(wide ? WIDE : NARROW).map((slugs, i) => (
        <Column key={slugs.join()} slugs={slugs} index={i} />
      ))}
    </section>
  );
}
