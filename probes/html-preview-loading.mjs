/**
 * Probe: HTML 预览出画前的「正在渲染页面…」占位（D595）。
 *
 * 报障：147 KB 的 html 原型点开预览要白屏 1–3 秒（页面自己的脚本 + 排版 + 栅格都还没出画，
 * 面板只有 `.viewer-body.frame` 的白底）。修法：iframe 上面盖一层 `--bg` 占位 + 延迟 200 ms 才
 * 淡入的转圈，收到页面 `pi-painted`（桥注入的 navScript 在 load 后两帧 rAF 报）才摘。
 *
 * 用真桥的 `openPreview` / `serveRaw`（不另起进程）：`/api/preview` 与 `/raw` 走的都是产品代码，
 * 注入的脚本只有一份。
 *
 * 段：
 *   1. `/raw` 的 html 里真的带 pi-painted 上报脚本（+ CSP sandbox 头）。
 *   2. 慢页面（阻塞解析的外链脚本拖 600 ms）：占位立刻挂上、刚挂上 opacity 是 0 / animation-delay
 *      0.2s；之后转圈与「正在渲染页面…」淡入到可见、底色是 `--bg` 不是白；页面出画（慢脚本回来、
 *      两帧 rAF 后报 pi-painted）才摘，且不是立刻摘的。
 *   3. 快页面：占位同样延迟淡入，出画即摘。
 *   4. 没有注入脚本的页面（桥 ≥4 MB 不注入，这里用 route 模拟）：iframe load 之后的宽限兜底
 *      会把占位摘掉，不会一直挂着。
 *   5. iframe 里点链接跳去另一份 html：占位重新盖回来，等新页面自己报 pi-painted 再摘，标题跟着换。
 *
 * Run: npm --prefix web run build && node probes/html-preview-loading.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST, wsWrapper, scratch } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { openPreview, serveRaw } from "../bridge/src/preview.ts";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

const PORT = Number(process.env.PI_WEB_PORT ?? 7960);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = scratch("html-preview-loading");
const FIX = path.join(ROOT, "fixtures");
const SLOW = path.join(FIX, "slow.html");
const FAST = path.join(FIX, "fast.html");
const FALLBACK = path.join(FIX, "fallback.html");
const VIEWPORT = { width: 1440, height: 900 };

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (cond, msg, detail = "") => {
  if (cond) log("  ok  ", msg + (detail ? ` — ${detail}` : ""));
  else {
    failed += 1;
    console.error("  FAIL", msg + (detail ? ` — ${detail}` : ""));
  }
};
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(30);
  }
  throw new Error(`timeout waiting for ${what}`);
};

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(FIX, { recursive: true });
// 慢页面：head 里一个阻塞解析的外链脚本，测试桥把它拖 600 ms 才回（不忙等，父页面照常出帧）；
// 末尾挂一个去快页的链接（第 5 段用）。
fs.writeFileSync(
  SLOW,
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>慢页</title>
<script src="slow.js"></script></head>
<body><h1>慢页</h1><a id="go" href="fast.html">去快页</a></body></html>`,
  "utf8",
);
fs.writeFileSync(
  FAST,
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>快页</title></head><body><h1>快页</h1></body></html>',
  "utf8",
);
fs.writeFileSync(
  FALLBACK,
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>无注入</title></head><body><h1>无注入</h1></body></html>',
  "utf8",
);

const MIME = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};
const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
const ME = {
  version: "probe",
  pi: "probe",
  public: false,
  tunnel: TUNNEL,
  pushKey: null,
  pushCount: 0,
  sessionsRoot: "probe",
};
const SES = {
  id: "probe-loading",
  name: "loading",
  cwd: REPO,
  file: null,
  owned: false,
  origin: "disk",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "loading",
};
const ITEMS = [
  { kind: "user", id: "u1", ts: Date.now() - 60_000, text: "看看这个 html 预览。" },
  { kind: "assistant", id: "a1", ts: Date.now() - 50_000, model: "pi", text: "打开预览。" },
];

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/login" && req.method === "POST") {
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax",
    });
    return res.end('{"ok":true}');
  }
  if (url.pathname === "/api/me") return json(200, ME);
  if (url.pathname === "/api/git") return json(200, { repo: null });
  if (url.pathname === "/api/preview" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        const body = JSON.parse(raw || "{}");
        // 路径跟着会话 cwd（REPO）下发的绝对路径走：openPreview 会校验 / 算 root / 发 token。
        return json(200, openPreview({ cwd: REPO, file: null }, String(body.path ?? "")));
      } catch (err) {
        return json(400, { error: String(err?.message ?? err) });
      }
    });
    return;
  }
  if (/\/slow\.js$/.test(url.pathname)) {
    return void setTimeout(() => {
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
      res.end("/* slow */");
    }, 600);
  }
  if (url.pathname.startsWith("/raw/") && serveRaw(req, res, url.pathname)) return;
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain" }).end("nope");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) return void socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});
wss.on("connection", (ws) => {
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
          sessionId: SES.id,
          state: SES,
          items: ITEMS,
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
      sessions: [SES],
      manage: { pin: [], order: [], archived: [] },
      trash: [],
      tunnel: TUNNEL,
    }),
  );
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

