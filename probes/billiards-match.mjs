/**
 * 冒烟：中八好友对局（#942）—— 开桌 → 邀请 → 加入 → 各出一杆 → 托管 → 离开。
 *
 * 两台 peer 都是真的：两个 `BilliardsService`、两个假桥（各只接自己那一页的
 * `/api/peer/billiards/*`），客人的那台通过本机桥出站打房主的局域网口
 * `/peer/game/billiards/*`（与真实部署同一条三跳通路）。
 *
 * 邀请卡走「普通文字消息 + game 字段」：房主的 `messages.send` 把卡片记下来，
 * 探针把它交给客人页面的 `GamePage.inviteCard`（聊天页做的就是这件事），再点「加入球桌」。
 *
 * 45 秒托管（#945）不真等 45 秒：两台 peer 的 `now` 都读 `clock.skew`，把客人的最后
 * 一次请求往前推 46 秒，房主那一拍就接管；客人回来带原口令回原座，托管取消。
 *
 * Run: node probes/billiards-match.mjs
 *      截图写到 .scratch/billiards-match/。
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
const OUT = path.join(REPO, ".scratch/billiards-match");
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
const { BilliardsService } = await mod("peer/src/game/billiards/service.ts");
const { handleBilliardsHttp } = await mod("peer/src/game/billiards/http.ts");
const { billiardsCueSpotAllowed } = await mod("peer/src/game/billiards/table.ts");
const { handlePeerBilliardsRoute } = await mod("bridge/src/peer-billiards.ts");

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
check("esbuild 打出了 GamePage bundle", code.includes("GamePageModule"));

// ---------------------------------------------------------------- 两台 peer + 两个假桥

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

const PAGE_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
  <link rel="stylesheet" href="/peer/peer.css">
  <style>html,body{margin:0;height:100%}#app,#main{height:100%;min-height:0}</style>
  </head><body><div id="app"></div><div id="main"></div></body></html>`;

function serveStatic(req, res, url) {
  const wanted = url.pathname === "/" ? "/index.html" : url.pathname;
  if (wanted === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE_HTML);
    return;
  }
  if (wanted === "/bundle.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    res.end(code);
    return;
  }
  const file = path.normalize(path.join(WEB_SRC, wanted.replace(/^\/+/, "")));
  if (!file.startsWith(WEB_SRC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404).end("not found");
    return;
  }
  const ext = path.extname(file);
  const type = ext === ".css" ? "text/css; charset=utf-8" : ext === ".js" ? "text/javascript" : "text/plain";
  res.writeHead(200, { "content-type": type });
  res.end(fs.readFileSync(file));
}

/** 一页的假桥：本地口转给这台 peer 的服务，局域网口用真的 `handleBilliardsHttp`。 */
function startBridge(service, log) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/peer/game/billiards/")) {
      const claimed = await handleBilliardsHttp({
        billiards: service,
        url,
        req,
        res,
        loopback: false,
        readBody,
        json,
      });
      if (!claimed) json(res, 404, { error: "not found" });
      return;
    }
    if (url.pathname.startsWith("/api/peer/billiards/")) {
      const wrap =
        (op, fn) =>
        async (...args) => {
          try {
            return await fn(...args);
          } catch (err) {
            log.errors.push({ op, status: err?.status, message: String(err?.message ?? err) });
            throw err;
          }
        };
      const peer = {
        billiardsOpen: wrap("open", () => service.open()),
        billiardsJoin: wrap("join", (invite) => service.join(invite)),
        billiardsState: wrap("state", () => service.state()),
        billiardsScores: wrap("scores", () => service.scoresView()),
        billiardsInvite: wrap("invite", (to) => service.invite(to)),
        billiardsAct: wrap("act", (act, rev) => {
          log.lastAct = { act, rev };
          return service.act(act, rev);
        }),
        billiardsLeave: wrap("leave", () => service.leave()),
        billiardsClose: wrap("close", () => service.close()),
      };
      const claimed = await handlePeerBilliardsRoute({ url, req, res, peer, readBody, json });
      if (!claimed) json(res, 404, { error: "没有这个端点" });
      return;
    }
    if (url.pathname === "/api/peer/game/state") return json(res, 404, { error: "还没坐桌" });
    if (url.pathname === "/api/peer/game/scores") return json(res, 200, { total: 0, recent: [] });
    if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "not found" });
    serveStatic(req, res, url);
  });
  // 帧通道（#943）：`/peer-ws` 把这一桌的滚球帧推给页面；客人那台的 feed 自己会去房主的 LAN 口拉。
  const frames = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (!req.url?.startsWith("/peer-ws")) {
      socket.destroy();
      return;
    }
    frames.handleUpgrade(req, socket, head, (ws) => {
      let off = () => {};
      try {
        off = service.framesFeed().subscribe((frame) => {
          log.frames += 1;
          ws.send(JSON.stringify({ type: "gameFrame", frame }));
        });
      } catch {
        ws.close(); // 还没开台 / 还没坐下
        return;
      }
      ws.on("close", () => off());
    });
  });
  server.on("close", () => frames.close());
  return new Promise((resolve) => server.listen(PORT, "127.0.0.1", () => resolve(server)));
}

