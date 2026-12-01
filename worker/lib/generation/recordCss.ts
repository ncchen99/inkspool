/** Base stylesheet embedded in every generated record. Self-contained, offline, print-ready. */
export const RECORD_BASE_CSS = String.raw`
:where(:root){--measure:780px;--wide:1000px;--pad:clamp(18px,5vw,40px);--leading:1.75;--pull-size:1.45rem;--photo-frame:0 solid transparent;--chart-rule:1.5;--paper:#FAF7F2;--surface:#F2ECE2;--ink:#171614;--muted:#5C574F;--rule:#D9D0C2;--vermilion:#D94B2B;--vermilion-ink:#B23A1E;--cobalt:#2554C7;--sage:#2E7D5B;--amber:#C47A1E;--amber-ink:#8A5410;--amber-wash:rgba(196,122,30,.14);--sage-wash:rgba(46,125,91,.12);--cobalt-wash:rgba(37,84,199,.1);
--serif:"Fraunces","Noto Serif TC","Songti TC","Source Han Serif TC",serif;--sans:"Inter","Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif;--mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;color-scheme:light dark}
@media (prefers-color-scheme:dark){:where(:root){--paper:#151412;--surface:#1F1D1A;--ink:#F4EFE6;--muted:#B5AC9E;--rule:#3A362F;--vermilion:#EC6847;--vermilion-ink:#F08A6E;--cobalt:#6C95F5;--sage:#5FB48C;--amber:#E0A04A;--amber-ink:#E0A04A;--amber-wash:rgba(224,160,74,.16);--sage-wash:rgba(95,180,140,.14);--cobalt-wash:rgba(108,149,245,.14)}}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:16.5px/var(--leading) var(--sans);font-feature-settings:"kern";overflow-wrap:break-word}
::selection{background:rgba(37,84,199,.22)}
.ink-record{max-width:calc(var(--wide) + 2*var(--pad));margin:0 auto;padding:clamp(28px,6vw,72px) var(--pad) 96px}
.ink-record>:not(.wide):not(.bleed),.ink-record>:is(section,header,main,footer)>:not(.wide):not(.bleed){max-width:clamp(760px,var(--measure),800px);margin-left:auto;margin-right:auto}
.ink-record>:is(section,header,main,footer):not(.wide):not(.bleed){max-width:none}
.ink-record .bleed{margin-left:calc(-1*var(--pad));margin-right:calc(-1*var(--pad))}
.ink-record .bleed img{border-radius:0}
.ink-record h1,.ink-record h2,.ink-record h3{font-family:var(--serif);font-weight:700;line-height:1.3;text-wrap:balance;letter-spacing:.01em;word-break:keep-all;overflow-wrap:anywhere}
.ink-record h1{font-size:clamp(2rem,1.4rem + 2.6vw,3rem);margin:0 0 .4em}
.ink-record h2{font-size:clamp(1.45rem,1.2rem + 1vw,1.85rem);margin:2.6em 0 .7em;padding-top:.9em;border-top:1px solid var(--rule)}
.ink-record h3{font-size:1.2rem;margin:1.9em 0 .5em;color:var(--vermilion-ink);padding-left:.6em;border-left:3px solid var(--vermilion)}
.ink-record .tldr h3{color:var(--vermilion-ink);padding-left:0;border-left:0}
.ink-record .ink-kicker{margin:3em 0 0;padding-top:1em;border-top:1px solid var(--rule);font:600 .78rem/1.4 var(--mono);letter-spacing:.06em;color:var(--vermilion-ink)}
.ink-record .ink-kicker .ts{color:inherit;font-size:1em}
.ink-record .ink-kicker+h2{margin-top:.35em;padding-top:0;border-top:0}
.ink-record p,.ink-record li{text-wrap:pretty}
.ink-record p{margin:0 0 1em}
.ink-record a{color:inherit;text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--vermilion) 45%,transparent);text-decoration-thickness:1px;text-underline-offset:3px;transition:color .15s,text-decoration-color .15s}
.ink-record a:hover{color:var(--vermilion-ink);text-decoration-color:var(--vermilion)}
.ink-record ul,.ink-record ol{padding-left:1.3em;margin:0 0 1.1em}
.ink-record li{margin:.3em 0}
.ink-record blockquote{margin:1.4em 0;padding:.2em 0 .2em 1.1em;border-left:1px solid var(--vermilion);font-family:var(--serif);font-size:1.08em;color:var(--ink)}
.ink-record blockquote footer,.ink-record blockquote cite{display:block;margin-top:.4em;font:500 .85rem/1.5 var(--sans);font-style:normal;color:var(--muted)}
.ink-record .lede,.ink-record .meta{color:var(--muted)}
.ink-record .meta{font-size:.92rem;margin-bottom:2em}
.ink-record .ts{font-family:var(--mono);font-size:.82em;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.ink-record .who{font-weight:600}
.ink-record mark.unsure{background:var(--amber-wash);color:inherit;border-bottom:1.5px dotted var(--amber);padding:0 .1em;border-radius:2px}
.ink-record .chip{display:inline-block;font-size:.8rem;line-height:1.6;padding:0 .55em;border:1px solid var(--rule);border-radius:4px;color:var(--muted);margin:0 .3em .3em 0}
.ink-record .tldr{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0;margin:1.6em 0 2.4em;border-top:2px solid var(--ink);border-bottom:1px solid var(--rule)}
.ink-record .tldr>*{padding:1em 1.1em 1.1em 0}
.ink-record .tldr>*+*{padding-left:1.1em;border-left:1px solid var(--rule)}
.ink-record .tldr h3{margin:0 0 .5em;font-size:1.05rem}
.ink-record .tldr ul{margin:0;padding-left:1.1em;font-size:.95rem}
.ink-record table{width:100%;border-collapse:collapse;margin:1.2em 0 1.6em;font-size:.94rem;display:block;overflow-x:auto}
.ink-record th,.ink-record td{text-align:left;vertical-align:top;padding:.55em .8em;border-bottom:1px solid var(--rule)}
.ink-record th{font-weight:600;border-bottom:1.5px solid var(--ink);white-space:nowrap}
.ink-record td{font-variant-numeric:tabular-nums}
.ink-record details{margin:1em 0;border-top:1px solid var(--rule);border-bottom:1px solid var(--rule)}
.ink-record summary{cursor:pointer;padding:.7em 0;font-weight:600;list-style-position:inside}
.ink-record summary:focus-visible,.ink-record a:focus-visible,.ink-record button:focus-visible{outline:2px solid var(--cobalt);outline-offset:2px;border-radius:2px}
.ink-record figure{margin:1.8em 0}
.ink-record figure img,.ink-record figure svg{display:block;max-width:100%;height:auto}
.ink-record figure img{border:var(--photo-frame)}
.ink-record blockquote.pull{border-left:0;padding:0;margin:2.2em 0;font-size:var(--pull-size);line-height:1.5}
.ink-record blockquote.pull .en{display:block;margin-top:.5em;font:italic 400 .62em/1.6 Georgia,var(--serif);color:var(--muted)}
.ink-record svg [stroke]{stroke-width:var(--chart-rule)}
.ink-toc{margin:1.4em auto 2.2em;font:14px/1.6 var(--sans)}
.ink-toc details{width:fit-content;max-width:100%;border:1px solid var(--rule);border-radius:999px;padding:0 1.1em;transition:border-radius .2s}
.ink-toc details[open]{width:100%;border-radius:14px;padding-bottom:.4em}
.ink-toc summary{cursor:pointer;padding:.42em 0;font-weight:500;color:var(--ink);list-style:none;display:flex;align-items:center;gap:.6em}
.ink-toc summary::-webkit-details-marker{display:none}
.ink-toc summary::after{content:"";width:.42em;height:.42em;border-right:1.5px solid var(--muted);border-bottom:1.5px solid var(--muted);transform:translateY(-.15em) rotate(45deg);transition:transform .2s}
.ink-toc details[open] summary::after{transform:translateY(.1em) rotate(225deg)}
.ink-toc ol{list-style:none;margin:0 0 .6em;padding:0}
.ink-toc a{display:flex;gap:.8em;padding:.3em 0;color:var(--muted);text-decoration:none}
.ink-toc a:hover,.ink-toc a[aria-current="true"]{color:var(--ink)}
.ink-toc a .ts{min-width:3.6em}
@media (min-width:1280px){:root:has(.ink-toc){--wide:min(1000px,calc(100vw - 360px));--ml:max(16px,calc((100vw - var(--wide) - 2*var(--pad) - 214px)/2))}
:root:has(.ink-toc) .ink-record,:root:has(.ink-toc) .ink-colophon{margin-left:var(--ml);margin-right:auto}
.ink-record .ink-toc{position:fixed;top:72px;left:calc(var(--ml) + var(--wide) + 2*var(--pad) + 24px);width:190px;max-width:none;max-height:calc(100vh - 112px);overflow-y:auto;margin:0;padding:20px 0 36px;font-size:13px;scrollbar-width:none;-ms-overflow-style:none;-webkit-mask-image:linear-gradient(transparent,#000 24px,#000 calc(100% - 40px),transparent);mask-image:linear-gradient(transparent,#000 24px,#000 calc(100% - 40px),transparent)}
.ink-toc::-webkit-scrollbar{display:none}
.ink-toc details,.ink-toc details[open]{width:auto;border:0;border-radius:0;padding:0}
.ink-toc summary{pointer-events:none;padding:0 0 .7em;font-size:11.5px;letter-spacing:.08em;color:var(--muted)}
.ink-toc summary::after{display:none}
.ink-toc ol{margin:0}
.ink-toc a{padding:.32em 0 .32em .9em;margin-left:-1px;border-left:1.5px solid var(--rule);flex-direction:column;gap:0;line-height:1.45;transition:color .15s,border-color .15s}
.ink-toc a[aria-current="true"]{border-left-color:var(--vermilion)}}
.ink-record img{max-width:100%;height:auto;border-radius:6px}
.ink-record figcaption{margin-top:.6em;font-size:.86rem;color:var(--muted)}
.ink-record svg text{fill:currentColor}
.ink-record button{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--rule);border-radius:6px;padding:.35em .8em;cursor:pointer}
.ink-record button[aria-pressed="true"],.ink-record button[aria-selected="true"]{background:var(--ink);color:var(--paper);border-color:var(--ink)}
.ink-record hr{border:0;border-top:1px solid var(--rule);margin:2.4em 0}
.ink-record .ink-transcript ol{list-style:none;padding:0}
.ink-record .ink-transcript li{display:grid;grid-template-columns:5.2em 1fr;gap:.2em 1em;padding:.45em 0;border-bottom:1px solid var(--rule);margin:0}
.ink-record .ink-transcript li .who{grid-column:2}
.ink-record .ink-transcript li .t{grid-column:2}
.ink-record .ink-transcript li .ts{grid-row:1/span 2;padding-top:.15em}
.ink-colophon{max-width:calc(var(--measure) + 2*var(--pad));margin:0 auto;padding:0 var(--pad) 48px;color:var(--muted);font:13px/1.6 var(--sans)}
@media (max-width:640px){.ink-record .tldr{grid-template-columns:1fr}.ink-record .tldr>*+*{padding-left:0;border-left:0;border-top:1px solid var(--rule)}.ink-record .ink-transcript li{grid-template-columns:1fr}.ink-record .ink-transcript li .ts{grid-row:auto}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
@media print{.ink-toc{display:none!important}:root{--paper:#fff;--ink:#000;--muted:#444}body{background:#fff;font-size:11pt}.ink-record{max-width:none;padding:0}.ink-record h2{break-after:avoid}.ink-record figure,.ink-record table,.ink-record blockquote{break-inside:avoid}.ink-record details{border:0}.ink-record details>summary{display:none}.ink-record details>*{display:block}.ink-record a{color:inherit;text-decoration:none}.ink-colophon,.no-print,button{display:none!important}@page{margin:18mm 16mm}}
`;

