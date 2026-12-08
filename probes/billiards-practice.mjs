/**
 * 冒烟：第 5 页的「中八」练习台（#940 / #941）。
 *
 * 三条缝一起量：
 *  - `GamePage` 的分发：解锁后第 5 页有「斗地主 / 中八」两个标签，斗地主邀请卡还是原来的形状；
 *  - `BilliardsPanel` 在 480×300 的窄面板里开台、双视角、拖杆出杆、自由球摆位、结果浮层；
 *  - 规则真的能打完一局：开球 → 犯规换人拿自由球 → 定组 → 清组 → 指袋打 8 号 → 本局结束 → 再来一局。
 *
 * 桥是假的，物理与规则是真的：HTTP 端点直接转给 `BilliardsService`（跟本机桥一样只传快照与动作），
 * 页面只拿快照画。因为服务端按「请求之间的真实时间」推进，探针自带一个假时钟（`fakeNow`），
 * 只在滚球时往前走，一局的几十杆才能在几秒里跑完。
 *
 * 摆位与瞄准由这里的小机器人算：自由球摆在目标球与袋口的连线上（幽灵球瞄准），
 * 每一杆都是零切角的直球；拿不到自由球时故意空杆，把自由球让给对手（练习台两个座位都归这里）。
 *
 * Run: node probes/billiards-practice.mjs
 *      截图写到 .scratch/billiards-practice/。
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
const tableMod = await mod("peer/src/game/billiards/table.ts");
const rulesMod = await mod("peer/src/game/billiards/rules.ts");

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
const service = new BilliardsService({
  nodeId: "node-self",
  nickname: () => "我",
  log: () => {},
  now: () => fakeNow,
  scorePath: path.join(OUT, "scores.json"),
});
let lastAct = null;
// 战绩块要有记录的那一份才能验：这一台只打练习台，永远记不到战绩，所以由探针换一本假的。
let scoreFixture = null;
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
      if (op === "scores" && req.method === "GET") return json(res, 200, scoreFixture ?? service.scoresView());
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

// 帧通道（#943）：桥的 `/peer-ws` 把这一桌的滚球帧转成 `gameFrame` 推给页面，轮询照旧。
const frames = new WebSocketServer({ noServer: true });
let frameSends = 0;
server.on("upgrade", (req, socket, head) => {
  if (!req.url?.startsWith("/peer-ws")) {
    socket.destroy();
    return;
  }
  frames.handleUpgrade(req, socket, head, (ws) => {
    let off = () => {};
    try {
      off = service.framesFeed().subscribe((frame) => {
        frameSends += 1;
        ws.send(JSON.stringify({ type: "gameFrame", frame }));
      });
    } catch {
      ws.close(); // 还没开台：页面等滚球时再连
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

/** 滚球时把假时钟往前推，直到这一杆停下来（球停了 / 换人 / 本局结束）。 */
async function settle() {
  for (let i = 0; i < 120; i += 1) {
    const st = await fetchState();
    if (st.snapshot.phase !== "rolling") return st;
    fakeNow += 1500;
    await sleep(8);
  }
  throw new Error("球一直没停下来");
}

async function act(state, action) {
  const res = await fetch(`${base}/api/peer/billiards/act`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ act: action, rev: state.rev }),
  });
  if (!res.ok) throw new Error(`act ${action.kind} 失败：${res.status} ${await res.text()}`);
  return res.json();
}

// ---------------------------------------------------------------- 摆位 / 瞄准机器人

const R = tableMod.BILLIARDS_TABLE.ballRadius;
const HALF_L = tableMod.BILLIARDS_HALF_LENGTH;
const HALF_W = tableMod.BILLIARDS_HALF_WIDTH;
const POCKETS = tableMod.BILLIARDS_POCKETS;
const FRICTION = 380;
const MAX_V = 9500;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/** 从 a 到 b 的一条直线，有没有别的活球挡在中间（球心离线段不到 `pad`）。 */
function pathClear(a, b, balls, ignore, pad) {
  for (const ball of balls) {
    if (ball.potted || ball.number === 0 || ignore.includes(ball.number)) continue;
    if (distToSegment(ball.x, ball.y, a.x, a.y, b.x, b.y) < pad) return false;
  }
  return true;
}

