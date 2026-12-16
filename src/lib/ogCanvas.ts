import { layoutOgCard, OG_COLORS, OG_HEIGHT, OG_WIDTH, type OgCardInput } from "../../shared/og";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Render the 1200×630 share card on a canvas (brand fonts are already loaded in the app). */
export async function renderOgCard(input: OgCardInput, canvas = document.createElement("canvas")): Promise<HTMLCanvasElement> {
  canvas.width = OG_WIDTH;
  canvas.height = OG_HEIGHT;
  const ctx = canvas.getContext("2d")!;
  await document.fonts.ready;
  // Paper with a faint fibre grain, written as fully opaque pixels. putImageData replaces pixels
  // rather than blending them, so a grain layer with transparent gaps used to wipe the paper fill:
  // the card became transparent, which the JPEG encoder turns black, and the dark ink text vanished.
  const [pr, pg, pb] = hexRgb(OG_COLORS.paper);
  const paper = ctx.createImageData(OG_WIDTH, OG_HEIGHT);
  const fibre = 23;
  const a = 14 / 255;
  const mix = (c: number) => Math.round(c * (1 - a) + fibre * a);
  let seed = 7;
  for (let i = 0; i < paper.data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const dot = seed % 255 < 18;
    paper.data[i] = dot ? mix(pr) : pr;
    paper.data[i + 1] = dot ? mix(pg) : pg;
    paper.data[i + 2] = dot ? mix(pb) : pb;
    paper.data[i + 3] = 255;
  }
  ctx.putImageData(paper, 0, 0);
  const measure = (text: string, font: string) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };
  const layout = layoutOgCard(input, measure);
  ctx.textBaseline = "alphabetic";
  for (const l of layout.lines) {
    ctx.font = l.font;
    ctx.fillStyle = l.color;
    ctx.fillText(l.text, l.x, l.y);
  }
  ctx.fillStyle = OG_COLORS.rule;
  ctx.fillRect(layout.rule.x1, layout.rule.y, layout.rule.x2 - layout.rule.x1, 1.5);
  try {
    const moku = await loadImage("/moku/ready.svg");
    const m = layout.mascot;
    ctx.drawImage(moku, m.x, m.y - m.size / 2, m.size, m.size);
  } catch {
    /* mascot optional */
  }
  return canvas;
}

export async function ogJpegBase64url(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), "image/jpeg", 0.86));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
