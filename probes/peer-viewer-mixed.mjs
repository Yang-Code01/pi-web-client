/**
 * 内网通看图器的「点哪张开哪张」探针（D305 / D499）。
 *
 * 回归的那颗 bug：混合消息（`kind:"mixed"`，一条里既有文字又有图）里的图，点开却打开
 * 会话里**第一张**图 —— `openViewer` 只从 `S.msgs` 的整条消息里收图，混合消息的附件
 * 挂在 `parts[].fileId` 上，按 id 找不回去，`findIndex` 得 -1，`Math.max(0, -1)` 落到第 0 张。
 *
 * 假 API + 真构建产物（跟 `peer-message-edit.mjs` 一个套路），五条断言：
 *   ① 点混合消息里的图 → 打开的是它自己（标题 / `?id=` / 序号都对）；
 *   ② 左右翻能翻到普通图片消息（同一个画廊）；
 *   ③ 底栏有「添加到表情」「在聊天里定位」；
 *   ④「添加到表情」取的是**这张图（fileId）**的字节，不是消息 id；
 *   ⑤「在聊天里定位」跳到那条混合消息（底栏按**消息** id 走，不按 fileId）。
 *
 *   node probes/peer-viewer-mixed.mjs        （先 npm run build:web）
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
const base = (id, from) => ({
  id,
  at,
  from: { nodeId: from, nickname: from === ME ? "我" : "小张", hostname: "probe", port: 7865 },
  to: { kind: "node", id: from === ME ? ZHANG : ME },
  ack: { id, status: "delivered" },
});
const pic = (name, w, h) => ({ name, size: 4096, mime: "image/png", w, h });

const OLD = "aaaaaaaa-0000-4000-8000-000000000001"; // 普通图片消息（更早）
const MIX = "aaaaaaaa-0000-4000-8000-000000000002"; // 混合消息：图 + 文字
const MIX_FILE = "aaaaaaaa-0000-4000-8000-0000000000f2"; // 混合消息里那张图的 fileId
const entries = [
  { ...base(OLD, ZHANG), kind: "file", file: pic("旧图.png", 400, 300) },
  {
    ...base(MIX, ME),
    kind: "mixed",
    parts: [
      { kind: "file", fileId: MIX_FILE, file: pic("新图.png", 800, 600) },
      { kind: "text", text: "<p>这个内容</p>" },
    ],
  },
];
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
const thread = {
  nodeId: ZHANG,
  nickname: "小张",
  hostname: "小张-pc",
  port: 7865,
  last: entries[1],
  count: 2,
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
// 1×1 透明 PNG：只是让 `img.onload` 能跑到（看图器按 naturalWidth 算「适应窗口」）。
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 820 } });
  const page = await ctx.newPage();
  // 取字节的接口按什么 id 被要过（④ 要看「添加到表情」拿的是 fileId 那份）。
  const fileHits = [];
  const stickerAdds = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    let body;
    if (p === "/api/peer") body = { enabled: true, running: true, reason: "", status };
    else if (p === "/api/peer/threads") body = { threads: [thread] };
    else if (p === "/api/peer/contacts") body = { contacts: [contact] };
    else if (p === "/api/peer/messages") body = { entries };
    else if (p === "/api/peer/transfers") body = { transfers: [], free: 1e12 };
    else if (p === "/api/peer/ignored") body = { ignored: [] };
    else body = { ok: true };
    // 取字节的接口：混合消息按 `fileId` 取（普通图片消息按消息 id 取），都在这儿接住。
    if (p === "/api/peer/file") {
      fileHits.push(url.searchParams.get("id") ?? "");
      return route.fulfill({ status: 200, contentType: "image/png", body: PNG }).catch(() => {});
    }
    if (p === "/api/peer/stickers/add") stickerAdds.push(url.searchParams.get("name") ?? "");
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
  });

  await page.goto(`${BASE}/peer.html`);
  await page.waitForSelector("#list [data-id]", { timeout: 15000 });
  await (await page.$(`#list [data-id="${ZHANG}"]`)).click();
  await page.waitForSelector(".stream .msg", { timeout: 10000 });

  /** 打开哪张图：看图器标题、`?id=`、序号、底栏文字。 */
  const shown = () =>
    page.evaluate(() => {
      const root = document.querySelector("#layer .iv");
      if (!root) return null;
      return {
        name: root.querySelector(".iv-name")?.textContent ?? "",
        count: root.querySelector(".iv-count")?.textContent ?? "",
        src: root.querySelector(".iv-img")?.getAttribute("src") ?? "",
        extra: root.querySelector(".iv-extra")?.textContent ?? "",
      };
    });
  /** 混合消息里那张图的 `<img>`：`.mixed-attachment` 底下唯一的那张。 */
  const mixImg = () => page.$(".stream .msg .mixed-attachment img");

  // ---- ① 点混合消息里的图：打开的就是它 ----
  const mix = await mixImg();
  check("先确认混合消息里的图画出来了", Boolean(mix));
  await mix.click();
  await page.waitForSelector("#layer .iv", { timeout: 3000 });
  await sleep(150);
  const got = await shown();
  check("① 标题是点的那张", got?.name === "新图.png", `name=${got?.name}`);
  check("① 图片地址指向这张（fileId）", String(got?.src).includes(`id=${MIX_FILE}`), `src=${got?.src}`);
  check("① 序号落在第二张", got?.count === "2 / 2", `count=${got?.count}`);

  // ---- ② 同一会话的图在一个画廊里，能翻 ----
  await page.keyboard.press("ArrowLeft");
  await sleep(150);
  const prev = await shown();
  check("② 左翻到上一张（普通图片消息）", prev?.name === "旧图.png", `name=${prev?.name}`);
  check("② 序号是一", prev?.count === "1 / 2", `count=${prev?.count}`);
  await page.keyboard.press("ArrowRight");

  // ---- ③ 底栏动作按消息 id 走：「在聊天里定位」跳到那条混合消息 ----
  await sleep(150);
  const bar = await shown();
  check("③ 底栏有「添加到表情」", String(bar?.extra).includes("添加到表情"), bar?.extra);
  check("③ 底栏有「在聊天里定位」", String(bar?.extra).includes("在聊天里定位"));

  // ---- ④「添加到表情」取的是这张图（fileId）的字节 ----
  // 上一段 ArrowRight 会给 `.iv-img` 重新赋一次同样的 src（go(1)），那次请求可能晚于下面的
  // 清空才被 route 接住 —— 不清干净的话，即使「添加到表情」错用了消息 id，残留的那次命中也能
  // 让断言变绿（评审 1）。所以先等灯箱里这张图自己加载完，再清空、再只看这一段新请求。
  await page
    .waitForFunction(() => document.querySelector("#layer .iv-img")?.complete === true, undefined, { timeout: 3000 })
    .catch(() => {});
  await sleep(150);
  fileHits.length = 0;
  await page.locator("#layer .iv-extra button", { hasText: "添加到表情" }).first().click();
  for (let i = 0; i < 40 && !stickerAdds.length; i++) await sleep(50);
  // 只要**一次**取字节的请求，而且必须是 fileId：多出一次就说明这段窗口漏进了别的请求（红最好，
  // 免得下一次又静默地凭残留命中变绿）。
  check(
    "④ 取字节用的是 fileId（且只有这一次请求）",
    fileHits.length === 1 && fileHits[0] === MIX_FILE,
    fileHits.join(",") || "一次都没取",
  );
  check("④ 表情名跟着这张图", stickerAdds.length === 1 && stickerAdds[0] === "新图.png", stickerAdds.join(","));

  // ---- ⑤「在聊天里定位」落到混合消息上（不是落到 fileId 上） ----
  await page.locator("#layer .iv-extra button", { hasText: "在聊天里定位" }).first().click();
  await sleep(600);
  const jumped = await page.evaluate((id) => {
    const node = document.querySelector(`.stream .msg[data-id="${id}"]`);
    return { open: Boolean(document.querySelector("#layer .iv")), flash: Boolean(node?.classList.contains("flash")) };
  }, MIX);
  check("⑤ 定位后灯箱关掉", !jumped.open);
  check("⑤ 定位到那条混合消息（闪一下）", jumped.flash);
} finally {
  await browser.close();
  server.close();
}

console.log(bad ? `\n${bad} 项红` : "\n全绿");
process.exit(bad ? 1 : 0);
