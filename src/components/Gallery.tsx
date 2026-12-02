import { useCallback, useEffect, useRef } from "react";
import { SHOWCASES, showcaseHref, type Showcase } from "../content/showcase";
import SLICES from "../content/showcaseSlices.json";
import { useI18n } from "../lib/i18n";

/**
 * Phase 19 §2: the homepage centrepiece — a wall of columns drifting upward, each starting at a
 * different height and moving at its own calm speed, filled with real sections of the four showcase
 * records (covers, TL;DRs, diagrams, quotes, photos). Every card opens its full record. CSS drives the
 * loop (the list is rendered twice, so -50% is seamless); hover, focus or touch eases it to a stop.
 * Reduced motion: one static copy in a staggered grid. Three columns from 900px, two below.
 */
interface WallCard {
  s: Showcase;
  name: string;
  w: number;
  h: number;
}

const COLUMN_COUNT = 3;

/** Deal slices round-robin by record, so neighbours differ and every column mixes all four. */
const COLUMNS: WallCard[][] = (() => {
  const cols: WallCard[][] = Array.from({ length: COLUMN_COUNT }, () => []);
  const depth = Math.max(...SHOWCASES.map((s) => SLICES[s.slug as keyof typeof SLICES].length));
  let n = 0;
  for (let i = 0; i < depth; i++)
    for (const s of SHOWCASES) {
      const slice = SLICES[s.slug as keyof typeof SLICES][i];
      if (slice) cols[n++ % COLUMN_COUNT]!.push({ s, ...slice });
    }
  return cols;
})();

function Column({ cards, index }: { cards: WallCard[]; index: number }) {
  const { t, locale } = useI18n();
  const track = useRef<HTMLDivElement>(null);
  const raf = useRef(0);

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

  /** keyboard focus: bring the card into the visible part of the wall */
  const reveal = (el: HTMLElement) => {
    const tr = track.current;
    const a = tr?.getAnimations?.()[0];
    const dur = Number(a?.effect?.getComputedTiming().duration ?? 0);
    if (!tr || !a || !dur) return;
    const half = tr.scrollHeight / 2;
    const centre = ((tr.closest<HTMLElement>(".wall")?.clientHeight ?? 0) - el.offsetHeight) / 2;
    a.currentTime = (Math.min(half, Math.max(0, el.offsetTop - centre)) / half) * dur;
  };

  return (
    <div className="wall-col" onPointerEnter={() => glide(0)} onPointerLeave={() => glide(1)} onPointerCancel={() => glide(1)}>
      <div
        ref={track}
        className={`wall-track wall-track-${index}`}
        onFocus={(e) => {
          if (!e.target.matches(":focus-visible")) return;
          glide(0);
          reveal(e.target);
        }}
        onBlur={() => glide(1)}
      >
        {[0, 1].map((copy) =>
          cards.map((c, i) => (
            <a
              key={`${copy}-${c.s.slug}-${c.name}`}
              href={showcaseHref(c.s.slug)}
              className={`wall-card${copy ? " is-copy" : ""}`}
              style={{ background: c.s.paper, aspectRatio: `${c.w} / ${c.h}` }}
              aria-hidden={copy ? true : undefined}
              tabIndex={copy ? -1 : undefined}
              aria-label={copy ? undefined : t("gallery.open", { title: `${c.s.title[locale]} · ${t(`gallery.slice.${c.name.replace(/\d+$/, "")}`)}` })}
              data-testid={copy ? undefined : "wall-card"}
              draggable={false}
            >
              <img src={`/showcase/${c.s.slug}/${c.name}.webp`} alt="" width={c.w} height={c.h} loading={i < 3 ? "eager" : "lazy"} decoding="async" draggable={false} />
            </a>
          )),
        )}
      </div>
    </div>
  );
}

export function Gallery() {
  const { t } = useI18n();
  return (
    <section className="wall" aria-label={t("gallery.aria")} data-testid="wall">
      {COLUMNS.map((cards, i) => (
        <Column key={i} cards={cards} index={i} />
      ))}
    </section>
  );
}
