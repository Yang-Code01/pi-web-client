/**
 * 「发给离线的人」在页面这一侧的回归（#882 / D521）。
 *
 * 跑真构建产物 `web/dist`，API 用 `page.route` 假造 —— 这几条断言的都是「拿到 JSON 之后
 * 怎么画」，与 peer 活着与否无关：
 *
 *   1. 会话行：排队中的一条说「待发送（等他上线）」，不说「发送中」；
 *   2. 气泡：1:1 且对方离线时说「对方离线，上线后自动发送」，不画「立即重试」；
 *   3. 输入框上方多一行提示（而且在线会话里没有这行）；
 *   4. 右键菜单里那颗按钮叫「取消发送」，点了打 `/api/peer/recall`；
 *   5. 反例：在线会话里排队中的一条仍然说「发送中…」。
 *
 * 用法：node bridge/tests/peer-offline-ui.mjs   （先 npm run build:web）
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../tools/paths.mjs";
import { loadPlaywright } from "../../tools/playwright.mjs";

const DIST = path.join(REPO, "web", "dist");
if (!fs.existsSync(path.join(DIST, "peer.html"))) {
  console.error(`没找到 ${path.join(DIST, "peer.html")}：先跑 npm run build:web`);
  process.exit(1);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const rel = url.pathname === "/" || url.pathname === "/peer" ? "peer.html" : url.pathname.slice(1);
  const file = path.join(DIST, rel);
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory())
    return res.writeHead(404).end("not found");
  res.writeHead(200, {
    "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
    "cache-control": "no-store",
  });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await loadPlaywright();
const ME = "99999999-8888-4777-8666-555555555555";
const ZHANG = "aaaaaaaa-1111-4111-8111-111111111111";
const QIAN = "ffffffff-6666-4666-8666-666666666666";
const at = Date.now() - 30_000;
const me = { nodeId: ME, nickname: "我", hostname: "probe", port: 17965 };
const msg = (id, text, from, to, over = {}) => ({
  id,
  at,
  from,
  to: { kind: "node", id: to },
  kind: "text",
  text,
  ...over,
});
const thread = (nodeId, nickname, last, over = {}) => ({
  nodeId,
  nickname,
  hostname: `${nickname}-pc`,
  port: 7865,
  last,
  count: 1,
  online: true,
  status: "online",
  lastSeen: at,
  avatar: "",
  unread: 0,
  pinned: false,
  muted: false,
  draft: "",
  lastMine: true,
  sending: false,
  typing: false,
  ...over,
});

const status = {
  ok: true,
  proto: 1,
  version: "0.2.0",
  nodeId: ME,
  nickname: "我",
  hostname: "probe",
  port: 17965,
  online: [
    {
      nodeId: ZHANG,
      nickname: "小张",
      hostname: "小张-pc",
      addr: "127.0.0.1",
      port: 7865,
      lastSeen: at,
      ips: ["127.0.0.1"],
    },
  ],
  config: { hidden: false, pauseFiles: false, dnd: false, inbox: "C:/inbox", manual: [] },
};

// 小钱离线：最后一条是我发的、还在队列里（state=sending）。
const queued = msg("00000000-0000-4000-8000-0000000000aa", "你离线时我发的", me, QIAN, {
  state: "sending",
  tries: 4,
  sendError: "对方不在线",
});
const threadQian = thread(QIAN, "小钱", queued, { online: false, status: "offline", sending: true });
// 小张在线：最后一条也是我在队列里（应该照旧说「发送中…」）。
const queuedOnline = msg("00000000-0000-4000-8000-0000000000bb", "在线的这条还在排队", me, ZHANG, {
  state: "sending",
  tries: 1,
});
const threadZhang = thread(ZHANG, "小张", queuedOnline, { sending: true });

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 820 } });
  const page = await ctx.newPage();
  let recalled = null;
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    let body = {};
    if (p === "/api/peer") body = { enabled: true, running: true, reason: "", status };
    else if (p === "/api/peer/threads") body = { threads: [threadQian, threadZhang] };
    else if (p === "/api/peer/transfers") body = { transfers: [], free: 1e12 };
    else if (p === "/api/peer/messages") {
      const who = url.searchParams.get("peer");
      body = { entries: who === QIAN ? [queued] : [queuedOnline] };
    } else if (p === "/api/peer/recall") {
      recalled = JSON.parse(req.postData() ?? "{}");
      body = { ok: true, at: Date.now() };
    }
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
  });
  await page.goto(`${BASE}/peer.html`);
  await page.waitForSelector(".listbox .row");

  // ---- 1. 会话行说「待发送（等他上线）」 ----
  const rows = await page.locator(".listbox .row .s").allInnerTexts();
  const qianRow = await page.locator('.listbox .row:has-text("小钱") .s').innerText();
  const zhangRow = await page.locator('.listbox .row:has-text("小张") .s').innerText();
  check("离线会话行说「待发送（等他上线）」", /待发送（等他上线）/.test(qianRow), qianRow);
  check("在线会话行照旧说「发送中」", /发送中/.test(zhangRow) && !/待发送/.test(zhangRow), zhangRow);
  check("两行都在", rows.length === 2, JSON.stringify(rows));

  // ---- 2/3. 打开离线会话：气泡与输入框提示 ----
  await page.click('.listbox .row:has-text("小钱")');
  await page.waitForSelector("#main .msg.mine");
  const meta = (await page.locator("#main .msg.mine .tm").innerText()).replace(/\s+/g, " ").trim();
  check("气泡说「对方离线，上线后自动发送」", meta.includes("对方离线，上线后自动发送"), meta);
  check("不画「立即重试」（离线时没有可重投的地址）", !meta.includes("立即重试"), meta);
  const hint = (await page.locator("#main .queue-hint").innerText()).trim();
  check("输入框上方有一行提示", hint.includes("他现在离线"), hint);

  // ---- 4. 右键菜单：取消发送 ----
  await page.click("#main .msg.mine", { button: "right" });
  await page.waitForSelector(".layer .menu");
  const labels = (await page.locator(".layer .menu button").allInnerTexts()).map((x) => x.trim());
  check("菜单里叫「取消发送」", labels.includes("取消发送"), JSON.stringify(labels));
  check("菜单里没有「撤回」（排队中的不是撤回）", !labels.includes("撤回"), JSON.stringify(labels));
  await page.click('.layer .menu button:has-text("取消发送")');
  for (let i = 0; i < 40 && !recalled; i++) await page.waitForTimeout(50);
  check(
    "点了取消发送打 /api/peer/recall",
    recalled?.peer === QIAN && recalled?.id === queued.id,
    JSON.stringify(recalled),
  );

  // ---- 5. 在线会话：没有提示条，气泡仍是「发送中…」 ----
  await page.click('.listbox .row:has-text("小张")');
  await page.waitForSelector("#main .msg.mine");
  const hintCount = await page.locator("#main .queue-hint").count();
  const onlineMeta = (await page.locator("#main .msg.mine .tm").innerText()).replace(/\s+/g, " ").trim();
  check("在线会话没有那行提示", hintCount === 0, `count=${hintCount}`);
  check("在线会话的气泡仍是「发送中…」", onlineMeta.includes("发送中"), onlineMeta);
} finally {
  await browser.close();
  server.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} 项失败` : "全部通过");
process.exit(failed ? 1 : 0);
