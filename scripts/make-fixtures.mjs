// Builds synthetic but realistic PM-audit fixtures (no personal data):
//   tests/fixtures/pm/book-club-deck.pdf   3 pages, CJK text, an embedded raster chart
//   tests/fixtures/pm/chart.png            chart used inside the PPTX
//   tests/fixtures/pm/photo-1.jpg, photo-2.jpg
// The PPTX is built by scripts/make-pptx.py (python-pptx, run via uv).
import { chromium } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const out = "tests/fixtures/pm";
await mkdir(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 800, height: 450 } });

const chart = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450">
<rect width="800" height="450" fill="#FAF7F2"/><text x="40" y="60" font-size="30" font-family="sans-serif" fill="#171614">每月出席人數 Attendance</text>
${[18, 22, 27, 31, 26, 34].map((v, i) => `<rect x="${70 + i * 115}" y="${400 - v * 9}" width="70" height="${v * 9}" fill="${i === 5 ? "#D94B2B" : "#2554C7"}"/><text x="${105 + i * 115}" y="${390 - v * 9}" font-size="20" text-anchor="middle" font-family="monospace">${v}</text>`).join("")}
</svg>`;
await p.setContent(`<body style="margin:0">${chart}</body>`);
await p.screenshot({ path: `${out}/chart.png` });
const chartData = (await p.screenshot()).toString("base64");

for (const [i, sky, ground] of [[1, "#9CC3E6", "#5E8C4A"], [2, "#F2C894", "#8A6A4E"]]) {
  await p.setContent(`<body style="margin:0"><svg width="800" height="450"><rect width="800" height="450" fill="${sky}"/><circle cx="620" cy="110" r="60" fill="#FFF3C4"/><rect y="300" width="800" height="150" fill="${ground}"/>
  ${[0, 1, 2, 3, 4].map((k) => `<circle cx="${150 + k * 120}" cy="260" r="34" fill="#2A2622"/><rect x="${118 + k * 120}" y="290" width="64" height="90" rx="20" fill="#${["D94B2B", "2554C7", "2E7D5B", "C47A1E", "6B4A32"][k]}"/>`).join("")}
  <rect x="80" y="380" width="640" height="40" fill="#E9E1D4"/></svg></body>`);
  await p.screenshot({ path: `${out}/photo-${i}.jpg`, type: "jpeg", quality: 82 });
}

await p.setContent(`<!doctype html><html lang="zh-Hant"><head><style>
@page{size:1280px 720px;margin:0} body{margin:0;font-family:"PingFang TC","Noto Sans TC",sans-serif}
section{width:1280px;height:720px;box-sizing:border-box;padding:64px 80px;page-break-after:always;background:#FAF7F2}
h1{font-size:56px;margin:0 0 24px} h2{font-size:44px;margin:0 0 24px} li{font-size:30px;line-height:1.6}
</style></head><body>
<section><h1>科技讀書會 · 第三次聚會</h1><ul><li>網站搬到 Cloudflare Workers</li><li>三月主題：《原子習慣》</li><li>四月：AI agent 實作分享</li></ul></section>
<section><h2>出席人數逐月成長</h2><img src="data:image/png;base64,${chartData}" style="width:760px"><p style="font-size:26px">六月出席 34 人，創新高</p></section>
<section><h2>待決事項</h2><ul><li>逐字稿要不要公開？</li><li>錄音整理由念誠負責，一週內完成</li><li>場地：下次改到松山文創</li></ul></section>
</body></html>`);
await p.pdf({ path: `${out}/book-club-deck.pdf`, width: "1280px", height: "720px", printBackground: true });
await b.close();
console.log("fixtures written to", out);
