import { useId } from "react";
import "./moku.css";

export type MokuState = "idle" | "listening" | "typesetting" | "ready" | "celebrating" | "error";

const LABELS: Record<MokuState, string> = {
  idle: "Moku 在等你的錄音",
  listening: "Moku 正在聆聽錄音",
  typesetting: "Moku 正在排版",
  ready: "Moku 完成了",
  celebrating: "Moku 在慶祝",
  error: "Moku 遇到問題",
};

export interface MokuProps {
  state?: MokuState;
  size?: number;
  /** When true the figure is hidden from assistive tech (use when nearby text already says the state). */
  decorative?: boolean;
  className?: string;
}

/** One reel (eye). Spokes are cut-outs so rotation reads at small sizes. */
function Reel({ cx, cy }: { cx: number; cy: number }) {
  return (
    <g className="moku-reel" style={{ transformOrigin: `${cx}px ${cy}px` }}>
      <circle cx={cx} cy={cy} r={19} fill="var(--moku-cream)" stroke="var(--moku-outline)" strokeWidth={2.5} />
      <circle cx={cx} cy={cy} r={13} fill="var(--tape)" />
      <circle cx={cx} cy={cy} r={6} fill="var(--moku-cream)" />
      {[0, 120, 240].map((deg) => {
        const rad = (deg * Math.PI) / 180;
        return (
          <circle
            key={deg}
            cx={cx + Math.cos(rad) * 16}
            cy={cy + Math.sin(rad) * 16}
            r={2.1}
            fill="var(--moku-body)"
          />
        );
      })}
      <circle cx={cx} cy={cy} r={2.4} fill="var(--moku-outline)" />
    </g>
  );
}

const SILHOUETTE =
  "M80 26C112 26 132 44 132 70C132 92 116 106 98 108L62 108C44 106 28 92 28 70C28 44 48 26 80 26Z" +
  "M46 148C42 128 54 113 80 113C106 113 118 128 114 148Z";