const hostLog = { lastAct: null, errors: [], frames: 0 };
const guestLog = { lastAct: null, errors: [], frames: 0 };
const invites = [];
// 45 秒托管不能真等 45 秒：两台 peer 的时钟都读这个偏移（默认 0，等于真时钟）。
const clock = { skew: 0 };
const now = () => Date.now() + clock.skew;
const hostService = new BilliardsService({
  nodeId: "node-host",
  nickname: () => "甲",
  log: () => {},
  now,
  scorePath: path.join(OUT, "host-scores.json"),
  messages: {
    // 邀请卡挂在 game 上、中八成绩条挂在 gameResult 上，两个都收。
    send: (to, text, _via, _replyTo, opts) =>
      invites.push({ to, text, game: opts?.game, gameResult: opts?.gameResult }),
  },
});
const hostServer = await startBridge(hostService, hostLog);
const hostPort = hostServer.address().port;
// 客人的 discovery 指回房主那台：真实部署里这一步来自 /peer/hello 的邻居表。
const guestService = new BilliardsService({
  nodeId: "node-guest",
  nickname: () => "乙",
  now,
  scorePath: path.join(OUT, "guest-scores.json"),
  discovery: { byId: (id) => (id === "node-host" ? { addr: "127.0.0.1", port: hostPort } : null) },
});
const guestServer = await startBridge(guestService, guestLog);

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();

async function openPage(base, contacts, toasts) {
  const context = await browser.newContext({ viewport: VIEWPORT, locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  const badResponses = [];
  const expectedMissing = (p) => p === "/favicon.ico" || p === "/api/peer/game/state";
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() !== "error" || msg.text().includes("Failed to load resource")) return;
    errors.push(msg.text());
  });
  page.on("response", (res) => {
    const p = new URL(res.url()).pathname;
    const expectedJoin = p === "/api/peer/billiards/join" && res.status() === 410;
    if (res.status() >= 400 && !expectedMissing(p) && !expectedJoin) badResponses.push(`${res.status()} ${p}`);
  });
  await bootPage(page, base, contacts, toasts);
  return { page, errors, badResponses };
}

/** 把一个页面拉起来（断线重连要重来一遍）：同一个 page，重新注入 GamePage。 */
async function bootPage(page, base, contacts, toasts) {
  await page.goto(base);
  await page.addScriptTag({ content: code });
  await page.evaluate(
    ({ contacts, toasts }) => {
      const main = () => document.getElementById("main");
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
        contacts: () => contacts,
        groups: () => [],
        nameOf: (id) => id,
        toast: (msg) => window[toasts].push(msg),
        goGame: () => window.__game.paint("game", main()),
        renderAll() {},
      };
      window[toasts] = [];
      window.__game = new window.GamePageModule.GamePage(host);
      localStorage.setItem("peer.gameUnlocked", "1");
    },
    { contacts, toasts },
  );
}

const hostSide = await openPage(
  `http://127.0.0.1:${hostPort}`,
  [{ nodeId: "node-guest", nickname: "乙", online: true }],
  "__hostToasts",
);
const guestBase = `http://127.0.0.1:${guestServer.address().port}`;
const guestSide = await openPage(guestBase, [], "__guestToasts");
const host = hostSide.page;
const guest = guestSide.page;