/** 页面里记占位盒子挂上那一刻的读数（文案 / 底色 / 转圈的 opacity 与动画延迟）。 */
const WATCH = () => {
  window.__loadObs = { added: [] };
  new MutationObserver(() => {
    for (const box of document.querySelectorAll(".viewer-body .viewer-frame-load")) {
      if (box.__marked) continue;
      box.__marked = true;
      const tip = box.querySelector(".viewer-msg");
      const cs = tip ? getComputedStyle(tip) : null;
      window.__loadObs.added.push({
        opacity: cs?.opacity ?? null,
        delay: cs?.animationDelay ?? null,
        text: tip?.textContent ?? "",
        bg: getComputedStyle(box).backgroundColor,
      });
    }
  }).observe(document.body, { childList: true, subtree: true });
};

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: VIEWPORT, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) => {
    if (!/sandboxed/.test(e.message)) log("page error:", e.message);
  });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
  await page.locator(".session-card").first().click();
  await until(async () => (await page.locator(".msg").count()) >= 2, 8000, "messages");

  // ------------------------------------------------------------ 1. 桥注入的上报脚本
  log("1. /raw 的 html 带 pi-painted 上报脚本");
  const slowInfo = openPreview({ cwd: REPO, file: null }, SLOW);
  const rawResp = await fetch(`${BASE}/raw/${slowInfo.token}/${slowInfo.rel}`);
  const rawHtml = await rawResp.text();
  check(rawResp.status === 200, "/raw 200");
  check(rawHtml.includes('data-pi-nav="1"') && rawHtml.includes("pi-painted"), "注入脚本里有 pi-painted");
  check(
    (rawResp.headers.get("content-security-policy") ?? "").includes("sandbox allow-scripts"),
    "响应还是 CSP sandbox",
    rawResp.headers.get("content-security-policy") ?? "(none)",
  );

  await page.evaluate(WATCH);

  const addedCount = () => page.evaluate(() => window.__loadObs.added.length);
  /** 打开一份 html 并等占位挂上（added 多一条），回那条挂上时的读数。 */
  const open = async (file, before) => {
    await page.evaluate((p) => window.dispatchEvent(new CustomEvent("pi-preview", { detail: { path: p } })), file);
    await until(async () => (await addedCount()) > before, 4000, "loader appears");
    return page.evaluate(() => window.__loadObs.added[window.__loadObs.added.length - 1]);
  };
  const loaderGone = () => page.evaluate(() => document.querySelector(".viewer-body .viewer-frame-load") === null);
  const tipOpacity = () =>
    page.evaluate(() => {
      const tip = document.querySelector(".viewer-body .viewer-frame-load .viewer-msg");
      return tip ? Number(getComputedStyle(tip).opacity) : null;
    });

  // ------------------------------------------------------------ 2. 慢页面
  log("2. 慢页面（外链脚本拖 600ms）：占位挂上 → 200ms 后可见 → 出画后摘掉");
  const tSlow = Date.now();
  let a = await open(SLOW, 0);
  check(a.opacity === "0", "刚挂上时转圈还是 transparent（延迟淡入）", `opacity=${a.opacity}`);
  check(a.delay === "0.2s", "转圈的 animation-delay 是 0.2s", `delay=${a.delay}`);
  check(a.text.includes("正在渲染页面…"), "占位文案是「正在渲染页面…」", JSON.stringify(a.text));
  check(a.bg && a.bg !== "rgb(255, 255, 255)", "占位底色不是白（--bg）", a.bg);
  let peak = 0;
  const samples = [];
  const tPoll = Date.now();
  while (Date.now() - tPoll < 2500) {
    const op = await tipOpacity();
    samples.push(op == null ? "gone" : op.toFixed(2));
    if (op == null) break;
    if (op > peak) peak = op;
    if (peak > 0.5) break;
    await sleep(40);
  }
  check(peak > 0.5, "慢页面的转圈真的淡入到可见", `peak=${peak.toFixed(2)} samples=${samples.join(",")}`);
  await until(loaderGone, 8000, "loader removed after slow page painted");
  const slowLife = Date.now() - tSlow;
  check(slowLife >= 500, "占位不是立刻摘的（等页面慢脚本回来）", `${slowLife}ms`);
  check((await page.locator(".viewer-body iframe.viewer-frame").count()) === 1, "iframe 还在");
  check((await page.locator(".viewer-name").innerText()) === "slow.html", "标题是 slow.html");

  // ------------------------------------------------------------ 3. 快页面
  log("3. 快页面：占位挂过，也是延迟淡入；出画即摘");
  const beforeFast = await addedCount();
  a = await open(FAST, beforeFast);
  check(
    a.opacity === "0" && a.delay === "0.2s",
    "快页面的占位同样透明 + 延迟 0.2s（不闪加载提示）",
    `opacity=${a.opacity} delay=${a.delay}`,
  );
  await until(loaderGone, 4000, "loader removed for fast page");
  check(true, "快页面挂→摘走完");
  check((await page.locator(".viewer-name").innerText()) === "fast.html", "标题是 fast.html");

  // ------------------------------------------------------------ 4. 没注入脚本的页面：load 后宽限兜底
  log("4. 没有 pi-painted 的页面（route 掉注入脚本）：load 之后宽限兜底会摘");
  await page.route("**/raw/**/fallback.html", (route) =>
    route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/html",
        "content-security-policy": "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads",
        "cache-control": "no-store",
      },
      body: fs.readFileSync(FALLBACK, "utf8"),
    }),
  );
  const tFb = Date.now();
  await open(FALLBACK, await addedCount());
  await until(loaderGone, 6000, "loader removed by grace fallback");
  const fbMs = Date.now() - tFb;
  check(fbMs >= 400 && fbMs < 5000, "宽限兜底摘掉了占位（不是一直挂着，也不是立刻）", `${fbMs}ms`);
  check((await page.locator(".viewer-name").innerText()) === "fallback.html", "标题是 fallback.html");

  // ------------------------------------------------------------ 5. iframe 内导航：占位重新盖回来
  log("5. iframe 里点链接去另一份 html：占位重新挂回，等新页报 pi-painted 再摘");
  await open(SLOW, await addedCount());
  await until(loaderGone, 6000, "slow page loaded for nav");
  const frame = page.frames().find((f) => f.url().includes("slow.html"));
  check(Boolean(frame), "找得到 slow.html 的 frame");
  if (frame) {
    const beforeNav = await addedCount();
    await frame.evaluate(() => document.querySelector("#go").click());
    await until(async () => (await addedCount()) > beforeNav, 4000, "loader back on nav");
    check(true, "导航时占位重新挂上");
    await until(loaderGone, 6000, "loader removed after nav page painted");
    await until(
      async () => (await page.locator(".viewer-name").innerText()) === "fast.html",
      4000,
      "title follows nav",
    );
    check(true, "标题跟到 fast.html，占位摘掉");
  }
} finally {
  if (browser) await browser.close();
  server.close();
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exitCode = 1;
} else {
  log("all checks passed");
}
