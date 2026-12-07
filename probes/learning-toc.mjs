/**
 * Probe: 左目录与地图（#869）—— 只列页、缩进层级、当前页、地图一条线一块、点行跳转与返回、
 * 页多了两边都能滚、窄弹窗里目录收成按钮。
 *
 * 桥是假的（`/api/learning/*` 全在内存里）：不碰 pi、不花模型调用，也不会动这台机器上的学习记录。
 * 目录/地图的层级由 `web/tests/learning-pages-unit.mjs` 在纯函数那层钉，这里只看**页面上能看见的行为**。
 *
 * Run: npm run build:web && PW_PATH=… node probes/learning-toc.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.LEARNING_DIST ? path.resolve(process.env.LEARNING_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7948));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NL = String.fromCharCode(10);

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(60);
  }
  console.log(`     （超时：${what}）`);
  return false;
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
const CWD = "F:/proj-04";
const GROUP = { id: "f:/proj-04", name: "proj-04", key: CWD, manual: false };
const SESSION = {
  id: "s-4",
  name: "目录探针",
  cwd: CWD,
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
const MODELS = [{ id: "glm-5.4", name: "GLM 5.4", provider: "wb2api", levels: ["low", "medium", "high"] }];
const uiPayload = () => ({ showExtButton: true, chrome: { learning: true }, labels: true });

// ---------------------------------------------------------------- 假学习台：24 页 + 12 条链

const SLUG = "db-index";
const SLUG_NL = String.fromCharCode(10);
const PARA = (n) =>
  `第 ${n} 页：这一页讲的是索引里的第 ${n} 件事。` +
  `它之所以要单独说一遍，是因为后面每一页都会用到它；把它想成一张表里的一行，就能接上上一页。` +
  SLUG_NL +
  SLUG_NL +
  `再补一句：这一页的结论是「先看大范围，再看小范围」，顺序反了就会绕远路。`;

const PAGES = Array.from({ length: 24 }, (_, i) => ({
  id: `m${i + 1}`,
  at: 1_700_000_000_000 + i * 1000,
  q: `第 ${i + 1} 页：为什么这样比那样快`,
  thread: "main",
  text: JSON.stringify({ t: "text", md: PARA(i + 1) }) + SLUG_NL,
}));

/** 一条挂在第 2 页上的链（两轮），它下面再挂一条（第二层）。 */
const CHAINS = [
  { id: "c-1", at: 1_700_000_100_000, anchor: { qa: "m2", start: 5, end: 12, text: "第 2 页：这一页" }, parent: null },
  { id: "c-2", at: 1_700_000_200_000, anchor: { qa: "c1a", start: 2, end: 6, text: "为什么是" }, parent: "c-1" },
  // 一堆并列的链：地图上要能横着滚起来（块数一多就得滚）。
  ...Array.from({ length: 10 }, (_, i) => ({
    id: `c-${i + 3}`,
    at: 1_700_000_300_000 + i * 1000,
    anchor: { qa: "m3", start: 3, end: 8, text: `第 3 页里的第 ${i} 段` },
    parent: null,
  })),
];

const QA = [
  ...PAGES,
  {
    id: "c1a",
    at: 1_700_000_110_000,
    q: "链里的第一问：为什么是这一页",
    thread: "c-1",
    text: JSON.stringify({ t: "text", md: "因为它先看大范围。" }) + SLUG_NL,
  },
  {
    id: "c1b",
    at: 1_700_000_120_000,
    q: "链里的第二问：那范围怎么定",
    thread: "c-1",
    text: JSON.stringify({ t: "text", md: "按树的高度定。" }) + SLUG_NL,
  },
  {
    id: "c2a",
    at: 1_700_000_210_000,
    q: "第二层的问",
    thread: "c-2",
    text: JSON.stringify({ t: "text", md: "第二层的答。" }) + SLUG_NL,
  },
  ...Array.from({ length: 10 }, (_, i) => ({
    id: `c${i + 3}a`,
    at: 1_700_000_310_000 + i * 1000,
    q: `并列链 ${i + 1} 的问`,
    thread: `c-${i + 3}`,
    text: JSON.stringify({ t: "text", md: `并列链 ${i + 1} 的答。` }) + SLUG_NL,
  })),
];