async function waitText(page, selector, needle, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const text = await page
      .locator(selector)
      .textContent()
      .catch(() => null);
    if (text && text.includes(needle)) return text;
    await sleep(100);
  }
  return (
    (await page
      .locator(selector)
      .textContent()
      .catch(() => null)) ?? ""
  );
}

/** 俯视图是正投影：sx = cx + x·s，sy = cy − y·s（与 `billiards-canvas.ts` 的 `buildFit` 一致）。 */
async function worldPoint(page, x, y) {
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

/** 自由球：从台面中心往外扫，挑第一个离所有球都够远的位置。 */
function freeSpot(snap) {
  const spots = [];
  for (let x = -1200; x <= 1200; x += 100) for (let y = -600; y <= 600; y += 100) spots.push({ x, y });
  spots.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
  return spots.find((p) => billiardsCueSpotAllowed(snap.balls, p.x, p.y)) ?? null;
}

/**
 * 等到这一页轮到出杆。T2 规则下空杆、没碰到球都算犯规：领到自由球时先点台面把白球摆上桌，
 * 摆好了才是「该你出杆」。返回这条提示。
 */
async function takeTurn(page, service, ms = 10_000) {
  const until = Date.now() + ms;
  for (;;) {
    const text =
      (await page
        .locator(".bl-result")
        .textContent()
        .catch(() => "")) ?? "";
    if (text.includes("该你出杆")) return text;
    if (text.includes("把白球摆到台面上")) break;
    if (Date.now() > until) throw new Error(`等不到出杆提示：${text}`);
    await sleep(60);
  }
  const spot = freeSpot((await service.state()).snapshot);
  if (!spot) throw new Error("台面上找不到能摆白球的位置");
  const p = await worldPoint(page, spot.x, spot.y);
  await page.mouse.click(p.x, p.y);
  return waitText(page, ".bl-result", "该你出杆", 5_000);
}

/** 拖杆出杆：先把鼠标放到最近那颗球上（定方向），按下后往画布中心拖 80px（力量 ≈0.53）松手。 */
async function dragShoot(page, service) {
  const snap = (await service.state()).snapshot;
  const cue = snap.balls.find((b) => b.number === 0);
  const balls = snap.balls.filter((b) => b.number !== 0 && !b.potted);
  if (!cue || cue.potted || balls.length === 0) throw new Error("白球或目标球不在台面上");
  balls.sort((a, b) => Math.hypot(a.x - cue.x, a.y - cue.y) - Math.hypot(b.x - cue.x, b.y - cue.y));
  const p = await worldPoint(page, balls[0].x, balls[0].y);
  const canvas = await page.locator(".bl-canvas").boundingBox();
  let dx = canvas.x + canvas.width / 2 - p.x;
  let dy = canvas.y + canvas.height / 2 - p.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) {
    dx = 1;
    dy = 0;
  } else {
    dx /= len;
    dy /= len;
  }
  const step = Math.min(80, Math.max(len, 1));
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + dx * step, p.y + dy * step, { steps: 3 });
  await page.mouse.up();
}

/** 等这一桌的球停稳，拿一份座位视图（直接从 peer 拉，不靠页面轮询）。 */
async function settledState(service, ms = 10_000) {
  const until = Date.now() + ms;
  for (;;) {
    const state = await service.state();
    if (state.snapshot.phase !== "rolling") return state;
    if (Date.now() > until) throw new Error("球一直没停稳");
    await sleep(50);
  }
}

