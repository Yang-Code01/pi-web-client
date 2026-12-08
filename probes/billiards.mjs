/**
 * 中八验收（#947）：一个入口把三支场景探针串起来跑，再补一段「三主题 × 字号 150% × 窄面板 + 声音」的检查。
 *
 * 三支子探针各管一段，这里不复制它们的摆位机器人：
 *  - `billiards-practice.mjs`：双视角、拖杆蓄力、杆法 / 杆角、自由球、指袋打 8 号、结算、下一局；
 *  - `billiards-match.mjs`：两台的邀请 / 座位口令、断线 45 秒托管、离开判负、关桌 410；
 *  - `billiards-ai.mjs`：人机桌、AI 摆自由球与出杆、结果卡。
 *
 * 本文件自己只做「排版 + 声音」这一段：假桥 + 真 `BilliardsService`，页面开一张练习桌，
 * 依次切 `mac-light / mac-dark / mac-midnight` 与 100% / 150% 字号，每种组合量一遍溢出与底栏，
 * 存一张截图；然后用一次鼠标拖杆验声音开着会响、关掉就静音（开关与斗地主共用 `peer.gameSfx`）。
 *
 * 截图写到 `.scratch/billiards/acceptance/<engine>/`（`.scratch/` 已 gitignore，不当像素基线提交）。
 *
 * Run: node probes/billiards.mjs                        # chromium，先跑三支子探针再跑本段
 *      PI_BILLIARDS_ENGINE=firefox node probes/billiards.mjs
 *      PI_BILLIARDS_SKIP_CHILDREN=1 …                  # 只跑本段（换引擎验收时用）
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";
import { WebSocketServer } from "ws";

import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const WEB_SRC = path.join(REPO, "web/src");
const ENGINE = process.env.PI_BILLIARDS_ENGINE ?? "chromium";
const SKIP_CHILDREN = process.env.PI_BILLIARDS_SKIP_CHILDREN === "1";
const OUT = path.join(REPO, ".scratch/billiards/acceptance", ENGINE);
const VIEWPORT = { width: 480, height: 300 };
const NARROW = { width: 320, height: 240 };
const THEMES = ["mac-light", "mac-dark", "mac-midnight"];

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mod = (p) => import(pathToFileURL(path.join(REPO, p)).href);

// ---------------------------------------------------------------- 1. 三支场景探针

if (SKIP_CHILDREN) {
  console.log("· 跳过三支子探针（PI_BILLIARDS_SKIP_CHILDREN=1）：只跑排版与声音这段");
} else {
  for (const name of ["billiards-practice.mjs", "billiards-match.mjs", "billiards-ai.mjs"]) {
    const started = Date.now();
    const run = spawnSync(process.execPath, [path.join(REPO, "probes", name)], {
      cwd: REPO,
      encoding: "utf8",
      env: process.env,
      timeout: 15 * 60 * 1000,
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    check(`${name} 全绿`, run.status === 0, `${seconds}s`);
    if (run.status !== 0) {
      const tail = `${run.stdout ?? ""}\n${run.stderr ?? ""}`.trim().split("\n").slice(-30).join("\n");
      console.error(tail);
    }
  }
}

// ---------------------------------------------------------------- 2. 假桥 + 真服务

const { BilliardsService, BilliardsError } = await mod("peer/src/game/billiards/service.ts");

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
check("esbuild 打出了 GamePage bundle", code.length > 1000);

let fakeNow = Date.now();
const service = new BilliardsService({
  nodeId: "node-self",
  nickname: () => "我",
  log: () => {},
  now: () => fakeNow,
  scorePath: path.join(OUT, "scores.json"),
});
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
       <style>html,body{margin:0;height:100%;overflow:hidden}
       #app{height:100%;zoom:var(--ui-scale,1)}#main{height:100%;min-height:0;display:flex;flex-direction:column}</style>
       </head>
       <body><div id="app"><div id="main"></div></div></body></html>`,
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
      if (op === "open" && req.method === "POST") {
        const body = await readBody(req);
        return json(res, 200, service.open({ ai: body.ai === true }));
      }
      if (op === "state" && req.method === "GET") return json(res, 200, await service.state());
      if (op === "scores" && req.method === "GET") return json(res, 200, service.scoresView());
      if (op === "leave" && req.method === "POST") return json(res, 200, await service.leave());
      if (op === "close" && req.method === "POST") return json(res, 200, service.close());
      if (op === "act" && req.method === "POST") {
        const body = await readBody(req);
        lastAct = body;
        return json(res, 200, await service.act(body.act, body.rev));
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

// 出杆后页面会连 `/peer-ws` 等帧（#943）：这里收下连接但不推帧，免得浏览器往 console 写连接失败。
const frames = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (!req.url?.startsWith("/peer-ws")) {
    socket.destroy();
    return;
  }
  frames.handleUpgrade(req, socket, head, (ws) => ws.on("close", () => ws.terminate()));
});
server.on("close", () => frames.close());

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const fetchState = async () => {
  const res = await fetch(`${base}/api/peer/billiards/state`);
  return res.json();
};
async function settle() {
  for (let i = 0; i < 120; i += 1) {
    const st = await fetchState();
    if (st.snapshot.phase !== "rolling") return st;
    fakeNow += 1500;
    await sleep(8);
  }
  throw new Error("球一直没停下来");
}

// ---------------------------------------------------------------- 3. 浏览器

const pw = await loadPlaywright();
const engine = pw[ENGINE];
check(`Playwright 里有 ${ENGINE}`, Boolean(engine));
if (!engine) throw new Error(`loadPlaywright() 没有 ${ENGINE}，已装的引擎：${Object.keys(pw).join(",")}`);
const browser = await engine.launch();

/** 一种主题 × 一档字号：量溢出、底栏，同时留一张截图。 */
async function layoutSample(page, theme, scale, viewport, shot) {
  await page.setViewportSize(viewport);
  await page.evaluate(
    ({ theme, scale }) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.ui = "mac";
      document.documentElement.style.setProperty("--ui-scale", String(scale));
    },
    { theme, scale },
  );
  await sleep(120);
  const m = await page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    const board = document.querySelector(".bl-board");
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      docOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      boardOverflowX: board ? board.scrollWidth - board.clientWidth : -1,
      boardOverflowY: board ? board.scrollHeight - board.clientHeight : -1,
      tools: box(".bl-tools"),
      controls: box(".bl-controls"),
      board: box(".bl-board"),
      bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
    };
  });
  const toolButtons = await page.locator(".bl-tools .btn").allTextContents();
  const tag = `${theme} / ${Math.round(scale * 100)}% / ${viewport.width}px`;
  check(
    `${tag}：面板与工具栏没横向溢出`,
    !m.docOverflowX && m.boardOverflowX <= 1,
    `doc=${m.docOverflowX} board=${m.boardOverflowX}`,
  );
  check(
    `${tag}：工具栏在窗口内`,
    Boolean(m.tools) && m.tools.left >= -1 && m.tools.right <= m.vw + 1,
    m.tools ? `right=${m.tools.right.toFixed(1)} vw=${m.vw}` : "没有 .bl-tools",
  );
  check(
    `${tag}：底栏与球桌没被推出窗口`,
    Boolean(m.controls) && Boolean(m.board) && m.controls.bottom <= m.vh + 1 && m.board.bottom <= m.vh + 1,
    m.controls ? `controls=${m.controls.bottom.toFixed(1)} board=${m.board.bottom.toFixed(1)} vh=${m.vh}` : "没有底栏",
  );
  await page.screenshot({ path: path.join(OUT, `${shot}-${theme}-${Math.round(scale * 100)}-${viewport.width}.png`) });
  return { ...m, toolButtons };
}