export function Moku({ state = "idle", size = 120, decorative = false, className }: MokuProps) {
  const titleId = useId();
  return (
    <svg
      className={["moku", className].filter(Boolean).join(" ")}
      data-state={state}
      width={size}
      height={size}
      viewBox="0 0 160 160"
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-labelledby={decorative ? undefined : titleId}
      focusable="false"
    >
      {!decorative && <title id={titleId}>{LABELS[state]}</title>}
      <ellipse cx={80} cy={151} rx={40} ry={4.5} fill="var(--moku-outline)" opacity={0.12} />

      <g className="moku-figure">
        {/* risograph misregistration plate */}
        <path className="moku-misreg" d={SILHOUETTE} transform="translate(1.6 1.6)" fill="var(--cobalt)" />

        <g className="moku-head-group">
          {/* ears with cream rims */}
          <circle cx={42} cy={36} r={12} fill="var(--moku-cream)" stroke="var(--moku-outline)" strokeWidth={2.5} />
          <circle cx={42} cy={36} r={7.5} fill="var(--moku-body)" />
          <circle cx={118} cy={36} r={12} fill="var(--moku-cream)" stroke="var(--moku-outline)" strokeWidth={2.5} />
          <circle cx={118} cy={36} r={7.5} fill="var(--moku-body)" />

          {/* body with tapir saddle */}
          <path d="M46 148C42 128 54 113 80 113C106 113 118 128 114 148Z" fill="var(--moku-body)" stroke="var(--moku-outline)" strokeWidth={2.5} strokeLinejoin="round" />
          <path d="M47 134C62 128 98 128 113 134L114 142C98 137 62 137 46 142Z" fill="var(--moku-cream)" opacity={0.92} />

          {/* head */}
          <path d="M80 26C112 26 132 44 132 70C132 92 116 106 98 108L62 108C44 106 28 92 28 70C28 44 48 26 80 26Z" fill="var(--moku-body)" stroke="var(--moku-outline)" strokeWidth={2.5} />

          {/* cheeks */}
          <circle cx={35} cy={90} r={6} fill="var(--vermilion)" opacity={0.32} />
          <circle cx={125} cy={90} r={6} fill="var(--vermilion)" opacity={0.32} />

          {/* tape strip across the brow, and its tangled version for the error state */}
          <path className="moku-tape" d="M56 51Q80 57 104 51" fill="none" stroke="var(--tape)" strokeWidth={3.5} strokeLinecap="round" />
          <path className="moku-tape-loose" d="M56 51C62 40 72 62 80 48C88 36 92 64 104 51" fill="none" stroke="var(--tape)" strokeWidth={3} strokeLinecap="round" />

          <g className="moku-eyes">
            <Reel cx={56} cy={70} />
            <Reel cx={104} cy={70} />
          </g>

          {/* snout */}
          <path d="M69 86C69 81 91 81 91 86L92 100C92 109 68 109 68 100Z" fill="var(--moku-body)" stroke="var(--moku-outline)" strokeWidth={2.5} strokeLinejoin="round" />
          <ellipse cx={75.5} cy={102} rx={1.8} ry={1.4} fill="var(--moku-outline)" />
          <ellipse cx={84.5} cy={102} rx={1.8} ry={1.4} fill="var(--moku-outline)" />

          {/* vermilion scarf */}
          <path d="M42 108C60 117 100 117 118 108L119 118C100 127 60 127 41 118Z" fill="var(--vermilion)" stroke="var(--moku-outline)" strokeWidth={2.2} strokeLinejoin="round" />
          <path d="M98 120L110 142L100 144L92 123Z" fill="var(--vermilion)" stroke="var(--moku-outline)" strokeWidth={2.2} strokeLinejoin="round" />
          <path d="M101 144l-1 4M105 143l0 4M109 142l1 4" stroke="var(--moku-outline)" strokeWidth={1.6} strokeLinecap="round" />
        </g>

        {/* brass print-block in the left paw */}
        <g className="moku-block">
          <rect x={36} y={121} width={18} height={13} rx={2.5} fill="var(--brass)" stroke="var(--moku-outline)" strokeWidth={2.2} />
          <path d="M40 125.5h10M40 129.5h7" stroke="var(--moku-outline)" strokeWidth={1.5} strokeLinecap="round" />
          <circle cx={52} cy={137} r={6.5} fill="var(--moku-body)" stroke="var(--moku-outline)" strokeWidth={2.2} />
        </g>
      </g>

      {/* listening: sound arcs */}
      <g className="moku-arcs" fill="none" stroke="var(--cobalt)" strokeWidth={2.4} strokeLinecap="round">
        <path d="M138 28a12 12 0 0 1 0 18" />
        <path d="M144 22a20 20 0 0 1 0 30" />
        <path d="M150 16a28 28 0 0 1 0 42" />
      </g>

      {/* typesetting: lines of type being set */}
      <g className="moku-type" stroke="var(--moku-outline)" strokeWidth={3} strokeLinecap="round">
        <path d="M128 98h22" />
        <path d="M128 107h16" />
        <path d="M128 116h20" />
      </g>

      {/* ready: sage proof stamp */}
      <g className="moku-stamp">
        <circle cx={134} cy={124} r={14} fill="var(--sage-wash)" stroke="var(--sage)" strokeWidth={2.4} />
        <path d="M127 124.5l5 5 9-10" fill="none" stroke="var(--sage)" strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round" />
      </g>

      {/* celebrating: four riso dots */}
      <g className="moku-dots">
        <circle cx={22} cy={22} r={4} fill="var(--vermilion)" />
        <circle cx={140} cy={14} r={3.5} fill="var(--cobalt)" />
        <circle cx={14} cy={100} r={3} fill="var(--cobalt)" />
        <circle cx={148} cy={92} r={4} fill="var(--vermilion)" />
      </g>
    </svg>
  );
}

export default Moku;
