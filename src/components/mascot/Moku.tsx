import { useId } from "react";
import { useMaybeI18n } from "../../lib/i18n";
import "./moku.css";

export type MokuState = "idle" | "listening" | "typesetting" | "ready" | "celebrating" | "error";

const FALLBACK: Record<MokuState, string> = {
  idle: "Moku is waiting for your recording",
  listening: "Moku is listening",
  typesetting: "Moku is typesetting",
  ready: "Moku is done",
  celebrating: "Moku is celebrating",
  error: "Moku hit a problem",
};

export interface MokuProps {
  state?: MokuState;
  size?: number;
  /** When true the figure is hidden from assistive tech (use when nearby text already says the state). */
  decorative?: boolean;
  className?: string;
}

/*
 * Moku v2 (docs/DESIGN_OVERHAUL_NOTES.md §4): a round sumi bean with a cream face patch (the tapir's
 * saddle), solid dot eyes, a vermilion scarf, and one prop per state. Flat riso fills, no outlines;
 * in dark mode a cream sticker edge keeps the silhouette readable. 160 × 160 grid.
 */
const BODY = "M80 46C110 46 132 66 132 96C132 122 110 140 80 140C50 140 28 122 28 96C28 66 50 46 80 46Z";

function Eyes({ state }: { state: MokuState }) {
  if (state === "listening" || state === "celebrating")
    return (
      <g className="moku-eyes" fill="none" stroke="var(--moku-ink)" strokeWidth={3.2} strokeLinecap="round">
        <path d="M60 98Q66 91 72 98" />
        <path d="M88 98Q94 91 100 98" />
      </g>
    );
  const look = state === "typesetting" ? { dx: -1.6, dy: 1.6 } : { dx: 2, dy: -2 };
  return (
    <g className="moku-eyes">
      <g className="moku-blink">
        <circle cx={66} cy={96} r={6} fill="var(--moku-ink)" />
        <circle cx={94} cy={96} r={6} fill="var(--moku-ink)" />
      </g>
      <circle cx={66 + look.dx} cy={96 + look.dy} r={2} fill="#fff" />
      <circle cx={94 + look.dx} cy={96 + look.dy} r={2} fill="#fff" />
    </g>
  );
}

function Cassette() {
  return (
    <g className="moku-prop moku-cassette">
      <rect x={67} y={120} width={26} height={16} rx={3.5} fill="var(--moku-cream)" />
      <rect x={70} y={122.5} width={20} height={3.5} rx={1.5} fill="var(--vermilion)" />
      <circle className="moku-spin" cx={74.5} cy={130.5} r={3} fill="var(--moku-ink)" />
      <circle className="moku-spin" cx={85.5} cy={130.5} r={3} fill="var(--moku-ink)" />
    </g>
  );
}

