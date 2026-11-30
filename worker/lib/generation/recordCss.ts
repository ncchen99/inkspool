/** Base stylesheet embedded in every generated record. Self-contained, offline, print-ready. */
export const RECORD_BASE_CSS = String.raw`
:root{--paper:#FAF7F2;--surface:#F2ECE2;--ink:#171614;--muted:#5C574F;--rule:#D9D0C2;--vermilion:#D94B2B;--vermilion-ink:#B23A1E;--cobalt:#2554C7;--sage:#2E7D5B;--amber:#C47A1E;--amber-ink:#8A5410;--amber-wash:rgba(196,122,30,.14);--sage-wash:rgba(46,125,91,.12);--cobalt-wash:rgba(37,84,199,.1);
--serif:"Fraunces","LXGW WenKai TC","Noto Serif TC","Songti TC",serif;--sans:"Inter","Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif;--mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--paper:#151412;--surface:#1F1D1A;--ink:#F4EFE6;--muted:#B5AC9E;--rule:#3A362F;--vermilion:#EC6847;--vermilion-ink:#F08A6E;--cobalt:#6C95F5;--sage:#5FB48C;--amber:#E0A04A;--amber-ink:#E0A04A;--amber-wash:rgba(224,160,74,.16);--sage-wash:rgba(95,180,140,.14);--cobalt-wash:rgba(108,149,245,.14)}}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:16.5px/1.75 var(--sans);font-feature-settings:"kern";overflow-wrap:break-word}
::selection{background:rgba(37,84,199,.22)}
.ink-record{max-width:760px;margin:0 auto;padding:clamp(28px,6vw,72px) clamp(18px,5vw,40px) 96px}
.ink-record h1,.ink-record h2,.ink-record h3{font-family:var(--serif);font-weight:700;line-height:1.3;text-wrap:balance;letter-spacing:.01em;word-break:keep-all;overflow-wrap:anywhere}
.ink-record h1{font-size:clamp(2rem,1.4rem + 2.6vw,3rem);margin:0 0 .4em}
.ink-record h2{font-size:clamp(1.45rem,1.2rem + 1vw,1.85rem);margin:2.6em 0 .7em;padding-top:.9em;border-top:1px solid var(--rule)}
.ink-record h3{font-size:1.2rem;margin:1.9em 0 .5em}
.ink-record p,.ink-record li{text-wrap:pretty}
.ink-record p{margin:0 0 1em}
.ink-record a{color:var(--cobalt);text-decoration-thickness:1px;text-underline-offset:.18em}
.ink-record a:hover{text-decoration-thickness:2px}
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
.ink-colophon{max-width:760px;margin:0 auto;padding:0 clamp(18px,5vw,40px) 48px;color:var(--muted);font:13px/1.6 var(--sans)}
@media (max-width:640px){.ink-record .tldr{grid-template-columns:1fr}.ink-record .tldr>*+*{padding-left:0;border-left:0;border-top:1px solid var(--rule)}.ink-record .ink-transcript li{grid-template-columns:1fr}.ink-record .ink-transcript li .ts{grid-row:auto}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
@media print{:root{--paper:#fff;--ink:#000;--muted:#444}body{background:#fff;font-size:11pt}.ink-record{max-width:none;padding:0}.ink-record h2{break-after:avoid}.ink-record figure,.ink-record table,.ink-record blockquote{break-inside:avoid}.ink-record details{border:0}.ink-record details>summary{display:none}.ink-record details>*{display:block}.ink-record a{color:inherit;text-decoration:none}.ink-colophon,.no-print,button{display:none!important}@page{margin:18mm 16mm}}
`;

export const FONT_STYLESHEET =
  "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&family=LXGW+WenKai+TC:wght@400;700&family=Inter:wght@400;500;600&family=Noto+Sans+TC:wght@400;500;600&display=swap";
