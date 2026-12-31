/**
 * Probe: 演示文稿工作台（D658）端到端验收。
 *
 * 假桥（静态 web/dist + 进程内真 `handleSlidesRoute` 处理 /api/slides/*，文件真写回临时目录）：
 *  1. 点消息里的 .pptx 路径打开浮窗，默认进自绘画布（不是「没装 PowerPoint」报错页）；
 *  2. 左栏缩略图数量 = meta.slides，点第 2 页画布标题跟着换；8 个功能页签齐；
 *  3. 视图 → 幻灯片浏览出现网格；
 *  4. 复制页 / 新建页 / 拖拽移动 → 底栏出现未保存提示，Ctrl+Z 撤销、Ctrl+Shift+Z 重做；
 *  5. 点保存 → 磁盘重读页数变化、.bak 生成、保存按钮熄灭；
 *  6. 切「纸面对照」出现 iframe.sld-frame 指向 /api/slides/pdf；
 *  7. 审阅 → 批注窗格开关；开始 → 查找命中并跳页；F5 全屏放映 Esc 退出；
 *  8. 另开 150% 字号上下文重开浮窗，底栏仍贴在视口里。
 *
 * Run: npm --prefix web run build && node --experimental-strip-types probes/slides-wpp.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";
import { buildDeck } from "../bridge/tests/fixtures/slides-deck.mjs";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

const PORT = Number(process.env.SLIDES_WPP_PORT ?? (await freePort(7961)));
const ROOT = path.join(REPO, ".scratch", "slides-wpp-probe");
const OUT = path.join(ROOT, "shots");
const STATE = path.join(ROOT, "state");
const BASE = `http://127.0.0.1:${PORT}`;
const NAME = "工作台验收.pptx";
const DECK = path.join(ROOT, "deck", NAME);

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.dirname(DECK), { recursive: true });
process.env.PI_WEB_STATE = STATE;
fs.writeFileSync(
  DECK,
  buildDeck({ count: 4, titlePrefix: "工作台验收", withPic: true, withTable: true, transition: { kind: "fade" } }),
);

const { handleSlidesRoute } = await import("../bridge/src/slides/http.ts");
const { registerFileGrant } = await import("../bridge/src/sheet/index.ts");
const { loadPptxDocSync } = await import("../bridge/src/slides/pptx.ts");

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true;
    await sleep(100);
  }
  log(`timeout waiting for ${what}`);
  return false;
};

const MINI_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF`;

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
const SESSIONS = [
  {
    id: "probe-a",
    name: "演示文稿",
    cwd: ROOT,
    file: null,
    owned: false,
    origin: "disk",
    running: false,
    done: false,
    updatedAt: Date.now(),
    approvals: 0,
    asks: 0,
    locked: false,
    preview: "演示文稿",
  },
];
const ITEMS = [
  { kind: "user", id: "u1", ts: Date.now() - 60_000, text: "打开展示稿" },
  { kind: "assistant", id: "a1", ts: Date.now() - 50_000, model: "pi", text: `\`${DECK}\`` },
];

let previewToken = "tok-slides-1";
const previewRequests = [];
const pdfRequests = [];

function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw || "{}"));
      } catch {
        resolve({});
      }
    });
  });
}
function json(res, status, body, extra = {}) {
  res.writeHead(status, { "content-type": "application/json", ...extra });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const p = url.pathname;
  if (p === "/healthz") return json(res, 200, { ok: true });
  if (p === "/api/login" && req.method === "POST") {
    return json(res, 200, { ok: true }, { "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax" });
  }
  if (p === "/api/me") return json(res, 200, ME);
  if (p === "/api/preview" && req.method === "POST") {
    const body = await readBody(req);
    previewRequests.push(String(body.path ?? ""));
    const st = fs.statSync(DECK);
    registerFileGrant(previewToken, DECK, st.mtimeMs);
    return json(res, 200, {
      token: previewToken,
      rel: NAME,
      name: NAME,
      abs: DECK,
      root: path.dirname(DECK),
      size: st.size,
      mtime: st.mtimeMs,
      kind: "slides",
      slides: { pages: 4, engine: true },
    });
  }
  if (p === "/api/slides/pdf") {
    pdfRequests.push(req.method);
    if (req.method === "POST") return json(res, 200, { id: "pdf-1", status: "ready", engineLabel: "Probe" });
    res.writeHead(200, {
      "content-type": "application/pdf",
      "content-disposition": "inline",
      "cache-control": "no-store",
    });
    return res.end(MINI_PDF);
  }
  if (p.startsWith("/api/slides/")) {
    try {
      const handled = await handleSlidesRoute({ url, req, res, publicReq: false, readBody, json });
      if (handled) return;
    } catch (err) {
      return json(res, 500, { error: String(err?.message ?? err), code: "probe_slides" });
    }
  }
  const rel = p === "/" ? "index.html" : p.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return res.writeHead(404, { "content-type": "text/plain" }).end("nope");
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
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
          sessionId: "probe-a",
          state: SESSIONS[0],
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
      sessions: SESSIONS,
      manage: { pin: [], order: [], archived: [] },
      trash: [],
      tunnel: TUNNEL,
    }),
  );
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("probe bridge on", BASE);

async function openDeck(browser, initScript) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: "zh-CN" });
  if (initScript) await context.addInitScript(initScript);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    log("page error:", e.message);
  });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session cards");
  await page.locator(".session-card").first().click();
  await until(async () => (await page.locator(".msg a.file-link.code").count()) >= 1, 8000, "path chip");
  await page.locator(".msg a.file-link.code").first().click();
  await until(async () => (await page.locator(".sld .sls-wb").count()) > 0, 10_000, "slides workbench");
  return { context, page, errors };
}

let browser = null;
try {
  browser = await chromium.launch();
  const { context, page, errors } = await openDeck(browser);
  const dialog = page.locator(".sld").first();
  check("点路径打开自绘工作台（不是报错页）", (await dialog.locator(".sd-msg .sld-error").count()) === 0);
  await until(async () => (await page.locator(".sls-thumb").count()) === 4, 8000, "4 thumbnails");
  const tabs = await page.locator(".sls-rb-tab").allTextContents();
  check("功能区 8 个主页签齐", tabs.join(",") === "开始,插入,设计,切换,动画,幻灯片放映,审阅,视图", tabs.join(" | "));
  check("左栏缩略图数量 = meta.slides（4）", (await page.locator(".sls-thumb").count()) === 4);
  const stageText = async () => (await dialog.locator(".sls-stage-area .stg-paper").innerText()).replace(/\s+/g, " ");
  check("画布画的是自绘第 1 页", (await stageText()).includes("工作台验收 第 1 页"), await stageText());
  await page.locator(".sls-thumb").nth(1).click();
  await until(async () => (await stageText()).includes("工作台验收 第 2 页"), 4000, "slide 2 text");
  check("点第 2 页缩略图画布标题换成第 2 页", (await stageText()).includes("工作台验收 第 2 页"));
  await page.screenshot({ path: path.join(OUT, "1-workbench.png") });

  // 浏览视图
  const clickRibbon = async (tab, label) => {
    await page.locator(".sls-rb-tab", { hasText: tab }).click();
    await page.locator(".sls-rb-pane:not([hidden]) .sls-rb-b", { hasText: label }).first().click();
  };
  await clickRibbon("视图", "幻灯片浏览");
  await until(async () => (await page.locator(".sls-browse-card").count()) === 4, 4000, "browse cards");
  check("视图 → 幻灯片浏览出现网格", (await page.locator(".sls-browse-card").count()) === 4);
  await page.locator(".sls-rb-tab", { hasText: "视图" }).click();
  await page.locator(".sls-rb-pane:not([hidden]) .sls-rb-b", { hasText: "普通" }).first().click();
  await until(async () => await page.locator(".sls-stage-area").isVisible(), 3000, "normal view");
  check("切回普通视图画布可见", await page.locator(".sls-stage-area").isVisible());

  // 复制页 → 未保存 → 撤销 → 重做
  await page.locator(".sls-rb-tab", { hasText: "开始" }).click();
  await page.locator(".sls-rb-pane:not([hidden]) .sls-rb-b", { hasText: "复制幻灯片" }).first().click();
  await until(async () => (await page.locator(".sls-thumb").count()) === 5, 3000, "5 thumbs after dup");
  check("复制幻灯片后缩略图 5 张", (await page.locator(".sls-thumb").count()) === 5);
  check(
    "底栏出现未保存提示",
    (await page.locator(".sls-status-dirty").innerText()).includes("未保存"),
    await page.locator(".sls-status-dirty").innerText(),
  );
  check("保存按钮点亮", !(await page.locator(".sld .sd-save").isDisabled()));
  await page.keyboard.press("Control+z");
  await until(async () => (await page.locator(".sls-thumb").count()) === 4, 3000, "undo back to 4");
  check("Ctrl+Z 撤销（5 → 4）", (await page.locator(".sls-thumb").count()) === 4);

  // 新建页（版式菜单）
  await page.locator(".sls-rb-pane:not([hidden]) .sls-rb-b", { hasText: "新建幻灯片" }).first().click();
  await until(async () => (await page.locator(".sls-menu").count()) > 0, 3000, "layout menu");
  const layoutItem = page.locator(".sls-menu .sls-menu-item").filter({ hasNotText: "新建" }).first();
  await layoutItem.click();
  await until(async () => (await page.locator(".sls-thumb").count()) === 5, 3000, "5 thumbs after new");
  check("按版式新建幻灯片（4 → 5）", (await page.locator(".sls-thumb").count()) === 5);
  check("新建后有一张当前页被选中（.on）", (await page.locator(".sls-thumbs .sls-thumb.on").count()) === 1);

  // 把当前新建的那张拖到最前面
  await page.evaluate(() => {
    const thumbs = [...document.querySelectorAll(".sls-thumbs .sls-thumb")];
    const src = thumbs.find((el) => el.classList.contains("on")) ?? thumbs[thumbs.length - 1];
    const dst = thumbs[0];
    const dt = new DataTransfer();
    const r = dst.getBoundingClientRect();
    src.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: dt }));
    dst.dispatchEvent(
      new DragEvent("dragover", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
        clientX: r.left + 10,
        clientY: r.top + 2,
      }),
    );
    dst.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
        clientX: r.left + 10,
        clientY: r.top + 2,
      }),
    );
    src.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
  });
  await until(
    async () =>
      page
        .locator(".sls-thumbs .sls-thumb")
        .first()
        .evaluate((el) => el.classList.contains("on")),
    3000,
    "moved to top",
  );
  check(
    "拖拽移动页（新页到第 1 位且仍高亮）",
    await page
      .locator(".sls-thumbs .sls-thumb")
      .first()
      .evaluate((el) => el.classList.contains("on")),
  );
  await page.keyboard.press("Control+z");
  const undone = await until(
    async () =>
      !(await page
        .locator(".sls-thumbs .sls-thumb")
        .first()
        .evaluate((el) => el.classList.contains("on"))),
    3000,
    "undo move",
  );
  await page.keyboard.press("Control+Shift+z");
  const redone = await until(
    async () =>
      page
        .locator(".sls-thumbs .sls-thumb")
        .first()
        .evaluate((el) => el.classList.contains("on")),
    3000,
    "redo move",
  );
  check("Ctrl+Z / Ctrl+Shift+Z 撤销重做移动", undone && redone);

  // 保存
  await page.locator(".sld .sd-save").click();
  await until(
    async () =>
      (await page.locator(".sld .sd-save").isDisabled()) &&
      (await page.locator(".sls-status-dirty").innerText()).includes("没有未保存"),
    8000,
    "saved state",
  );
  check("保存后保存按钮熄灭且无未保存提示", await page.locator(".sld .sd-save").isDisabled());
  const disk = loadPptxDocSync(DECK);
  check("磁盘重读页数 4 → 5", disk.meta.slides.length === 5, String(disk.meta.slides.length));
  check("首次保存留 .bak 原稿", fs.existsSync(`${DECK}.bak`));
  check(
    "新建页保存后在 meta 里（第 1 页是空标题页）",
    disk.meta.slides[0].outline.length === 0 || disk.meta.slides[0].title === "",
  );
  await page.screenshot({ path: path.join(OUT, "2-saved.png") });

  // 纸面对照
  await page.locator(".sls-modetab", { hasText: "纸面对照" }).click();
  const framed = await until(async () => (await dialog.locator("iframe.sld-frame").count()) > 0, 5000, "pdf iframe");
  check("切纸面对照出现 iframe.sld-frame", framed);
  const src = await dialog
    .locator("iframe.sld-frame")
    .getAttribute("src")
    .catch(() => null);
  check("iframe 指向 /api/slides/pdf", Boolean(src && src.includes("/api/slides/pdf")), JSON.stringify(src));
  await page.locator(".sls-modetab", { hasText: "自绘" }).click();
  await until(async () => page.locator(".sls-stage-area").isVisible(), 3000, "back to drawn");
  check("切回自绘画布可见", await page.locator(".sls-stage-area").isVisible());

  // 审阅 → 批注窗格
  await page.locator(".sls-rb-tab", { hasText: "审阅" }).click();
  await page.locator(".sls-rb-pane:not([hidden]) .sls-rb-b", { hasText: "批注窗格" }).click();
  check("审阅 → 批注窗格打开", await page.locator(".sls-right").isVisible());
  await page.locator(".sls-rb-pane:not([hidden]) .sls-rb-b", { hasText: "批注窗格" }).click();
  check("再点一次关掉批注窗格", !(await page.locator(".sls-right").isVisible()));

  // 查找
  await page.locator(".sls-rb-tab", { hasText: "开始" }).click();
  await page.locator(".sls-rb-pane:not([hidden]) .sls-rb-b", { hasText: "查找" }).click();
  await until(async () => page.locator(".sls-find").isVisible(), 3000, "find bar");
  await page.locator(".sls-find-input").fill("第 3 页");
  const hit = await until(async () => (await page.locator(".sls-find-hit").count()) > 0, 4000, "find hits");
  check("查找命中标题并列出结果", hit && (await page.locator(".sls-find-hit").count()) >= 1);
  await page.locator(".sls-find-hit").first().click();
  await until(async () => (await stageText()).includes("工作台验收 第 3 页"), 4000, "jump to slide 3");
  check("点命中条目跳到第 3 页", (await stageText()).includes("工作台验收 第 3 页"));
  await page.locator(".sls-find-input").press("Escape");

  // 全屏放映
  await page.locator(".sls-stage-area").click();
  await page.keyboard.press("F5");
  const showOpen = await until(async () => (await page.locator(".sls-show").count()) > 0, 5000, "fullscreen show");
  check("F5 进入全屏放映层", showOpen);
  const showCounter = showOpen
    ? await page
        .locator(".sls-show .sls-hud-counter")
        .textContent()
        .catch(() => "")
    : "";
  check("放映层 HUD 显示页号", /第 \d+ 张/.test(showCounter ?? ""), JSON.stringify(showCounter));
  await page.screenshot({ path: path.join(OUT, "3-show.png") });
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".sls-show").count()) === 0, 4000, "show closed");
  check("Esc 结束放映", (await page.locator(".sls-show").count()) === 0);
  check("页面没有 JS 报错", errors.length === 0, errors.join(" | "));
  await context.close();

  // 150% 字号：底栏仍贴底可见
  const big = await openDeck(browser, () => {
    localStorage.setItem("pi.prefs", JSON.stringify({ scale: 1.5, lang: "zh-Hans" }));
  });
  await until(async () => (await big.page.locator(".sls-status").count()) > 0, 10_000, "150% workbench");
  const geom = await big.page.evaluate(() => {
    const el = document.querySelector(".sld .sls-status");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, height: r.height, vh: window.innerHeight };
  });
  check(
    "150% 字号下底栏仍贴在视口里",
    Boolean(geom) && geom.height > 0 && geom.bottom <= geom.vh + 1 && geom.top >= 0,
    JSON.stringify(geom),
  );
  await big.page.screenshot({ path: path.join(OUT, "4-scale150.png") });
  check("150% 上下文也没有 JS 报错", big.errors.length === 0, big.errors.join(" | "));
  await big.context.close();

  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(results, null, 2), "utf8");
  const bad = results.filter((r) => !r.ok).length;
  log(bad ? `${bad} FAILED (see ${OUT})` : `ALL OK (${results.length} checks)`);
  process.exitCode = bad ? 1 : 0;
} finally {
  await browser?.close();
  server.close();
  wss.close();
}
