/**
 * Probe: Learning 的入口与「零痕迹」（#864）。
 *
 * 关着开关时必须成立三件事 —— 没这个节点、不多发 learning 的请求、不多下 learning 的代码；
 * 打开开关之后必须立刻出现（紧跟内网通之后）、点开是一扇真的弹窗、Esc 能关、关完不留残渣。
 *
 * 桥是探针自己起的（假 `/ws` + 假 `/api/me`），只服务真构建产物：`/learning` 与桥一样改写成
 * `learning.html`，否则会掉进 `index.html` 兜底 —— 那正是这条探针要拦的错。
 *
 * Run: npm run build:web && node probes/learning-zero-trace.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.LEARNING_DIST ? path.resolve(process.env.LEARNING_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7944));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};

const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
const ME = {
  version: "stub",
  pi: "stub",
  public: false,
  tunnel: TUNNEL,
  pushKey: null,
  pushCount: 0,
  sessionsRoot: "stub",
};
const GROUP = { id: "f:/proj-01", name: "proj-01", key: "F:/proj-01", manual: false };
const SESSION = {
  id: "s-1",
  name: "零痕迹会话",
  cwd: "F:/proj-01",
  ws: GROUP.id,
  origin: "disk",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  preview: "",
  locked: false,
  owned: true,
};
const workspace = () => ({ groups: [GROUP], overrides: {}, keys: { [GROUP.id]: GROUP.id } });

/** 桥端偏好：键缺失 = 默认（Learning 默认不画）。 */
let chrome = {};
const uiPayload = () => ({ showExtButton: true, chrome: { ...chrome }, labels: true });

const MIME = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/me") return json(200, ME);
  if (url.pathname === "/api/git") return json(200, { repo: null });
  // 列表页起来就会要这两口（#865）：不给的话它会把「404」写在页面上，而这个探针查的是
  // 「iframe 里不是 404」—— 假的真不了，该给的接口还是得给。
  if (url.pathname === "/api/learning/topics") {
    return json(200, { ok: true, location: "workspace", topics: [], other: { location: "global", count: 0 } });
  }
  if (url.pathname === "/api/learning/settings") return json(200, { ok: true, settings: { location: "workspace" } });
  // 桥的 serveStatic 对 `/learning` 的改写：不这么写就会给 index.html（聊天界面）。
  const clean = url.pathname === "/learning" || url.pathname === "/learning/" ? "/learning.html" : url.pathname;
  const rel = clean === "/" ? "index.html" : clean.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end("nope");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

const { WebSocketServer } = await import(pathToFileURL(path.join(REPO, "bridge/node_modules/ws/wrapper.mjs")).href);
const wss = new WebSocketServer({ noServer: true });
const clients = new Set();
const broadcast = (msg) => {
  const raw = JSON.stringify(msg);
  for (const ws of clients) ws.send(raw);
};

server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    clients.add(ws);
    ws.on("close", () => clients.delete(ws));
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type === "subscribe") {
        ws.send(
          JSON.stringify({
            type: "session",
            sessionId: SESSION.id,
            state: SESSION,
            items: [],
            approvals: [],
            asks: [],
            budget: null,
          }),
        );
      }
      if (msg.type === "ui.get") ws.send(JSON.stringify({ type: "ui", ui: uiPayload() }));
      if (msg.type === "ui.set") {
        for (const [id, choice] of Object.entries(msg.chrome ?? {})) {
          if (choice === null || choice === undefined) delete chrome[id];
          else if (typeof choice === "boolean") chrome[id] = choice;
        }
        broadcast({ type: "ui", ui: uiPayload() });
      }
    });
    ws.send(
      JSON.stringify({
        type: "hello",
        me: ME,
        sessions: [SESSION],
        manage: { pin: [], order: [SESSION.id], archived: [] },
        trash: [],
        tunnel: TUNNEL,
        workspace: workspace(),
        ui: uiPayload(),
      }),
    );
  });
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".topbar", { timeout: 15000 });
await sleep(600);

const btn = () => page.$('.topbar [data-act="learning"]');
/** 那颗按钮在不在「看得见」的那一侧（`hidden` 与 `display:none` 都算没画）。 */
const seen = () =>
  page.evaluate(() => {
    const n = document.querySelector('.topbar [data-act="learning"]');
    return Boolean(n) && n.getClientRects().length > 0;
  });
/** 顶栏那排按钮的几何（关着时应当与「没有这个功能」时逐像素一致 —— 多一颗就会左移/右移）。 */
const barGeom = () =>
  page.evaluate(() =>
    [...document.querySelectorAll(".topbar [data-act]")]
      .filter((n) => n.getClientRects().length > 0)
      .map((n) => {
        const r = n.getBoundingClientRect();
        return [n.dataset.act, Math.round(r.left), Math.round(r.width)];
      }),
  );
const learningRequests = () =>
  page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((e) => e.name)
      .filter((n) => /learning/i.test(n)),
  );

// A 关着：没有这个节点、没有 learning 的资源与请求
const closedGeom = await barGeom();
ok(!(await btn()), "默认关着：顶栏没有 learning 这个节点");
ok(closedGeom.length > 0, `顶栏按钮行有 ${closedGeom.length} 颗（基线取样）`);
const closedResources = await learningRequests();
ok(closedResources.length === 0, `关着时没有 learning 的请求（${closedResources.join(", ") || "无"}）`);

