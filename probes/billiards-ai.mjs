/**
 * 冒烟：中八人机练习桌（#944）。
 *
 * 量这三条缝：
 *  - 大厅能选「和电脑打一局」，开出来 1 号座是电脑、邀请按钮收起来、不联网；
 *  - 电脑真的会出杆：轮到它 → 页面写「电脑在想这一杆…」→ 约 1 秒后 shot 递增；
 *  - 一局能打完：人（这个探针用同一套规划器代打甲座）与电脑轮流把球清到 8 号，最后出结果。
 *
 * 桥是假的、物理与规则是真的：HTTP 端点转给 `BilliardsService`，假时钟只在推进物理 / 让电脑想的时候走，
 * 一局的几十杆才能在几秒里跑完。瞄准用 `peer/src/game/billiards/ai.ts` 的规划器（人机同一套脑子）。
 *
 * Run: node probes/billiards-ai.mjs
 *      截图写到 .scratch/billiards-ai/。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";
import { WebSocketServer } from "ws";

import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const WEB_SRC = path.join(REPO, "web/src");
const OUT = path.join(REPO, ".scratch/billiards-ai");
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
const { planBilliardsShot, planBilliardsPlacement, AI_THINK_MS } = await mod("peer/src/game/billiards/ai.ts");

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

let fakeNow = Date.now();
const service = new BilliardsService({ nodeId: "node-self", nickname: () => "我", log: () => {}, now: () => fakeNow });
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
      if (op === "open" && req.method === "POST") {
        const body = await readBody(req);
        return json(res, 200, service.open({ ai: body.ai === true }));
      }
      if (op === "state" && req.method === "GET") return json(res, 200, await service.state());
      if (op === "scores" && req.method === "GET") return json(res, 200, service.scoresView());
      if (op === "invite" && req.method === "POST") return json(res, 200, { ok: true, sent: 0, failed: [] });
      if (op === "leave" && req.method === "POST") return json(res, 200, await service.leave());
      if (op === "close" && req.method === "POST") return json(res, 200, service.close());
      if (op === "act" && req.method === "POST") {
        const body = await readBody(req);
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

// 帧通道（#943）：人机桌也走同一条 `/peer-ws`，页面滚球时照样能拿帧。
const frames = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (!req.url?.startsWith("/peer-ws")) {
    socket.destroy();
    return;
  }
  frames.handleUpgrade(req, socket, head, (ws) => {
    let off = () => {};
    try {
      off = service.framesFeed().subscribe((frame) => ws.send(JSON.stringify({ type: "gameFrame", frame })));
    } catch {
      ws.close();
      return;
    }
    ws.on("close", () => off());
  });
});
server.on("close", () => frames.close());

await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

// ---------------------------------------------------------------- 服务端小工具

const fetchState = async () => {
  const res = await fetch(`${base}/api/peer/billiards/state`);
  return res.json();
};

async function act(state, action) {
  const res = await fetch(`${base}/api/peer/billiards/act`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ act: action, rev: state.rev }),
  });
  if (!res.ok) throw new Error(`act ${action.kind} 失败：${res.status} ${await res.text()}`);
  return res.json();
}

// ---------------------------------------------------------------- 浏览器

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
  await page.evaluate(() => localStorage.setItem("peer.gameUnlocked", "1"));
  await page.evaluate(() => window.__game.paint("game", document.getElementById("main")));
  await page.waitForSelector(".gp-shell");
  await page.getByRole("tab", { name: "中八" }).click();
  await page.waitForSelector(".bl-panel .bl-hall");

  // 1. 大厅多了一个人机入口，原来的联机入口还在。
  const hallText = (await page.locator(".bl-hall").textContent()) ?? "";
  check("大厅写着人机练习桌不联网", hallText.includes("电脑打乙座，不联网"), hallText);
  check("大厅有「和电脑打一局」", (await page.getByRole("button", { name: "和电脑打一局" }).count()) === 1);
  check("大厅还有「开一张桌」", (await page.getByRole("button", { name: "开一张桌" }).count()) === 1);
  await page.screenshot({ path: path.join(OUT, "01-hall.png") });

  // 2. 开人机桌：座位条写着电脑，邀请按钮收起来。
  await page.getByRole("button", { name: "和电脑打一局" }).click();
  await page.waitForSelector(".bl-board:not([hidden])");
  await page.waitForTimeout(300);
  let st = await fetchState();
  check("开出来的是人机桌", st.ai === true, JSON.stringify({ ai: st.ai }));
  check("人机桌有两个座位，1 号是电脑", st.seats.length === 2 && st.seats[1].nickname === "电脑");
  const chips = await page.locator(".bl-seat").allTextContents();
  check("座位条把乙座写成电脑", chips.length === 2 && chips[1].includes("电脑"), chips.join("|"));
  check("人机桌不显示邀请按钮", await page.getByRole("button", { name: "邀请好友" }).isHidden());
  check("人机桌不开邀请弹层", (await page.locator(".bl-invite-pop").count()) === 0);
  const aiMeta = (await page.locator(".bl-meta").textContent()) ?? "";
  check("人机桌也显示桌号 / 局数 / 杆数", /桌号 \d{4} · 第 \d+ 局 · 第 \d+ 杆/.test(aiMeta), aiMeta);
  check("人机桌球钟还是 60 秒", /^0[01]:[0-5]\d$/.test((await page.locator(".bl-clock").textContent()) ?? ""));
  check("思考时间约 1 秒", AI_THINK_MS >= 900 && AI_THINK_MS <= 1200, String(AI_THINK_MS));
  await page.screenshot({ path: path.join(OUT, "02-ai-board.png") });

  // 3. 甲座开球（探针代打）：电脑那一座只能等它自己出手。
  const breakPlan = planBilliardsShot(st.snapshot, 0);
  check("开球计划先撞 1 号", breakPlan.target === 1, String(breakPlan.target));
  await act(st, { kind: "shoot", aim: breakPlan.aim });
  for (let i = 0; i < 80; i += 1) {
    st = await fetchState();
    if (st.snapshot.phase !== "rolling") break;
    fakeNow += 1500;
    await sleep(8);
  }
  check("开球停稳了", st.snapshot.phase !== "rolling", st.snapshot.phase);

  // 4. 轮到哪里就把这一局推完：甲座用规划器，乙座靠假时钟让它「想」完再出杆。
  let aiShots = 0;
  let thinkingSeen = false;
  let turns = 0;
  let aiFouls = 0;
  let aiPending = false;
  let lastAiShot = 0;
  for (let i = 0; i < 400 && st.snapshot.phase !== "over"; i += 1) {
    const snap = st.snapshot;
    if (snap.phase === "rolling") {
      fakeNow += 1500;
      await sleep(10);
      st = await fetchState();
      if (aiPending && st.snapshot.phase !== "rolling") {
        if (st.snapshot.result?.foul) aiFouls += 1;
        aiPending = false;
      }
      continue;
    }
    if (snap.turn === 1) {
      if (!thinkingSeen) {
        await page.waitForFunction(
          () => (document.querySelector(".bl-result")?.textContent ?? "").includes("电脑在想这一杆"),
          undefined,
          { timeout: 4000 },
        );
        thinkingSeen = true;
        await page.screenshot({ path: path.join(OUT, "03-ai-thinking.png") });
      }
      const before = st.snapshot.shot;
      fakeNow += 1200;
      await sleep(40);
      st = await fetchState();
      if (st.snapshot.shot > before) {
        aiShots += 1;
        aiPending = true;
        lastAiShot = st.rev;
      }
      turns += 1;
      continue;
    }
    const plan = planBilliardsShot(snap, 0);
    if (snap.phase === "placing") {
      const spot = planBilliardsPlacement(snap, 0);
      check("甲座自由球有合法落点", Boolean(spot));
      await act(st, { kind: "place", x: spot.x, y: spot.y });
    } else {
      if (snap.seats[0].onEight && snap.calledPocket === null) {
        await act(st, { kind: "call", pocket: plan.pocket ?? 4 });
      }
      const fresh = await fetchState();
      await act(fresh, { kind: "shoot", aim: plan.aim });
    }
    st = await fetchState();
    turns += 1;
  }

  console.log(
    `info 这一局：reason=${st.snapshot.reason} winner=${st.snapshot.winner} 杆数=${st.snapshot.shot} aiShots=${aiShots} turns=${turns} 比分=${st.snapshot.seats[0].score}:${st.snapshot.seats[1].score}`,
  );
  check("电脑真的出过杆", aiShots >= 1, `aiShots=${aiShots}`);
  check("电脑出杆前页面写着「电脑在想这一杆」", thinkingSeen);
  check("电脑没有一路犯规", aiFouls <= 3, `aiFouls=${aiFouls}`);
  check("一局打到了结果", st.snapshot.phase === "over", `${st.snapshot.phase}（turns=${turns}）`);
  check("结果里有人赢", st.snapshot.winner === 0 || st.snapshot.winner === 1, String(st.snapshot.winner));
  check("结果里有原因", typeof st.snapshot.reason === "string" && st.snapshot.reason.length > 0);
  check("电脑出过杆之后 rev 有推进", lastAiShot > 0);

  // 5. 页面把结果浮层画出来，赢家名字是「电脑」而不是「乙」。
  await page.waitForSelector(".bl-over:not([hidden])", { timeout: 5000 });
  const winnerText = (await page.locator(".bl-over-winner").textContent()) ?? "";
  check("结果浮层写了谁赢（人机桌上乙座叫电脑）", /(甲|电脑) 胜/.test(winnerText), winnerText);
  check("结果浮层写了原因", ((await page.locator(".bl-over-why").textContent()) ?? "").length > 0);
  check(
    "结果浮层写了比分与局数",
    /比分 \d : \d · 第 \d 局/.test((await page.locator(".bl-over-score").textContent()) ?? ""),
  );
  await page.screenshot({ path: path.join(OUT, "04-rack-over.png") });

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
