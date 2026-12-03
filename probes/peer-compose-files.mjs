/**
 * 内网通「把附件放进输入框 / 发出去」的三颗 bug（用户 2026-12-03 反馈）：
 *
 *   ① 非图片文件放进输入框把输入框撑满 —— 托盘行里那颗 `ic("file")` 没钉尺寸，
 *      SVG 按默认 300×150 铺开，`.stage-item` 长到 150px 以上，输入框被顶出面板。
 *   ② 从选择器里挑一张图片、一个字不打，按「发送」什么也没发生 —— 页面把它当混合消息，
 *      后端 `/send/mixed` 卡「至少两个内容片段」，直接 400。
 *   ③ 「提交给好友」一条带截图的记录：截图本体逐张走文件通道，于是除了记录卡里的图，
 *      聊天里还多出一串图片消息。卡片已经画了缩略图，那几条文件条目不该再画一遍。
 *
 * 假 API + 真构建产物（和 `peer-viewer-mixed.mjs` 一个套路），不用起 bridge：
 *   npm run build:web && node probes/peer-compose-files.mjs
 * 全过退出 0；任何一项红退出 1。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const DIST = path.join(REPO, "web", "dist");
if (!fs.existsSync(path.join(DIST, "peer.html"))) {
  console.error(`没找到 ${path.join(DIST, "peer.html")}：先 npm run build:web`);
  process.exit(1);
}

const { chromium } = await loadPlaywright();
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

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ME = "99999999-8888-4777-8666-555555555555";
const ZHANG = "aaaaaaaa-1111-4111-8111-111111111111";
const at = Date.now() - 60_000;
const base = (id, from, extra = {}) => ({
  id,
  at,
  from: { nodeId: from, nickname: from === ME ? "我" : "小张", hostname: "probe", port: 7865 },
  to: { kind: "node", id: from === ME ? ZHANG : ME },
  ...extra,
});
const SHA = "a".repeat(64);

// 记录卡 + 它认领的两条文件条目（桥端 `decorateNotes` 已经把 `entryId` 对齐好）。
const NOTE = "aaaaaaaa-0000-4000-8000-000000000091";
const SHOT1 = "aaaaaaaa-0000-4000-8000-000000000b01";
const SHOT2 = "aaaaaaaa-0000-4000-8000-000000000b02";
const PLAIN = "aaaaaaaa-0000-4000-8000-0000000000b3";
const noteEntries = [
  base(PLAIN, ZHANG, { kind: "text", text: "<p>随手发的一张</p>" }),
  base(SHOT2, ZHANG, { kind: "file", file: { name: "还差的那张.png", size: 4096, mime: "image/png", sha256: SHA } }),
  base(NOTE, ZHANG, {
    kind: "note",
    note: {
      title: "登录页崩了",
      body: "<p>点登录就白屏</p>",
      kind: "bug",
      status: "pending",
      shots: [
        { name: "一张.png", size: 4096, sha256: SHA, entryId: SHOT1 },
        // 这张还没到：卡片上写「还差 1 张图」，它自己的条目（SHOT2）照旧画。
        { name: "还差的那张.png", size: 4096, sha256: SHA, entryId: null },
      ],
      accepted: null,
    },
  }),
  base(SHOT1, ZHANG, { kind: "file", file: { name: "一张.png", size: 4096, mime: "image/png", sha256: SHA } }),
];
/** 消息流返回什么由这一段开关：① ② 用普通文字，③ 换成记录卡那一组。 */
let messageEntries = [base(PLAIN, ZHANG, { kind: "text", text: "<p>在的</p>" })];