// B 打开开关 → 按钮立刻出现，且紧跟内网通之后
broadcast({ type: "ui", ui: { ...uiPayload(), chrome: { learning: true } } });
await sleep(300);
ok(await seen(), "打开开关后按钮出现");
const order = await page.evaluate(() => {
  const n = document.querySelector('.topbar [data-act="learning"]');
  return { prev: n?.previousElementSibling?.dataset.act ?? null };
});
ok(order.prev === "peer", `按钮紧跟内网通之后（前一颗是 ${order.prev}）`);

// C 点开：是一扇真的弹窗，iframe 指向 /learning（不是聊天界面）
await page.click('.topbar [data-act="learning"]');
await sleep(900);
const sheet = await page.evaluate(() => {
  const back = document.querySelector(".learning-back");
  const frame = back?.querySelector("iframe");
  return {
    open: Boolean(back && back.getClientRects().length > 0),
    src: frame?.getAttribute("src") ?? "",
    title: back?.querySelector(".sheet-title")?.textContent ?? "",
  };
});
ok(sheet.open, "点开后弹窗出现");
ok(/^\/learning(\?|$)/.test(sheet.src), `iframe 指向 /learning（实际 ${sheet.src}）`);
ok(sheet.title.length > 0, `弹窗有标题（${sheet.title}）`);

// D 里面的页面真的起来了（不是 404 / 不是聊天界面）
const frame = page.frames().find((f) => /\/learning(\?|$)/.test(f.url()));
const frameText = frame ? await frame.evaluate(() => document.body?.innerText ?? "") : "";
ok(Boolean(frame), "iframe 里的文档加载成功");
ok(!/404|nope/i.test(frameText), "iframe 里不是 404");
const frameTopbar = frame ? await frame.$(".topbar") : null;
ok(!frameTopbar, "iframe 里不是聊天主界面");

// E 先关掉 C 打开的那扇（Esc），再看焦点有没有回到按钮上
await page.keyboard.press("Escape");
await sleep(400);
const focusBack = await page.evaluate(() => document.activeElement?.dataset?.act ?? "");
ok(focusBack === "learning", `关窗后焦点回到按钮上（实际 ${focusBack || "body"}）`);

// F 焦点在 iframe 里时按 Esc 也能关（主文档收不到跨文档 keydown，靠子页面 postMessage 转达）
await page.click('.topbar [data-act="learning"]');
await sleep(900);
const inner = page.frames().find((f) => /\/learning(\?|$)/.test(f.url()));
// 用 frame 自己派发按键，不点坐标：遮罩在 iframe 之上，靠鼠标坐标点进去会被它挡住。
await inner?.press("body", "Escape");
await sleep(400);
ok(!(await page.evaluate(() => Boolean(document.querySelector(".learning-back")))), "焦点在 iframe 里按 Esc 也能关窗");

// F2 点遮罩：不关窗（D437 —— 只有灯箱开 dismiss，别的窗口点遮罩只轻弹），面板弹一下。
await page.click('.topbar [data-act="learning"]');
await sleep(700);
const maskPoint = await page.evaluate(() => {
  const back = document.querySelector(".learning-back");
  if (!back) return null;
  const r = back.getBoundingClientRect();
  // 遮罩上沿往里 8px：面板是居中的，这个点一定在面板外面（最大化还没发生）。
  return { x: r.left + r.width / 2, y: r.top + 8 };
});
await page.mouse.click(maskPoint.x, maskPoint.y);
await sleep(80);
const masked = await page.evaluate(() => {
  const back = document.querySelector(".learning-back");
  const panel = back?.querySelector(".sheet");
  return {
    still: Boolean(back),
    nudging: (panel?.getAnimations?.() ?? []).some((a) => a.id === "backdrop-nudge"),
  };
});
ok(masked.still, "点遮罩不关窗（D437）");
ok(masked.nudging, "点遮罩时面板轻弹一下");
await page.keyboard.press("Escape");
await sleep(300);

// G 最大化：不只是加类，几何真的铺满；再关掉
await page.click('.topbar [data-act="learning"]');
await sleep(800);
const maxed = await page.evaluate(() => {
  const back = document.querySelector(".learning-back");
  const sheet = back?.querySelector(".sheet");
  const btn = back?.querySelector(".sheet-max");
  if (!back || !sheet || !btn) return { has: false };
  const before = sheet.getBoundingClientRect().width;
  btn.click();
  const after = sheet.getBoundingClientRect();
  return {
    has: true,
    before: Math.round(before),
    afterW: Math.round(after.width),
    backW: Math.round(back.getBoundingClientRect().width),
    on: back.classList.contains("sheet-max-on"),
    stored: localStorage.getItem("pi-web.learning.max"),
  };
});
ok(maxed.has, "弹窗头部有最大化按钮");
ok(maxed.on === true && maxed.stored === "1", "点一下记住「最大化」这件事");
ok(maxed.afterW > maxed.before + 40, `最大化后真的变宽了（${maxed.before} → ${maxed.afterW}）`);
ok(maxed.afterW >= maxed.backW - 2, `最大化后铺满遮罩（${maxed.afterW} vs ${maxed.backW}）`);
await page.keyboard.press("Escape");
await sleep(300);

// H 关掉开关：按钮消失、顶栏几何回到基线
broadcast({ type: "ui", ui: { ...uiPayload(), chrome: {} } });
await sleep(300);
ok(!(await seen()), "关掉开关后按钮消失");
const back1 = await barGeom();
ok(JSON.stringify(back1) === JSON.stringify(closedGeom), "关掉后顶栏几何回到基线");

// I 页面没崩
ok(errors.length === 0, `主页面没有 JS 异常（${errors.join(" / ") || "无"}）`);

await browser.close();
server.close();
console.log(bad ? `\n${bad} 项不通过` : "\n全部通过");
process.exit(bad ? 1 : 0);