/** 该打哪几号球：自己组，清完了就是 8 号；台面开放时除了 8 号都行。 */
function targetsFor(seat, balls) {
  return balls.filter((b) => {
    if (b.potted || b.number === 0) return false;
    if (seat.onEight) return b.number === 8;
    if (!seat.group) return b.number !== 8;
    return rulesMod.groupOf(b.number) === seat.group;
  });
}

/**
 * 自由球的一杆：把白球摆在目标球与袋口的延长线上，零切角推进袋。
 * 返回 { spot, angle, power, pocket, target }，一个都摆不出来时返回 null。
 */
function planShot(snap) {
  const seat = snap.seats[snap.turn];
  let best = null;
  for (const ball of targetsFor(seat, snap.balls)) {
    for (let pi = 0; pi < POCKETS.length; pi += 1) {
      const pocket = POCKETS[pi];
      const dx = pocket.x - ball.x;
      const dy = pocket.y - ball.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;
      const ux = dx / len;
      const uy = dy / len;
      const ghost = { x: ball.x - ux * 2 * R, y: ball.y - uy * 2 * R };
      if (!pathClear(ball, pocket, snap.balls, [ball.number], 2 * R + 4)) continue;
      // 白球可以放在幽灵点的任意一侧（允许切球），越正、越近的优先。
      for (const cutDeg of [0, 15, -15, 30, -30, 45, -45, 60, -60]) {
        const cut = (cutDeg * Math.PI) / 180;
        const bx = -(ux * Math.cos(cut) - uy * Math.sin(cut));
        const by = -(ux * Math.sin(cut) + uy * Math.cos(cut));
        for (const gap of [2 * R + 40, 2 * R + 140, 2 * R + 300, 2 * R + 520]) {
          const spot = { x: ghost.x + bx * gap, y: ghost.y + by * gap };
          if (!tableMod.billiardsCueSpotAllowed(snap.balls, spot.x, spot.y)) continue;
          if (!pathClear(spot, ghost, snap.balls, [ball.number], 2 * R + 1)) continue;
          const cueDist = gap;
          const vObj = Math.sqrt(2 * FRICTION * len) * 1.3 + 120;
          const vContact = vObj / 0.975 / Math.max(0.35, Math.cos(cut));
          const v0 = Math.sqrt(vContact * vContact + 2 * FRICTION * cueDist);
          const plan = {
            spot,
            angle: Math.atan2(ghost.y - spot.y, ghost.x - spot.x),
            power: clamp(v0 / MAX_V, 0.05, 0.95),
            pocket: pi,
            target: ball.number,
            cost: len + cueDist * 0.2 + Math.abs(cutDeg) * 8,
          };
          if (!best || plan.cost < best.cost) best = plan;
        }
      }
    }
  }
  return best;
}

/** 直线球全被挡死时，把白球摆到目标球附近、正对着它打一杆，先把球堆撞散。 */
function bumpShot(snap) {
  const seat = snap.seats[snap.turn];
  for (const ball of targetsFor(seat, snap.balls)) {
    if (ball.number === 8) continue;
    for (let i = 0; i < 24; i += 1) {
      const angle = (i / 24) * Math.PI * 2;
      const spot = { x: ball.x + Math.cos(angle) * 260, y: ball.y + Math.sin(angle) * 260 };
      if (!tableMod.billiardsCueSpotAllowed(snap.balls, spot.x, spot.y)) continue;
      if (!pathClear(spot, ball, snap.balls, [ball.number], 2 * R + 1)) continue;
      return {
        spot,
        angle: Math.atan2(ball.y - spot.y, ball.x - spot.x),
        power: 0.55,
        pocket: null,
        target: ball.number,
      };
    }
  }
  return null;
}

