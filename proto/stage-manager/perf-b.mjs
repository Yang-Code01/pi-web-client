/**
 * B 与 B+ 的主线程开销对照（一次性）：16 个会话，短对话 / 长对话（每个 160 条）各换台 5 次。
 *   node proto/stage-manager/perf-b.mjs     （playwright 查找顺序同 tools/playwright.mjs，可用 PW_PATH 指定）
 * 每次点击前先悬停 250ms（B+ 会趁这段时间预画）。
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const file = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "index.html")).href;
const b = await chromium.launch({ channel: "chromium", args: ["--use-angle=d3d11", "--enable-gpu"] });
const p = await b.newPage({ viewport: { width: 1440, height: 860 } });
const errs = [];
p.on("pageerror", (e) => errs.push(e.message));
const cdp = await p.context().newCDPSession(p);
await cdp.send("Performance.enable");
const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));

for (const long of [0, 1]) {
  for (const v of ["B", "B2"]) {
    await p.goto(`${file}?variant=${v}${long ? "&long=1" : ""}`);
    await p.click("#count");
    await p.waitForTimeout(500);
    const nodes = await p.evaluate(() => document.getElementsByTagName("*").length);
    const a = await metrics();
    const clicks = [];
    for (let i = 0; i < 5; i++) {
      const q = await p.evaluate((isB2) => {
        const els = [...document.querySelectorAll(isB2 ? ".mini-item:not([hidden]) .card" : ".win.thumb")];
        const ok = els.filter((e) => getComputedStyle(e).opacity !== "0" && getComputedStyle(e).visibility !== "hidden");
        const r = ok.map((e) => e.getBoundingClientRect()).filter((x) => x.top > 120 && x.bottom < 840 && x.width > 20)[1];
        return { x: r.left + 30, y: r.top + 30 };
      }, v === "B2");
      await p.mouse.move(q.x, q.y);
      await p.waitForTimeout(250);
      await p.mouse.click(q.x, q.y);
      await p.waitForTimeout(800);
      clicks.push(await p.evaluate(() => (document.querySelector("#hud").textContent.match(/点击处理\s+([\d.]+) ms/) || [])[1]));
    }
    const z = await metrics();
    const d = (k) => z[k] - a[k];
    const ms = (k) => `${(d(k) * 1000).toFixed(0)}ms`;
    console.log(`${(v === "B2" ? "B+" : "B").padEnd(2)} ${long ? "长对话" : "短对话"} · 节点 ${nodes} · 点击处理 ${clicks.join("/")}ms · 5 次换台：布局 ${ms("LayoutDuration")} · 样式 ${ms("RecalcStyleDuration")} · 主线程任务 ${ms("TaskDuration")}`);
  }
}
console.log(errs.join("\n") || "no page errors");
await b.close();