const thread = {
  nodeId: ZHANG,
  nickname: "小张",
  hostname: "小张-pc",
  port: 7865,
  last: messageEntries[0],
  count: 1,
  online: true,
  unread: 0,
};
const contact = {
  nodeId: ZHANG,
  nickname: "小张",
  hostname: "小张-pc",
  friend: true,
  favorite: false,
  incoming: false,
  outgoing: false,
  online: true,
  addr: "127.0.0.1",
  livePort: 7865,
  at,
};
const status = {
  ok: true,
  proto: 1,
  version: "0.1.0",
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
// 选择器里看到的那两个文件：一个 txt（①）、一张图（②）。
const DIR = "C:\\probe";
const files = [
  { name: "说明.txt", path: `${DIR}\\说明.txt`, dir: false, size: 8200, mtime: at, mime: "text/plain" },
  { name: "截图.png", path: `${DIR}\\截图.png`, dir: false, size: 9600, mtime: at, mime: "image/png" },
];
// 1×1 透明 PNG：让缩略图 / 气泡图都能加载完。
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 820 } });
  const page = await ctx.newPage();
  /** 发出去的东西：`{ url, body }`，按顺序记。 */
  const sent = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    let body;
    if (p === "/api/peer") body = { enabled: true, running: true, reason: "", status };
    else if (p === "/api/peer/threads") body = { threads: [thread] };
    else if (p === "/api/peer/contacts") body = { contacts: [contact] };
    else if (p === "/api/peer/messages") body = { entries: messageEntries };
    else if (p === "/api/peer/transfers") body = { transfers: [], free: 1e12 };
    else if (p === "/api/peer/ignored") body = { ignored: [] };
    else if (p === "/api/peer/fs")
      body = { path: DIR, parent: null, roots: [{ name: "C:", path: "C:\\" }], places: [], entries: files };
    else body = { ok: true };
    if (p === "/api/peer/fs/raw" || p === "/api/peer/file")
      return route.fulfill({ status: 200, contentType: "image/png", body: PNG }).catch(() => {});
    if (p.startsWith("/api/peer/send") || p.startsWith("/api/peer/upload"))
      sent.push({ url: p, body: req.postData() ?? "" });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
  });

  const openThread = async () => {
    await page.waitForSelector("#list [data-id]", { timeout: 15000 });
    await page.locator(`#list [data-id="${ZHANG}"]`).click();
    await page.waitForSelector(".compose .peer-rich", { timeout: 10000 });
  };
  await page.goto(`${BASE}/peer.html`);
  await openThread();

  /** 走选择器：打开 → 挑一个文件 → 按选择器的「发送」（只是暂存到托盘）。 */
  const stageViaPicker = async (name) => {
    await page.locator('.bar2 [title="发文件"]').click();
    await page.waitForSelector("#files li", { timeout: 5000 });
    await page.locator("#files li", { hasText: name }).first().locator("button", { hasText: "选择" }).click();
    await page.locator("#picker-send").click();
    await page.waitForSelector(".stage-item", { timeout: 5000 });
  };
  const trayInfo = () =>
    page.evaluate(() => {
      const item = document.querySelector(".stage-item");
      if (!item) return null;
      const svg = item.querySelector("svg");
      const box = item.getBoundingClientRect();
      const composer = document.querySelector(".compose")?.getBoundingClientRect();
      const main = document.querySelector("#main")?.getBoundingClientRect();
      return {
        h: Math.round(box.height),
        svgW: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
        svgH: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
        composerBottom: Math.round(composer?.bottom ?? 0),
        mainBottom: Math.round(main?.bottom ?? 0),
      };
    });

  // ---- ① 非图片文件：托盘那一行不该把输入框撑高 ----
  await stageViaPicker("说明.txt");
  await sleep(150);
  const txt = await trayInfo();
  check("① 托盘行高度 ≤ 48px", Boolean(txt) && txt.h <= 48, `h=${txt?.h}`);
  check("① 图标钉在 18px 以内", Boolean(txt) && txt.svgW <= 18 && txt.svgH <= 18, `${txt?.svgW}×${txt?.svgH}`);
  check(
    "① 输入框还在面板里",
    Boolean(txt) && txt.composerBottom <= txt.mainBottom,
    `${txt?.composerBottom} / ${txt?.mainBottom}`,
  );
  // 收尾：把这一件拿掉，别影响后面的断言。
  await page.locator(".stage-item .stage-x").click();
  await sleep(150);
  check("① 拿掉之后托盘收起来", (await page.locator(".stage-item").count()) === 0);

  // ---- ② 只挑一张图、一个字不打：按「发送」就该发出去（走单文件那条路） ----
  sent.length = 0;
  await stageViaPicker("截图.png");
  await page.locator(".bar2 button.send").click();
  for (let i = 0; i < 40 && !sent.length; i++) await sleep(50);
  await sleep(200);
  check(
    "② 不打字也能发（走 /api/peer/sendfile，不是混合消息）",
    sent.length === 1 && sent[0].url === "/api/peer/sendfile",
    sent.map((x) => `${x.url} ${x.body.slice(0, 80)}`).join(" | ") || "一个请求都没有",
  );
  check("② 发出去的是那张图", /截图\.png/.test(sent[0]?.body ?? ""), sent[0]?.body ?? "");
  check("② 托盘清空了", (await page.locator(".stage-item").count()) === 0);

  // ---- ③ 记录卡认领的那张截图不在消息流里再画一遍 ----
  messageEntries = noteEntries;
  await page.goto(`${BASE}/peer.html`);
  await openThread();
  await page.waitForSelector(".stream .msg", { timeout: 10000 });
  await sleep(200);
  const drawn = await page.evaluate(() => ({
    ids: [...document.querySelectorAll(".stream .msg[data-id]")].map((n) => n.getAttribute("data-id")),
    thumbs: document.querySelectorAll(".stream .ncard img.nthumb").length,
    missing: document.querySelector(".stream .ncard .nmiss")?.textContent ?? "",
  }));
  check("③ 记录卡自己画出来了", drawn.ids.includes(NOTE), drawn.ids.join(","));
  check("③ 卡片里那一张显示成缩略图", drawn.thumbs === 1, `thumbs=${drawn.thumbs}`);
  check("③ 被卡片认领的那张不再单独成一条消息", !drawn.ids.includes(SHOT1), drawn.ids.join(","));
  check("③ 还没到的那张（卡片写「还差 1 张图」）照旧画", drawn.ids.includes(SHOT2), drawn.ids.join(","));
  check("③ 卡片上写着还差几张", /还差 1 张图/.test(drawn.missing), drawn.missing);
  check("③ 不相干的文件消息照旧画", drawn.ids.includes(PLAIN), drawn.ids.join(","));
} finally {
  await browser.close();
  server.close();
}

if (bad) {
  console.log(`\n${bad} 项红`);
  process.exit(1);
}
console.log("\n全绿");
