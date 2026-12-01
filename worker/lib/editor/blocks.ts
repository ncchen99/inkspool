import { randomId } from "../security/crypto";

/**
 * Block model for the inline editor and AI patches.
 *  - Every direct child of <article class="ink-record"> (and of a top-level <section>) gets a stable
 *    `data-block-id`. Existing ids are kept, so ids survive edits and AI revisions.
 *  - Visual/interactive widgets (svg, figure containing svg, .diagram, .deck, .chart-widget, script
 *    blocks' containers) are marked `data-block-kind="atomic"`: the editor renders them
 *    contenteditable=false and only moves/deletes/asks-AI on them as a whole.
 */

const VOID = new Set(["area", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea"]);
const ATOMIC_CLASS = /\b(diagram|deck|chart-widget|slides|gallery|tldr-chart)\b/;
export const BLOCK_ID_RE = /^b-[a-z2-9]{8}$/;

interface OpenTag {
  name: string;
  start: number;
  end: number; // index after '>'
  attrs: string;
  selfClosing: boolean;
}

function scanTag(html: string, i: number): OpenTag | null {
  const m = /^<([A-Za-z][A-Za-z0-9-]*)/.exec(html.slice(i, i + 40));
  if (!m) return null;
  let j = i + m[0].length;
  let quote: string | null = null;
  while (j < html.length) {
    const ch = html[j]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") break;
    j++;
  }
  const attrs = html.slice(i + m[0].length, j);
  return { name: m[1]!.toLowerCase(), start: i, end: j + 1, attrs, selfClosing: /\/\s*$/.test(attrs) };
}

/** Find the end index (after closing tag) of the element starting at `tag`. */
function elementEnd(html: string, tag: OpenTag): number {
  if (VOID.has(tag.name) || tag.selfClosing) return tag.end;
  if (RAW.has(tag.name)) {
    const m = new RegExp(`</${tag.name}\\s*>`, "i").exec(html.slice(tag.end));
    return m ? tag.end + m.index + m[0].length : html.length;
  }
  let depth = 1;
  let i = tag.end;
  while (i < html.length && depth > 0) {
    const lt = html.indexOf("<", i);
    if (lt < 0) return html.length;
    if (html.startsWith("<!--", lt)) {
      const e = html.indexOf("-->", lt);
      i = e < 0 ? html.length : e + 3;
      continue;
    }
    const close = /^<\/([A-Za-z][A-Za-z0-9-]*)\s*>/.exec(html.slice(lt, lt + 60));
    if (close) {
      if (close[1]!.toLowerCase() === tag.name) depth--;
      i = lt + close[0].length;
      if (depth === 0) return i;
      continue;
    }
    const open = scanTag(html, lt);
    if (!open) {
      i = lt + 1;
      continue;
    }
    if (open.name === tag.name && !open.selfClosing) depth++;
    i = RAW.has(open.name) ? elementEnd(html, open) : open.end;
  }
  return i;
}

export interface Block {
  id: string;
  tag: string;
  atomic: boolean;
  start: number;
  end: number;
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
  return m ? (m[2] ?? m[3] ?? m[4] ?? "") : null;
}

function isAtomic(tag: OpenTag, inner: string): boolean {
  if (tag.name === "svg" || tag.name === "canvas" || tag.name === "script") return true;
  const cls = attr(tag.attrs, "class") ?? "";
  if (ATOMIC_CLASS.test(cls)) return true;
  if (tag.name === "figure" && /<svg\b/i.test(inner)) return true;
  if (/<script\b/i.test(inner)) return true;
  return false;
}

/** Iterate direct children of the element whose content spans [from, to). */
function children(html: string, from: number, to: number): { tag: OpenTag; end: number }[] {
  const out: { tag: OpenTag; end: number }[] = [];
  let i = from;
  while (i < to) {
    const lt = html.indexOf("<", i);
    if (lt < 0 || lt >= to) break;
    if (html.startsWith("<!--", lt)) {
      const e = html.indexOf("-->", lt);
      i = e < 0 ? to : e + 3;
      continue;
    }
    if (html[lt + 1] === "/") {
      i = html.indexOf(">", lt) + 1 || to;
      continue;
    }
    const tag = scanTag(html, lt);
    if (!tag) {
      i = lt + 1;
      continue;
    }
    const end = elementEnd(html, tag);
    out.push({ tag, end });
    i = end;
  }
  return out;
}

function articleBounds(html: string): { innerStart: number; innerEnd: number } | null {
  const m = /<article\b[^>]*>/i.exec(html);
  if (!m) return null;
  const tag = scanTag(html, m.index)!;
  const end = elementEnd(html, tag);
  const closeAt = html.lastIndexOf("</article", end);
  return { innerStart: tag.end, innerEnd: closeAt > tag.end ? closeAt : end };
}

/** Assign missing ids (and atomic markers) to top-level blocks. Idempotent. */
export function assignBlockIds(article: string, idGen: () => string = () => `b-${randomId("", 8)}`): string {
  const bounds = articleBounds(article);
  if (!bounds) return article;
  const edits: { at: number; text: string }[] = [];
  const seen = new Set<string>();
  const visit = (from: number, to: number, depth: number) => {
    for (const { tag, end } of children(article, from, to)) {
      if (tag.name === "script" || tag.name === "style") continue;
      const inner = article.slice(tag.end, end);
      const existing = attr(tag.attrs, "data-block-id");
      const atomic = isAtomic(tag, inner);
      let add = "";
      if (!existing || !BLOCK_ID_RE.test(existing) || seen.has(existing)) {
        let id = idGen();
        while (seen.has(id)) id = idGen();
        seen.add(id);
        add += ` data-block-id="${id}"`;
        if (existing) edits.push({ at: -1, text: "" }); // marker; removal handled below
      } else seen.add(existing);
      if (atomic && attr(tag.attrs, "data-block-kind") !== "atomic") add += ` data-block-kind="atomic"`;
      if (add) {
        const insertAt = tag.end - (tag.selfClosing ? 2 : 1);
        edits.push({ at: insertAt, text: add });
      }
      if (depth === 0 && tag.name === "section" && !atomic) visit(tag.end, end - `</${tag.name}>`.length, 1);
    }
  };
  visit(bounds.innerStart, bounds.innerEnd, 0);
  // drop invalid/duplicate ids before inserting fresh ones
  // one linear pass (was a whole-string copy per block: 388 ms for 300 KB, Phase 16 perf H1)
  const real = edits.filter((e) => e.at >= 0).sort((a, b) => a.at - b.at);
  const parts: string[] = [];
  let prev = 0;
  for (const e of real) {
    parts.push(article.slice(prev, e.at), e.text);
    prev = e.at;
  }
  parts.push(article.slice(prev));
  return dedupeIdAttrs(parts.join(""));
}

/** If an element ended up with two data-block-id attributes, keep the last (freshly assigned) one. */
function dedupeIdAttrs(html: string): string {
  return html.replace(/<([A-Za-z][A-Za-z0-9-]*)(\s[^>]*?data-block-id="[^"]*"[^>]*?data-block-id="[^"]*"[^>]*)>/g, (m, name: string, attrs: string) => {
    const ids = [...attrs.matchAll(/\sdata-block-id="([^"]*)"/g)];
    const keep = ids[ids.length - 1]![1];
    return `<${name}${attrs.replace(/\sdata-block-id="[^"]*"/g, "")} data-block-id="${keep}">`;
  });
}

/** List top-level blocks with offsets (after ids are assigned). */
export function listBlocks(article: string): Block[] {
  const bounds = articleBounds(article);
  if (!bounds) return [];
  const out: Block[] = [];
  const visit = (from: number, to: number, depth: number) => {
    for (const { tag, end } of children(article, from, to)) {
      const id = attr(tag.attrs, "data-block-id");
      if (id) out.push({ id, tag: tag.name, atomic: attr(tag.attrs, "data-block-kind") === "atomic", start: tag.start, end });
      if (depth === 0 && tag.name === "section" && attr(tag.attrs, "data-block-kind") !== "atomic") visit(tag.end, end - `</${tag.name}>`.length, 1);
    }
  };
  visit(bounds.innerStart, bounds.innerEnd, 0);
  return out;
}

export function getBlockHtml(article: string, id: string): string | null {
  const b = listBlocks(article).find((x) => x.id === id);
  return b ? article.slice(b.start, b.end) : null;
}

export type BlockOp =
  | { op: "replace_block"; id: string; html: string }
  | { op: "insert_after"; id: string; html: string }
  | { op: "insert_before"; id: string; html: string }
  | { op: "delete_block"; id: string }
  | { op: "move_block"; id: string; direction: "up" | "down" };

export class PatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PatchError";
  }
}

