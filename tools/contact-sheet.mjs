// 验证矩阵：每个测试 deck 逐页截主画布，拼接触图存 evidence/web/sheet-<deck>.png
import { loadPlaywright } from "file:///F:/pi-web-client-wt/feat/wps-ppt-preview/tools/playwright.mjs";
import fs from "node:fs";
import path from "node:path";

const { chromium } = await loadPlaywright();
const b = await chromium.launch();
const OUT = "F:/pi-web-client-wt/feat/wps-ppt-preview/.scratch/wps-ppt-preview/evidence/web";
const decks = [
  ["wps-t169.pptx", 5],
  ["wps-t43.pptx", 3],
  ["wps-tdge.pptx", 6],
];
for (const [name, n] of decks) {
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.log("PAGEERROR", name, e.message.slice(0, 160)));
  await p.goto(`http://127.0.0.1:5199/wps-harness.html?pptx=${encodeURIComponent(name)}`, { waitUntil: "networkidle" });
  await p.waitForTimeout(1500);
  const shots = [];
  for (let i = 0; i < n; i++) {
    const el = p.locator("canvas").first();
    shots.push((await el.screenshot()).toString("base64"));
    if (i < n - 1) {
      await p.keyboard.press("ArrowRight");
      await p.waitForTimeout(350);
    }
  }
  await ctx.close();
  // 拼图
  const comp = await b.newPage();
  await comp.goto("about:blank");
  const data = await comp.evaluate(async (imgs) => {
    const images = await Promise.all(
      imgs.map(
        (d) =>
          new Promise((res) => {
            const im = new Image();
            im.onload = () => res(im);
            im.src = "data:image/png;base64," + d;
          }),
      ),
    );
    const cw = 420;
    const ch = Math.round((images[0].height / images[0].width) * cw);
    const cols = 3;
    const rows = Math.ceil(images.length / cols);
    const c = document.createElement("canvas");
    c.width = cols * cw + (cols + 1) * 8;
    c.height = rows * (ch + 26) + 8;
    const g = c.getContext("2d");
    g.fillStyle = "#111";
    g.fillRect(0, 0, c.width, c.height);
    images.forEach((im, i) => {
      const x = 8 + (i % cols) * (cw + 8);
      const y = 8 + Math.floor(i / cols) * (ch + 26);
      g.fillStyle = "#888";
      g.font = "14px monospace";
      g.fillText(`slide ${i + 1}`, x, y + 16);
      g.drawImage(im, x, y + 20, cw, ch);
    });
    return c.toDataURL("image/png");
  }, shots);
  fs.writeFileSync(path.join(OUT, `sheet-${name.replace(".pptx", "")}.png`), Buffer.from(data.split(",")[1], "base64"));
  console.log("sheet", name);
}
await b.close();