export const FONT_STYLESHEET =
  "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&family=Noto+Serif+TC:wght@500;700&family=Inter:wght@400;500;600&family=Noto+Sans+TC:wght@400;500;600&display=swap";

/**
 * Phase 12: four complete visual systems the designer opts into with
 * <article class="ink-record" data-mood="…"> and then tunes from the photos. A prompt-only
 * "adapt the palette" produced a faintly tinted default on the Naval run; a preset guarantees a
 * distinct world even when the model is timid. Every pairing is contrast-tested
 * (tests/unit/moods.test.ts) in light and dark. Tokens use :where() (specificity 0) so the
 * record's own :root{…} overrides always win.
 */
type Tokens = Record<string, string>;
export interface Mood {
  label: string;
  light: Tokens;
  dark: Tokens;
  shape: Tokens;
  extra?: string;
}
export const MOODS: Record<"broadsheet" | "nocturne" | "lecture" | "reading-room", Mood> = {
  broadsheet: {
    label: "會議：清爽紙白、功能性雙色",
    light: { "--paper": "#FAF7F2", "--surface": "#F2ECE2", "--ink": "#171614", "--muted": "#5C574F", "--rule": "#D9D0C2", "--vermilion": "#D94B2B", "--vermilion-ink": "#B23A1E", "--cobalt": "#2554C7" },
    dark: { "--paper": "#151412", "--surface": "#1F1D1A", "--ink": "#F4EFE6", "--muted": "#B5AC9E", "--rule": "#3A362F", "--vermilion": "#EC6847", "--vermilion-ink": "#F08A6E", "--cobalt": "#6C95F5" },
    shape: { "--measure": "780px", "--leading": "1.75", "--pull-size": "1.35rem", "--photo-frame": "0 solid transparent", "--chart-rule": "1.5" },
  },
  nocturne: {
    label: "訪談／Podcast：深夜對談、溫暖低光、大型引句",
    light: { "--paper": "#EDE7DD", "--surface": "#E3DACB", "--ink": "#1D1A17", "--muted": "#554C43", "--rule": "#CDC1AF", "--vermilion": "#A4522A", "--vermilion-ink": "#8A4520", "--cobalt": "#2E5262" },
    dark: { "--paper": "#15120F", "--surface": "#201B17", "--ink": "#EDE5D8", "--muted": "#B2A693", "--rule": "#3A332C", "--vermilion": "#E09A62", "--vermilion-ink": "#E8A877", "--cobalt": "#8FB6C6" },
    shape: { "--measure": "760px", "--leading": "1.95", "--pull-size": "1.7rem", "--photo-frame": "0 solid transparent", "--chart-rule": "1.25" },
    extra: ".ink-record[data-mood=nocturne] h1{font-weight:600;letter-spacing:0}.ink-record[data-mood=nocturne] h2{border-top:0;padding-top:0}.ink-record[data-mood=nocturne] figure img{border-radius:2px}.ink-record[data-mood=nocturne] blockquote.pull{color:var(--vermilion-ink)}",
  },
  lecture: {
    label: "講座：冷白講義、清楚層級、黑板式圖解",
    light: { "--paper": "#F5F6F2", "--surface": "#E9ECE5", "--ink": "#14191C", "--muted": "#4D575C", "--rule": "#CCD3CF", "--vermilion": "#2F6B4F", "--vermilion-ink": "#23573F", "--cobalt": "#2D4F8A" },
    dark: { "--paper": "#121614", "--surface": "#1B201D", "--ink": "#E8ECE7", "--muted": "#A9B3AD", "--rule": "#2F3833", "--vermilion": "#6FB894", "--vermilion-ink": "#8CCBA9", "--cobalt": "#8AA9E0" },
    shape: { "--measure": "800px", "--leading": "1.75", "--pull-size": "1.3rem", "--photo-frame": "1px solid var(--rule)", "--chart-rule": "1.75" },
    extra: ".ink-record[data-mood=lecture] h2{border-top:2px solid var(--ink)}.ink-record[data-mood=lecture] figure:has(svg){background:var(--surface);padding:1em;border-radius:4px}",
  },
  "reading-room": {
    label: "讀書會：書頁暖色、書摘式引文",
    light: { "--paper": "#F5EDDF", "--surface": "#ECE1CE", "--ink": "#2A2119", "--muted": "#5E5043", "--rule": "#D8C9B2", "--vermilion": "#8E2F2A", "--vermilion-ink": "#7E2925", "--cobalt": "#3D5A47" },
    dark: { "--paper": "#1A1512", "--surface": "#251E19", "--ink": "#F0E6D6", "--muted": "#BBA990", "--rule": "#40352C", "--vermilion": "#E0857C", "--vermilion-ink": "#E99A92", "--cobalt": "#9DBFA6" },
    shape: { "--measure": "760px", "--leading": "1.9", "--pull-size": "1.45rem", "--photo-frame": "6px solid var(--surface)", "--chart-rule": "1.5" },
    extra: ".ink-record[data-mood=reading-room] blockquote{border-left:0;padding-left:1.6em;font-style:normal;text-indent:-.5em}",
  },
};

