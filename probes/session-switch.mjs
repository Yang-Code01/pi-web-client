/**
 * Probe: 切到一个「很长」的会话时，第一帧只画尾部，**不会**后台自动补页（D582）。
 *
 * 本机 / 内网连接是整段下发历史的（D215），一份跑了几十兆的会话有一千多条：全部同步建 DOM
 * 实测 0.7–1.6 秒，用户看到的就是「点一下卡一秒」。这里用桩桥造一份 600 条 / 两个会话的会话，
 * 量的是**切过去之后**的那一帧：
 *
 *   1. 帧到达后 120ms 内，正文里的条目远少于整份（尾部渲染）—— 旧代码这里是全量，红；
 *   2. 切过去 2 秒内条数不再增长（没有后台补页，这正是抖动的来源）；
 *   3. 用户滚到顶逐页加载后，整份都在（最上面那条用户消息找得到），且没有重复插入；
 *   4. 翻页走本地数据：全程没有发过 `history.before`（发了就等于去桥再取一遍，会插两遍）；
 *   5. 主线程不再被一次性占住：帧到达之后最大的定时器漂移要小（旧代码 >1s）。
 *
 * 实测（本机 headless）：旧代码首帧就是整份 600 条、最大漂移 >1.3s；现在首帧 60 条，
 * 之后只在用户滚到顶时一页页加。
 *
 * Run: npm --prefix web run build && node probes/session-switch.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.SWITCH_DIST ? path.resolve(process.env.SWITCH_DIST) : path.join(REPO, "web/dist");
const PORT = Number(process.env.PI_WEB_PORT ?? 7943);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let bad = 0;
const ok = (cond, what, extra = "") => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}${extra ? `  — ${extra}` : ""}`);
  if (!cond) bad += 1;
};

/** 一整份会话：600 条，用户 / 助手交替，第一条带一个只在这里出现的记号。 */
const FIRST_MARK = "AAA0"; // 用户气泡超长会被折成预览卡（只留前几个字），记号要短
// 真会话的形状：一次用户输入后面跟着几十条 assistant（工具调用之间），其中不少只有思考、没有正文 ——
// 界面上这种气泡是 `display: none`（`.msg.assistant.no-text`），rect 全是 0。
// 每 60 条一个用户输入，补页每块 24 条：块首因此常常落在这类气泡上（不会退回用户消息）。
const ITEMS = Array.from({ length: 600 }, (_, i) => {
  const id = `it-${i}`;
  if (i === 0) return { id, kind: "user", text: FIRST_MARK, images: [] };
  if (i === 599) return { id, kind: "assistant", text: "ZZZ599", thinking: "" };
  if (i % 60 === 0) return { id, kind: "user", text: `第 ${i} 条`, images: [] };
  const empty = i % 3 === 0;
  return { id, kind: "assistant", text: empty ? "" : `回答 ${i}`, thinking: empty ? "想了一下。" : "" };
});
const HISTORY = { hasMore: false, total: ITEMS.length };

const state = (id, name) => ({
  id,
  name,
  cwd: "E:/demo",
  file: null,
  owned: false,
  origin: "disk",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  preview: "",
  locked: false,
});
const BIG = state("big", "长会话");
const SMALL = state("small", "小会话");
const SESSIONS = [BIG, SMALL];
const WS = {
  groups: [{ id: "e:/demo", name: "demo", key: "E:/demo", manual: false }],
  overrides: {},
  keys: { "e:/demo": "e:/demo" },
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
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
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
/** 前端发来的 `history.before`：补页期间一条都不该有。 */
let beforeFrames = 0;
server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type === "history.before") beforeFrames += 1;
      if (msg.type === "subscribe") {
        const big = msg.sessionId === BIG.id;
        ws.send(
          JSON.stringify({
            type: "session",
            sessionId: msg.sessionId,
            state: big ? BIG : SMALL,
            items: big ? ITEMS : ITEMS.slice(-2),
            history: big ? HISTORY : { hasMore: false, total: 2 },
            approvals: [],
            asks: [],
            budget: null,
          }),
        );
      }
    });
    ws.send(
      JSON.stringify({
        type: "hello",
        me: ME,
        sessions: SESSIONS,
        manage: { pin: [], order: [], archived: [] },
        workspace: WS,
        trash: [],
        tunnel: TUNNEL,
      }),
    );
  });
});
await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
// SWITCH_IDLE_ZERO=1：把每个 requestIdleCallback 都按「超时那条路」发（didTimeout + 剩余时间 0）。
// 真机上流式输出时就是这条路 —— 只看预算的实现会在这里永远补不动。
const idleZero = process.env.SWITCH_IDLE_ZERO === "1";
await context.addInitScript((forceZero) => {
  window.__idleZeroHits = 0;
  if (forceZero && window.requestIdleCallback) {
    const real = window.requestIdleCallback.bind(window);
    window.requestIdleCallback = (cb, opts) =>
      real(() => {
        window.__idleZeroHits += 1;
        cb({ timeRemaining: () => 0, didTimeout: true });
      }, opts);
  }
  window.__drift = [];
  window.__frameAt = 0;
  let last = 0;
  setInterval(() => {
    const now = performance.now();
    if (last && window.__frameAt)
      window.__drift.push({ at: Math.round(last - window.__frameAt), gap: Math.round(now - last) });
    last = now;
  }, 16);
  // 会话帧什么时候到：量「帧到了之后」那一段，不把点击本身算进来。
  const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
  Object.defineProperty(WebSocket.prototype, "onmessage", {
    configurable: true,
    get() {
      return desc.get.call(this);
    },
    set(fn) {
      desc.set.call(this, (ev) => {
        if (!window.__frameAt && typeof ev.data === "string" && ev.data.includes('"type":"session"')) {
          window.__frameAt = performance.now();
        }
        fn(ev);
      });
    },
  });
}, idleZero);
const page = await context.newPage();
await page.goto(`${BASE}/#/`, { waitUntil: "networkidle" });
await page.locator(".session-card").first().waitFor({ timeout: 20000 });
// 先停在小会话上，再点长会话 —— 和用户手动切的路径一样。
await page.locator('.session-card[data-id="small"]').click();
await sleep(1200);

