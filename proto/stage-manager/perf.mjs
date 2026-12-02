/**
 * 主线程开销对照（一次性）：每个变体 × 两种动效，各换台 5 次，读 CDP Performance 指标的差值。
 *   node proto/stage-manager/perf.mjs     （playwright 查找顺序同 tools/playwright.mjs，可用 PW_PATH 指定）
 * 用 channel "chromium" + d3d11：默认的 headless shell 没有 GPU，合成层动画会被软件合成拖慢，量出来是反的。
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../../tools/playwright.mjs";
const { chromium } = await loadPlaywright();
const file = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "index.html")).href;
const browser = await chromium.launch({ channel: "chromium", args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 860 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send("Performance.enable");
const M = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
for (const v of ["A","B","C"]) for (const mode of ["", "layout"]) {
  await page.goto(`${file}?variant=${v}${mode ? "&mode=layout" : ""}`);
  await page.click("#live"); // 关掉吐字，只量切换本身
  await page.waitForTimeout(300);
  const a = await M();
  for (let i = 0; i < 5; i++) {
    const p = await page.evaluate(() => { const t = [...document.querySelectorAll(".win.thumb")].filter(e => e.style.opacity !== "0").sort((a,b)=>b.style.zIndex-a.style.zIndex)[0]; const r = t.getBoundingClientRect(); return { x: r.left + r.width*0.3, y: r.top + r.height/2 }; });
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(700);
  }
  const b = await M();
  const d = (k) => b[k] - a[k];
  console.log(`${v} ${(mode||"transform").padEnd(9)} 5 次切换: Layout ${d("LayoutCount")} 次 ${(d("LayoutDuration")*1000).toFixed(0)}ms · 样式 ${d("RecalcStyleCount")} 次 ${(d("RecalcStyleDuration")*1000).toFixed(0)}ms · 主线程任务 ${(d("TaskDuration")*1000).toFixed(0)}ms`);
}
await browser.close();