const meta = () => ({
  slug: SLUG,
  title: "数据库索引为什么快",
  ask: "数据库索引为什么快",
  draft: JSON.stringify({ t: "text", md: "底稿：索引是一张排好序的目录。" }) + SLUG_NL,
  createdAt: Date.now() - 60000,
  updatedAt: Date.now(),
});

const chainRows = () =>
  CHAINS.map((chain) => ({
    id: chain.id,
    at: chain.at,
    anchor: chain.anchor,
    parent: chain.parent,
    qaCount: QA.filter((row) => row.thread === chain.id).length,
    lastQuestion: QA.filter((row) => row.thread === chain.id).at(-1)?.q ?? "",
  }));

const state = { asks: [] };

// ---------------------------------------------------------------- HTTP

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

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    return {};
  }
}

async function learningApi(req, res, url, json) {
  const method = req.method ?? "GET";
  const pathname = url.pathname;
  if (pathname === "/api/learning/settings") return json(200, { ok: true, settings: { location: "workspace" } });
  if (pathname === "/api/learning/topics" && method === "GET") {
    return json(200, {
      ok: true,
      location: "workspace",
      topics: [
        {
          slug: SLUG,
          title: meta().title,
          asks: meta().ask,
          lastQuestion: PAGES.at(-1).q,
          qaCount: QA.length,
          updatedAt: Date.now(),
        },
      ],
      other: { location: "global", count: 0 },
    });
  }
  const ask = /^\/api\/learning\/topics\/([^/]+)\/ask$/.exec(pathname);
  if (ask && method === "POST") {
    state.asks.push(await readJson(req));
    res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
    res.write(`${JSON.stringify({ done: true, text: "", interrupted: false })}${SLUG_NL}`);
    res.end();
    return;
  }
  const one = /^\/api\/learning\/topics\/([^/]+)$/.exec(pathname);
  if (one && method === "GET") return json(200, { ok: true, meta: meta(), qa: QA, chains: chainRows() });
  if (pathname === "/api/learning/deleted") return json(200, { ok: true, items: [] });
  return json(404, { ok: false, error: "no route" });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname.startsWith("/api/learning")) {
    void learningApi(req, res, url, json);
    return;
  }
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/me") return json(200, ME);
  if (url.pathname === "/api/git") return json(200, { repo: null });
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
      if (msg.type === "models") ws.send(JSON.stringify({ type: "catalog", models: MODELS }));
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

// ---------------------------------------------------------------- 跑

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 900 } });
await context.addInitScript(() => {
  try {
    const prefs = JSON.parse(localStorage.getItem("pi.prefs") ?? "null") ?? {};
    localStorage.setItem("pi.prefs", JSON.stringify({ ...prefs, scale: 1 }));
  } catch {
    /* 隐私模式 */
  }
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => {
  errors.push(String(e));
  console.log(`     [pageerror] ${e}`);
});
await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".topbar", { timeout: 15000 });
await sleep(400);
broadcast({ type: "ui", ui: uiPayload() });
broadcast({ type: "catalog", models: MODELS });
await sleep(300);
await page.locator(".session-card").first().click();
await sleep(400);
await page.click('.topbar [data-act="learning"]');
await until(async () => (await page.locator(".learning-frame").count()) === 1, 5000, "弹窗起来");
const frame = page.frameLocator(".learning-frame");
const inner = await (await page.locator(".learning-frame").elementHandle()).contentFrame();
inner.on("pageerror", (e) => console.log(`     [iframe pageerror] ${e}`));
await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
ok(
  await until(async () => (await frame.locator('[data-qa="m24"]').count()) === 1, 8000, "学习页与最后一页"),
  "学习页画出了全部问答",
);

// ---------------------------------------------------------------- 目录：只列页 + 缩进

const pageRows = await frame.locator(".tp-toc .toc-page").count();
ok(pageRows === 25, `目录只列页：底稿 + 24 页 = ${pageRows} 行（不含链）`);
const chainRowsCount = await frame.locator(".tp-toc .toc-chain").count();
ok(chainRowsCount === 12, `12 条追问链各一行（${chainRowsCount}）`);
const rowCap = await frame.locator(".tp-toc .toc-cap").count();
ok(rowCap === 0, "没有「找不到出处」那种残行（这份数据每一页都在）");

