import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
const out = process.env.OUT ?? "/tmp/ink-review", base = "http://localhost:5173";
function wav(s, r = 16000) { const n = s*r*2, b = Buffer.alloc(44+n); b.write("RIFF",0); b.writeUInt32LE(36+n,4); b.write("WAVE",8); b.write("fmt ",12); b.writeUInt32LE(16,16); b.writeUInt16LE(1,20); b.writeUInt16LE(1,22); b.writeUInt32LE(r,24); b.writeUInt32LE(r*2,28); b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write("data",36); b.writeUInt32LE(n,40); for (let i=0;i<n/2;i++) b.writeInt16LE(Math.round(Math.sin(i/10)*2000),44+i*2); return b; }
writeFileSync(`${out}/m.wav`, wav(3));
const browser = await chromium.launch();
for (const scheme of (process.env.SCHEMES ?? "light,dark").split(",")) for (const [label, vp] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 375, height: 812 }]]) {
  const ctx = await browser.newContext({ viewport: vp, colorScheme: scheme, locale: process.env.LOC ?? "zh-TW" });
  const p = await ctx.newPage();
  const shot = async (n) => { await p.waitForTimeout(700); await p.screenshot({ path: `${out}/${scheme}-${label}-${n}.png`, fullPage: n !== "record" }); };
  await p.goto(base + "/"); await p.waitForTimeout(3500); await shot("home");
  await p.setInputFiles('[data-testid="file-input"]', `${out}/m.wav`);
  await p.waitForSelector(".file-row.is-done", { timeout: 30000 }); await shot("workspace");
  await p.click('[data-testid="start-job"]'); await p.waitForURL(/dev\/checkout/); await p.click('[data-testid="mock-pay"]');
  await p.waitForSelector('[data-testid="open-record"]', { timeout: 30000 }); await shot("job");
  await p.click('[data-testid="open-record"]'); await p.waitForSelector('[data-testid="record-frame"]'); await p.waitForTimeout(1200); await shot("record");
  await p.goto(base + "/library"); await shot("library");
  await ctx.close();
}
await browser.close(); console.log("done");