try {
  const context = await browser.newContext({ viewport: VIEWPORT, locale: "zh-CN" });
  // AudioContext 换成记账的假货：验的是「什么时候响、响几下」，不是合成波形。
  // 声音开关在面板构造时读 localStorage，所以两件都得在页面脚本之前种好。
  await context.addInitScript(() => {
    try {
      localStorage.setItem("peer.gameUnlocked", "1");
      localStorage.setItem("peer.gameSfx", "1");
    } catch {
      /* 隐身模式 */
    }
    window.__tones = 0;
    class Param {
      setValueAtTime() {}
      exponentialRampToValueAtTime() {}
    }
    class Node {
      connect(target) {
        return target;
      }
      start() {}
      stop() {}
    }
    class FakeAudioContext {
      constructor() {
        this.state = "running";
        this.currentTime = 0;
        this.sampleRate = 8000;
        this.destination = new Node();
      }
      createOscillator() {
        window.__tones += 1;
        const node = new Node();
        node.frequency = new Param();
        return node;
      }
      createGain() {
        const node = new Node();
        node.gain = new Param();
        return node;
      }
      createBuffer(_channels, length) {
        return { getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() {
        return new Node();
      }
      createBiquadFilter() {
        const node = new Node();
        node.Q = { value: 0 };
        node.frequency = new Param();
        return node;
      }
      resume() {
        return Promise.resolve();
      }
    }
    window.AudioContext = FakeAudioContext;
  });

  const page = await context.newPage();
  const errors = [];
  const badResponses = [];
  const expectedMissing = (p) => p === "/favicon.ico" || p === "/api/peer/game/state";
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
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
    window.__game.paint("game", document.getElementById("main"));
  });
  await page.waitForSelector(".gp-shell");
  await page.getByRole("tab", { name: "中八" }).click();
  await page.getByRole("button", { name: "开一张桌" }).click();
  await page.waitForSelector(".bl-board:not([hidden])");
  await page.waitForSelector(".bl-stage");

  // ------------------------------------------------------------ 4. 声音

  check(
    "声音按钮在顶栏，默认按 localStorage 开着",
    (await page.locator(".bl-sound").getAttribute("aria-pressed")) === "true",
  );
  check("声音按钮有可读的 title", (await page.locator(".bl-sound").getAttribute("title")) === "音效");

  const dragShoot = async () => {
    await page.locator(".bl-stage").scrollIntoViewIfNeeded();
    const stage = await page.locator(".bl-stage").boundingBox();
    const cx = stage.x + stage.width / 2;
    const cy = stage.y + stage.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 40, cy, { steps: 4 });
    await page.mouse.up();
    // Firefox 会先把拖杆过程中的 aim 送到（lastAct 立刻非空），shoot 是紧接着那一条。
    for (let i = 0; i < 120 && lastAct?.act?.kind !== "shoot"; i += 1) await sleep(20);
    return lastAct;
  };

  lastAct = null;
  await page.evaluate(() => (window.__tones = 0));
  const shot = await dragShoot();
  check("鼠标拖杆松手发出 shoot", shot?.act?.kind === "shoot", JSON.stringify(shot?.act?.kind));
  const powerFill = await page.locator(".bl-power-fill").evaluate((el) => el.style.width);
  check("力度条跟着拖杆填充", powerFill !== "" && powerFill !== "0%", powerFill);
  await sleep(250);
  const cueTones = await page.evaluate(() => window.__tones);
  check("出杆时声音响（声音开着）", cueTones > 0, `${cueTones} 个振荡器`);
  await settle();
  await sleep(900);

  await page.getByRole("button", { name: "重摆" }).click();
  await page.waitForTimeout(900);

  // 关掉声音：按钮变 🔇，localStorage 记 0，再打一杆不响。
  await page.locator(".bl-sound").click();
  check("点一下按钮变静音", (await page.locator(".bl-sound").getAttribute("aria-pressed")) === "false");
  check("静音写进 localStorage", (await page.evaluate(() => localStorage.getItem("peer.gameSfx"))) === "0");
  lastAct = null;
  await page.evaluate(() => (window.__tones = 0));
  const shotMuted = await dragShoot();
  check("静音后拖杆还是能出杆", shotMuted?.act?.kind === "shoot");
  await sleep(300);
  const mutedTones = await page.evaluate(() => window.__tones);
  check("静音后不出声", mutedTones === 0, `${mutedTones} 个振荡器`);
  await settle();
  await page.waitForTimeout(900);
  await page.locator(".bl-sound").click();
  check("再点一下恢复声音", (await page.locator(".bl-sound").getAttribute("aria-pressed")) === "true");

  // ------------------------------------------------------------ 4b. 辅助开关

  const assist = page.locator(".bl-assist");
  check("工具栏有辅助开关", (await assist.count()) === 1);
  check("辅助默认开着", (await assist.getAttribute("aria-pressed")) === "true");
  // 重摆到干净的一组球，确保轮到人、台面有白球，瞄准线真的画得出来。
  await page.getByRole("button", { name: "重摆" }).click();
  await page.waitForTimeout(500);
  const canvasBox = await page.locator(".bl-canvas").boundingBox();
  if (canvasBox) await page.mouse.move(canvasBox.x + canvasBox.width * 0.6, canvasBox.y + canvasBox.height * 0.5);
  await page.waitForTimeout(200);
  const canvasOn = await page.locator(".bl-stage").screenshot();
  await assist.click();
  check("点一下关辅助", (await assist.getAttribute("aria-pressed")) === "false");
  await page.waitForTimeout(200);
  const canvasOff = await page.locator(".bl-stage").screenshot();
  check("关辅助后瞄准线消失（画布变了）", !canvasOn.equals(canvasOff));
  await assist.click();

  // ------------------------------------------------------------ 5. 三主题 × 字号 150% × 窄面板

  await page.getByRole("button", { name: "重摆" }).click();
  await page.waitForTimeout(300);
  const samples = [];
  for (const theme of THEMES) {
    samples.push(await layoutSample(page, theme, 1, VIEWPORT, "01"));
    samples.push(await layoutSample(page, theme, 1.5, VIEWPORT, "02-150"));
  }
  samples.push(await layoutSample(page, "mac-midnight", 1.5, NARROW, "03-narrow-150"));
  for (const s of samples) {
    check(`工具行 6 个按钮都在（${s.vw}px）`, s.toolButtons.length === 6, s.toolButtons.join("/"));
  }
  const themedBackgrounds = [...new Set(samples.filter((s) => s.vw === VIEWPORT.width).map((s) => s.bg))];
  check("三套主题的背景 token 各不相同", themedBackgrounds.length === 3, themedBackgrounds.join(" | "));

  // 回到 100% / 浅色，别把下次手动打开的状态留在 150%。
  await page.setViewportSize(VIEWPORT);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "mac-light";
    document.documentElement.style.setProperty("--ui-scale", "1");
  });

  check("没有意料之外的 console / pageerror", errors.length === 0, errors.join(" | "));
  check("没有意料之外的 4xx / 5xx", badResponses.length === 0, badResponses.join(" | "));
  check("没有服务端动作错误", billiardsErrors.length === 0, JSON.stringify(billiardsErrors));
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

if (bad > 0) {
  console.error(`\n${bad} 项失败`);
  process.exitCode = 1;
} else {
  console.log(`\n全绿（${ENGINE}，截图 ${path.relative(REPO, OUT)}）`);
}
