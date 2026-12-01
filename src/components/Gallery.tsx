import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent } from "react";
import { m, useMotionValue, useReducedMotion, useSpring, useTransform, type MotionValue } from "motion/react";
import { SHOWCASES, showcaseHref, type Showcase } from "../content/showcase";
import { useI18n } from "../lib/i18n";
import { IconArrowRight } from "./icons";

/**
 * Phase 17 §2.1: the homepage centrepiece — a 3D coverflow of four real records. One spring-driven
 * position value drives every card (rotateY / translateZ / scale / blur from its distance to the
 * centre), so drag, wheel, arrow keys and clicks all share the same physics. Reduced motion: no
 * spring, no blur, a flatter fan.
 */
const SPACING = 0.6; // of a card width between neighbours

function Card({ s, i, pos, width, reduced, active, onPick }: { s: Showcase; i: number; pos: MotionValue<number>; width: number; reduced: boolean; active: boolean; onPick: (i: number) => void }) {
  const { t, locale } = useI18n();
  const d = useTransform(pos, (p) => i - p);
  const x = useTransform(d, (v) => v * width * SPACING);
  const z = useTransform(d, (v) => -Math.min(Math.abs(v), 3) * (reduced ? 60 : 200));
  const rotateY = useTransform(d, (v) => Math.max(-1, Math.min(1, v)) * (reduced ? -14 : -42));
  const scale = useTransform(d, (v) => 1 - Math.min(Math.abs(v), 2) * 0.06);
  const opacity = useTransform(d, (v) => (Math.abs(v) > 2.6 ? 0 : 1 - Math.max(0, Math.abs(v) - 1.4) * 0.6));
  const filter = useTransform(d, (v) => (reduced ? "none" : `blur(${Math.max(0, Math.abs(v) - 0.5) * 1.4}px) brightness(${1 - Math.min(Math.abs(v), 2) * 0.08})`));
  const zIndex = useTransform(d, (v) => 100 - Math.round(Math.abs(v) * 10));
  const title = s.title[locale];
  return (
    <m.a
      href={showcaseHref(s.slug)}
      className={`gallery-card${active ? " is-active" : ""}`}
      style={{ x, z, rotateY, scale, opacity, filter, zIndex, width, marginLeft: -width / 2, background: s.paper }}
      aria-label={t("gallery.open", { title })}
      aria-current={active || undefined}
      tabIndex={active ? 0 : -1}
      draggable={false}
      data-testid="gallery-card"
      onClick={(e) => {
        if (!active) {
          e.preventDefault();
          onPick(i);
        }
      }}
    >
      <img src={`/showcase/${s.slug}/cover.webp`} alt="" width={600} height={800} loading={i === 0 ? "eager" : "lazy"} decoding="async" draggable={false} />
    </m.a>
  );
}

export function Gallery() {
  const { t, locale } = useI18n();
  const reduced = !!useReducedMotion();
  const [index, setIndex] = useState(0);
  const target = useMotionValue(0);
  const spring = useSpring(target, { stiffness: 170, damping: 26, mass: 0.9 });
  const pos = reduced ? target : spring;
  const stage = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(300);
  const drag = useRef<{ x: number; start: number; moved: boolean; t: number; lastX: number } | null>(null);
  const n = SHOWCASES.length;

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(Math.min(340, Math.max(200, e!.contentRect.width * 0.32)))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const go = useCallback(
    (i: number) => {
      const c = Math.max(0, Math.min(n - 1, i));
      setIndex(c);
      target.set(c);
    },
    [n, target],
  );

  // wheel / trackpad: one step per gesture, horizontal or vertical
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    let acc = 0;
    let last = 0;
    const onWheel = (e: WheelEvent) => {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (Math.abs(e.deltaX) < Math.abs(e.deltaY) && Math.abs(e.deltaY) < 4) return;
      e.preventDefault();
      const now = performance.now();
      if (now - last > 220) acc = 0;
      last = now;
      acc += delta;
      if (Math.abs(acc) > 60) {
        const cur = Math.round(target.get());
        go(cur + Math.sign(acc));
        acc = -Math.sign(acc) * 400; // swallow the rest of this gesture's momentum
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [go, target]);

  const onPointerDown = (e: RPointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, start: target.get(), moved: false, t: performance.now(), lastX: e.clientX };
  };
  const onPointerMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) > 6) {
      d.moved = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    if (d.moved) {
      target.set(Math.max(-0.4, Math.min(n - 0.6, d.start - dx / (width * SPACING))));
      d.lastX = e.clientX;
    }
  };
  const onPointerUp = (e: RPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    const velocity = (e.clientX - d.x) / Math.max(1, performance.now() - d.t);
    go(Math.round(target.get() - velocity * 0.6));
  };
  const onClickCapture = (e: RMouseEvent) => {
    // a drag that ended over a card is not a click
    if (Math.abs(target.get() - index) > 0.05) e.preventDefault();
  };
  const onKey = (e: KeyboardEvent) => {
    const to = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(to);
  };

  const s = SHOWCASES[index]!;
  return (
    <section className="gallery" aria-roledescription="carousel" aria-label={t("gallery.aria")} data-testid="gallery">
      <div
        ref={stage}
        className="gallery-stage"
        style={{ height: Math.round(width * (4 / 3)) + 40 }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
        onClickCapture={onClickCapture}
        onKeyDown={onKey}
      >
        {SHOWCASES.map((x, i) => (
          <Card key={x.slug} s={x} i={i} pos={pos} width={width} reduced={reduced} active={i === index} onPick={go} />
        ))}
      </div>
      <div className="gallery-caption" aria-live="polite">
        <p className="gallery-meta">
          {s.genre[locale]} · <span className="mono">{s.duration}</span>
        </p>
        <a className="gallery-title" href={showcaseHref(s.slug)} data-testid="gallery-open">
          {s.title[locale]} <IconArrowRight size={16} aria-hidden="true" />
        </a>
      </div>
      <div className="gallery-dots" role="tablist" aria-label={t("gallery.pick")}>
        {SHOWCASES.map((x, i) => (
          <button key={x.slug} role="tab" aria-selected={i === index} aria-label={x.title[locale]} onClick={() => go(i)} />
        ))}
      </div>
    </section>
  );
}
