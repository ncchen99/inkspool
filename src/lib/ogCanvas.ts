import { layoutOgCard, OG_COLORS, OG_HEIGHT, OG_WIDTH, type OgCardInput } from "../../shared/og";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** Render the 1200×630 share card on a canvas (brand fonts are already loaded in the app). */
export async function renderOgCard(input: OgCardInput, canvas = document.createElement("canvas")): Promise<HTMLCanvasElement> {
  canvas.width = OG_WIDTH;
  canvas.height = OG_HEIGHT;
  const ctx = canvas.getContext("2d")!;
  await document.fonts.ready;
  ctx.fillStyle = OG_COLORS.paper;
  ctx.fillRect(0, 0, OG_WIDTH, OG_HEIGHT);
  // fibre grain
  const grain = ctx.createImageData(OG_WIDTH, OG_HEIGHT);
  let seed = 7;
  for (let i = 0; i < grain.data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const v = seed % 255 < 18 ? 23 : 0;
    grain.data[i] = grain.data[i + 1] = grain.data[i + 2] = v;
    grain.data[i + 3] = v ? 14 : 0;
  }
  ctx.putImageData(grain, 0, 0);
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
