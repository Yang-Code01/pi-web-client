/**
 * 冒烟：中八好友对局（#942）—— 开桌 → 邀请 → 加入 → 各出一杆 → 离开。
 *
 * 两台 peer 都是真的：两个 `BilliardsService`、两个假桥（各只接自己那一页的
 * `/api/peer/billiards/*`），客人的那台通过本机桥出站打房主的局域网口
 * `/peer/game/billiards/*`（与真实部署同一条三跳通路）。
 *
 * 邀请卡走「普通文字消息 + game 字段」：房主的 `messages.send` 把卡片记下来，
 * 探针把它交给客人页面的 `GamePage.inviteCard`（聊天页做的就是这件事），再点「加入球桌」。
 *
 * Run: node probes/billiards-match.mjs
 *      截图写到 .scratch/billiards-match/。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";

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
  return new Promise((resolve) => server.listen(PORT, "127.0.0.1", () => resolve(server)));
}

const hostLog = { lastAct: null, errors: [] };
const guestLog = { lastAct: null, errors: [] };
const invites = [];
const hostService = new BilliardsService({
  nodeId: "node-host",
  nickname: () => "甲",
  log: () => {},
  messages: {
    send: (to, text, _via, _replyTo, opts) => invites.push({ to, text, game: opts?.game }),
  },
});
const hostServer = await startBridge(hostService, hostLog);
const hostPort = hostServer.address().port;
// 客人的 discovery 指回房主那台：真实部署里这一步来自 /peer/hello 的邻居表。
const guestService = new BilliardsService({
  nodeId: "node-guest",
  nickname: () => "乙",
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
  return { page, errors, badResponses };
}

const hostSide = await openPage(
  `http://127.0.0.1:${hostPort}`,
  [{ nodeId: "node-guest", nickname: "乙", online: true }],
  "__hostToasts",
);
const guestSide = await openPage(`http://127.0.0.1:${guestServer.address().port}`, [], "__guestToasts");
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

try {
  // 1. 房主开桌。
  await host.evaluate(() => window.__game.paint("game", document.getElementById("main")));
  await host.getByRole("tab", { name: "中八" }).click();
  await host.getByRole("button", { name: "开一张桌" }).click();
  await host.waitForSelector(".bl-board:not([hidden])");
  const hostMeta = await host.locator(".bl-meta").textContent();
  check("房主开桌后看到桌号与杆数", /桌号 \d{4} · 第 0 杆/.test(hostMeta ?? ""), hostMeta ?? "");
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

  // 4. 房主出一杆（拖杆松手）：客人 500ms 内看到同一杆。
  await host.locator(".bl-stage").scrollIntoViewIfNeeded();
  const stage = await host.locator(".bl-stage").boundingBox();
  const cx = stage.x + stage.width / 2;
  const cy = stage.y + stage.height / 2;
  await host.mouse.move(cx, cy);
  await host.mouse.down();
  await host.mouse.move(cx + 14, cy, { steps: 3 });
  await host.mouse.up();
  for (let i = 0; i < 100 && hostLog.lastAct?.act?.kind !== "shoot"; i += 1) await sleep(20);
  check("房主的 shoot 发到本机 peer", hostLog.lastAct?.act?.kind === "shoot", JSON.stringify(hostLog.lastAct));
  const guestSaw = await waitText(guest, ".bl-meta", "第 1 杆", 5_000);
  check("客人看到房主那一杆（第 1 杆）", guestSaw.includes("第 1 杆"), guestSaw);
  const guestTurn = await waitText(guest, ".bl-result", "该你出杆");
  check("球停稳后轮到客人", guestTurn.includes("该你出杆"), guestTurn);

  // 5. 客人出一杆：球停稳后房主又能打。
  await guest.locator(".bl-stage").scrollIntoViewIfNeeded();
  const gstage = await guest.locator(".bl-stage").boundingBox();
  const gx = gstage.x + gstage.width / 2;
  const gy = gstage.y + gstage.height / 2;
  await guest.mouse.move(gx, gy);
  await guest.mouse.down();
  await guest.mouse.move(gx + 14, gy, { steps: 3 });
  await guest.mouse.up();
  for (let i = 0; i < 100 && guestLog.lastAct?.act?.kind !== "shoot"; i += 1) await sleep(20);
  check("客人的 shoot 经本机 peer 转到房主", guestLog.lastAct?.act?.kind === "shoot", JSON.stringify(guestLog.lastAct));
  const hostBack = await waitText(host, ".bl-result", "该你出杆");
  check("客人打完，球停稳后又是房主的杆", hostBack.includes("该你出杆"), hostBack);
  const hostMeta2 = await waitText(host, ".bl-meta", "第 2 杆", 5_000);
  check("双方杆数一致：第 2 杆", hostMeta2.includes("第 2 杆"), hostMeta2);
  await guest.screenshot({ path: path.join(OUT, "02-guest-table.png") });

  // 6. 客人离开：这一局判房主胜，客人回大厅；房主看到「对手离开」。
  await guest.getByRole("button", { name: "离开球桌" }).click();
  await guest.waitForSelector(".bl-hall:not([hidden])");
  check("客人回大厅", await guest.locator(".bl-hall").isVisible());
  const hostResult = await waitText(host, ".bl-result", "赢了这一局", 5_000);
  check("房主看到这一局判给他", hostResult.includes("甲 赢了这一局"), hostResult);
  check("房主桌上标出客人已离开", ((await host.locator(".bl-seats").textContent()) ?? "").includes("已离开"));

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
  await guest.screenshot({ path: path.join(OUT, "03-host-left.png") });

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