try {
  // 1. 房主开桌。
  await host.evaluate(() => window.__game.paint("game", document.getElementById("main")));
  await host.getByRole("tab", { name: "中八" }).click();
  await host.getByRole("button", { name: "开一张桌" }).click();
  await host.waitForSelector(".bl-board:not([hidden])");
  const hostMeta = await host.locator(".bl-meta").textContent();
  check("房主开桌后看到桌号、局数与杆数", /桌号 \d{4} · 第 \d+ 局 · 第 0 杆/.test(hostMeta ?? ""), hostMeta ?? "");
  check("桌上只有房主自己", (await host.locator(".bl-seats").textContent())?.includes("座位 1/1") ?? false);
  check(
    "一个人时提示怎么出杆",
    (await host.locator(".bl-result").textContent())?.includes("松手出杆") ?? false,
    (await host.locator(".bl-result").textContent()) ?? "",
  );

  // 2. 邀请：勾通讯录里的乙，发出去；卡片挂在普通文字消息的 game 字段上。
  await host.getByRole("button", { name: "邀请好友" }).click();
  await host.waitForSelector(".bl-invite-pop");
  check("邀请弹层列出通讯录里的人", (await host.locator(".bl-invite-pop").textContent())?.includes("乙") ?? false);
  await host.locator(".bl-invite-row input").check();
  await host.getByRole("button", { name: "发邀请" }).click();
  await host.waitForFunction(() => window.__hostToasts.includes("邀请卡已经发出去了"));
  check("房主收到「邀请卡已经发出去了」", true);
  const invite = invites[0];
  check("邀请挂在普通文字消息上，kind 是中八", invite?.game?.kind === "billiards", JSON.stringify(invite?.game));
  check("旧客户端看到的正文是「打中八」", /邀请你来打中八/.test(invite?.text ?? ""), invite?.text ?? "");
  await host.screenshot({ path: path.join(OUT, "01-host-table.png") });

  // 3. 客人从聊天里的邀请卡加入（卡片由 GamePage.inviteCard 画，与聊天页同一段代码）。
  const cardText = await guest.evaluate((game) => {
    const card = window.__game.inviteCard(game, "甲", false);
    document.getElementById("main").replaceChildren(card);
    return card.textContent ?? "";
  }, invite.game);
  check("客人的邀请卡写「中八邀请」", cardText.includes("中八邀请"), cardText);
  await guest.getByRole("button", { name: "加入球桌" }).click();
  await guest.waitForSelector(".bl-board:not([hidden])", { timeout: 10_000 }).catch(async (err) => {
    const toasts = await guest.evaluate(() => window.__guestToasts);
    throw new Error(
      `${err.message}\n客人提示：${JSON.stringify(toasts)}\n客人错误：${JSON.stringify(guestLog.errors)}`,
    );
  });
  const guestSeats = (await guest.locator(".bl-seats").textContent()) ?? "";
  check(
    "客人坐下来：座位 2/2 且两个名字都在",
    guestSeats.includes("座位 2/2") && guestSeats.includes("甲") && guestSeats.includes("乙"),
    guestSeats,
  );
  let noKey = 0;
  try {
    hostService.lanJoin({ tableId: invite.game.tableId, token: invite.game.token, nodeId: "node-guest" });
  } catch (err) {
    noKey = err?.status ?? 0;
  }
  check("知道 nodeId 也不能无口令抢座", noKey === 403, String(noKey));
  let wrongKey = 0;
  try {
    hostService.lanJoin({
      tableId: invite.game.tableId,
      token: invite.game.token,
      nodeId: "node-guest",
      key: "0000000000000000",
    });
  } catch (err) {
    wrongKey = err?.status ?? 0;
  }
  check("旧口令不能顶掉座位", wrongKey === 403, String(wrongKey));
  const hostSeats = await waitText(host, ".bl-seats", "座位 2/2", 5_000);
  check("房主这边也看到乙坐下", hostSeats.includes("乙"), hostSeats);
  const guestWait = (await guest.locator(".bl-result").textContent()) ?? "";
  check("客人看到「等 甲 出杆」", guestWait.includes("等 甲 出杆"), guestWait);

  // 4. 房主在台面上拖杆出杆：客人 300ms 内看到同一杆。
  await dragShoot(host, hostService);
  for (let i = 0; i < 150 && hostLog.lastAct?.act?.kind !== "shoot"; i += 1) await sleep(20);
  check("房主的 shoot 发到本机 peer", hostLog.lastAct?.act?.kind === "shoot", JSON.stringify(hostLog.lastAct));
  // 4b. 实时帧：房主滚球时 `/peer-ws` 推帧，客人的那台再经 LAN 把同一桌的帧拉回来。
  const hostFramesBefore = hostLog.frames;
  const hostCanvasBefore = await host.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  // 面板要等 300ms 轮询看到 rolling 才连 /peer-ws；固定 sleep 会跟这个窗口赛跑。
  for (let i = 0; i < 100 && hostLog.frames === hostFramesBefore; i += 1) await sleep(20);
  await sleep(100);
  const hostCanvasAfter = await host.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  const hostFramesDuring = hostLog.frames - hostFramesBefore;
  check("房主滚球时 /peer-ws 在推帧", hostFramesDuring >= 4, `100ms 收到 ${hostFramesDuring} 帧`);
  check(
    "房主的台面在两次轮询之间动了",
    hostCanvasBefore !== hostCanvasAfter && hostCanvasAfter.length > 1000,
    `${hostCanvasBefore.length}/${hostCanvasAfter.length}`,
  );
  const guestSaw = await waitText(guest, ".bl-meta", "第 1 杆", 5_000);
  check("客人看到房主那一杆（第 1 杆）", guestSaw.includes("第 1 杆"), guestSaw);
  for (let i = 0; i < 100 && guestLog.frames === 0; i += 1) await sleep(20);
  const guestCanvasBefore = await guest.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  await sleep(200);
  const guestCanvasAfter = await guest.evaluate(() => document.querySelector(".bl-canvas").toDataURL());
  check("客人的帧经局域网拉了回来", guestLog.frames > 0, `${guestLog.frames} 帧`);
  check(
    "客人这边的球也在连续移动",
    guestCanvasBefore !== guestCanvasAfter && guestCanvasAfter.length > 1000,
    `${guestCanvasBefore.length}/${guestCanvasAfter.length}`,
  );
  // 这一杆空杆就是犯规：客人先领自由球（点台面摆白球），摆好了才轮到出杆。
  const guestTurn = await takeTurn(guest, guestService);
  check("球停稳后轮到客人出杆", guestTurn.includes("该你出杆"), guestTurn);

  // 5. 客人出一杆：球停稳后房主又能打。
  await dragShoot(guest, guestService);
  for (let i = 0; i < 150 && guestLog.lastAct?.act?.kind !== "shoot"; i += 1) await sleep(20);
  check("客人的 shoot 经本机 peer 转到房主", guestLog.lastAct?.act?.kind === "shoot", JSON.stringify(guestLog.lastAct));
  const hostBack = await takeTurn(host, hostService);
  check("客人打完，球停稳后又是房主的杆", hostBack.includes("该你出杆"), hostBack);
  const hostMeta2 = await waitText(host, ".bl-meta", "第 2 杆", 5_000);
  check("双方杆数一致：第 2 杆", hostMeta2.includes("第 2 杆"), hostMeta2);
  await guest.screenshot({ path: path.join(OUT, "02-guest-table.png") });

  // 5b. 托管：客人这一页不轮询了（等于关掉），45 秒后房主按电脑那一套替它出杆；
  //     它带着原口令回原座，托管立刻交还。球钟（60 秒）在联机路径上只在滚球时间里烧，
  //     瞄准/摆球阶段不动，所以“人不动”总是先落到 45 秒这一档。
  await dragShoot(host, hostService);
  let afterHost = await settledState(hostService);
  for (let i = 0; i < 3 && afterHost.turn !== 1; i += 1) {
    await dragShoot(host, hostService); // 房主打进就接着打，直到换手
    afterHost = await settledState(hostService);
  }
  check("房主这一杆打完轮到客人", afterHost.turn === 1, `turn=${afterHost.turn} phase=${afterHost.snapshot.phase}`);
  check("客人还在轮询时没有托管", afterHost.hostTakeover === null && afterHost.seats[1].online === true);
  const shotBefore = afterHost.snapshot.shot;
  await guest.goto("about:blank"); // 客人这台断线：不再轮询
  await sleep(400);
  clock.skew += 46_000;
  const takeoverText = await waitText(host, ".bl-result", "房主托管", 8_000);
  check("45 秒没动静：房主页说「乙 离线，房主托管这一杆」", takeoverText.includes("房主托管"), takeoverText);
  const offlineSeats = (await host.locator(".bl-seats").textContent()) ?? "";
  check("座位行把客人标成离线", offlineSeats.includes("乙（离线）"), offlineSeats);
  const takeoverState = await hostService.state();
  check(
    "快照里带 hostTakeover=1、客人 online=false、这一局还没结算",
    takeoverState.hostTakeover === 1 &&
      takeoverState.seats[1].online === false &&
      takeoverState.seats[0].online === true &&
      takeoverState.result === null,
    JSON.stringify({ take: takeoverState.hostTakeover, seats: takeoverState.seats, result: takeoverState.result }),
  );
  clock.skew += 1_500; // 托管也按电脑那一套先想 1 秒
  let shotAfter = shotBefore;
  for (let i = 0; i < 100 && shotAfter === shotBefore; i += 1) {
    await sleep(100);
    shotAfter = (await hostService.state()).snapshot.shot;
  }
  check("托管这一杆真打出去了", shotAfter === shotBefore + 1, `${shotBefore} → ${shotAfter}`);
  await host.screenshot({ path: path.join(OUT, "02b-host-takeover.png") });

  // 5c. 对方回来：重新拉起页面，点同一张邀请卡，带原口令回原座，托管立刻取消。
  await bootPage(guest, guestBase, [], "__guestToasts");
  const cardBack = await guest.evaluate((game) => {
    const card = window.__game.inviteCard(game, "甲", false);
    document.getElementById("main").replaceChildren(card);
    return card.textContent ?? "";
  }, invite.game);
  check("断线回来还能看到同一张邀请卡", cardBack.includes("中八邀请"), cardBack);
  await guest.getByRole("button", { name: "加入球桌" }).click();
  await guest.waitForSelector(".bl-board:not([hidden])", { timeout: 10_000 });
  const backState = await guestService.state();
  check("带原口令回到原座", backState.seat === 1 && backState.seats[1].online === true, String(backState.seat));
  check("一回来托管就交还", backState.hostTakeover === null, String(backState.hostTakeover));
  await sleep(800);
  const hostAfterBack = (await host.locator(".bl-result").textContent()) ?? "";
  const seatsAfterBack = (await host.locator(".bl-seats").textContent()) ?? "";
  check("房主页不再显示托管", !hostAfterBack.includes("托管"), hostAfterBack);
  check("房主页座位行不再有离线", !seatsAfterBack.includes("离线"), seatsAfterBack);

  // 6. 客人离开：这一局判房主胜，客人回大厅；房主看到「对手离开」。
  await guest.getByRole("button", { name: "离开球桌" }).click();
  await guest.waitForSelector(".bl-hall:not([hidden])");
  check("客人回大厅", await guest.locator(".bl-hall").isVisible());
  const hostResult = await waitText(host, ".bl-result", "赢了这一局", 5_000);
  check("房主看到这一局判给他", hostResult.includes("甲 赢了这一局"), hostResult);
  check("房主桌上标出客人已离开", ((await host.locator(".bl-seats").textContent()) ?? "").includes("已离开"));

  // 6b. 战绩 / 聊天成绩（#946）：房主记一胜，成绩条投给客人；客人拿它落一负。
  const hostBook = hostService.scoresView();
  check("房主这一场记进战绩（1 胜 0 负）", hostBook.wins === 1 && hostBook.losses === 0, JSON.stringify(hostBook));
  const resultCard = [...invites].reverse().find((it) => it.gameResult);
  check(
    "离开后发出中八成绩条（gameResult.kind=billiards）",
    resultCard?.gameResult?.kind === "billiards" && resultCard.to === "node-guest",
    JSON.stringify(resultCard?.gameResult),
  );
  check(
    "成绩条正文是旧客户端也能读的一句话",
    /^中八成绩：你输给 甲（对手离开）$/.test(resultCard?.text ?? ""),
    resultCard?.text,
  );
  check(
    "成绩条不伪装成斗地主成绩（没有 delta）",
    Boolean(resultCard?.gameResult) && !("delta" in resultCard.gameResult),
    JSON.stringify(resultCard?.gameResult),
  );
  const delivered = guestService.recordResult(resultCard.gameResult, "node-host");
  const guestBook = guestService.scoresView();
  check("客人收下这条成绩后记一负", delivered === true && guestBook.losses === 1, JSON.stringify(guestBook));

  // 聊天里的结果卡：点开一条消息就是这张卡，不认识中八的旧客户端仍旧只看 text。
  await guest.evaluate((game) => {
    document.getElementById("main").replaceChildren(window.__game.chatCard({ gameResult: game }, "甲", false));
  }, resultCard.gameResult);
  const chatCardText = await waitText(guest, ".bl-rcard", "中八成绩", 5_000);
  check(
    "聊天里能画出中八结果卡",
    chatCardText.includes("你输给 甲") && chatCardText.includes("对手离开"),
    chatCardText,
  );
  check("离开的场不报比分", !chatCardText.includes("比分"), chatCardText);
  await guest.screenshot({ path: path.join(OUT, "03-chat-result.png") });

  // 7. 房主关桌：客人再点那张邀请卡就是「桌主已离开」，不会悄悄重开。
  await host.getByRole("button", { name: "离开球桌" }).click();
  await host.waitForSelector(".bl-hall:not([hidden])");
  await guest.evaluate((game) => {
    const card = window.__game.inviteCard(game, "甲", false);
    document.getElementById("main").replaceChildren(card);
  }, invite.game);
  await guest.getByRole("button", { name: "加入球桌" }).click();
  await guest.waitForFunction(() => window.__guestToasts.some((t) => t.includes("桌主已离开")), null, {
    timeout: 5_000,
  });
  check("房主关桌后客人再进：提示「桌主已离开」", true);
  await guest.screenshot({ path: path.join(OUT, "04-host-left.png") });

  // 7b. 两边大厅的「战绩」块按各自那本成绩册画（胜率由页面算）。
  // 客人离开那一刻已经刷过一次（那时还没有这条成绩），战绩块两秒内不重复拉，等过这一档再回大厅。
  await guest.waitForTimeout(2_100);
  await guest.evaluate(() => window.__game.paint("game", document.getElementById("main")));
  await guest.getByRole("tab", { name: "中八" }).click();
  const guestScores = await waitText(guest, ".bl-scores", "胜率", 5_000);
  check(
    "客人大厅画出战绩（0 胜 1 负，胜率 0%）",
    guestScores.includes("胜 0 · 负 1 · 局数 1") && guestScores.includes("胜率 0%"),
    guestScores,
  );
  await host.evaluate(() => window.__game.paint("game", document.getElementById("main")));
  await host.getByRole("tab", { name: "中八" }).click();
  const hostScores = await waitText(host, ".bl-scores", "胜率", 5_000);
  check(
    "房主大厅画出战绩（1 胜 0 负，胜率 100%）",
    hostScores.includes("胜 1 · 负 0 · 局数 1") && hostScores.includes("胜率 100%"),
    hostScores,
  );
  await host.screenshot({ path: path.join(OUT, "05-scores.png") });

  check("房主那一页没有走错状态的中八请求", hostLog.errors.length === 0, JSON.stringify(hostLog.errors));
  check(
    "客人那一页只有一次预期的 410（桌主已离开）",
    guestLog.errors.length === 1 && guestLog.errors[0].status === 410 && guestLog.errors[0].op === "join",
    JSON.stringify(guestLog.errors),
  );
  check("没有预期之外的 4xx / 5xx（房主页）", hostSide.badResponses.length === 0, hostSide.badResponses.join(" | "));
  check("没有预期之外的 4xx / 5xx（客人页）", guestSide.badResponses.length === 0, guestSide.badResponses.join(" | "));
  check(
    "两页都没有 console / pageerror",
    hostSide.errors.length === 0 && guestSide.errors.length === 0,
    [...hostSide.errors, ...guestSide.errors].join(" | "),
  );
} finally {
  await browser.close();
  await new Promise((resolve) => hostServer.close(resolve));
  await new Promise((resolve) => guestServer.close(resolve));
}

if (bad > 0) {
  console.error(`\n${bad} 项失败`);
  process.exitCode = 1;
} else {
  console.log("\n全绿");
}