function decl(t: Tokens): string {
  return Object.entries(t).map(([k, v]) => `${k}:${v}`).join(";");
}

/** Mood presets as CSS: :where(:root:has(.ink-record[data-mood=x])) keeps specificity at 0. */
export function moodCss(only?: string | null): string {
  return Object.entries(MOODS)
    // a record ships only the preset it uses (all four when unknown, e.g. the editor preview)
    .filter(([name]) => !only || !(only in MOODS) || name === only)
    .map(([name, m]) => {
      const sel = `:where(:root:has(.ink-record[data-mood="${name}"]))`;
      return `${sel}{${decl(m.shape)};${decl(m.light)}}@media (prefers-color-scheme:dark){${sel}{${decl(m.dark)}}}${m.extra ?? ""}`;
    })
    .join("\n");
}

/**
 * Cheap post-generation check (logged, never blocking): did the designer actually art-direct the
 * record, or ship the default template with a couple of hex tweaks? (Phase 12 review P1-5)
 */
export function artDirectionWarnings(style: string, article: string): string[] {
  const w: string[] = [];
  const mood = /<article\b[^>]*\bdata-mood="([a-z-]+)"/.exec(article)?.[1];
  if (!mood) w.push("no data-mood preset");
  else if (!(mood in MOODS)) w.push(`unknown data-mood "${mood}"`);
  if (!/\/\*\s*direction:/i.test(style)) w.push("no stated direction comment");
  if (!/:root\s*\{/.test(style)) w.push("no token overrides");
  return w;
}
