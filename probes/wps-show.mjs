/**
 * WPS 放映 harness 探针：逐页截图 + 翻页 + 右键菜单 + Esc，输出到
 * .scratch/wps-ppt-preview/evidence/web/，与 WPS 实拍（evidence/runtime/）做差分校准。
 *
 * 用法：先起 vite（见 PLAN.md），再 `node probes/wps-show.mjs [url]`。
 */
import { loadPlaywright } from "../tools/playwright.mjs";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";

const url = process.argv[2] ?? "http://127.0.0.1:5199/wps-harness.html";
const outDir = path.join(REPO, ".scratch", "wps-ppt-preview", "evidence", "web");
fs.mkdirSync(outDir, { recursive: true });

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "zh-CN" });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));
page.on("console", (m) => {
  if (m.type() === "error") console.log("CONSOLE:", m.text().slice(0, 300));
});
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForFunction(() => document.title === "wps-show-ready" || document.title === "wps-show-exited", null, {
  timeout: 15000,
});
const shot = async (name) => {
  await page.screenshot({ path: path.join(outDir, name) });
  console.log("shot", name);
};
await shot("web-1-title.png");
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(600);
await shot("web-2-bullets.png");
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(600);
await shot("web-3-shapes.png");
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(600);
await shot("web-4-picture.png");
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(600);
await shot("web-5-theme.png");
// 右键菜单
await page.mouse.click(640, 400, { button: "right" });
await page.waitForTimeout(400);
await shot("web-6-menu.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
// 演讲者视图：点放映角落的悬浮钮
await page.click(".wps-pres-entry");
await page.waitForTimeout(600);
await shot("web-8-pres.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await shot("web-7-after-esc.png");
console.log("title:", await page.title());
await browser.close();
