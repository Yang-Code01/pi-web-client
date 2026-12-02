/**
 * 内网通消息气泡的三条反馈（用户 2026-12-02 四条里的 ①②③）守在这里：
 *
 *   ① 每颗「⋯」都不许压住消息内容 —— 文字 / 图片 / 文件卡 / 混合消息四种都要量几何；
 *   ② 撤回的消息在左侧会话行里不许再露原文、也不许还挂着未读数字（后端 `threads()` 那条
 *      在 `peer/test/threads-recall.test.ts`，这里只守页面按 `last.recalled` 画什么）；
 *   ③ 图片能复制：消息菜单与看图器各有一颗「复制图片」，落到剪贴板的是 PNG 字节。
 *
 * 假 API + 真构建产物（跟 `peer-message-edit.mjs` 一个套路）：
 *   node probes/peer-bubble-ux.mjs        （先 npm run build:web）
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
const PNG = makePng(480, 320, [90, 140, 220, 255]);
const fileHits = [];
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
const PIC = { name: "screenshot.png", size: PNG.length, mime: "image/png", w: 480, h: 320 };
const DOC = { name: "plan-cancel.md", size: 8800, mime: "text/markdown" };
const ID = {
  text: "aaaaaaaa-0000-4000-8000-000000000001",
  mineText: "aaaaaaaa-0000-4000-8000-000000000002",
  pic: "aaaaaaaa-0000-4000-8000-000000000003",
  mineFile: "aaaaaaaa-0000-4000-8000-000000000004",
  mixed: "aaaaaaaa-0000-4000-8000-000000000005",
  mixedPic: "mixed-pic-0001",
  recalled: "aaaaaaaa-0000-4000-8000-000000000006",
};
const entries = [
  { ...base(ID.text, ZHANG), kind: "text", text: "在吗？帮我看一下这个方案" },
  { ...base(ID.mineText, ME), kind: "text", text: "我看看，稍等" },
  { ...base(ID.pic, ZHANG), kind: "file", file: PIC },
  { ...base(ID.mineFile, ME), kind: "file", file: DOC },
  {
    ...base(ID.mixed, ZHANG),
    kind: "mixed",
    parts: [
      { kind: "text", text: "这里是 pr, evidence, impact, spec" },
      { kind: "file", fileId: "mixed-doc-0001", file: DOC },
      { kind: "file", fileId: ID.mixedPic, file: PIC },
      { kind: "text", text: "还有第二段文字" },
    ],
  },
  { ...base(ID.recalled, ZHANG), kind: "text", text: "这条要撤回", recalled: true },
];
const recalledLast = { ...base(ID.recalled, ZHANG), kind: "text", text: "这条要撤回", recalled: true };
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
// 会话行：最后一条已被撤回（`threads()` 折过 recall 之后就是这么一张）。
// 撤回前攒下的未读不该再挂在头像上，预览只许说「撤回了一条消息」。
const thread = {
  nodeId: ZHANG,
  nickname: "小张",
  hostname: "小张-pc",
  port: 7865,
  last: recalledLast,
  count: 5,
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

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 900 } });
  const page = await ctx.newPage();
  // 剪贴板桩：headless 里 `navigator.clipboard.write` 不一定可用，也不该真写系统剪贴板。
  await ctx.addInitScript(() => {
    const w = window;
    w.__clip = [];
    class FakeClipboardItem {
      constructor(map) {
        this.map = map;
        this.types = Object.keys(map);
      }
    }
    Object.defineProperty(w, "ClipboardItem", { value: FakeClipboardItem, configurable: true });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          w.__clip.push({ text });
        },
        write: async (items) => {
          for (const item of items) {
            const map = item.map ?? item;
            const type = Object.keys(map)[0] ?? "";
            const blob = map[type];
            const bytes = new Uint8Array(await blob.arrayBuffer());
            w.__clip.push({ type, size: blob.size, head: [...bytes.slice(0, 8)] });
          }
        },
      },
    });
  });
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === "/api/peer/file") {
      fileHits.push(new URL(req.url()).searchParams.get("id") ?? "");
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

  await page.goto(`${BASE}/peer.html`);
  await page.waitForSelector("#list [data-id]", { timeout: 15000 });

  // ---- ② 会话行：撤回后只剩一句「撤回了一条消息」，头像上不许有未读数字 ----
  const row = await page.evaluate((id) => {
    const el = document.querySelector(`#list [data-id="${id}"]`);
    return {
      sub: el?.querySelector(".s")?.textContent ?? "",
      badge: el?.querySelector(".avwrap .unread")?.textContent ?? null,
    };
  }, ZHANG);
  check("② 撤回后的会话行说「撤回了一条消息」", row.sub.includes("撤回了一条消息"), row.sub);
  check("② 会话行不再挂着未读数字", row.badge === null, `badge=${row.badge}`);

  await (await page.$(`#list [data-id="${ZHANG}"]`)).click();
  await page.waitForSelector(".stream .msg", { timeout: 10000 });
  await sleep(500);
  check("② 撤回的那条在消息流里只剩灰条", (await page.$$(".stream .graytip")).length === 1);

  // ---- ①「⋯」不压内容：四种内容各量一次几何 ----
  const boxes = await page.evaluate(() => {
    const r = (el) => {
      const b = el.getBoundingClientRect();
      return { l: b.left, t: b.top, r: b.right, b: b.bottom };
    };
    return [...document.querySelectorAll(".stream .msg")].map((msg) => {
      const content = msg.querySelector(".bub, .pic, .fcard, .mixed-parts");
      const more = msg.querySelector(".msg-more");
      return {
        id: msg.dataset.id,
        kind: content?.className ?? "",
        content: content ? r(content) : null,
        more: more ? r(more) : null,
        row: r(msg),
        padRight: content ? parseFloat(getComputedStyle(content).paddingRight) : null,
      };
    });
  });
  check("① 每条消息都有「⋯」", boxes.length === 5 && boxes.every((b) => b.more), `${boxes.length} 条`);
  for (const b of boxes) {
    if (!b.more || !b.content) continue;
    const overlapW = Math.max(0, Math.min(b.content.r, b.more.r) - Math.max(b.content.l, b.more.l));
    const overlapH = Math.max(0, Math.min(b.content.b, b.more.b) - Math.max(b.content.t, b.more.t));
    check(
      `① ${b.kind}：「⋯」不压内容`,
      overlapW * overlapH === 0,
      `重叠 ${Math.round(overlapW)}×${Math.round(overlapH)}px`,
    );
    check(
      `① ${b.kind}：「⋯」在内容外侧`,
      b.more.r <= b.content.l - 2 || b.more.l >= b.content.r + 2,
      `more ${Math.round(b.more.l)}..${Math.round(b.more.r)} vs content ${Math.round(b.content.l)}..${Math.round(b.content.r)}`,
    );
    check(`① ${b.kind}：「⋯」还在这一行里`, b.more.l >= b.row.l - 1 && b.more.r <= b.row.r + 1);
  }
  check(
    "① 气泡不再为「⋯」留 28px 空档",
    boxes.every((b) => b.padRight === null || b.padRight <= 14),
    boxes.map((b) => b.padRight).join(","),
  );

  // ---- ③ 图片能复制：消息菜单 ----
  await page.click(`.stream .msg[data-id="${ID.pic}"] .msg-more`);
  await page.waitForSelector("#layer .menu", { timeout: 3000 });
  const picMenu = await page.evaluate(() => document.querySelector("#layer .menu")?.textContent ?? "");
  check("③ 图片消息的菜单里有「复制图片」", picMenu.includes("复制图片"), picMenu.slice(0, 80));
  await page.locator("#layer .menu > button", { hasText: "复制图片" }).first().click();
  await page.waitForFunction(() => (window.__clip?.length ?? 0) > 0, undefined, { timeout: 5000 }).catch(() => {});
  const clip1 = await page.evaluate(() => window.__clip ?? []);
  check(
    "③ 写进剪贴板的是 PNG",
    clip1[0]?.type === "image/png" && clip1[0]?.size === PNG.length,
    JSON.stringify(clip1[0]),
  );
  check("③ 取的是这张图的字节", fileHits.includes(ID.pic), `requests=${[...new Set(fileHits)].join(",")}`);

  // ---- ③ 图片能复制：看图器（混合消息里的那张图） ----
  await page.click(`.stream .msg[data-id="${ID.mixed}"] .mixed-attachment img`);
  await page.waitForSelector("#layer .iv", { timeout: 5000 });
  const viewerBtns = await page.evaluate(() =>
    [...document.querySelectorAll("#layer .iv .iv-btn")].map((b) => b.textContent?.trim() ?? ""),
  );
  check("③ 看图器里有「复制图片」", viewerBtns.includes("复制图片"), viewerBtns.join("|"));
  await page.locator("#layer .iv .iv-btn", { hasText: "复制图片" }).first().click();
  await page.waitForFunction(() => (window.__clip?.length ?? 0) > 1, undefined, { timeout: 5000 }).catch(() => {});
  const clip2 = await page.evaluate(() => window.__clip ?? []);
  check("③ 看图器复制也落 PNG", clip2[1]?.type === "image/png", JSON.stringify(clip2[1]));
  check("③ 取的是混合消息里那张图的字节", fileHits.includes(ID.mixedPic), `requests=${fileHits.join(",")}`);
} finally {
  await browser.close();
  server.close();
}

console.log(bad ? `\n${bad} 项红` : "\n全绿");
process.exit(bad ? 1 : 0);