const snap = () =>
  page.evaluate(() => {
    const msgs = [...document.querySelectorAll(".pane.chat-scroll .msg")];
    const root = document.querySelector(".pane.chat-scroll");
    const max = root ? Math.round(root.scrollHeight - root.clientHeight) : 0;
    return {
      count: msgs.length,
      text: msgs.map((m) => m.textContent ?? "").join("\n"),
      drift: window.__drift.slice(),
      gap: root ? Math.round(max - root.scrollTop) : null,
      max,
    };
  });

await page.evaluate(() => {
  window.__drift.length = 0;
  window.__frameAt = 0;
});
await page.locator('.session-card[data-id="big"]').click();
await sleep(120);
const early = await snap();
// 没有后台补页：等 2 秒，条数必须一动不动。
await sleep(2000);
const still = await snap();
const stable = still.count === early.count;

// 用户逐次滚到顶，每次取一页本地块；直到第一条出现或没有更多可翻。
let done = still;
const series = [early.count];
for (let i = 0; i < 20; i++) {
  await page.evaluate(() => {
    const root = document.querySelector(".pane.chat-scroll");
    if (!root) return;
    root.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
    root.scrollTop = 0;
    root.dispatchEvent(new Event("scroll"));
  });
  await sleep(180);
  done = await snap();
  series.push(done.count);
  if (done.text.includes(FIRST_MARK)) break;
}

const maxGap = Math.max(0, ...done.drift.map((d) => d.gap));
const hits = (needle) => done.text.split(needle).length - 1;
const zeroHits = await page.evaluate(() => window.__idleZeroHits ?? 0);
console.log(`idle 模式 ${idleZero ? "超时(剩余0)" : "正常"}，强制回调命中 ${zeroHits} 次`);
console.log(`整份 ${ITEMS.length} 条；首帧 ${early.count} 个 .msg；稳定后 ${still.count}；翻完 ${done.count}`);
console.log(`补页期间主线程最大阻塞 ${maxGap}ms，history.before 发了 ${beforeFrames} 次`);
console.log("条数序列", series.join(" "));

ok(early.count > 0, "首帧有内容（不是空白）");
ok(early.count < ITEMS.length / 3, "首帧只画尾部", `${early.count} < ${Math.round(ITEMS.length / 3)}`);
ok(stable, "切过去 2 秒内没有后台补页", `${early.count} → ${still.count}`);
ok(done.count > early.count, "滚到顶逐页把更早的补上来了", `${early.count} → ${done.count}`);
ok(hits(FIRST_MARK) === 1, "翻完之后最上面那条也在（一条不少、不重复）", `命中 ${hits(FIRST_MARK)} 次`);
ok(hits("ZZZ599") === 2, "最后一条只在尾部那一份里（没有重复插入）", `命中 ${hits("ZZZ599")} 次`);
ok(beforeFrames === 0, "翻页走本地数据，没去桥再取一遍");
ok(maxGap < 1200, "翻页没有一次性占住主线程", `${maxGap}ms < 1200ms`);
await page.evaluate(() => {
  const root = document.querySelector(".pane.chat-scroll");
  if (root) root.scrollTop = root.scrollHeight;
});
await sleep(120);
const bottom = await snap();
ok(bottom.gap !== null && bottom.gap <= 2, "翻完滚回底部仍贴着底", `离底 ${bottom.gap}px`);

// 用户报的第二个症状：拖到底 → 切走 → 切回，视口又跑到半截。
// 补页是往顶部插的，`contentTop()` 若把一块 `display: none` 的气泡当锚点，
// 插入前后的 rect 差值恒为 0，补进来的高度全丢 —— 于是停在离底部一整块的地方。
const settled = async () => {
  let prev = -1;
  let last = await snap();
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const next = await snap();
    last = next;
    if (next.count === prev) return next;
    prev = next.count;
  }
  return last;
};
await page.evaluate(() => {
  const root = document.querySelector(".pane.chat-scroll");
  root.scrollTop = root.scrollHeight;
});
await sleep(200);
await page.locator('.session-card[data-id="small"]').click();
await sleep(900);
await page.locator('.session-card[data-id="big"]').click();
const backAgain = await settled();
ok(
  backAgain.gap !== null && backAgain.gap <= 2,
  "切走再切回，仍停在底部",
  `离底 ${backAgain.gap}px（max ${backAgain.max}）`,
);

await browser.close();
server.close();
console.log(bad ? `\n${bad} 项失败` : "\n全部通过");
process.exit(bad ? 1 : 0);
