/**
 * 内网通聊天记录：向上翻历史时，图片加载完不许把人拽回最底下。
 *
 * 复现路径（用户报的「向上滚动看记录，有时候自己跳回最后」）：
 *   1. 会话里有没带 w/h 的老图片、`loading="lazy"`：在底部时不请求，往上滚才进视口；
 *   2. 往上滚之后懒加载的图回来了，`load` 里的 `repinBottom()` 还读到上一轮渲染留下的
 *      `stickBottom = true`，于是 `scrollTop = scrollHeight` —— 人直接被弹回底部。
 *
 * 假 API + 真构建产物（跟 `peer-bubble-ux.mjs` 一个套路）：
 *   node probes/peer-scroll-pin.mjs        （先 npm run build:web）
 * 全过退出 0；任何一项红退出 1。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { makePng } from "../tools/png.mjs";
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
const PNG = makePng(360, 240, [90, 140, 220, 255]);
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
let seq = 0;
const msg = (from, extra) => ({
  id: `aaaaaaaa-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
  at: at + seq * 1000,
  from: { nodeId: from, nickname: from === ME ? "我" : "小张", hostname: "probe", port: 7865 },
  to: { kind: "node", id: from === ME ? ZHANG : ME },
  ack: { id: "x", status: "delivered" },
  ...extra,
});
// 老的图片消息不记 w/h：加载前高度是 0，加载完把列顶高 —— 这正是 repinBottom 要处理的情况。
const pic = () => ({
  name: `old-${seq}.png`,
  size: PNG.length,
  mime: "image/png",
});
const entries = [
  msg(ZHANG, { kind: "file", file: pic() }),
  msg(ZHANG, { kind: "text", text: "上面那张图是很久以前发的，没有记宽高。" }),
  msg(ME, { kind: "file", file: pic() }),
  msg(ME, { kind: "text", text: "我这边也是。" }),
];
for (let i = 0; i < 36; i++) {
  entries.push(
    msg(i % 2 ? ME : ZHANG, {
      kind: "text",
      text: `第 ${i + 1} 条聊天记录：这一段只是把会话撑得比视口高，方便往上翻历史。`,
    }),
  );
}
entries.push(msg(ZHANG, { kind: "file", file: pic() }));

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
  last: entries[entries.length - 1],
  count: entries.length,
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

let holdFiles = true;
let releaseFiles = () => {};
let fileGate = new Promise((r) => (releaseFiles = r));
const fileHits = [];

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 760 } });
  const page = await ctx.newPage();
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === "/api/peer/file") {
      fileHits.push(new URL(req.url()).searchParams.get("id") ?? "");
      if (holdFiles) await fileGate;
      return route.fulfill({ status: 200, contentType: "image/png", body: PNG }).catch(() => {});
    }
    let body;
    if (p === "/api/peer") body = { enabled: true, running: true, reason: "", status };
    else if (p === "/api/peer/threads") body = { threads: [thread] };
    else if (p === "/api/peer/contacts") body = { contacts: [contact] };
    else if (p === "/api/peer/messages") body = { entries };
    else if (p === "/api/peer/transfers") body = { transfers: [], free: 1e12 };
    else if (p === "/api/peer/ignored") body = { ignored: [] };
    else body = { ok: true };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
  });

  const openThread = async () => {
    await page.waitForSelector("#list [data-id]", { timeout: 15000 });
    await page.locator(`#list [data-id="${ZHANG}"]`).click();
    await page.waitForSelector(".stream .msg", { timeout: 10000 });
  };
  const geom = () =>
    page.evaluate(() => {
      const s = document.querySelector(".stream");
      if (!s) return null;
      return {
        top: Math.round(s.scrollTop),
        h: Math.round(s.scrollHeight),
        client: Math.round(s.clientHeight),
        gap: Math.round(s.scrollHeight - s.scrollTop - s.clientHeight),
        imgs: s.querySelectorAll("img").length,
      };
    });

  // ---- ① 往上翻历史时，懒加载的图回来了不许把人拽回底部 ----
  await page.goto(`${BASE}/peer.html`);
  await openThread();
  await sleep(300);
  const bottom = await geom();
  check(
    "会话够长、一开始贴在底部",
    Boolean(bottom && bottom.h > bottom.client + 200 && bottom.gap <= 2),
    JSON.stringify(bottom),
  );

  await page.evaluate(() => {
    const s = document.querySelector(".stream");
    s.scrollTop = 0;
  });
  await sleep(250);
  const up = await geom();
  check("滚到上面之后停在上面", Boolean(up && up.top <= 2), JSON.stringify(up));

  // 懒加载的图在滚进视口后才会请求：等它真的开始回来（被 gate 按住）。
  let started = fileHits.length;
  for (let i = 0; i < 30 && !started; i++) {
    await sleep(100);
    started = fileHits.length;
  }
  check("滚上去之后图才开始请求（懒加载）", started > 0, `fileHits=${fileHits.length}`);

  // 放行图片：load 事件里 repinBottom() 会跑。
  holdFiles = false;
  releaseFiles();
  await sleep(600);
  const after = await geom();
  check(
    "图片加载完，人还停在刚才翻到的位置（没有跳回底部）",
    Boolean(after && after.top <= 80),
    `scrollTop=${after?.top} gap=${after?.gap} scrollHeight=${after?.h}`,
  );

  // ---- ② 本来就在底部看新图：图到了还得继续贴底（不能把原来的行为改没） ----
  holdFiles = false;
  fileGate = Promise.resolve();
  await page.reload();
  await openThread();
  await sleep(600);
  const pinned = await geom();
  check(
    "本来就贴着底看：图到了继续贴底",
    Boolean(pinned && pinned.gap <= 2),
    `gap=${pinned?.gap} scrollTop=${pinned?.top} h=${pinned?.h}`,
  );
} finally {
  await browser.close();
  server.close();
}
console.log(bad ? `\n${bad} 项红` : "\n全绿");
process.exit(bad ? 1 : 0);