// 链挂在它出自那一页的下面（文档顺序 = 那一页之后的第一行），缩进按层级。
const order = await inner.evaluate(() => {
  const rows = Array.from(document.querySelectorAll(".tp-toc .toc-row"));
  return rows.map((row) => ({
    key: row.dataset.key,
    kind: row.dataset.kind,
    depth: Number(row.dataset.depth ?? 0),
    from: row.querySelector(".toc-from")?.textContent ?? "",
    padLeft: Number.parseFloat(getComputedStyle(row).paddingLeft) || 0,
  }));
});
const at = (key) => order.findIndex((row) => row.key === key);
ok(at("c-1") === at("m2") + 1, "挂在第 2 页上的链，紧跟在那一行后面");
ok(at("c-2") === at("c-1") + 1, "第二层紧跟在它父链后面");
const first = order.find((row) => row.key === "c-1");
const second = order.find((row) => row.key === "c-2");
ok(first.depth === 1 && second.depth === 2, `缩进层级（${first.depth} / ${second.depth}）`);
ok(second.padLeft > first.padLeft, `上一层比下一层少缩进（${first.padLeft} < ${second.padLeft}）`);
ok(/第 2 页/.test(first.from), `链那一行写着出处（${first.from}）`);

// ---------------------------------------------------------------- 当前页

const current = () => inner.evaluate(() => document.querySelector(".tp-toc .toc-row.on")?.dataset.key ?? "");
ok(
  await until(async () => (await current()) === "opening", 4000, "停在第一页"),
  "进来停在列表顶上：目录点的是底稿那一页",
);
await frame.locator(".tp-toc .toc-page").first().click();
ok(await until(async () => (await current()) === "opening", 4000, "点底稿"), "点目录第一行：当前页换成底稿");
const inView = await inner.evaluate(() => {
  const box = document.querySelector(".tp-list").getBoundingClientRect();
  const at = document.querySelector(".lp-open, .lp-ask").getBoundingClientRect();
  return { delta: at.top - box.top, scrollTop: document.querySelector(".tp-list").scrollTop };
});
ok(
  inView.scrollTop < 40 && Math.abs(inView.delta) < 60,
  `跳过去真的滚到那儿（scrollTop=${Math.round(inView.scrollTop)}，差 ${Math.round(inView.delta)}px）`,
);

// 先站到中段某一页（让「返回」有东西可回），再挪一点，让位置不是一个整数边界。
await frame.locator('.tp-toc .toc-page[data-key="m10"]').click();
ok(await until(async () => (await current()) === "m10", 4000, "站在 m10"), "点目录跳到中段的 m10");
await inner.evaluate(() => {
  document.querySelector(".tp-list").scrollTop += 120;
});

// ---------------------------------------------------------------- 地图：一条线一块、从左往右

await frame.locator(".ln-head .ln-btn", { hasText: "地图" }).click();
ok(await until(async () => await frame.locator(".tp-map").isVisible(), 3000, "地图打开"), "点地图打开了那块板");
const blocks = await inner.evaluate(() =>
  Array.from(document.querySelectorAll(".tp-map-block")).map((block) => ({
    key: block.dataset.block,
    kind: block.dataset.kind,
    depth: Number(block.dataset.depth ?? 0),
    rows: Array.from(block.querySelectorAll(".tp-map-row")).map((row) => row.dataset.key),
    left: block.getBoundingClientRect().left,
    top: block.getBoundingClientRect().top,
  })),
);
ok(blocks.length === 14, `一条线一块：底稿 + 主干 + 12 条链 = ${blocks.length} 块`);
ok(
  blocks.map((block) => block.kind).join(",") === ["opening", "main", ...Array(12).fill("chain")].join(","),
  "从左往右是：底稿、主干、然后是各条链",
);
// 树：同一层在同一列，子块比父块靠右（不再是一长条横排）。
const columnOf = (block) => Math.round(block.left);
ok(
  columnOf(blocks[0]) === columnOf(blocks[1]) && columnOf(blocks[2]) > columnOf(blocks[1]),
  `块按层级往右长（底稿与主干 ${columnOf(blocks[0])}，第一层链 ${columnOf(blocks[2])}）`,
);
ok(
  blocks.filter((block) => block.depth === 1).every((block) => columnOf(block) === columnOf(blocks[2])),
  "同一层的块站在同一列（上下排开，不是横着排）",
);
ok(blocks[2].rows.length === 2, `链那一块里是它自己的两轮问答（${blocks[2].rows.join(" / ")}）`);
ok(blocks[1].rows.length === 24, `主干一块里 24 行（${blocks[1].rows.length}）`);
ok(blocks[2].depth === 1 && blocks[3].depth === 2, `层级在地图上也看得见（${blocks[2].depth} / ${blocks[3].depth}）`);
// 块内一行一个问题：点一行要能落到那条问答上。
ok((await frame.locator(".tp-map-block .tp-map-row").count()) === 24 + 2 + 1 + 10, "地图上的行数 = 每条线的问答数之和");