export function Moku({ state = "idle", size = 120, decorative = false, className }: MokuProps) {
  const titleId = useId();
  const i18n = useMaybeI18n();
  const label = i18n ? i18n.t(`mascot.${state}`) : FALLBACK[state];
  const small = size < 48;
  const armsUp = state === "celebrating";
  return (
    <svg
      className={["moku", className].filter(Boolean).join(" ")}
      data-state={state}
      width={size}
      height={size}
      viewBox="0 0 160 160"
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-labelledby={decorative ? undefined : titleId}
    >
      {!decorative && <title id={titleId}>{label}</title>}
      <g className="moku-figure">
        {/* misregistration: cobalt plate slightly off the sumi plate */}
        {!small && <path className="moku-misreg" d={BODY} transform="translate(1.5 1.5)" fill="var(--cobalt)" />}

        {/* sticker edge (dark mode only, via CSS) */}
        <g className="moku-sticker" fill="none" stroke="var(--moku-sticker)" strokeWidth={4} strokeLinejoin="round">
          <path d={BODY} />
          <circle cx={46} cy={56} r={10} />
          <circle cx={114} cy={56} r={10} />
        </g>

        {/* ears */}
        <circle cx={46} cy={56} r={10} fill="var(--moku-body)" />
        <circle cx={114} cy={56} r={10} fill="var(--moku-body)" />
        <circle cx={46} cy={56} r={5} fill="var(--moku-ear)" />
        <circle cx={114} cy={56} r={5} fill="var(--moku-ear)" />

        {/* body + face patch */}
        <path className="moku-body" d={BODY} fill="var(--moku-body)" />
        <ellipse cx={80} cy={102} rx={38} ry={29} fill="var(--moku-cream)" />

        {state === "error" && (
          <g className="moku-brows" stroke="var(--moku-ink)" strokeWidth={2.4} strokeLinecap="round">
            <path d="M58 87.5L68 83.5" />
            <path d="M102 87.5L92 83.5" />
          </g>
        )}
        <Eyes state={state} />

        {/* snout */}
        <rect x={70} y={104} width={20} height={12} rx={6} fill="var(--moku-body)" />
        <path d="M74 107.5Q76 106 79 106" stroke="var(--moku-cream)" strokeWidth={1.5} strokeLinecap="round" fill="none" opacity={0.7} />

        {/* blush */}
        <ellipse cx={53} cy={110} rx={6.5} ry={3.6} fill="var(--vermilion)" opacity={0.35} />
        <ellipse cx={107} cy={110} rx={6.5} ry={3.6} fill="var(--vermilion)" opacity={0.35} />

        {(state === "ready" || state === "celebrating") && (
          <path d={state === "celebrating" ? "M75 119Q80 126 85 119Z" : "M76 119.5Q80 122.5 84 119.5"} fill={state === "celebrating" ? "var(--vermilion-ink)" : "none"} stroke="var(--moku-ink)" strokeWidth={1.8} strokeLinecap="round" />
        )}

        {!small && (
          <>
            {/* scarf */}
            <path d="M40 125Q80 139 120 125L121 132Q80 146 39 132Z" fill="var(--vermilion)" />
            <path className="moku-scarf-tail" d="M110 131Q118 140 113 149Q121 146 124 138Q123 133 118 130Z" fill="var(--vermilion)" />

            {/* arms */}
            {armsUp ? (
              <>
                <circle cx={27} cy={82} r={7.5} fill="var(--moku-body)" />
                <circle cx={133} cy={82} r={7.5} fill="var(--moku-body)" />
              </>
            ) : (
              <>
                <circle cx={44} cy={120} r={7} fill="var(--moku-body)" />
                <circle cx={116} cy={120} r={7} fill="var(--moku-body)" />
              </>
            )}

            {/* props */}
            {(state === "idle" || state === "listening") && <Cassette />}
            {state === "typesetting" && (
              <g className="moku-prop moku-stick">
                <rect x={60} y={124} width={40} height={10} rx={2} fill="var(--brass)" />
                <rect className="moku-type moku-type-1" x={64} y={118} width={6} height={8} rx={1} fill="var(--moku-ink)" />
                <rect className="moku-type moku-type-2" x={72} y={118} width={6} height={8} rx={1} fill="var(--moku-ink)" />
                <rect className="moku-type moku-type-3" x={80} y={118} width={6} height={8} rx={1} fill="var(--moku-ink)" />
              </g>
            )}
            {state === "ready" && (
              <g className="moku-prop moku-sheet">
                <rect x={62} y={112} width={36} height={28} rx={2.5} fill="var(--moku-cream)" stroke="var(--rule-strong)" strokeWidth={1} />
                <rect x={66} y={116} width={22} height={4} rx={1.5} fill="var(--vermilion)" />
                <rect x={66} y={124} width={26} height={2.5} rx={1} fill="var(--surface-2)" />
                <rect x={66} y={129} width={18} height={2.5} rx={1} fill="var(--surface-2)" />
                <g className="moku-stamp">
                  <circle cx={91} cy={132} r={6} fill="var(--sage)" />
                  <path d="M88 132L90.5 134.5L94.5 129.5" stroke="#fff" strokeWidth={1.8} fill="none" strokeLinecap="round" strokeLinejoin="round" />
                </g>
              </g>
            )}
            {state === "error" && (
              <g className="moku-prop">
                <g transform="rotate(-8 80 128)">
                  <rect x={67} y={120} width={26} height={16} rx={3.5} fill="var(--moku-cream)" />
                  <circle cx={74.5} cy={130.5} r={3} fill="var(--moku-ink)" />
                  <circle cx={85.5} cy={130.5} r={3} fill="var(--moku-ink)" />
                </g>
                <path className="moku-tape-loose" d="M86 134C96 150 112 140 104 132C98 126 92 142 104 150C110 154 120 150 122 144" fill="none" stroke="var(--tape)" strokeWidth={2.2} strokeLinecap="round" />
                <path d="M122 74Q117 83 122 86Q127 83 122 74Z" fill="var(--cobalt)" opacity={0.8} />
              </g>
            )}

            {/* fx */}
            {state === "listening" && (
              <g className="moku-headphones">
                <path d="M40 62Q80 22 120 62" fill="none" stroke="var(--moku-body)" strokeWidth={5} strokeLinecap="round" />
                <rect x={32} y={56} width={14} height={20} rx={6} fill="var(--vermilion)" />
                <rect x={114} y={56} width={14} height={20} rx={6} fill="var(--vermilion)" />
                <g className="moku-sound" fill="var(--vermilion)">
                  <circle cx={138} cy={56} r={2.6} />
                  <circle cx={144} cy={46} r={2.2} />
                  <circle cx={148} cy={36} r={1.8} />
                </g>
              </g>
            )}
            {state === "celebrating" && (
              <g className="moku-burst">
                <circle cx={16} cy={62} r={4} fill="var(--vermilion)" />
                <circle cx={144} cy={62} r={4} fill="var(--cobalt)" />
                <circle cx={40} cy={34} r={3.2} fill="var(--amber)" />
                <circle cx={120} cy={34} r={3.2} fill="var(--sage)" />
              </g>
            )}
          </>
        )}
      </g>
    </svg>
  );
}
