import { useEffect, useRef, useState } from "react";
import { useI18n } from "../lib/i18n";

/**
 * Hero story (docs/DESIGN_OVERHAUL_NOTES.md §5): recordings, slides and photos land, spool through
 * the reel, and print as a shareable page. One SVG, CSS keyframes, plays once when half in view and
 * fonts are ready, then loops gently: the finished page rests for a few seconds before the next run.
 * Reduced motion shows the final frame as a static triptych.
 */
const LOOP_PAUSE_MS = 4_500;

export function HeroStory() {
  const { t, locale } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [phase, setPhase] = useState<"pending" | "playing" | "done">(reduced ? "done" : "pending");
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (reduced || phase !== "pending") return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setPhase("done");
      return;
    }
    let cancelled = false;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        const fonts = document.fonts?.ready ?? Promise.resolve();
        void Promise.race([fonts, new Promise((r) => setTimeout(r, 800))]).then(() => !cancelled && setPhase("playing"));
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => {
      cancelled = true;
      io.disconnect();
    };
  }, [reduced, phase]);

  // calm loop: hold the finished page, then replay (only while the tab is visible)
  useEffect(() => {
    if (reduced || phase !== "done") return;
    const replay = () => {
      setRun((n) => n + 1);
      setPhase("playing");
    };
    const onVisible = () => document.visibilityState === "visible" && replay();
    const id = window.setTimeout(() => {
      if (document.visibilityState === "hidden") document.addEventListener("visibilitychange", onVisible, { once: true });
      else replay();
    }, LOOP_PAUSE_MS);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reduced, phase, run]);

  const bars = [10, 18, 26, 14, 30, 22, 12, 28, 20, 16, 24, 10];
  const lang = locale === "zh-TW" ? "zh-Hant" : "en";

  return (
    <div ref={ref} className={`hero-story is-${phase}`} data-testid="hero-story">
      <svg key={run} viewBox="0 0 520 300" role="img" aria-label={t("hero.storyAria")} lang={lang} onAnimationEnd={(e) => (e.target as Element).classList?.contains("hs-last") && setPhase("done")}>
        {/* inputs */}
        <g className="hs-in hs-in-1">
          <rect x="8" y="40" width="150" height="62" rx="6" className="hs-slip" />
          {bars.map((h, i) => (
            <rect key={i} x={20 + i * 9} y={64 - h / 2} width="5" height={h} rx="2.5" className="hs-wave" />
          ))}
          <text x="20" y="94" className="hs-mono">
            {t("hero.storyFile")} · 2:14:08
          </text>
        </g>
        <g className="hs-in hs-in-2">
          <rect x="22" y="120" width="112" height="70" rx="6" className="hs-slip" />
          <rect x="34" y="132" width="56" height="7" rx="3" className="hs-ink" />
          <rect x="34" y="146" width="88" height="5" rx="2.5" className="hs-line" />
          <rect x="34" y="157" width="70" height="5" rx="2.5" className="hs-line" />
          <rect x="34" y="168" width="78" height="12" rx="3" className="hs-cobalt" />
        </g>
        <g className="hs-in hs-in-3">
          <rect x="40" y="208" width="92" height="66" rx="6" className="hs-slip" />
          <circle cx="110" cy="226" r="7" className="hs-amber" />
          <path d="M50 264 L76 236 L94 252 L106 242 L124 264 Z" className="hs-sage" />
        </g>

        {/* reel */}
        <g className="hs-reel-wrap">
          <path d="M160 150 C 190 150, 196 150, 214 150" className="hs-feed" />
          <path d="M306 150 C 316 150, 322 150, 334 150" className="hs-feed" />
          <g className="hs-reel">
            <circle cx="260" cy="150" r="46" className="hs-reel-body" />
            <circle cx="260" cy="150" r="9" className="hs-reel-hub" />
            <circle cx="260" cy="122" r="8" className="hs-reel-hole" />
            <circle cx="284" cy="164" r="8" className="hs-reel-hole" />
            <circle cx="236" cy="164" r="8" className="hs-reel-hole" />
          </g>
        </g>

        {/* the printed page */}
        <g className="hs-page">
          <rect x="338" y="18" width="170" height="236" rx="6" className="hs-paper" />
          <rect x="352" y="34" width="110" height="10" rx="3" className="hs-vermilion" />
          <rect x="352" y="54" width="140" height="5" rx="2.5" className="hs-line" />
          <rect x="352" y="65" width="128" height="5" rx="2.5" className="hs-line" />
          <rect x="352" y="76" width="96" height="5" rx="2.5" className="hs-line" />
          <rect x="352" y="94" width="142" height="62" rx="4" className="hs-figure" />
          <rect x="364" y="106" width="48" height="6" rx="3" className="hs-ink" />
          <rect x="364" y="132" width="10" height="16" className="hs-cobalt" />
          <rect x="380" y="122" width="10" height="26" className="hs-cobalt" />
          <rect x="396" y="128" width="10" height="20" className="hs-cobalt" />
          <rect x="412" y="116" width="10" height="32" className="hs-vermilion" />
          <g className="hs-chips">
            <rect x="352" y="168" width="54" height="18" rx="9" className="hs-sage-wash" />
            <text x="379" y="181" className="hs-chip-text hs-chip-sage" textAnchor="middle">
              {t("hero.storyDecision")}
            </text>
            <rect x="412" y="168" width="64" height="18" rx="9" className="hs-amber-wash" />
            <text x="444" y="181" className="hs-chip-text hs-chip-amber" textAnchor="middle">
              {t("hero.storyCheck")}
            </text>
          </g>
          <rect x="352" y="198" width="140" height="5" rx="2.5" className="hs-line" />
          <rect x="352" y="209" width="118" height="5" rx="2.5" className="hs-line" />
          <rect x="352" y="220" width="132" height="5" rx="2.5" className="hs-line" />
        </g>

        {/* share */}
        <g className="hs-share">
          <rect x="330" y="264" width="134" height="26" rx="13" className="hs-link" />
          <text x="397" y="281" className="hs-mono hs-link-text" textAnchor="middle">
            inkspool.app/s/…
          </text>
        </g>
        <g className="hs-stamp hs-last">
          <rect x="446" y="226" width="76" height="30" rx="4" className="hs-stamp-box" transform="rotate(-8 485 241)" />
          <text x="485" y="246" className="hs-stamp-text" textAnchor="middle" transform="rotate(-8 485 241)">
            {t("hero.storyOffline")}
          </text>
        </g>
      </svg>
      <ol className="hero-captions">
        <li>{t("hero.storyIn")}</li>
        <li>{t("hero.storyWork")}</li>
        <li>{t("hero.storyOut")}</li>
      </ol>
    </div>
  );
}
