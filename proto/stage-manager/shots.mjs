/**
 * 台前调度原型的截图 + 帧数对照（一次性）。跑法：
 *   node proto/stage-manager/shots.mjs
 * playwright 走 tools/playwright.mjs 的查找顺序（PW_PATH → node_modules → npx 缓存）。
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../../tools/playwright.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = await loadPlaywright();
const file = pathToFileURL(path.join(here, "index.html")).href;

const browser = await chromium.launch({ channel: "chromium", args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, locale: "zh-CN" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

async function firstThumb() {
  return page.evaluate(() => {
    const mini = [...document.querySelectorAll(".mini-item:not([hidden]) .card")];
    if (mini.length) { const r = mini[0].getBoundingClientRect(); return { x: r.left + 40, y: r.top + 40 }; }
    const t = [...document.querySelectorAll(".win.thumb")].filter((e) => e.style.opacity !== "0").sort((a, b) => b.style.zIndex - a.style.zIndex)[0];
    const r = t.getBoundingClientRect();
    return { x: r.left + r.width * 0.3, y: r.top + r.height * 0.5 };
  });
}
const hud = () => page.evaluate(() => document.querySelector("#hud").textContent.split("上一次切换")[1] ?? "");

for (const v of ["A", "B", "B2", "C"]) {
  await page.goto(`${file}?variant=${v}`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(here, `shot-${v}.png`) });
  const p = await firstThumb();
  await page.mouse.move(p.x, p.y);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(here, `shot-${v}-hover.png`) });
  await page.mouse.click(p.x, p.y);
  await page.mouse.move(700, 400);
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(here, `shot-${v}-after.png`) });
}

// 帧数对照：主线程繁忙下，合成层 vs 布局属性，各换台 4 次
for (const mode of ["", "layout"]) {
  await page.goto(`${file}?variant=A${mode ? "&mode=layout" : ""}`);
  await page.click("#busy");
  await page.click("#count"); // 16 个会话
  await page.waitForTimeout(300);
  const runs = [];
  for (let i = 0; i < 4; i++) {
    const p = await firstThumb();
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(900);
    runs.push((await hud()).replace(/\s+/g, " ").trim().slice(0, 90));
  }
  console.log(mode || "transform", "\n  " + runs.join("\n  "));
}
// B+：滚轮滚到底再截一张
await page.goto(`${file}?variant=B2`);
await page.mouse.move(120, 500);
await page.mouse.wheel(0, 900);
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(here, "shot-B2-scrolled.png") });
// 动画中途截一帧（慢放）
await page.goto(`${file}?variant=C`);
await page.click("#slow");
const p = await firstThumb();
await page.mouse.click(p.x, p.y);
await page.waitForTimeout(900);
await page.screenshot({ path: path.join(here, "shot-C-midflight.png") });

console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "no page errors");
await browser.close();
