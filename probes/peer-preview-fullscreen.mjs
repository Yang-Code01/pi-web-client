/**
 * 内网通预览弹窗的「最大化 = 真·全屏」（用户 2026-12-07 反馈，附截图）。
 *
 * 症状：内网通是主界面里的一扇 iframe 弹框，在它里面点预览的「最大化」只铺满**这扇 iframe**，
 * 用户要的是铺满整块屏幕。
 *
 * 判据不看类名，看两样浏览器事实：内层文档的 `document.fullscreenElement` 是不是那扇弹窗，
 * 以及它的 `getBoundingClientRect()` 是不是**外层视口**大小（不是 iframe 大小）。
 * 另外验两条退路：按 Esc 只退全屏、不关预览；iframe 没有 `allowfullscreen` 时退回 `.max`。
 *
 * 假 API + 真构建产物（和 `peer-picker-preview.mjs` 一个套路），不用起 bridge：
 *   npm run build:web && node probes/peer-preview-fullscreen.mjs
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

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/** 外层「假主界面」：一扇小 iframe。`allow` 传 true 才有全屏权限。 */
const outerPage = (allow) =>
  `<!doctype html><meta charset="utf-8"><title>outer</title>` +
  `<style>html,body{margin:0;height:100%;background:#123}</style>` +
  `<div id="app">` +
  `<iframe id="f" src="/peer.html" style="position:absolute;left:20px;top:20px;width:900px;height:600px;border:0"` +
  `${allow ? ' allow="fullscreen" allowfullscreen' : ""}></iframe></div>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/outer-allow.html" || url.pathname === "/outer-noallow.html") {
    res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" });
    return res.end(outerPage(url.pathname !== "/outer-noallow.html"));
  }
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
const FILE_ID = "aaaaaaaa-0000-4000-8000-0000000000c1";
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
const messageEntries = [
  {
    id: "aaaaaaaa-0000-4000-8000-0000000000a1",
    at,
    from: { nodeId: ZHANG, nickname: "小张", hostname: "probe", port: 7865 },
    to: { kind: "node", id: ME },
    kind: "text",
    text: "<p>文件给你</p>",
  },
  {
    id: FILE_ID,
    at: at + 1000,
    from: { nodeId: ZHANG, nickname: "小张", hostname: "probe", port: 7865 },
    to: { kind: "node", id: ME },
    kind: "file",
    file: { name: "报告.html", size: 512, mime: "text/html" },
  },
];
const thread = {
  nodeId: ZHANG,
  nickname: "小张",
  hostname: "小张-pc",
  port: 7865,
  last: messageEntries[0],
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
const FILE_HTML = '<!doctype html><meta charset="utf-8"><title>报告</title><h1 id="t">预览内容</h1>';

/** 给一页装上假 API（peer 页开机就会拉这几串）。 */
async function installFakeApi(page) {
  await page.route("**/api/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    let body;
    if (p === "/api/peer/file") {
      return route
        .fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: FILE_HTML })
        .catch(() => undefined);
    }
    if (p === "/api/peer") body = { enabled: true, running: true, reason: "", status };
    else if (p === "/api/peer/threads") body = { threads: [thread] };
    else if (p === "/api/peer/contacts") body = { contacts: [contact] };
    else if (p === "/api/peer/messages") body = { entries: messageEntries };
    else if (p === "/api/peer/transfers") body = { transfers: [], free: 1e12 };
    else if (p === "/api/peer/ignored") body = { ignored: [] };
    else body = { ok: true };
    await route
      .fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
      .catch(() => undefined);
  });
}

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 820 } });
  const page = await ctx.newPage();
  await installFakeApi(page);

  /** 打开预览：点会话、点文件卡片。 */
  const openPreview = async (frame) => {
    await frame.locator(`#list [data-id="${ZHANG}"]`).click();
    const card = frame.locator(".stream .fcard", { hasText: "报告.html" }).first();
    await card.waitFor({ timeout: 10000 });
    await card.click();
    await frame.locator(".modal.preview").waitFor({ timeout: 8000 });
  };

  /** 内层文档的全屏状态 + 弹窗几何。 */
  const probe = (frame) =>
    frame.locator("body").evaluate(() => {
      const el = document.fullscreenElement;
      const modal = document.querySelector(".modal.preview");
      const r = modal?.getBoundingClientRect();
      return {
        fsEnabled: document.fullscreenEnabled,
        fs: el ? el.className : null,
        maxed: Boolean(modal?.classList.contains("max")),
        rect: r ? [Math.round(r.width), Math.round(r.height)] : null,
        view: [window.innerWidth, window.innerHeight],
        label: modal?.querySelector('button[aria-label="还原"]') ? "还原" : "最大化",
        exists: Boolean(modal),
      };
    });

  // ---- ① iframe 里（= 主界面的内网通弹框）：最大化铺满外层视口
  await page.goto(`${BASE}/outer-allow.html`);
  const frame = page.frameLocator("#f");
  await frame.locator(`#list [data-id="${ZHANG}"]`).waitFor({ timeout: 20000 });
  await openPreview(frame);
  const before = await probe(frame);
  check("① iframe 里拿得到全屏权限", before.fsEnabled === true, JSON.stringify(before));
  check("① 预览初始没全屏、大小受 iframe 限制", !before.maxed && before.rect?.[0] < 1000, JSON.stringify(before));

  await frame.locator('.modal.preview button[aria-label="最大化"]').click();
  await sleep(400);
  const fs = await probe(frame);
  check("① 最大化后进入真·全屏", fs.fs?.includes("modal preview") === true, JSON.stringify(fs));
  check(
    "① 弹窗几何 = 外层视口（1240x820），不是 iframe",
    fs.rect?.[0] === 1240 && fs.rect?.[1] === 820,
    JSON.stringify(fs.rect),
  );

  await frame.locator('.modal.preview button[aria-label="还原"]').click();
  await sleep(400);
  const back = await probe(frame);
  check(
    "① 还原后退回 iframe 内（≤ 900 宽、不再全屏）",
    back.fs === null && !back.maxed && back.rect?.[0] <= 900,
    JSON.stringify(back),
  );

  // ---- ② 全屏里按 Esc：只退全屏，预览还开着
  await frame.locator('.modal.preview button[aria-label="最大化"]').click();
  await sleep(300);
  await page.keyboard.press("Escape");
  await sleep(400);
  const esc = await probe(frame);
  check("② Esc 退出全屏", esc.fs === null, JSON.stringify(esc));
  check("② Esc 没有顺手关掉预览", esc.exists === true && !esc.maxed, JSON.stringify(esc));

  // ---- ②b 浏览器自己发起退全屏（Esc 不走按钮那条路）：状态得跟着回来
  await frame.locator('.modal.preview button[aria-label="最大化"]').click();
  await sleep(300);
  await frame.locator("body").evaluate(() => document.exitFullscreen());
  await sleep(400);
  const viaBrowser = await probe(frame);
  check(
    "②b `fullscreenchange` 把 `.max` 与按钮一起收回（不必经过按钮）",
    viaBrowser.fs === null && !viaBrowser.maxed && viaBrowser.label === "最大化",
    JSON.stringify(viaBrowser),
  );

  // ---- ②c 全屏里点 ✕ 关预览：退出全屏，不留一块黑屏
  await frame.locator('.modal.preview button[aria-label="最大化"]').click();
  await sleep(300);
  await frame.locator('.modal.preview button[aria-label="关掉预览"]').click();
  await sleep(500);
  const closed = await frame.locator("body").evaluate(() => ({
    fs: document.fullscreenElement,
    preview: Boolean(document.querySelector(".modal.preview")),
  }));
  check("②c 全屏里关预览会先退全屏", closed.fs === null && !closed.preview, JSON.stringify(closed));

  // ---- ③ 拿不到全屏权限时（模拟 fullscreenEnabled=false）：退回铺满 iframe 的旧行为
  const bareCtx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 820 } });
  await bareCtx.addInitScript(() => {
    Object.defineProperty(Document.prototype, "fullscreenEnabled", { get: () => false });
  });
  const barePage = await bareCtx.newPage();
  await installFakeApi(barePage);
  await barePage.goto(`${BASE}/outer-noallow.html`);
  const bare = barePage.frameLocator("#f");
  await bare.locator(`#list [data-id="${ZHANG}"]`).waitFor({ timeout: 20000 });
  await openPreview(bare);
  const bareBefore = await probe(bare);
  check("③ 没有全屏权限时 fullscreenEnabled 为 false", bareBefore.fsEnabled === false, JSON.stringify(bareBefore));
  await bare.locator('.modal.preview button[aria-label="最大化"]').click();
  await sleep(300);
  const fallback = await probe(bare);
  check(
    "③ 退回铺满 iframe 的 `.max`（不进全屏、不报错）",
    fallback.fs === null && fallback.maxed && fallback.rect?.[0] === 880 && fallback.rect?.[1] === 580,
    JSON.stringify(fallback),
  );
  await bareCtx.close();

  // ---- ③b 有权限但请求被拒：同样退回 `.max`，不能什么都不发生
  const denyCtx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 820 } });
  await denyCtx.addInitScript(() => {
    Element.prototype.requestFullscreen = () => Promise.reject(new TypeError("denied"));
  });
  const denyPage = await denyCtx.newPage();
  await installFakeApi(denyPage);
  await denyPage.goto(`${BASE}/outer-allow.html`);
  const deny = denyPage.frameLocator("#f");
  await deny.locator(`#list [data-id="${ZHANG}"]`).waitFor({ timeout: 20000 });
  await openPreview(deny);
  await deny.locator('.modal.preview button[aria-label="最大化"]').click();
  await sleep(400);
  const denied = await probe(deny);
  check(
    "③b 请求被拒时退回 `.max`",
    denied.fs === null && denied.maxed && denied.rect?.[0] === 880,
    JSON.stringify(denied),
  );
  await denyCtx.close();

  // ---- ④ 直接打开 /peer（独立标签页）：同样真·全屏
  await page.goto(`${BASE}/peer.html`);
  await page.waitForSelector(`#list [data-id="${ZHANG}"]`, { timeout: 20000 });
  await page.locator(`#list [data-id="${ZHANG}"]`).click();
  const card = page.locator(".stream .fcard", { hasText: "报告.html" }).first();
  await card.waitFor({ timeout: 10000 });
  await card.click();
  await page.locator(".modal.preview").waitFor({ timeout: 8000 });
  await page.locator('.modal.preview button[aria-label="最大化"]').click();
  await sleep(400);
  const solo = await page.evaluate(() => {
    const modal = document.querySelector(".modal.preview");
    const r = modal?.getBoundingClientRect();
    return {
      fs: document.fullscreenElement?.className ?? null,
      rect: r ? [Math.round(r.width), Math.round(r.height)] : null,
    };
  });
  check("④ 独立页最大化也是真·全屏", solo.fs?.includes("modal preview") === true, JSON.stringify(solo));
  check(
    "④ 独立页几何 = 视口",
    Math.abs(solo.rect?.[0] - 1240) <= 2 && solo.rect?.[1] === 820,
    JSON.stringify(solo.rect),
  );
} finally {
  await browser.close();
  server.close();
}

console.log(bad ? `\n${bad} 项失败` : "\n全过");
process.exit(bad ? 1 : 0);
