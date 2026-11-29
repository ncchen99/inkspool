const MAP: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };

/** Escape for HTML text and double/single-quoted attribute contexts. */
export function escapeHtml(input: unknown): string {
  return String(input ?? "").replace(/[&<>"'`]/g, (c) => MAP[c]!);
}

/** Collapse whitespace, strip control chars and cap length — for titles, OG text, folder names. */
export function cleanText(input: unknown, max: number): string {
  // eslint-disable-next-line no-control-regex
  const s = String(input ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  const collapsed = s.replace(/\s+/g, " ").trim();
  return [...collapsed].slice(0, max).join("");
}

/** Multi-line variant (keeps newlines) for notes and glossaries. */
export function cleanMultiline(input: unknown, max: number): string {
  // eslint-disable-next-line no-control-regex
  const s = String(input ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\r\n?/g, "\n");
  return [...s.trim()].slice(0, max).join("");
}

/** JSON for embedding inside a <script> element. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
