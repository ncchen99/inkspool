import { jsonForScript } from "../security/escape";

/**
 * Script + CSS injected into the sandboxed edit document (/r/:id/edit). The document has an opaque
 * origin (CSP sandbox without allow-same-origin), so it talks to the app only through postMessage:
 *  - messages *to* the app are posted with the app origin as targetOrigin;
 *  - messages *from* the app are accepted only when event.source is the parent window and
 *    event.origin equals the app origin.
 * Text is edited with native contenteditable (native undo stack); atomic visual blocks are
 * contenteditable=false and get a small hover bar.
 */
export const EDITOR_CSS = String.raw`
.ink-record{max-width:var(--ink-w,760px);transition:max-width .24s cubic-bezier(.16,1,.3,1)}
.ink-record[contenteditable="true"]{outline:none;caret-color:#D94B2B}
.ink-record [data-block-id]:not([data-ink-atomic]):hover{box-shadow:-14px 0 0 -12px rgba(37,84,199,.35)}
.ink-record [data-ink-atomic]{position:relative;border-radius:6px;transition:box-shadow .16s}
.ink-record [data-ink-atomic]:hover,.ink-record [data-ink-selected]{box-shadow:0 0 0 2px rgba(37,84,199,.45)}
.ink-record [data-ink-selected]:not([data-ink-atomic]){background:rgba(37,84,199,.07);border-radius:4px}
.ink-atomic-bar{position:absolute;top:8px;right:8px;z-index:5;display:flex;gap:4px;padding:4px;background:#171614;border-radius:8px;box-shadow:0 8px 24px -10px rgba(0,0,0,.5);font:500 13px/1 -apple-system,"PingFang TC","Noto Sans TC",sans-serif}
.ink-atomic-bar button{all:unset;cursor:pointer;color:#FAF7F2;padding:6px 8px;border-radius:5px;display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.ink-atomic-bar button:hover,.ink-atomic-bar button:focus-visible{background:rgba(255,255,255,.14)}
.ink-atomic-bar svg{width:15px;height:15px;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.ink-record .callout{margin:1.4em 0;padding:1em 1.2em;background:var(--surface);border-radius:8px}
.ink-record ul.checklist{list-style:none;padding-left:0}
.ink-record ul.checklist li{display:flex;gap:.6em;align-items:baseline}
.ink-record ul.checklist input{accent-color:#C4401F}
.ink-record table td,.ink-record table th{min-width:4em}
`;

const SPARKLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5c.6 3.9 2.1 5.4 6 6-3.9.6-5.4 2.1-6 6-.6-3.9-2.1-5.4-6-6 3.9-.6 5.4-2.1 6-6Z"/></svg>';
const UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19.5v-15M6.5 10 12 4.5 17.5 10"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.5v15M6.5 14l5.5 5.5 5.5-5.5"/></svg>';
const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15M10 4h4M6.5 7l.8 11.2A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.8L17.5 7"/></svg>';