/**
 * Apply block operations in order. Unknown ids fail the whole patch (nothing partial is applied);
 * inserted/replaced HTML gets fresh block ids for any new top-level elements.
 */
export function applyBlockOps(article: string, ops: BlockOp[]): string {
  let html = article;
  for (const op of ops) {
    const blocks = listBlocks(html);
    const idx = blocks.findIndex((b) => b.id === op.id);
    if (idx < 0) throw new PatchError(`找不到區塊 ${op.id}`);
    const b = blocks[idx]!;
    switch (op.op) {
      case "replace_block": {
        // keep the original id on the first replacement element so anchors/comments survive
        const replacement = keepIdOnFirst(op.html.trim(), b.id);
        html = html.slice(0, b.start) + replacement + html.slice(b.end);
        break;
      }
      case "insert_after":
        html = `${html.slice(0, b.end)}\n${op.html.trim()}${html.slice(b.end)}`;
        break;
      case "insert_before":
        html = `${html.slice(0, b.start)}${op.html.trim()}\n${html.slice(b.start)}`;
        break;
      case "delete_block":
        html = html.slice(0, b.start) + html.slice(b.end);
        break;
      case "move_block": {
        const siblings = blocks.filter((x) => sameParent(blocks, x, b));
        const si = siblings.findIndex((x) => x.id === b.id);
        const other = siblings[op.direction === "up" ? si - 1 : si + 1];
        if (!other) break;
        const [first, second] = op.direction === "up" ? [other, b] : [b, other];
        const a = html.slice(first.start, first.end);
        const mid = html.slice(first.end, second.start);
        const c = html.slice(second.start, second.end);
        html = html.slice(0, first.start) + c + mid + a + html.slice(second.end);
        break;
      }
    }
  }
  return assignBlockIds(html);
}

function sameParent(blocks: Block[], x: Block, y: Block): boolean {
  const parentOf = (b: Block) => blocks.find((p) => p.start < b.start && p.end >= b.end && p.tag === "section")?.id ?? null;
  return parentOf(x) === parentOf(y);
}

function keepIdOnFirst(html: string, id: string): string {
  const m = /^<([A-Za-z][A-Za-z0-9-]*)([^>]*)>/.exec(html);
  if (!m) return html;
  const attrs = m[2]!.replace(/\sdata-block-id="[^"]*"/g, "");
  const selfClose = attrs.endsWith("/");
  return `<${m[1]}${selfClose ? attrs.slice(0, -1) : attrs} data-block-id="${id}"${selfClose ? "/" : ""}>${html.slice(m[0].length)}`;
}