/** 摆位摆不出直线球时的退路：随便找个合法点把白球放下。 */
function anyLegalSpot(snap) {
  for (let x = -HALF_L + 120; x <= HALF_L - 120; x += 120) {
    for (let y = -HALF_W + 120; y <= HALF_W - 120; y += 120) {
      if (tableMod.billiardsCueSpotAllowed(snap.balls, x, y)) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

/** 故意空杆：朝最空的方向轻推，白球只走四五厘米，把自由球让给对手。 */
function passShot(snap) {
  const cue = snap.balls.find((b) => b.number === 0);
  let best = { angle: Math.PI, room: -1 };
  for (let i = 0; i < 48; i += 1) {
    const angle = (i / 48) * Math.PI * 2;
    const end = { x: cue.x + Math.cos(angle) * 80, y: cue.y + Math.sin(angle) * 80 };
    let room = Infinity;
    for (const ball of snap.balls) {
      if (ball.potted || ball.number === 0) continue;
      room = Math.min(room, distToSegment(ball.x, ball.y, cue.x, cue.y, end.x, end.y));
    }
    if (room > best.room) best = { angle, room };
  }
  return { angle: best.angle, power: 0.02 };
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
  const tabs = await page.locator(".gp-tab").allTextContents();
  check("第 5 页有「斗地主 / 中八」两个标签", tabs.join("/") === "斗地主/中八", tabs.join("/"));
  check(
    "默认还是斗地主大厅",
    (await page.locator(".ddz-root").count()) === 1 && (await page.locator(".bl-panel").isHidden()),
  );
  await page.screenshot({ path: path.join(OUT, "01-game-page.png") });

  // 2. 切到中八，480×300 里开练习台。
  await page.getByRole("tab", { name: "中八" }).click();
  await page.waitForSelector(".bl-panel .bl-hall");
  check("切到中八后是大厅", (await page.locator(".bl-hall-title").textContent()) === "中八");
  check("斗地主面板已让位", (await page.locator(".ddz-root").count()) === 0);
  const emptyScores = (await page.locator(".bl-scores").textContent()) ?? "";
  check("大厅有「战绩」块", emptyScores.includes("战绩"), emptyScores);
  check("还没打完一场时说明练习不计战绩", emptyScores.includes("还没有战绩，打完一整场就记在这里"), emptyScores);

  await page.getByRole("button", { name: "开一张桌" }).click();
  await page.waitForSelector(".bl-board:not([hidden])");
  await page.waitForTimeout(250);
  const meta = await page.locator(".bl-meta").textContent();
  check("开台后显示桌号 / 局数 / 杆数", /桌号 \d{4} · 第 \d+ 局 · 第 \d+ 杆/.test(meta ?? ""), meta ?? "");

  const seatChips = await page.locator(".bl-seat").allTextContents();
  check("座位条有甲乙两个座位", seatChips.length === 2 && seatChips[0].includes("甲") && seatChips[1].includes("乙"));
  check("该谁打的座位高亮", (await page.locator(".bl-seat.is-turn").count()) === 1);
  check(
    "座位条写着台面待定",
    (await page.locator(".bl-seat-group").allTextContents()).every((t) => t === "待定"),
  );
  check("球钟是 60 秒倒计时", /^0[01]:[0-5]\d$/.test((await page.locator(".bl-clock").textContent()) ?? ""));

  const layout = await page.evaluate(() => {
    const panel = document.querySelector(".bl-panel");
    const tabsEl = document.querySelector(".gp-tabs").getBoundingClientRect();
    const stageEl = document.querySelector(".bl-stage").getBoundingClientRect();
    return {
      scrollW: document.documentElement.scrollWidth,
      panelScrollW: panel.scrollWidth,
      panelW: panel.clientWidth,
      tabsW: Math.round(tabsEl.width),
      stageW: Math.round(stageEl.width),
      stageH: Math.round(stageEl.height),
      rects: [".bl-top", ".bl-tools", ".bl-seats-row", ".bl-stage", ".bl-controls", ".bl-power", ".bl-power-label"].map(
        (sel) => {
          const b = document.querySelector(sel)?.getBoundingClientRect();
          return [sel, b ? Math.round(b.height) : null];
        },
      ),
    };
  });
  check(
    "480×300 下页面不横向溢出",
    layout.scrollW <= VIEWPORT.width && layout.panelScrollW <= layout.panelW,
    JSON.stringify(layout),
  );
  check(
    "台面画布有实际尺寸",
    layout.stageW >= 400 && layout.stageH >= 120,
    `${layout.stageW}×${layout.stageH} ${JSON.stringify(layout.rects)}`,
  );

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
  check("默认视角按钮写「俯视」", (await page.locator(".bl-view").textContent()) === "俯视");
  const side = await page.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  await page.getByRole("button", { name: "俯视" }).click();
  await page.waitForTimeout(120);
  const top = await page.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  check("切到俯视后画面变了", side !== top && side.length > 1000 && top.length > 1000);
  check("按钮回到「侧视」", (await page.locator(".bl-view").textContent()) === "侧视");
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
  await page.mouse.click(cx, cy);
  lastAct = null;
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 50 && lastAct?.act?.kind !== "aim"; i += 1) await sleep(20);
  check("键盘 ←→ 发出 aim", lastAct?.act?.kind === "aim", JSON.stringify(lastAct));
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 14, cy, { steps: 3 });
  const fill = await page.locator(".bl-power-fill").evaluate((el) => el.style.width);
  check("拖杆时力度条跟着变", fill !== "" && fill !== "0%", fill);
  await page.mouse.up();

  for (let i = 0; i < 100 && lastAct?.act?.kind !== "shoot"; i += 1) await sleep(20);
  check("拖杆松手后发出 shoot", lastAct?.act?.kind === "shoot", JSON.stringify(lastAct));
  const aim = lastAct?.act?.aim;
  check(
    "shoot 带上杆法 / 杆角 / 拖出来的力度",
    aim && aim.spinX > 0.2 && Number(aim.elevation) === 30 && aim.power > 0.05 && aim.power < 0.3,
    JSON.stringify(aim),
  );
  check("出杆带 rev", Number.isInteger(lastAct?.rev), JSON.stringify(lastAct?.rev));

  // 4b. 实时帧：滚球阶段桥经 `/peer-ws` 推 gameFrame，页面在两次轮询之间也在动（#943）。
  // 假时钟只在这里按真实时间走（约 2 倍速），球才在几帧之间连续往前挪。
  const rollTicker = setInterval(() => {
    fakeNow += 16;
  }, 8);
  await sleep(120);
  const framesBefore = frameSends;
  const canvasBefore = await page.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  await sleep(200);
  const framesDuring = frameSends - framesBefore;
  const canvasAfter = await page.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  clearInterval(rollTicker);
  check("滚球时 /peer-ws 在推帧", framesDuring >= 6, `200ms 收到 ${framesDuring} 帧`);
  check(
    "两次轮询之间画布自己变了（球在连续移动）",
    canvasBefore !== canvasAfter && canvasBefore.length > 1000 && canvasAfter.length > 1000,
  );

  const settled = await settle();
  const firstShot = settled.snapshot;
  check("拖杆这一杆停下来了", firstShot.phase === "aim" || firstShot.phase === "placing", firstShot.phase);
  check("这一杆判了犯规（白球够不到球堆）", firstShot.result?.foul === "no-contact", JSON.stringify(firstShot.result));
  check(
    "犯规后是对手的自由球",
    firstShot.phase === "placing" && firstShot.turn === 1,
    `${firstShot.phase}/${firstShot.turn}`,
  );
  await page.waitForTimeout(320);
  check(
    "面板提示先把白球摆到台面上",
    ((await page.locator(".bl-result").textContent()) ?? "").includes("把白球摆到台面上"),
  );
  await page.screenshot({ path: path.join(OUT, "03-ball-in-hand.png") });

  // 5. 重摆：回到第 1 局、第 0 杆。
  await page.getByRole("button", { name: "重摆" }).click();
  for (let i = 0; i < 100 && lastAct?.act?.kind !== "reset"; i += 1) await sleep(20);
  check("重摆发出 reset", lastAct?.act?.kind === "reset", JSON.stringify(lastAct?.act));
  await sleep(200);
  const resetMeta = await page.locator(".bl-meta").textContent();
  check("重摆后杆数归零", /第 1 局 · 第 0 杆/.test(resetMeta ?? ""), resetMeta ?? "");
  check("重摆后提示回到瞄准", (await page.locator(".bl-result").textContent())?.includes("松手出杆"));
  check("重摆后比分归零", (await page.locator(".bl-seat-score").allTextContents()).join(":") === "0:0");
  await page.screenshot({ path: path.join(OUT, "04-after-reset.png") });

  // 6. 打完整一局：俯视下点袋口 / 点台面摆白球，出杆走 HTTP。
  await page.getByRole("button", { name: "俯视" }).click();
  await page.waitForTimeout(120);

  /** 俯视图是正投影：sx = cx + x·s，sy = cy − y·s（与 `billiards-canvas.ts` 的 `buildFit` 一致）。 */
  /** 先把台面滚进视口（480×300 里它比视口高），再按当前画布盒子换算成鼠标点。 */
  async function worldPoint(x, y) {
    await page.locator(".bl-stage").scrollIntoViewIfNeeded();
    const box = await page.evaluate(() => {
      const c = document.querySelector(".bl-canvas");
      const r = c.getBoundingClientRect();
      return {
        w: c.clientWidth,
        h: c.clientHeight,
        left: r.left,
        top: r.top,
        zoom: r.width / Math.max(1, c.clientWidth),
      };
    });
    const s = Math.min((box.w - 40) / 2900, (box.h - 32) / 1630);
    return { x: box.left + (box.w / 2 + x * s) * box.zoom, y: box.top + (box.h / 2 - y * s) * box.zoom };
  }

  const waitForPhase = async (want, ms = 3000) => {
    const until = Date.now() + ms;
    for (;;) {
      const st = await fetchState();
      if (want.includes(st.snapshot.phase)) return st;
      if (Date.now() > until) {
        const toasts = await page.evaluate(() => window.__toasts);
        throw new Error(
          `等着进入 ${want} 超时：现在是 ${st.snapshot.phase}；lastAct=${JSON.stringify(lastAct)}；toasts=${JSON.stringify(toasts)}；errors=${JSON.stringify(billiardsErrors)}`,
        );
      }
      await sleep(40);
    }
  };

  // 开球：白球在开球点，朝 1 号球（三角顶点）满力一杆。
  let st = await fetchState();
  check("新的一局要开球", st.snapshot.breakShot === true && st.snapshot.rack === 1);
  const cueStart = st.snapshot.balls.find((b) => b.number === 0);
  const apex = st.snapshot.balls.find((b) => b.number === 1);
  await act(st, {
    kind: "shoot",
    aim: { angle: Math.atan2(apex.y - cueStart.y, apex.x - cueStart.x), power: 1, spinX: 0, spinY: 0, elevation: 0 },
  });
  st = await settle();
  check(
    "开球这一杆打完了",
    st.snapshot.breakShot === false && st.snapshot.shot === 1,
    JSON.stringify(st.snapshot.result),
  );
  check("开球算合法（碰够四颗球以上）", st.snapshot.result?.foul === null, JSON.stringify(st.snapshot.result));
  check("开球后台面还是开放的", st.snapshot.open === true, String(st.snapshot.open));
  await page.screenshot({ path: path.join(OUT, "05-after-break.png") });

  let firstGroupSeen = false;
  let pots = 0;
  let rounds = 0;
  for (; rounds < 90; rounds += 1) {
    st = await fetchState();
    const snap = st.snapshot;
    if (snap.phase === "over") break;
    if (snap.phase === "rolling") {
      st = await settle();
      continue;
    }
    if (snap.phase === "placing") {
      const plan = planShot(snap) ?? bumpShot(snap);
      // 等面板自己把「该摆白球」渲染出来，顺带保证它手里的 rev 是最新的（点下去不会 409）。
      await page.waitForFunction(
        () => (document.querySelector(".bl-result")?.textContent ?? "").includes("把白球摆到台面上"),
        null,
        { timeout: 4000 },
      );
      if (plan) {
        const spot = await worldPoint(plan.spot.x, plan.spot.y);
        await page.mouse.click(spot.x, spot.y);
        st = await waitForPhase(["aim"]);
        const moved = st.snapshot.balls.find((b) => b.number === 0);
        if (Math.hypot(moved.x - plan.spot.x, moved.y - plan.spot.y) > 2) {
          check("点台面摆好了白球", false, `${JSON.stringify(moved)} vs ${JSON.stringify(plan.spot)}`);
          break;
        }
        if (snap.seats[snap.turn].onEight) {
          await page.waitForFunction(
            () => (document.querySelector(".bl-result")?.textContent ?? "").includes("指袋"),
            null,
            { timeout: 4000 },
          );
          // 撞散球堆的那一杆没有具体袋口，就随手指一个，反正不盼着它进。
          const callIndex = plan.pocket ?? 1;
          const pocket = await worldPoint(POCKETS[callIndex].x, POCKETS[callIndex].y);
          await page.mouse.click(pocket.x, pocket.y);
          const until = Date.now() + 3000;
          for (;;) {
            st = await fetchState();
            if (st.snapshot.calledPocket === callIndex) break;
            if (Date.now() > until) throw new Error("点袋口没指上袋");
            await sleep(40);
          }
        }
        await act(st, {
          kind: "shoot",
          aim: { angle: plan.angle, power: plan.power, spinX: 0, spinY: 0, elevation: 0 },
        });
      } else {
        const spot = anyLegalSpot(snap);
        const p = await worldPoint(spot.x, spot.y);
        await page.mouse.click(p.x, p.y);
        st = await waitForPhase(["aim"]);
        const pass = passShot(st.snapshot);
        await act(st, {
          kind: "shoot",
          aim: { angle: pass.angle, power: pass.power, spinX: 0, spinY: 0, elevation: 0 },
        });
      }
      const after = await settle();
      if ((after.snapshot.result?.potted ?? []).length > 0) pots += 1;
      if (!after.snapshot.open && !firstGroupSeen) {
        firstGroupSeen = true;
        await page.waitForTimeout(320);
        const groups = await page.locator(".bl-seat-group").allTextContents();
        check(
          "第一颗球落袋后定了组",
          groups.some((g) => g === "全色" || g === "花色"),
          groups.join("/"),
        );
      }
      continue;
    }
    // aim：有直线球就直接打，没有就故意空杆，把自由球让给对手（练习台两个座位都归这里）。
    const aimPlan = planShot(snap) ?? bumpShot(snap);
    if (snap.seats[snap.turn].onEight) {
      st = await act(st, { kind: "call", pocket: aimPlan?.pocket ?? 1 });
    }
    if (aimPlan) {
      await act(st, {
        kind: "shoot",
        aim: { angle: aimPlan.angle, power: aimPlan.power, spinX: 0, spinY: 0, elevation: 0 },
      });
    } else {
      const pass = passShot(st.snapshot);
      await act(st, { kind: "shoot", aim: { angle: pass.angle, power: pass.power, spinX: 0, spinY: 0, elevation: 0 } });
    }
    await settle();
  }

  st = await fetchState();
  check("一局能在练习台上打完", st.snapshot.phase === "over", `${st.snapshot.phase} after ${rounds} 个来回`);
  check(
    "有赢家与结束原因",
    (st.snapshot.winner === 0 || st.snapshot.winner === 1) && st.snapshot.reason !== null,
    JSON.stringify(st.snapshot.reason),
  );
  check("这一局是靠 8 号分出的胜负", String(st.snapshot.reason).startsWith("eight-"), String(st.snapshot.reason));
  check("抢 2：第一局结束但整场没结束", st.snapshot.matchOver === false, String(st.snapshot.matchOver));
  check(
    "比分 1:0",
    st.snapshot.seats.filter((s) => s.score === 1).length === 1 && st.snapshot.seats.some((s) => s.score === 0),
    JSON.stringify(st.snapshot.seats.map((s) => s.score)),
  );
  check("中间真的落了球", pots >= 3, String(pots));
  await page.waitForSelector(".bl-over:not([hidden])");
  check("结果浮层写了谁赢", /[甲乙] 胜/.test((await page.locator(".bl-over-winner").textContent()) ?? ""));
  check("结果浮层写了原因", ((await page.locator(".bl-over-why").textContent()) ?? "").length > 0);
  check(
    "结果浮层写了比分与局数",
    /比分 \d : \d · 第 \d 局/.test((await page.locator(".bl-over-score").textContent()) ?? ""),
  );
  await page.screenshot({ path: path.join(OUT, "06-rack-over.png") });

  const winner = st.snapshot.winner;
  await page.locator(".bl-over-card .btn").click();
  st = await waitForPhase(["aim"]);
  await page.waitForSelector(".bl-over", { state: "hidden" });
  check(
    "再来一局：局数 +1、杆数归零",
    st.snapshot.rack === 2 && st.snapshot.shot === 0,
    `${st.snapshot.rack}/${st.snapshot.shot}`,
  );
  check(
    "再来一局：上一局的赢家开球",
    st.snapshot.turn === winner && st.snapshot.breakShot === true,
    `${st.snapshot.turn}/${winner}`,
  );
  check(
    "再来一局：球重新摆满",
    st.snapshot.balls.filter((b) => !b.potted).length === 16,
    String(st.snapshot.balls.filter((b) => !b.potted).length),
  );
  await page.waitForTimeout(320);
  check(
    "再来一局：比分还留着",
    (await page.locator(".bl-seat-score").allTextContents()).join(":") ===
      st.snapshot.seats.map((s) => s.score).join(":"),
  );
  await page.screenshot({ path: path.join(OUT, "07-next-rack.png") });

  // 8. 战绩（#946）：练习台不计战绩；大厅的块按成绩册画（换一本有记录的假成绩册）。
  const book = service.scoresView();
  check(
    "练习台打完一局也不记战绩",
    book.wins === 0 && book.losses === 0 && book.recent.length === 0,
    JSON.stringify(book),
  );
  scoreFixture = {
    nodeId: "node-self",
    wins: 3,
    losses: 1,
    updatedAt: Date.now(),
    recent: [
      {
        host: "node-host",
        tableId: "1234",
        roundId: "r2",
        at: Date.now() - 60_000,
        seat: 0,
        winner: 0,
        seatNames: ["我", "他"],
        score: [2, 1],
        reason: "eight-called",
      },
      {
        host: "node-host",
        tableId: "1234",
        roundId: "r1",
        at: Date.now() - 3_600_000,
        seat: 0,
        winner: 1,
        seatNames: ["我", "他"],
        score: [1, 2],
        reason: "left",
      },
    ],
  };
  // 战绩块两秒内不重复拉：等过这一档再回大厅，才能看到新换的那本。
  await page.waitForTimeout(2_100);
  await page.getByRole("button", { name: "离开球桌" }).click();
  await page.waitForSelector(".bl-hall:not([hidden])");
  let scoresText = "";
  for (let i = 0; i < 50; i += 1) {
    scoresText = (await page.locator(".bl-scores").textContent()) ?? "";
    if (scoresText.includes("胜率")) break;
    await sleep(100);
  }
  check("战绩块写明胜 / 负 / 局数", scoresText.includes("胜 3 · 负 1 · 局数 4"), scoresText);
  check("胜率由页面算", scoresText.includes("胜率 75%"), scoresText);
  check("最近对局有标题", scoresText.includes("最近 10 场"), scoresText);
  check("最近两场都画出来", (await page.locator(".bl-scores-row").count()) === 2, scoresText);
  const rows = await page.locator(".bl-scores-row").allTextContents();
  check(
    "赢的一场：对手 + 比分 + 原因",
    rows[0]?.includes("胜") && rows[0].includes("他") && rows[0].includes("2 : 1"),
    rows[0],
  );
  check("离开的一场：没有比分，只说对手离开", rows[1]?.includes("—") && rows[1].includes("对手离开"), rows[1]);
  await page.screenshot({ path: path.join(OUT, "08-scores.png") });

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