export function bridgeScript(appOrigin: string): string {
  return String.raw`
(function () {
  "use strict";
  var APP = ${jsonForScript(appOrigin)};
  var art = document.querySelector("article.ink-record");
  if (!art) return;
  var lastRange = null;
  var saveTimer = null;
  var dirty = false;
  var bar = null;

  function post(msg) { msg.source = "inkspool-editor"; window.parent.postMessage(msg, APP); }

  function markAtomic() {
    art.setAttribute("contenteditable", "true");
    art.setAttribute("spellcheck", "true");
    art.querySelectorAll('[data-block-kind="atomic"]').forEach(function (el) { el.setAttribute("contenteditable", "false"); el.setAttribute("data-ink-atomic", ""); });
    art.querySelectorAll("svg, canvas, script, style").forEach(function (el) { if (!el.closest("[data-ink-atomic]")) el.setAttribute("contenteditable", "false"); });
  }

  function headings() {
    var out = [];
    art.querySelectorAll("h1, h2, h3").forEach(function (h, i) {
      var key = h.id || ("ink-h-" + i);
      if (!h.id) h.setAttribute("data-ink-anchor", key);
      out.push({ key: key, text: (h.textContent || "").trim().slice(0, 80), level: Number(h.tagName.charAt(1)) });
    });
    return out;
  }

  function serialize() {
    var clone = art.cloneNode(true);
    clone.querySelectorAll(".ink-atomic-bar").forEach(function (n) { n.remove(); });
    [clone].concat(Array.prototype.slice.call(clone.querySelectorAll("*"))).forEach(function (n) {
      ["contenteditable", "spellcheck", "data-ink-atomic", "data-ink-anchor", "data-ink-selected"].forEach(function (a) { n.removeAttribute(a); });
    });
    clone.querySelectorAll("img[data-asset-id]").forEach(function (img) { img.setAttribute("src", "{{asset:" + img.getAttribute("data-asset-id") + "}}"); });
    return clone.outerHTML;
  }

  function flushContent(extra) {
    clearTimeout(saveTimer);
    saveTimer = null;
    dirty = false;
    var msg = { type: "content", html: serialize(), headings: headings() };
    if (extra) for (var k in extra) msg[k] = extra[k];
    post(msg);
  }

  function changed(immediate) {
    clearTimeout(saveTimer);
    dirty = true;
    post({ type: "dirty" });
    saveTimer = setTimeout(function () { flushContent(); }, immediate ? 0 : 900);
  }

  function topBlock(node) {
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    var found = null;
    while (el && el !== art) { if (el.hasAttribute && el.hasAttribute("data-block-id")) found = el; el = el.parentElement; }
    // prefer the innermost block that is a direct child of article or of a top-level section
    el = node && (node.nodeType === 1 ? node : node.parentElement);
    while (el && el !== art) {
      if (el.hasAttribute("data-block-id") && (el.parentElement === art || (el.parentElement && el.parentElement.parentElement === art && el.parentElement.tagName === "SECTION"))) return el;
      el = el.parentElement;
    }
    return found;
  }

  function formats() {
    var f = {};
    ["bold", "italic", "underline", "strikeThrough", "insertUnorderedList", "insertOrderedList", "justifyCenter", "justifyRight"].forEach(function (c) { try { f[c] = document.queryCommandState(c); } catch (e) { f[c] = false; } });
    try { f.block = String(document.queryCommandValue("formatBlock") || "").toLowerCase(); } catch (e) { f.block = ""; }
    return f;
  }

  document.addEventListener("selectionchange", function () {
    var sel = document.getSelection();
    if (!sel || sel.rangeCount === 0 || !art.contains(sel.anchorNode)) return;
    var range = sel.getRangeAt(0);
    lastRange = range.cloneRange();
    if (sel.isCollapsed) { post({ type: "selection", collapsed: true }); return; }
    var r = range.getBoundingClientRect();
    var block = topBlock(range.commonAncestorContainer);
    post({ type: "selection", collapsed: false, rect: { x: r.left, y: r.top, w: r.width, h: r.height }, text: sel.toString().slice(0, 2000), blockId: block ? block.getAttribute("data-block-id") : null, formats: formats() });
  });

  function restore() {
    art.focus({ preventScroll: true });
    if (lastRange) { var sel = document.getSelection(); sel.removeAllRanges(); sel.addRange(lastRange); }
  }

  function safeUrl(u) { u = String(u || "").trim(); return /^(https?:|mailto:)/i.test(u) ? u : ""; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  function insertHTML(html) { restore(); document.execCommand("insertHTML", false, html); changed(); }

  window.addEventListener("message", function (e) {
    if (e.source !== window.parent || e.origin !== APP) return;
    var m = e.data || {};
    if (m.source !== "inkspool-app") return;
    switch (m.type) {
      case "exec":
        restore();
        if (m.cmd === "hiliteColor" || m.cmd === "foreColor") document.execCommand("styleWithCSS", false, true);
        if (m.cmd === "createLink") { var u = safeUrl(m.value); if (!u) return; document.execCommand("createLink", false, u); }
        else if (m.cmd === "formatBlock") document.execCommand("formatBlock", false, "<" + m.value + ">");
        else if (m.cmd === "code") { var t = document.getSelection().toString(); document.execCommand("insertHTML", false, "<code>" + esc(t) + "</code>"); }
        else document.execCommand(m.cmd, false, m.value || null);
        if (m.cmd === "hiliteColor" || m.cmd === "foreColor") document.execCommand("styleWithCSS", false, false);
        changed();
        break;
      case "insert-table":
        var rows = Math.max(1, Math.min(20, m.rows | 0)), cols = Math.max(1, Math.min(8, m.cols | 0));
        var h = "<table><thead><tr>"; for (var c = 0; c < cols; c++) h += "<th>標題</th>"; h += "</tr></thead><tbody>";
        for (var r2 = 0; r2 < rows; r2++) { h += "<tr>"; for (var c2 = 0; c2 < cols; c2++) h += "<td><br></td>"; h += "</tr>"; }
        insertHTML(h + "</tbody></table><p><br></p>");
        break;
      case "insert-checklist": insertHTML('<ul class="checklist"><li><input type="checkbox"> 待辦事項</li></ul>'); break;
      case "insert-callout": insertHTML('<aside class="callout"><p>重點提醒</p></aside><p><br></p>'); break;
      case "insert-image":
        insertHTML('<figure><img src="' + esc(m.src) + '" data-asset-id="' + esc(m.id) + '" alt="' + esc(m.alt || "") + '"><figcaption>' + esc(m.alt || "圖片說明") + "</figcaption></figure><p><br></p>");
        break;
      case "scroll-to":
        var target = art.querySelector('[id="' + CSS.escape(m.key) + '"], [data-ink-anchor="' + CSS.escape(m.key) + '"]');
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
        break;
      case "width": document.documentElement.style.setProperty("--ink-w", m.wide ? "1080px" : "760px"); break;
      case "mark-block":
        art.querySelectorAll("[data-ink-selected]").forEach(function (n) { n.removeAttribute("data-ink-selected"); });
        if (m.id) { var b = art.querySelector('[data-block-id="' + CSS.escape(m.id) + '"]'); if (b) { b.setAttribute("data-ink-selected", ""); b.scrollIntoView({ behavior: "smooth", block: "center" }); } }
        break;
      case "flush": flushContent({ flush: true, keepalive: !!m.keepalive }); break;
    }
  });

  // atomic block hover bar
  function showBar(block) {
    if (bar && bar.parentElement === block) return;
    hideBar();
    bar = document.createElement("div");
    bar.className = "ink-atomic-bar";
    bar.setAttribute("contenteditable", "false");
    bar.innerHTML = '<button type="button" data-a="ai">${SPARKLE}請 AI 調整圖表</button><button type="button" data-a="up" aria-label="上移">${UP}</button><button type="button" data-a="down" aria-label="下移">${DOWN}</button><button type="button" data-a="del" aria-label="刪除">${TRASH}</button>';
    bar.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
    bar.addEventListener("click", function (ev) {
      var btn = ev.target.closest("button"); if (!btn) return;
      var a = btn.getAttribute("data-a");
      var id = block.getAttribute("data-block-id");
      if (a === "ai") post({ type: "ask-ai", blockId: id, text: (block.textContent || "").trim().slice(0, 400), atomic: true });
      if (a === "up" || a === "down") {
        var sib = a === "up" ? block.previousElementSibling : block.nextElementSibling;
        while (sib && !sib.hasAttribute("data-block-id")) sib = a === "up" ? sib.previousElementSibling : sib.nextElementSibling;
        if (sib) { hideBar(); if (a === "up") sib.before(block); else sib.after(block); block.scrollIntoView({ block: "nearest", behavior: "smooth" }); changed(true); }
      }
      if (a === "del" && window.confirm("刪除這個圖表？可以用復原或版本紀錄找回。")) { hideBar(); block.remove(); changed(true); }
    });
    block.appendChild(bar);
  }
  function hideBar() { if (bar) { bar.remove(); bar = null; } }
  art.addEventListener("mouseover", function (e) { var b = e.target.closest && e.target.closest("[data-ink-atomic]"); if (b && art.contains(b)) showBar(b); });
  art.addEventListener("mouseleave", hideBar);
  art.addEventListener("focusin", function (e) { var b = e.target.closest && e.target.closest("[data-ink-atomic]"); if (b) showBar(b); });

  art.addEventListener("input", function () { changed(); });
  art.addEventListener("paste", function (e) {
    var text = e.clipboardData && e.clipboardData.getData("text/plain");
    if (text == null) return;
    e.preventDefault();
    document.execCommand("insertText", false, text);
  });
  art.addEventListener("drop", function (e) { e.preventDefault(); });
  document.addEventListener("keydown", function (e) {
    var mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); flushContent({ checkpoint: true }); }
    if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); post({ type: "request-link" }); }
  });
  document.addEventListener("click", function (e) { var a = e.target.closest && e.target.closest("a[href]"); if (a && art.contains(a) && !(e.metaKey || e.ctrlKey)) e.preventDefault(); });

  window.addEventListener("pagehide", function () { if (dirty) flushContent({ flush: true, keepalive: true }); });
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden" && dirty) flushContent({ flush: true, keepalive: true }); });

  markAtomic();
  post({ type: "ready", headings: headings() });
  // a selection made before the bridge loaded is reported too
  document.dispatchEvent(new Event("selectionchange"));
})();
`;
}

