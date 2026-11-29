export interface PdfPage {
  index: number;
  text: string;
}

export interface PdfResult {
  pages: PdfPage[];
  totalPages: number;
}

export const MAX_PDF_BYTES = 60 * 1024 * 1024;
export const MAX_PDF_PAGES = 400;

/** Extract per-page text with unpdf (serverless pdf.js build). Loaded lazily to keep cold starts small. */
export async function extractPdfText(bytes: Uint8Array): Promise<PdfResult> {
  if (bytes.length > MAX_PDF_BYTES) throw new Error("PDF 超過 60 MB，請先壓縮或改傳 PPTX");
  const { extractText, getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(bytes, { disableFontFace: true, useSystemFonts: false } as Parameters<typeof getDocumentProxy>[1]);
  try {
    if (doc.numPages > MAX_PDF_PAGES) throw new Error(`PDF 超過 ${MAX_PDF_PAGES} 頁`);
    const { text, totalPages } = await extractText(doc, { mergePages: false });
    return {
      totalPages,
      pages: text.map((t, i) => ({ index: i + 1, text: t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() })),
    };
  } finally {
    const d = doc as unknown as { destroy?: () => Promise<void>; cleanup?: () => Promise<void> };
    await (d.destroy ?? d.cleanup)?.call(doc);
  }
}
