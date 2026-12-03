/**
 * Neutralise generated HTML before storage. Generated pages are always served under a CSP sandbox
 * (opaque origin, connect-src 'none'), so this is defence in depth plus a guarantee that the file
 * stays self-contained and offline:
 *  - drops remote-loading and navigation-hijacking elements (script[src], iframe, object, embed,
 *    base, meta, link, frame, portal) and unwraps <form>
 *  - drops on* handler attributes, srcdoc, formaction, action, ping
 *  - URL attributes: src/poster/srcset only data:image/* or {{asset:id}}; href only #anchors,
 *    https/http/mailto links (opened in a new tab, no referrer)
 *  - strips @import and remote url() from <style> and style=""
 * Inline <script> blocks are kept: interactive diagrams are part of the product.
 */

const DROP_WITH_CONTENT = new Set(["iframe", "object", "embed", "frame", "frameset", "portal", "applet", "noembed", "base", "meta", "link", "title", "head", "html", "body"]);
const UNWRAP = new Set(["form", "html", "body", "head"]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "noembed", "noframes"]);
const VOID = new Set(["area", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr", "base", "param"]);
const URL_ATTRS = new Set(["href", "src", "xlink:href", "poster", "background", "action", "formaction", "cite", "data", "srcset", "lowsrc", "dynsrc"]);
const ASSET_RE = /^\{\{asset:[A-Za-z0-9_-]{1,40}\}\}$/;
const DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$/i;
// eslint-disable-next-line no-control-regex
const ATTR_RE = /([^\s"'>/=\u0000-\u001f]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

/** Decode CSS escapes (`\75 rl(` → `url(`) so obfuscated references can be detected. */
function decodeCssEscapes(css: string): string {
  return css.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff) || 0xfffd)).replace(/\\(.)/g, "$1");
}

/** True if the CSS still references anything remote: url() not data:/#, image-set(), @import. */
function hasRemoteRef(css: string): boolean {
  const d = decodeCssEscapes(css).replace(/\/\*[\s\S]*?\*\//g, "");
  if (/image-set\s*\(|@import|expression\s*\(/i.test(d)) return true;
  for (const m of d.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
    const u = m[2]!.trim();
    if (!/^data:(image|font)\//i.test(u) && !u.startsWith("#")) return true;
  }
  return false;
}

export function cleanCss(css: string): string {
  const cleaned = cleanCssPass(css);
  // escapes, comments or image-set() that survive the first pass: drop the CSS entirely
  return hasRemoteRef(cleaned) ? "" : cleaned;
}

function cleanCssPass(css: string): string {
  return css
    .replace(/@import[^;]*;?/gi, "")
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (m, _q, u: string) => (/^data:(image|font)\//i.test(u.trim()) || u.trim().startsWith("#") ? m : "none"))
    .replace(/expression\s*\(/gi, "(")
    .replace(/-moz-binding/gi, "")
    .replace(/<\/style/gi, "<\\/style");
}

function safeUrl(tag: string, name: string, value: string): string | null {
  // eslint-disable-next-line no-control-regex
  const v = value.trim().replace(/[\u0000-\u001f\u007f]/g, "");
  if (name === "href" || name === "xlink:href") {
    if (v.startsWith("#")) return v;
    // external URLs only on links; <image href>, <use href>, <feImage href> etc. would load remotely
    if (tag === "a" && /^(https?:|mailto:)/i.test(v)) return v;
    return null;
  }
  if (name === "src" || name === "poster") {
    if (ASSET_RE.test(v) || DATA_IMAGE_RE.test(v)) return v;
    return null;
  }
  if (name === "srcset") return null;
  return null;
}

function escAttr(v: string): string {
  return v.replace(/&(?!(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function cleanAttrs(tag: string, raw: string): string {
  const out: string[] = [];
  let external = false;
  for (const m of raw.matchAll(ATTR_RE)) {
    const name = m[1]!.toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (name.startsWith("on") || name === "srcdoc" || name === "formaction" || name === "action" || name === "ping" || name === "http-equiv") continue;
    if (name === "target" || name === "rel") continue; // re-added for external links
    if (URL_ATTRS.has(name)) {
      const safe = safeUrl(tag, name, value);
      if (safe == null) continue;
      if ((name === "href" || name === "xlink:href") && /^https?:/i.test(safe)) external = true;
      out.push(`${name}="${escAttr(safe)}"`);
      continue;
    }
    if (name === "style") {
      out.push(`style="${escAttr(cleanCss(value))}"`);
      continue;
    }
    if (/javascript:|vbscript:/i.test(value)) continue;
    out.push(m[2] == null && m[3] == null && m[4] == null ? name : `${name}="${escAttr(value)}"`);
  }
  if (external && tag === "a") out.push('target="_blank"', 'rel="noopener noreferrer"');
  return out.length ? ` ${out.join(" ")}` : "";
}

export function sanitizeHtml(html: string): string {
  let out = "";
  let i = 0;
  const n = html.length;
  // Phase 24D: an SVG's <title> is its accessible name (the design prompt and QA require it); a
  // document <title> is still dropped. Inside <svg> the title keeps its text only, escaped.
  let svgDepth = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      const end = html.indexOf(">", lt);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const close = /^<\/([A-Za-z][A-Za-z0-9:-]*)\s*>/.exec(html.slice(lt, lt + 80));
    if (close) {
      const name = close[1]!.toLowerCase();
      if (name === "svg") svgDepth = Math.max(0, svgDepth - 1);
      if (!DROP_WITH_CONTENT.has(name) && !UNWRAP.has(name)) out += `</${name}>`;
      i = lt + close[0].length;
      continue;
    }
    const open = /^<([A-Za-z][A-Za-z0-9:-]*)/.exec(html.slice(lt, lt + 80));
    if (!open) {
      out += "&lt;";
      i = lt + 1;
      continue;
    }
    const name = open[1]!.toLowerCase();
    // find end of tag, respecting quotes
    let j = lt + open[0].length;
    let quote: string | null = null;
    while (j < n) {
      const ch = html[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
      j++;
    }
    const attrSrc = html.slice(lt + open[0].length, j);
    // keep the self-closing slash: in SVG/MathML (foreign content) `<rect …>` without it would OPEN an
    // element and swallow every following sibling, so the chart renders empty
    const selfClosing = /\/\s*$/.test(attrSrc);
    const rawAttrs = attrSrc.replace(/\/\s*$/, "");
    const tagEnd = Math.min(n, j + 1);
    if (RAW_TEXT.has(name)) {
      const endRe = new RegExp(`</${name}\\s*>`, "i");
      const rest = html.slice(tagEnd);
      const m = endRe.exec(rest);
      const content = m ? rest.slice(0, m.index) : rest;
      i = m ? tagEnd + m.index + m[0].length : n;
      if (name === "title" && svgDepth > 0) {
        const text = content.replace(/<[^>]*>/g, "").replace(/&(?!#?\w+;)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        out += `<title>${text}</title>`;
        continue;
      }
      if (name === "script") {
        if (/\bsrc\s*=/i.test(rawAttrs)) continue;
        const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(rawAttrs)?.[1]?.toLowerCase();
        if (type && !["module", "text/javascript", "application/javascript"].includes(type)) continue;
        out += `<script${type === "module" ? ' type="module"' : ""}>${content.replace(/<\/script/gi, "<\\/script")}</script>`;
      } else if (name === "style") {
        // "<" is never valid CSS; inside <svg>/<math> a style's text is parsed as markup (mXSS), so
        // escape it as a CSS hex escape that is inert in both parsing modes
        out += `<style>${cleanCss(content).replace(/</g, "\\3c ")}</style>`;
      } else if (name === "textarea") {
        out += `<textarea${cleanAttrs(name, rawAttrs)}>${content.replace(/</g, "&lt;")}</textarea>`;
      }
      continue;
    }
    i = tagEnd;
    if (DROP_WITH_CONTENT.has(name)) {
      if (!VOID.has(name) && !UNWRAP.has(name)) {
        const endRe = new RegExp(`</${name}\\s*>`, "i");
        const m = endRe.exec(html.slice(i));
        if (m) i += m.index + m[0].length;
      }
      continue;
    }
    if (UNWRAP.has(name)) continue;
    if (name === "svg" && !selfClosing) svgDepth++;
    out += `<${name}${cleanAttrs(name, rawAttrs)}${selfClosing && !VOID.has(name) ? " /" : ""}>`;
  }
  return out;
}