// ---------------------------------------------------------------- 页多了：两边都能滚，不撑破弹窗

const scrolls = await inner.evaluate(() => {
  const toc = document.querySelector(".tp-toc");
  const board = document.querySelector(".tp-map-board");
  return {
    tocScroll: toc.scrollHeight - toc.clientHeight,
    boardScroll: board.scrollWidth - board.clientWidth,
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});
ok(scrolls.tocScroll > 20, `页多了目录自己滚（多出 ${Math.round(scrolls.tocScroll)}px）`);
ok(scrolls.boardScroll <= 0, `链多了地图不用横着滚（多出 ${Math.round(scrolls.boardScroll)}px）`);
ok(scrolls.tocScroll > 20, "链多了地图往下长，目录自己滚");
ok(scrolls.docOverflow <= 0, `两边都在自己格里滚，弹窗没有横向溢出（${scrolls.docOverflow}px）`);

// ---------------------------------------------------------------- 点一行跳过去，再回到原处

const before = await inner.evaluate(() => ({
  key: document.querySelector(".tp-toc .toc-row.on")?.dataset.key ?? "",
  scrollTop: document.querySelector(".tp-list").scrollTop,
}));
await frame.locator('.tp-map-row[data-key="m5"]').click();
ok(await until(async () => !(await frame.locator(".tp-map").isVisible()), 3000, "地图收起"), "点一行之后地图自己收起");
ok(await until(async () => (await current()) === "m5", 4000, "当前页换成 m5"), "当前页跟着跳到 m5");
const landed = await inner.evaluate(() => {
  const box = document.querySelector(".tp-list").getBoundingClientRect();
  const at = document.querySelector('[data-qa="m5"]').getBoundingClientRect();
  return at.top - box.top;
});
ok(Math.abs(landed) < 60, `那一页真的进了视野（差 ${Math.round(landed)}px）`);
ok(await frame.locator(".tp-back").isVisible(), "跳完给了一颗「回到刚才那一页」");
await frame.locator(".tp-back").click();
const restored = await inner.evaluate(() => ({
  key: document.querySelector(".tp-toc .toc-row.on")?.dataset.key ?? "",
  scrollTop: document.querySelector(".tp-list").scrollTop,
}));
ok(restored.key === before.key, `返回回到跳之前那一页（${before.key} → ${restored.key}）`);
ok(
  Math.abs(restored.scrollTop - before.scrollTop) < 4,
  `滚动位置也回去了（${Math.round(before.scrollTop)} → ${Math.round(restored.scrollTop)}）`,
);
ok((await frame.locator(".tp-back").isVisible()) === false, "回来之后那颗按钮自己收起来");

// ---------------------------------------------------------------- 地图上点链那一块：右栏里打开它，不许落到「链不在了」

// 链那一块的块头与行给的是**链 id**（行再多带一个「落到哪条问答」）。以前拿问答 id 当链 id 往整页跳，
// 结果是 `#/t/<slug>/c/<qa-id>` —— 那条链不存在，用户看到一整页「这条追问链不在了」。
const here = await inner.evaluate(() => location.hash);
await frame.locator(".ln-head .ln-btn", { hasText: "地图" }).click();
ok(await until(async () => await frame.locator(".tp-map").isVisible(), 3000, "地图打开"), "再打开地图");
await frame.locator('.tp-map-block[data-block="c-1"] .tp-map-head').click();
ok(
  await until(
    async () => (await frame.locator('.tp-side .lp-card[data-chain="c-1"]').count()) === 1,
    4000,
    "右栏里的链",
  ),
  "地图上点链那一块的块头：右栏打开这条链",
);
ok((await inner.evaluate(() => location.hash)) === here, "没换整页（右栏就长在这一页里）");
ok((await frame.locator(".tp-missing").count()) === 0, "没落到「这条追问链不在了」那一页");
await frame.locator(".tp-side-close").click();

await frame.locator(".ln-head .ln-btn", { hasText: "地图" }).click();
await until(async () => await frame.locator(".tp-map").isVisible(), 3000, "地图又打开");
await frame.locator('.tp-map-block[data-block="c-1"] .tp-map-row[data-key="c1b"]').click();
ok(
  await until(
    async () => (await frame.locator('.tp-side .lp-card[data-chain="c-1"]').count()) === 1,
    4000,
    "右栏里的链",
  ),
  "地图上点链里的一行：右栏打开这条链",
);
const landedRow = await inner.evaluate(() => {
  const box = document.querySelector(".tp-side-body").getBoundingClientRect();
  const at = document.querySelector('.tp-side [data-qa="c1b"]')?.getBoundingClientRect();
  return at ? { delta: at.top - box.top, height: box.height } : null;
});
ok(
  !!landedRow && landedRow.delta >= 0 && landedRow.delta < landedRow.height,
  `点的那一行真的进了视野（${landedRow ? Math.round(landedRow.delta) : "没找到"}px）`,
);
ok((await inner.evaluate(() => location.hash)) === here, "点一行也不换整页");

// 链是在右栏打开的，页面根本没滚过：之后一次重取（右栏里接着问 → `onChanged` → `paint`）
// 不该把「回到刚才那一页」凭空搬出来（它的来处是上一次页跳）。
await frame.locator(".tp-side .lp-card-input").fill("这一条再问一句");
await frame.locator(".tp-side .lp-card-input").press("Enter");
ok(await until(async () => state.asks.length >= 1, 5000, "右栏里的提问发出去"), "在右栏里问一句，触发一次重取");
await sleep(300);
ok((await frame.locator(".tp-back").isVisible()) === false, "重取之后也没冒出「回到刚才那一页」（页面没滚过）");
await frame.locator(".tp-side-close").click();

// ---------------------------------------------------------------- 窄版：目录收成按钮 + 浮层

await inner.evaluate(() => {
  const box = document.querySelector(".learning-root");
  // 弹窗宽度由 iframe 决定：把 iframe 压窄，容器查询（`@container`）就会切到窄版。
  const host = window.frameElement;
  if (host) host.style.width = "560px";
  return box ? box.clientWidth : 0;
});
await sleep(300);
const narrow = await inner.evaluate(() => ({
  width: document.querySelector(".learning-root").clientWidth,
  btnVisible:
    !document.querySelector(".tp-toc-btn")?.hidden &&
    getComputedStyle(document.querySelector(".tp-toc-btn")).display !== "none",
  tocVisible: getComputedStyle(document.querySelector(".tp-toc")).display !== "none",
}));
ok(narrow.width < 640, `窄版判据：容器宽 ${narrow.width}px < 640`);
ok(narrow.btnVisible, "窄版里顶上出现了「目录」按钮");
ok(!narrow.tocVisible, "窄版里目录默认收起来");
await frame.locator(".tp-toc-btn").click();
ok(await until(async () => await frame.locator(".tp-toc").isVisible(), 3000, "目录浮层"), "点按钮把目录放出来");
await frame.locator(".tp-toc .toc-page").nth(1).click();
ok(
  await until(async () => !(await frame.locator(".tp-toc").isVisible()), 3000, "跳完收起"),
  "在浮层里点一行：跳过去并收起浮层",
);
ok(errors.length === 0, `页面没有抛错（${errors.join(" | ") || "0"}）`);

await browser.close();
server.close();
console.log(bad === 0 ? `${NL}learning-toc: 全部通过` : `${NL}learning-toc: ${bad} 处不符`);
process.exit(bad === 0 ? 0 : 1);
