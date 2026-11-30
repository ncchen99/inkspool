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
 * Moku v3, drawn from the ChatGPT reference sheet (design/mascot-chatgpt/chatgpt-sheet-v1.png):
 * a standing little sumi-black bear/tapir with round pink-lined ears, a wide cream face patch with a
 * soft dip at the top, dot eyes with a catch-light, a button nose, a warm smile, a vermilion scarf with
 * a side tail, grey feet, and one prop per state. Flat riso fills, no outlines. 160 × 160 grid.
 */
const HEAD = "M80 18C110 18 128 38 128 64C128 86 112 102 80 102C48 102 32 86 32 64C32 38 50 18 80 18Z";
const BODY = "M80 88C108 88 122 108 122 130C122 146 110 152 80 152C50 152 38 146 38 130C38 108 52 88 80 88Z";
const FACE = "M42 70C42 52 52 42 64 42C72 42 77 46 80 51C83 46 88 42 96 42C108 42 118 52 118 70C118 88 102 98 80 98C58 98 42 88 42 70Z";

function Eyes({ state }: { state: MokuState }) {
  if (state === "listening" || state === "celebrating")
    return (
      <g className="moku-eyes" fill="none" stroke="var(--moku-ink)" strokeWidth={3.2} strokeLinecap="round">
        <path d="M57 70Q63 63 69 70" />
        <path d="M91 70Q97 63 103 70" />
      </g>
    );
  const look = state === "typesetting" ? { dx: -1.4, dy: 1.6 } : { dx: 2, dy: -2 };
  return (
    <g className="moku-eyes">
      <g className="moku-blink">
        <circle cx={63} cy={68} r={6.4} fill="var(--moku-ink)" />
        <circle cx={97} cy={68} r={6.4} fill="var(--moku-ink)" />
      </g>
      <circle cx={63 + look.dx} cy={68 + look.dy} r={2.1} fill="#fff" />
      <circle cx={97 + look.dx} cy={68 + look.dy} r={2.1} fill="#fff" />
    </g>
  );
}

/** One mouth per state: warm curves, never a hollow O. */
const MOUTH: Record<Exclude<MokuState, "celebrating">, string> = {
  idle: "M73.5 83Q80 89 86.5 83",
  ready: "M72 82.5Q80 90.5 88 82.5",
  listening: "M74 83.5Q80 88 86 83.5",
  typesetting: "M75 84Q80 86.5 85 84",
  error: "M72.5 86Q75.2 83.4 77.8 86Q80.4 88.6 83 86Q85.6 83.4 88 86",
};

function Mouth({ state }: { state: MokuState }) {
  if (state === "celebrating")
    return (
      <g className="moku-mouth">
        <path d="M72 82Q80 83 88 82Q87 93 80 93.4Q73 93 72 82Z" fill="var(--moku-ink)" />
        <path d="M75 89.5Q80 86.5 85 89.5Q83 93 80 93.1Q77 93 75 89.5Z" fill="var(--vermilion)" />
      </g>
    );
  return <path className="moku-mouth" d={MOUTH[state]} fill="none" stroke="var(--moku-ink)" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />;
}

function Cassette({ spin = false }: { spin?: boolean }) {
  return (
    <g className="moku-prop moku-cassette">
      <rect x={60} y={112} width={40} height={25} rx={3} fill="var(--moku-cream)" />
      <rect x={64} y={130} width={32} height={3} rx={1.5} fill="var(--vermilion)" />
      <rect x={66} y={117} width={28} height={10} rx={5} fill="var(--moku-ink)" />
      <circle className={spin ? "moku-spin" : undefined} cx={72.5} cy={122} r={3} fill="var(--moku-cream)" />
      <circle className={spin ? "moku-spin" : undefined} cx={87.5} cy={122} r={3} fill="var(--moku-cream)" />
    </g>
  );
}

