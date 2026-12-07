/**
 * 冒烟：第 5 页的「中八」练习台（#940）。
 *
 * 两条缝一起量：
 *  - `GamePage` 的分发：解锁后第 5 页有「斗地主 / 中八」两个标签，斗地主邀请卡还是原来的形状；
 *  - `BilliardsPanel` 在 480×300 的窄面板里开台、画布双视角、拖杆出杆、滚动与重摆。
 *
 * 桥是假的，物理是真的：HTTP 端点直接转给 `BilliardsService`（跟本机桥一样只传快照与动作），
 * 页面只拿快照画。这样量到的「出杆后变 rolling、停下来回 aim」不是桩出来的。
 *
 * Run: node probes/billiards-practice.mjs
 *      截图写到 .scratch/billiards-practice/。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";

import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const WEB_SRC = path.join(REPO, "web/src");
const OUT = path.join(REPO, ".scratch/billiards-practice");
const PORT = Number(process.env.PI_WEB_PORT ?? 0);
const VIEWPORT = { width: 480, height: 300 };

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mod = (p) => import(pathToFileURL(path.join(REPO, p)).href);
const { BilliardsService, BilliardsError } = await mod("peer/src/game/billiards/service.ts");

// ---------------------------------------------------------------- 页面 bundle

const bundled = await build({
  entryPoints: [path.join(WEB_SRC, "peer/game-page.ts")],
  bundle: true,
  format: "iife",
  globalName: "GamePageModule",
  platform: "browser",
  write: false,
  logLevel: "silent",
  loader: { ".css": "empty" },
});
const code = bundled.outputFiles[0]?.text ?? "";
check("esbuild 打出了 GamePage bundle", code.includes("var GamePageModule") || code.includes("GamePageModule ="));

// ---------------------------------------------------------------- 假桥 + 真服务

const service = new BilliardsService({ nodeId: "node-self", nickname: () => "我", log: () => {} });
let lastAct = null;
const billiardsErrors = [];

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};

const readBody = (req) =>
  new Promise((resolve) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
       <link rel="stylesheet" href="/peer/peer.css">
       <style>html,body{margin:0;height:100%}#app,#main{height:100%;min-height:0}</style>
       </head>
       <body><div id="app"></div><div id="main"></div></body></html>`,
    );
    return;
  }
  if (url.pathname === "/bundle.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    res.end(code);
    return;
  }
  if (url.pathname.startsWith("/api/peer/billiards/")) {
    const op = url.pathname.slice("/api/peer/billiards/".length);
    try {
      if (op === "open" && req.method === "POST") return json(res, 200, service.open());
      if (op === "state" && req.method === "GET") return json(res, 200, service.state());
      if (op === "leave" && req.method === "POST") return json(res, 200, service.leave());
      if (op === "close" && req.method === "POST") return json(res, 200, service.close());
      if (op === "act" && req.method === "POST") {
        const body = await readBody(req);
        lastAct = body;
        return json(res, 200, service.act(body.act, body.rev));
      }
      return json(res, 404, { error: "没有这个端点" });
    } catch (err) {
      const status = err instanceof BilliardsError ? err.status : 400;
      billiardsErrors.push({ op, status, message: String(err?.message ?? err) });
      return json(res, status, { error: String(err?.message ?? err), ...(err?.state ? { state: err.state } : {}) });
    }
  }
  if (url.pathname === "/api/peer/game/state") return json(res, 404, { error: "还没坐桌" });
  if (url.pathname === "/api/peer/game/scores") return json(res, 200, { total: 0, recent: [] });
  if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "not found" });

  const file = path.normalize(path.join(WEB_SRC, url.pathname.replace(/^\/+/, "")));
  if (!file.startsWith(WEB_SRC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404).end("not found");
    return;
  }
  const ext = path.extname(file);
  const type = ext === ".css" ? "text/css; charset=utf-8" : ext === ".js" ? "text/javascript" : "text/plain";
  res.writeHead(200, { "content-type": type });
  res.end(fs.readFileSync(file));
});

await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();

try {
  const context = await browser.newContext({ viewport: VIEWPORT, locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  const badResponses = [];
  const expectedMissing = (p) => p === "/favicon.ico" || p === "/api/peer/game/state";
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    // 预期的 404（斗地主大厅问「有没有坐桌」、浏览器要 favicon）是正常的空态，
    // 它们由下面的 `response` 清单单独核对；`Failed to load resource` 只是浏览器给这些 404 的一句回声。
    if (msg.text().includes("Failed to load resource")) return;
    errors.push(msg.text());
  });
  page.on("response", (res) => {
    const p = new URL(res.url()).pathname;
    if (res.status() >= 400 && !expectedMissing(p)) badResponses.push(`${res.status()} ${p}`);
  });

  await page.goto(base);
  await page.addScriptTag({ content: code });
  await page.evaluate(() => {
    const host = {
      ui: {
        shell: () => ({ body: document.createElement("div"), foot: document.createElement("div"), mount() {} }),
        input: () => document.createElement("input"),
        btn: (text) => {
          const b = document.createElement("button");
          b.textContent = text;
          return b;
        },
        close() {},
      },
      contacts: () => [],
      groups: () => [],
      nameOf: () => "",
      toast: (msg) => window.__toasts.push(msg),
      goGame() {},
      renderAll() {},
    };
    window.__toasts = [];
    window.__game = new window.GamePageModule.GamePage(host);
  });

  // 1. 第 5 页：解锁前 4 项，解锁后 5 项；默认仍是斗地主，邀请卡还是老样子。
  const before = await page.evaluate(() => window.__game.pages().length);
  check("解锁前导航只有 4 页", before === 4, String(before));
  await page.evaluate(() => localStorage.setItem("peer.gameUnlocked", "1"));
  const pages = await page.evaluate(() => window.__game.pages().map((p) => p.label));
  check("解锁后第 5 页在，标签还是「游戏」", pages.length === 5 && pages[4] === "游戏", pages.join("/"));

  const invite = await page.evaluate(() => {
    const card = window.__game.inviteCard({ tableId: "1234", token: "0123456789abcdef", host: "node-b" }, "乙", false);
    return { text: card.textContent ?? "", cls: card.className };
  });
  check("斗地主邀请卡没变（kind 缺省）", invite.cls === "ddz-invite" && invite.text.includes("斗地主邀请"));
  check("邀请卡没混进中八", !invite.text.includes("中八"));

  await page.evaluate(() => window.__game.paint("game", document.getElementById("main")));
  await page.waitForSelector(".gp-shell");
  let tabs = await page.locator(".gp-tab").allTextContents();
  check("第 5 页有「斗地主 / 中八」两个标签", tabs.join("/") === "斗地主/中八", tabs.join("/"));
  check(
    "默认还是斗地主大厅",
    (await page.locator(".ddz-root").count()) === 1 && (await page.locator(".bl-panel").isHidden()),
  );
  await page.screenshot({ path: path.join(OUT, "01-game-page.png") });

  // 2. 切到中八，480×300 里开练习台。
  await page.getByRole("tab", { name: "中八" }).click();
  await page.waitForSelector(".bl-panel .bl-hall");
  check("切到中八后是练习台大厅", (await page.locator(".bl-hall-title").textContent()) === "中八练习台");
  check("斗地主面板已让位", (await page.locator(".ddz-root").count()) === 0);

  await page.getByRole("button", { name: "开始练习" }).click();
  await page.waitForSelector(".bl-board:not([hidden])");
  await page.waitForTimeout(250);
  const meta = await page.locator(".bl-meta").textContent();
  check("开台后显示桌号与杆数", /桌号 \d{4} · 第 \d+ 杆/.test(meta ?? ""), meta ?? "");

  const layout = await page.evaluate(() => {
    const panel = document.querySelector(".bl-panel");
    const tabs = document.querySelector(".gp-tabs").getBoundingClientRect();
    const start = document.querySelector(".bl-stage").getBoundingClientRect();
    return {
      scrollW: document.documentElement.scrollWidth,
      panelScrollW: panel.scrollWidth,
      panelW: panel.clientWidth,
      tabsW: Math.round(tabs.width),
      stageW: Math.round(start.width),
      stageH: Math.round(start.height),
    };
  });
  check(
    "480×300 下页面不横向溢出",
    layout.scrollW <= VIEWPORT.width && layout.panelScrollW <= layout.panelW,
    JSON.stringify(layout),
  );
  check("台面画布有实际尺寸", layout.stageW >= 400 && layout.stageH >= 120, `${layout.stageW}×${layout.stageH}`);

  const painted = await page.evaluate(() => {
    const c = document.querySelector(".bl-canvas");
    const ctx = c.getContext("2d");
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let nonEmpty = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) nonEmpty += 1;
    return { w: c.width, h: c.height, nonEmpty };
  });
  check("画布真的画出台面与球", painted.nonEmpty > 10000, JSON.stringify(painted));

  // 3. 双视角：默认斜视，点一下变俯视（像素确实换了）。
  check("默认视角按钮写「俯视」", (await page.locator(".bl-tools .btn").first().textContent()) === "俯视");
  const side = await page.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  await page.getByRole("button", { name: "俯视" }).click();
  await page.waitForTimeout(120);
  const top = await page.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  check("切到俯视后画面变了", side !== top && side.length > 1000 && top.length > 1000);
  check("按钮回到「侧视」", (await page.locator(".bl-tools .btn").first().textContent()) === "侧视");
  await page.screenshot({ path: path.join(OUT, "02-top-view.png") });
  await page.getByRole("button", { name: "侧视" }).click();

  // 4. 杆法 + 杆角 + 拖杆出杆：页面把整套参数发给网络层。
  await page.locator(".bl-range").fill("30");
  await page.locator(".bl-spin-canvas").scrollIntoViewIfNeeded();
  const spin = await page.locator(".bl-spin-canvas").boundingBox();
  await page.mouse.click(spin.x + spin.width - 14, spin.y + spin.height / 2);
  await page.locator(".bl-stage").scrollIntoViewIfNeeded();
  const stage = await page.locator(".bl-stage").boundingBox();
  const cx = stage.x + stage.width / 2;
  const cy = stage.y + stage.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 14, cy, { steps: 3 });
  await page.mouse.up();

  for (let i = 0; i < 100 && !lastAct; i += 1) await sleep(20);
  check("拖杆松手后发出 shoot", lastAct?.act?.kind === "shoot", JSON.stringify(lastAct));
  const aim = lastAct?.act?.aim;
  check(
    "shoot 带上杆法 / 杆角 / 拖出来的力度",
    aim && aim.spinX > 0.2 && Number(aim.elevation) === 30 && aim.power > 0.05 && aim.power < 0.3,
    JSON.stringify(aim),
  );
  check("出杆带 rev", Number.isInteger(lastAct?.rev), JSON.stringify(lastAct?.rev));

  await page.waitForTimeout(1200);
  const rollingClock = await page.locator(".bl-clock").textContent();
  check("出杆后球钟在走", rollingClock !== "00:00", rollingClock ?? "");

  for (let i = 0; i < 160; i += 1) {
    const phase = await page.evaluate(async () => {
      const res = await fetch("/api/peer/billiards/state");
      const data = await res.json();
      return data.snapshot.phase;
    });
    if (phase === "aim") break;
    await sleep(50);
  }
  const settled = await page.evaluate(async () => {
    const res = await fetch("/api/peer/billiards/state");
    const data = await res.json();
    return data.snapshot;
  });
  check("这一杆停下来了（回到 aim）", settled.phase === "aim", settled.phase);
  check("停杆后有结果文案", typeof settled.result?.message === "string" && settled.result.message.length > 0);
  check("球钟回到 00:00", (await page.locator(".bl-clock").textContent()) === "00:00");

  // 5. 重摆。
  await page.getByRole("button", { name: "重摆" }).click();
  for (let i = 0; i < 100 && lastAct?.act?.kind !== "reset"; i += 1) await sleep(20);
  check("重摆发出 reset", lastAct?.act?.kind === "reset", JSON.stringify(lastAct?.act));
  await sleep(120);
  const resetMeta = await page.locator(".bl-meta").textContent();
  check("重摆后杆数归零", /第 0 杆/.test(resetMeta ?? ""), resetMeta ?? "");
  check("重摆后提示回到瞄准", (await page.locator(".bl-result").textContent())?.includes("松手出杆"));
  await page.screenshot({ path: path.join(OUT, "03-after-reset.png") });

  check("没有走错状态的中八请求", billiardsErrors.length === 0, JSON.stringify(billiardsErrors));
  check("没有预期之外的 4xx / 5xx", badResponses.length === 0, badResponses.join(" | "));
  check("页面没有 console / pageerror", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

if (bad > 0) {
  console.error(`\n${bad} 项失败`);
  process.exitCode = 1;
} else {
  console.log("\n全绿");
}