/** Inject editor CSS + bridge before </body>. */
export function withBridge(html: string, appOrigin: string): string {
  const inject = `<style>${EDITOR_CSS}</style><script>${bridgeScript(appOrigin)}</script>`;
  const i = html.lastIndexOf("</body>");
  return i < 0 ? html + inject : html.slice(0, i) + inject + html.slice(i);
}

/**
 * Tiny script for the read-only viewer (/r/:id/view): tells the app how far the record has scrolled,
 * so on a phone the app can slide its header away with the article. Posts only to the app origin
 * and reads nothing from the app.
 */
export function scrollReporterScript(appOrigin: string): string {
  return String.raw`
(function () {
  "use strict";
  var APP = ${jsonForScript(appOrigin)};
  var pending = 0;
  function send() {
    pending = 0;
    var y = window.scrollY || document.documentElement.scrollTop || 0;
    try { window.parent.postMessage({ source: "inkspool-view", type: "scroll", y: Math.max(0, Math.round(y)) }, APP); } catch (e) { /* no parent */ }
  }
  window.addEventListener("scroll", function () { if (!pending) pending = requestAnimationFrame(send); }, { passive: true });
  send();
})();
`;
}

export function withScrollReporter(html: string, appOrigin: string): string {
  const inject = `<script>${scrollReporterScript(appOrigin)}</script>`;
  const i = html.lastIndexOf("</body>");
  return i < 0 ? html + inject : html.slice(0, i) + inject + html.slice(i);
}