export function Moku({ state = "idle", size = 120, decorative = false, className }: MokuProps) {
  const titleId = useId();
  const i18n = useMaybeI18n();
  const label = i18n ? i18n.t(`mascot.${state}`) : FALLBACK[state];
  const small = size < 48;
  const armsUp = state === "celebrating" || state === "listening";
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
        {/* sticker edge (dark mode only, via CSS) */}
        <g className="moku-sticker" fill="none" stroke="var(--moku-sticker)" strokeWidth={4} strokeLinejoin="round">
          <path d={BODY} />
          <path d={HEAD} />
          <circle cx={42} cy={26} r={13} />
          <circle cx={118} cy={26} r={13} />
        </g>

        {/* feet */}
        <ellipse cx={62} cy={151} rx={11} ry={5} fill="var(--moku-foot)" />
        <ellipse cx={98} cy={151} rx={11} ry={5} fill="var(--moku-foot)" />
        {/* body */}
        <path className="moku-body" d={BODY} fill="var(--moku-body)" />

        {/* ears */}
        <circle cx={42} cy={26} r={13} fill="var(--moku-body)" />
        <circle cx={118} cy={26} r={13} fill="var(--moku-body)" />
        <circle cx={43} cy={27} r={6.5} fill="var(--moku-ear)" />
        <circle cx={117} cy={27} r={6.5} fill="var(--moku-ear)" />

        {/* head + face patch */}
        <path d={HEAD} fill="var(--moku-body)" />
        <path d={FACE} fill="var(--moku-cream)" />

        {state === "error" && (
          <g className="moku-brows" stroke="var(--moku-ink)" strokeWidth={2.4} strokeLinecap="round">
            <path d="M55 58L66 54.5" />
            <path d="M105 58L94 54.5" />
          </g>
        )}
        <Eyes state={state} />
        <ellipse cx={80} cy={77} rx={4.4} ry={3.2} fill="var(--moku-ink)" />
        <ellipse cx={78.8} cy={76} rx={1.3} ry={0.8} fill="var(--moku-cream)" opacity={0.7} />
        <ellipse cx={51} cy={80} rx={6.5} ry={3.6} fill="var(--vermilion)" opacity={0.3} />
        <ellipse cx={109} cy={80} rx={6.5} ry={3.6} fill="var(--vermilion)" opacity={0.3} />
        <Mouth state={state} />

        {!small && (
          <>
            {/* scarf with a side tail */}
            <path d="M44 98Q80 112 116 98L118 107Q80 122 42 107Z" fill="var(--vermilion)" />
            <path className="moku-scarf-tail" d="M104 106Q112 118 106 132L116 130Q121 117 114 104Z" fill="var(--vermilion)" />

            {/* arms */}
            {armsUp ? (
              <>
                <ellipse cx={state === "listening" ? 38 : 30} cy={state === "listening" ? 66 : 76} rx={9} ry={11} fill="var(--moku-body)" />
                <ellipse cx={state === "listening" ? 122 : 130} cy={state === "listening" ? 66 : 76} rx={9} ry={11} fill="var(--moku-body)" />
              </>
            ) : (
              <>
                <ellipse cx={47} cy={123} rx={9} ry={11} fill="var(--moku-body)" />
                <ellipse cx={113} cy={123} rx={9} ry={11} fill="var(--moku-body)" />
              </>
            )}

            {state === "idle" && <Cassette />}
            {state === "listening" && (
              <g className="moku-headphones">
                <path d="M38 60Q38 14 80 14Q122 14 122 60" fill="none" stroke="var(--vermilion)" strokeWidth={5} strokeLinecap="round" />
                <rect x={29} y={50} width={16} height={24} rx={7} fill="var(--vermilion)" />
                <rect x={115} y={50} width={16} height={24} rx={7} fill="var(--vermilion)" />
                <g className="moku-sound" stroke="var(--amber)" strokeWidth={3} strokeLinecap="round">
                  <path d="M14 46L22 50" />
                  <path d="M12 60L21 60" />
                  <path d="M146 46L138 50" />
                  <path d="M148 60L139 60" />
                </g>
              </g>
            )}
            {state === "typesetting" && (
              <g className="moku-prop moku-stick">
                <rect x={50} y={118} width={60} height={8} rx={2} fill="var(--brass)" />
                <rect className="moku-type moku-type-1" x={60} y={108} width={10} height={11} rx={1.5} fill="var(--moku-cream)" />
                <rect className="moku-type moku-type-2" x={75} y={108} width={10} height={11} rx={1.5} fill="var(--moku-cream)" />
                <rect className="moku-type moku-type-3" x={90} y={108} width={10} height={11} rx={1.5} fill="var(--moku-cream)" />
              </g>
            )}
            {state === "ready" && (
              <g className="moku-prop moku-sheet">
                <rect x={56} y={106} width={48} height={40} rx={3} fill="var(--moku-cream)" />
                <rect x={61} y={111} width={30} height={5} rx={2} fill="var(--vermilion)" />
                <rect x={61} y={121} width={36} height={3} rx={1.5} fill="var(--surface-2)" />
                <rect x={61} y={128} width={28} height={3} rx={1.5} fill="var(--surface-2)" />
                <g className="moku-stamp">
                  <circle cx={95} cy={136} r={8} fill="var(--sage)" />
                  <path d="M91 136L94 139L99.5 132.5" stroke="#fff" strokeWidth={2.2} fill="none" strokeLinecap="round" strokeLinejoin="round" />
                </g>
                <g stroke="var(--amber)" strokeWidth={3} strokeLinecap="round">
                  <path d="M22 36L28 44" />
                  <path d="M16 52L25 54" />
                </g>
              </g>
            )}
            {state === "celebrating" && (
              <g className="moku-burst">
                <circle cx={18} cy={40} r={4} fill="var(--vermilion)" />
                <circle cx={142} cy={40} r={4} fill="var(--cobalt)" />
                <circle cx={80} cy={6} r={3.6} fill="var(--cobalt)" />
                <circle cx={30} cy={16} r={3.4} fill="var(--amber)" />
                <circle cx={132} cy={18} r={3.4} fill="var(--sage)" />
                <circle cx={14} cy={70} r={3} fill="var(--amber)" />
                <circle cx={148} cy={70} r={3} fill="var(--vermilion)" />
              </g>
            )}
            {state === "error" && (
              <g className="moku-prop">
                <circle cx={64} cy={128} r={15} fill="var(--moku-cream)" />
                <circle cx={64} cy={128} r={4} fill="var(--moku-ink)" />
                {[0, 72, 144, 216, 288].map((d) => (
                  <circle key={d} cx={64 + Math.cos((d * Math.PI) / 180) * 9.5} cy={128 + Math.sin((d * Math.PI) / 180) * 9.5} r={3} fill="var(--moku-body)" />
                ))}
                <path className="moku-tape-loose" d="M76 136C92 150 110 140 104 132C99 126 94 144 112 150C120 153 130 150 134 142" fill="none" stroke="var(--rule-strong)" strokeWidth={2.4} strokeLinecap="round" />
                <path d="M134 50Q128 60 134 64Q140 60 134 50Z" fill="var(--cobalt)" />
              </g>
            )}
          </>
        )}
      </g>
    </svg>
  );
}
