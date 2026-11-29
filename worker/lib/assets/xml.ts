const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e] ?? "";
  });
}

/** Text of every DrawingML paragraph (`<a:p>`), runs joined, paragraphs separated by newlines. */
export function drawingParagraphs(xml: string): string[] {
  const out: string[] = [];
  for (const p of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const runs = [...p[1]!.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map((m) => decodeXmlEntities(m[1]!));
    const breaks = p[1]!.includes("<a:br") ? runs.join("") : runs.join("");
    const text = breaks.replace(/\s+/g, " ").trim();
    if (text) out.push(text);
  }
  return out;
}

/** Split a PresentationML slide into shapes with their placeholder type. */
export function shapes(xml: string): { phType: string | null; paragraphs: string[] }[] {
  const out: { phType: string | null; paragraphs: string[] }[] = [];
  for (const m of xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)) {
    const sp = m[0];
    const ph = /<p:ph\b([^>]*)\/?>/.exec(sp);
    let phType: string | null = null;
    if (ph) phType = /\btype="([^"]+)"/.exec(ph[1]!)?.[1] ?? "body";
    out.push({ phType, paragraphs: drawingParagraphs(sp) });
  }
  return out;
}

export function relationships(xml: string): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>();
  for (const m of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = m[1]!;
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
    const type = /\bType="([^"]+)"/.exec(attrs)?.[1] ?? "";
    if (id && target) map.set(id, { target: decodeXmlEntities(target), type });
  }
  return map;
}

/** Resolve a relative OOXML target against the part's directory, refusing to escape the package. */
export function resolvePartPath(baseDir: string, target: string): string | null {
  if (/^[a-z]+:/i.test(target)) return null; // external link
  const parts = (target.startsWith("/") ? target.slice(1) : `${baseDir}/${target}`).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(p);
  }
  return out.join("/");
}
