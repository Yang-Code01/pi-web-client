/**
 * Probe: Learning 学习页（#866）—— 边收边画、坏行不炸、两张同名 id 的图不串、`steps` 翻页只切显隐、
 * 停止保内容、模型按钮开的是主站那扇真窗。
 *
 * 桥是假的（`/api/learning/*` 全在内存里 + 一条自己控制的 NDJSON 流），只服务真构建产物：
 * 不碰 pi、不花模型调用，也不会动这台机器上真的学习记录。
 *
 * Run: npm run build:web && PW_PATH=… node probes/learning-ask.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.LEARNING_DIST ? path.resolve(process.env.LEARNING_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7946));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const CWD = "F:/proj-02";
const GROUP = { id: "f:/proj-02", name: "proj-02", key: CWD, manual: false };
const SESSION = {
  id: "s-2",
  name: "学习页探针",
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
const MODELS = [
  { id: "glm-5.4", name: "GLM 5.4", provider: "wb2api", levels: ["low", "medium", "high"], contextWindow: 200000 },
  { id: "kimi-k3", name: "Kimi K3", provider: "wb2api", levels: ["low", "high"], contextWindow: 128000 },
];

// ---------------------------------------------------------------- 假桥里的学习台

const SLUG = "db-index";
/** 历史里那条：上一轮被中断的回答（页面要把它画出来并标「中断了」）。 */
const HISTORY = [
  {
    id: "qa-1",
    at: Date.now() - 60000,
    q: "索引为什么快",
    text:
      JSON.stringify({ t: "text", md: "因为它跳过了大部分行。" }) +
      "\n" +
      JSON.stringify({ t: "text", md: "就像查字典。" }) +
      "\n",
    interrupted: true,
  },
];

/** 开题（#872）用：`fresh` 是刚建、开题还没跑完的那个学习台。 */
const fresh = { slug: "fresh", title: "刚建的学习台", ask: "解释一下哈希表", preparing: true, draft: "", note: "" };

const state = {
  fresh,
  location: "workspace",
  settings: { location: "workspace" },
  /** `/ask` 的剧本：由用例一段段填。 */
  plan: null,
  /** 收到的提问体（断言「模型跟着设置走」用）。 */
  asks: [],
  /** 收到的设置 POST。 */
  settingsPosts: [],
  /** 这条链现在有没有人在回答（与真桥的 409 同一口径）。 */
  busy: false,
  /** 收到的停止请求。 */
  stops: [],
};

const freshMeta = () => ({
  slug: fresh.slug,
  title: fresh.title,
  ask: fresh.ask,
  ...(fresh.preparing ? { preparing: true } : {}),
  ...(fresh.draft ? { draft: fresh.draft } : {}),
  ...(fresh.note ? { note: fresh.note } : {}),
  createdAt: Date.now(),
  updatedAt: Date.now(),
});

const meta = (title = "数据库索引为什么快") => ({
  slug: SLUG,
  title,
  ask: "数据库索引为什么快",
  createdAt: Date.now() - 60000,
  updatedAt: Date.now(),
});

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

const ndjson = (res, frame) => res.write(`${JSON.stringify(frame)}\n`);

/** `/ask`：按剧本一段段写，最后等用例放行再收尾（这样「边收边画」才量得到）。 */
async function askRoute(req, res) {
  const body = await readJson(req);
  state.asks.push(body);
  // 与真桥同一个口径：`askRoute` 从**请求体**读 `ws`，空了就当「没有工作区」（真跑踩过：
  // 只把 ws 放进 query 时页面收到的是这句错误，而不是答案）。
  // 同一条链同时只允许一次（真桥在这里回 409）—— 「停止」没有真的停下就会被下一条提问撞上。
  if (state.busy) {
    res.writeHead(409, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, code: "busy", error: "这一条正在回答，等它说完再问" }));
    return;
  }
  if (typeof body.ws !== "string" || !body.ws.trim()) {
    res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
    ndjson(res, { error: true, code: "bad-input", message: "没有工作区", partial: "" });
    res.end();
    return;
  }
  // 通过校验才占坑：占完直接 return 的话，假桥从此对每条 /ask 都回 409，后面的原因就被盖住了。
  state.busy = true;
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
  res.flushHeaders?.();
  const plan = state.plan;
  if (!plan) {
    ndjson(res, { done: true, text: "", interrupted: false });
    return res.end();
  }
  const onClose = () => {
    plan.closed = true;
    state.busy = false;
    plan.release?.();
  };
  res.on("close", onClose);
  for (const step of plan.steps) {
    if (res.writableEnded) break;
    if (step.frame) ndjson(res, step.frame);
    if (step.raw) res.write(step.raw);
    await sleep(step.wait ?? 80);
  }
  await plan.gate;
  // 停下来之后桥不再补 `done`，直接收尾（页面那边自己标「中断了」）。
  if (!plan.stopped) ndjson(res, { done: true, text: plan.full, interrupted: false });
  state.busy = false;
  res.end();
}

async function learningApi(req, res, url, json) {
  const method = req.method ?? "GET";
  const pathname = url.pathname;
  if (pathname === "/api/learning/settings") {
    if (method === "GET") return json(200, { ok: true, settings: state.settings });
    const body = await readJson(req);
    state.settingsPosts.push(body);
    state.settings = { ...state.settings, ...body };
    return json(200, { ok: true, settings: state.settings });
  }
  if (pathname === "/api/learning/topics" && method === "GET") {
    const row = {
      slug: SLUG,
      title: meta().title,
      asks: meta().ask,
      lastQuestion: "索引为什么快",
      qaCount: 1,
      updatedAt: Date.now(),
    };
    const temp = {
      slug: fresh.slug,
      title: fresh.title,
      asks: fresh.ask,
      lastQuestion: null,
      qaCount: 0,
      preparing: !fresh.draft,
      updatedAt: Date.now(),
    };
    return json(200, { ok: true, location: "workspace", topics: [temp, row], other: { location: "global", count: 0 } });
  }
  if (pathname === "/api/learning/topics" && method === "POST") {
    const body = await readJson(req);
    return json(200, { ok: true, topic: { slug: SLUG, title: String(body.title ?? "") } });
  }
  const ask = /^\/api\/learning\/topics\/([^/]+)\/ask$/.exec(pathname);
  if (ask && method === "POST") return askRoute(req, res);
  const stop = /^\/api\/learning\/topics\/([^/]+)\/stop$/.exec(pathname);
  if (stop && method === "POST") {
    const body = await readJson(req);
    state.stops.push(body);
    state.busy = false;
    if (state.plan) state.plan.stopped = true;
    if (state.plan) state.plan.release?.();
    return json(200, { ok: true, stopped: true });
  }
  const metaRoute = /^\/api\/learning\/topics\/([^/]+)\/meta$/.exec(pathname);
  if (metaRoute && method === "POST") {
    const body = await readJson(req);
    if (typeof body.title === "string") fresh.title = body.title;
    if (typeof body.draft === "string") fresh.draft = body.draft;
    if (typeof body.note === "string") fresh.note = body.note;
    // 与真桥同一口径：给了 draft / note 就算「开题有结论了」，标记一起摘掉。
    if (body.draft !== undefined || body.note !== undefined) fresh.preparing = false;
    return json(200, { ok: true, topic: freshMeta() });
  }
  const one = /^\/api\/learning\/topics\/([^/]+)$/.exec(pathname);
  if (one && method === "GET") {
    const slug = decodeURIComponent(one[1]);
    if (slug === fresh.slug) return json(200, { ok: true, meta: freshMeta(), qa: [] });
    return json(200, { ok: true, meta: meta(), qa: HISTORY });
  }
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
const uiPayload = () => ({ showExtButton: true, chrome: { learning: true }, labels: true });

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
      // 模型目录：主站那扇真的模型窗要靠它才能列出可选的模型。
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
// 字号钉在 100%：`#app` 挂着 `zoom`（这台机器默认 125%），在「zoom 子树 + iframe」里算鼠标落点会差一个倍率。
await context.addInitScript(() => {
  try {
    const prefs = JSON.parse(localStorage.getItem("pi.prefs") ?? "null") ?? {};
    localStorage.setItem("pi.prefs", JSON.stringify({ ...prefs, scale: 1 }));
  } catch {
    /* 隐私模式：本来就存不了 */
  }
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => {
  errors.push(String(e));
  console.log(`     [pageerror] ${e}`); // 排查用：异常往往就是某一段没画出来
});
page.on("requestfailed", (r) => {
  // 自己点停止掐掉的那条流也会走到这里（`net::ERR_ABORTED`）：那是有意的，不是故障。
  const why = r.failure()?.errorText ?? "";
  if (!why.includes("ERR_ABORTED")) console.log(`     [reqfail] ${r.url()} ${why}`);
});
page.on("console", (msg) => {
  if (msg.type() === "error") console.log(`     [console] ${msg.text()}`);
});
await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".topbar", { timeout: 15000 });
await sleep(400);
broadcast({ type: "ui", ui: uiPayload() });
broadcast({ type: "catalog", models: MODELS });
await sleep(300);
// 先选一个会话：主站那扇模型窗要有「当前会话」才开得出来（`ModelSheet.open` 的 `currentId` 闸）。
await page.locator(".session-card").first().click();
await sleep(400);

await page.click('.topbar [data-act="learning"]');
await until(async () => (await page.locator(".learning-frame").count()) === 1, 5000, "弹窗起来");
for (const f of page.frames()) {
  if (!f.url().includes("/learning")) continue;
  f.on("console", (m) => console.log(`     [iframe ${m.type()}] ${m.text()}`));
  f.on("pageerror", (e) => console.log(`     [iframe pageerror] ${e}`));
}
const frame = page.frameLocator(".learning-frame");

// 直接进学习页（列表页的行为归 `probes/learning-list.mjs` 管），先看一眼列表上那两个台。
const inner = await (await page.locator(".learning-frame").elementHandle()).contentFrame();
await inner.evaluate(() => {
  location.hash = "#/";
});
ok(
  await until(
    async () => (await frame.locator(".ln-row", { hasText: "刚建的学习台" }).count()) === 1,
    8000,
    "列表里那两行",
  ),
  "列表里有那个刚建的学习台",
);
const tempRow = await frame.locator(".ln-row", { hasText: "刚建的学习台" }).innerText();
ok(/准备中/.test(tempRow), `开题没跑完那一行写着「准备中」（${tempRow.split(String.fromCharCode(10)).join(" / ")}）`);
await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
await until(async () => (await frame.locator("textarea.tp-input").count()) === 1, 8000, "学习页骨架");
ok(
  await until(
    () =>
      frame
        .locator(".ln-title")
        .first()
        .textContent()
        .then((t) => !!t && t.length > 0),
    5000,
    "标题",
  ),
  "学习页上有标题",
);

// ---------------------------------------------------------------- 历史问答

ok(
  await until(async () => (await frame.locator(".lp-text").count()) >= 2, 5000, "历史两条 text 块"),
  "历史里那条被中断的回答画出了两个文本块",
);
ok((await frame.locator(".lp-flag", { hasText: "中断了" }).count()) === 1, "历史里标了「中断了」");
const historyText = await frame.locator(".lp-text").first().innerText();
ok(/跳过了大部分行/.test(historyText), `文本块显示的是正文（${historyText}）`);

// ---------------------------------------------------------------- 开题（#872）

// 先把开题那条流的剧本备好，再进那个「刚建的」学习台：页面一进来自己就会发起开题。
let openRelease = null;
state.plan = {
  steps: [
    {
      frame: {
        delta:
          [
            JSON.stringify({ t: "title", text: "哈希表怎么放东西" }),
            JSON.stringify({ t: "text", md: "哈希表把键算成一个位置，直接放过去。" }),
            JSON.stringify({ t: "files", items: ["https://example.com/hash", "files/哈希速查.md"] }),
            JSON.stringify({ t: "start", items: ["为什么会有冲突？", "扩容时会发生什么？", "它和数组差在哪？"] }),
          ].join(String.fromCharCode(10)) + String.fromCharCode(10),
      },
      wait: 120,
    },
  ],
  gate: new Promise((r) => {
    openRelease = r;
  }),
  full: "",
};
await inner.evaluate(() => {
  location.hash = "#/t/fresh";
});
ok(
  await until(async () => (await frame.locator(".lp-open").count()) >= 1, 8000, "准备中那一格"),
  "开题还没跑完时，学习台上写着「正在准备」",
);
ok(
  await until(async () => state.asks.some((a) => (a.thread ?? "main") === "opening"), 8000, "页面自己发起了开题"),
  "页面自己把开题跑了（线程 opening）",
);
const openingAsk = state.asks.find((a) => a.thread === "opening") ?? {};
ok(/【这一轮：开题】/.test(String(openingAsk.prompt ?? "")), "开题那一句带上了开题的指令");
ok(String(openingAsk.q ?? "").length < 60, `落盘 / 显示用的那一句是短的（${String(openingAsk.q ?? "").slice(0, 24)}）`);
ok((await frame.locator(".tp-input").isEnabled()) === true, "开题没跑完也能马上问（输入框是活的）");

// 放开：开题那一轮跑完，标题就地换掉、底稿与起步问题一起出现。
openRelease();
ok(
  await until(async () => (await frame.locator(".ln-title").innerText()) === "哈希表怎么放东西", 8000, "标题就地换了"),
  "开题跑完标题自动换掉（没有刷新页面）",
);
ok((await frame.locator(".lp-open-cap", { hasText: "底稿" }).count()) === 1, "底稿出现在学习台上");
const files = await frame.locator(".lp-open-file").count();
ok(files === 2, `资料路径列了两条（${files}）`);
const starters = frame.locator(".lp-starter");
const starterCount = await starters.count();
ok(starterCount === 3, `三个起步问题摆出来了（${starterCount}）`);

// 点一个起步问题：它会把底稿拼进 prompt 里再问。
state.plan = {
  steps: [],
  gate: Promise.resolve(),
  full: JSON.stringify({ t: "text", md: "冲突是因为两个键算到了同一个位置。" }) + String.fromCharCode(10),
};
await starters.first().click();
ok(
  await until(
    async () => {
      const last = state.asks[state.asks.length - 1] ?? {};
      return /【这个学习台的底稿】/.test(String(last.prompt ?? ""));
    },
    8000,
    "提问带上底稿",
  ),
  "点起步问题之后，提问里拼进了底稿（回答不必从零建上下文）",
);
ok(
  /哈希表把键算成一个位置/.test(String((state.asks[state.asks.length - 1] ?? {}).prompt ?? "")),
  "底稿的正文也在 prompt 里",
);
// #877 真跑撞出来的：主干是**另一条会话**，开题那份 spec 它看不到 —— 所以每轮都要带格式提要，
// 否则模型会按 markdown 小标题和表格答一整页，页面一个字都画不出来。
const askPromptText = String((state.asks[state.asks.length - 1] ?? {}).prompt ?? "");
ok(/【回答格式】只输出 JSON/.test(askPromptText), "主干第一问带着「只输出 JSON」这句格式提要");
ok(
  /tree：\{"root"/.test(askPromptText) && /formula：\{"tex"/.test(askPromptText),
  "提要里写着结构化图的数据形状（不是只有一句话）",
);
// `text` 块是纯文本渲染的：模型写 `**` / `##` 会在页面上原样显示成一堆符号（#877 真跑撞到）。
ok(/纯文本/.test(askPromptText) && /markdown/.test(askPromptText), "提要里说明了 md 是纯文本、不写 markdown 记号");
ok(
  await until(async () => (await frame.locator(".lp-starter").count()) === 0, 4000, "起步问题收起来了"),
  "问出第一句之后起步问题就消失（它们只属于「还没有问答」的那一刻）",
);
await until(
  async () => (await frame.locator(".lp-text", { hasText: "冲突是因为" }).count()) === 1,
  6000,
  "起步问题的答案",
);

// 开题失败（#872 的第 4 条）：把原因写清楚，学习台照样能用。
fresh.preparing = true;
fresh.draft = "";
fresh.note = "";
let failRelease = null;
state.plan = {
  steps: [{ frame: { error: true, code: "ask-failed", message: "模型没连上", partial: "" }, wait: 80 }],
  gate: new Promise((r) => {
    failRelease = r;
  }),
  full: "",
};
// 换到别的台再回来：`preparing` 又在的这一次要重新触发开题（标题这会儿已经换过了，列表上找不到旧名字）。
await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
await until(async () => (await frame.locator(".lp-turn").count()) >= 1, 8000, "先离开");
await inner.evaluate(() => {
  location.hash = "#/t/fresh";
});
ok(
  await until(
    async () => (await frame.locator(".ln-note.err", { hasText: "模型没连上" }).count()) === 1,
    8000,
    "失败原因",
  ),
  "开题失败时页面上写清原因",
);
ok((await frame.locator(".tp-input").isEnabled()) === true, "开题失败之后照样能问");
failRelease();

// 回到有历史的那个台，接着验后面几段。
await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
await until(async () => (await frame.locator(".lp-text").count()) >= 2, 8000, "回到有历史的台");

// ---------------------------------------------------------------- 边收边画

const SVG_A =
  '<svg viewBox="0 0 200 100"><defs><marker id="arrow"><path d="M0 0L6 3L0 6Z"/></marker></defs><text x="10" y="30">甲</text><path d="M10 50L100 50" marker-end="url(#arrow)"/></svg>';
const SVG_B =
  '<svg viewBox="0 0 200 100"><defs><marker id="arrow"><path d="M0 0L6 3L0 6Z"/></marker></defs><text x="10" y="30">乙</text><path d="M10 50L100 50" marker-end="url(#arrow)"/></svg>';
const stepSvg = (n) => `<svg viewBox="0 0 120 60"><text x="6" y="20">第 ${n} 页</text></svg>`;

const blocks = [
  { t: "text", md: "先说一句：字典按拼音排。" },
  { t: "view", kind: "draw", title: "两张同名 id 的图", alt: "两个箭头", svg: SVG_A },
  "{这不是 JSON",
  { t: "view", kind: "draw", title: "第二张", alt: "另一个箭头", svg: SVG_B },
  {
    t: "view",
    kind: "steps",
    title: "一步一步看",
    alt: "三页",
    steps: [
      { say: "第一步", svg: stepSvg(1) },
      { say: "第二步", svg: stepSvg(2) },
      { say: "第三步", svg: stepSvg(3) },
    ],
  },
  { t: "text", md: "收尾一句。" },
];
const full = blocks.map((b) => (typeof b === "string" ? b : JSON.stringify(b))).join("\n") + "\n";

let openGateResolve = null;
const gate = new Promise((r) => {
  openGateResolve = r;
});
state.plan = {
  steps: [
    // ① 先给一个字块：这时候流还开着，页面上就该有字了。
    { frame: { delta: JSON.stringify(blocks[0]) + "\n" }, wait: 260 },
    // ② 第一张图 + 一行坏的 + 第二张图（同 id）。
    { frame: { delta: `${JSON.stringify(blocks[1])}\n${blocks[2]}\n${JSON.stringify(blocks[3])}\n` }, wait: 260 },
    // ③ steps 与收尾。
    { frame: { delta: `${JSON.stringify(blocks[4])}\n${JSON.stringify(blocks[5])}\n` }, wait: 260 },
  ],
  gate,
  full,
};

const input = frame.locator("textarea.tp-input");
await input.fill("索引为什么快");
await frame.locator(".tp-send").click();

ok(
  await until(async () => (await frame.locator(".lp-text").count()) >= 3, 4000, "第一条 delta 就到字"),
  "还没答完，字先出现（边收边画）",
);
ok(
  await until(async () => (await frame.locator(".lp-fig").count()) >= 2, 4000, "流没结束就先画出前两张图"),
  "写完的图在流还没结束时就画出来了",
);
const statusText = await frame.locator(".tp-status").innerText();
ok(/正在回答/.test(statusText), `还在回答时状态写着「正在回答」（${statusText}）`);
ok((await frame.locator(".tp-send", { hasText: "停止" }).count()) === 1, "回答中按钮变成「停止」");

// 坏行（`{这不是 JSON`）之后照样继续画：一共两张 draw + 一组 steps。
ok(
  await until(async () => (await frame.locator(".lp-fig").count()) === 3, 4000, "坏行后面的块还在"),
  "夹了一行坏的 JSON，后面的图与步骤照样出来",
);

// 两张图都写了 `<marker id="arrow">`：命名空间化之后 id 必须各归各。
const ids = await frame.locator(".lp-fig svg [id]").evaluateAll((els) => els.map((e) => e.id));
ok(new Set(ids).size === ids.length, `两张同名 id 的图没串（${ids.join(", ")}）`);
const refs = await frame
  .locator(".lp-fig svg path[marker-end]")
  .evaluateAll((els) => els.map((e) => e.getAttribute("marker-end")));
ok(
  refs.length >= 2 && refs.every((r) => /^url\(#d\d+-arrow\)$/.test(r ?? "")),
  `箭头的引用改到了各自的命名空间（${refs.join(", ")}）`,
);

// ---------------------------------------------------------------- steps 翻页只切显隐

const pages = frame.locator(".lp-page");
ok((await pages.count()) === 3, "steps 三页都在 DOM 里（不是翻到才建）");
const visiblePages = async () => await pages.evaluateAll((els) => els.filter((e) => !e.hidden).length);
ok((await visiblePages()) === 1, "先只露一页");
// 打个记号：翻页之后还在 = 没有重建节点。
await pages.evaluateAll((els) => els.forEach((e) => (e.dataset.marked = "keep")));
const firstSvgPath = await pages
  .first()
  .locator("svg")
  .evaluate((el) => {
    el.dataset.identity = "same";
    return el.getAttribute("viewBox");
  });
await frame.locator(".lp-pager-btn", { hasText: "›" }).click();
ok((await visiblePages()) === 1, "翻页之后还只有一页露着");
ok((await pages.nth(1).evaluate((el) => !el.hidden)) === true, "翻到的是第二页");
ok(
  (await pages
    .first()
    .locator("svg")
    .evaluate((el) => el.dataset.identity)) === "same" &&
    (await pages.nth(2).evaluate((el) => el.dataset.marked)) === "keep",
  "翻页只是切显隐：三个页面节点还是原来那几个（没有重建）",
);
ok(
  /第 1 页/.test(await pages.first().locator("svg text").textContent()),
  `第一页的图还是原来那张（viewBox ${firstSvgPath}）`,
);

// ---------------------------------------------------------------- 收尾：正文落到最后一块

openGateResolve();
await until(async () => (await frame.locator(".tp-send", { hasText: "发一句" }).count()) === 1, 5000, "答完按钮回来");
ok((await frame.locator(".lp-text").last().innerText()).includes("收尾一句"), "答完之后最后一块也在");
ok((await frame.locator(".lp-flag", { hasText: "中断了" }).count()) === 1, "没被打断的实现不会多出一个「中断了」");

// ---------------------------------------------------------------- 模型按钮：主站那扇真窗

const chipBefore = await frame.locator(".tp-chip").innerText();
ok(chipBefore === "默认模型", `还没挑过时按钮写着「默认模型」（${chipBefore}）`);
await frame.locator(".tp-chip").click();
ok(
  await until(async () => (await page.locator(".model-sheet").count()) === 1, 5000, "主站那扇模型窗"),
  "点模型按钮，弹的是主站那扇真的模型窗",
);
ok((await page.locator(".learning-back").count()) === 1, "学习台窗还开着（模型窗压在它上面，不是替换它）");
const iframeAlive = await page.locator(".learning-frame").evaluate((el) => Boolean(el.contentWindow));
ok(iframeAlive, "iframe 还活着（面板槽被换掉的话它会被拆掉）");

// 取消：什么都不改（底栏的「取消」要等草稿变了才出现，所以走标题栏那个「关闭」）。
await page.locator(".model-sheet .st-head__actions button", { hasText: "关闭" }).click();
ok(
  await until(async () => (await page.locator(".model-sheet").count()) === 0, 4000, "模型窗关掉"),
  "点「取消」把模型窗收起来",
);
await sleep(200);
ok((await frame.locator(".tp-chip").innerText()) === "默认模型", "取消之后按钮保持原值");
ok(state.settingsPosts.length === 0, "取消不写设置（一次都不许提交）");

// 选一个：写进设置，后面每一句都带着它。
await frame.locator(".tp-chip").click();
await until(async () => (await page.locator(".model-sheet").count()) === 1, 5000, "模型窗再开");
const row = page.locator(".model-sheet .pm-row", { hasText: "Kimi K3" });
await until(async () => (await row.count()) === 1, 5000, "模型目录里那一行");
await row.click();
await page.locator(".model-sheet .pm-foot-actions button.primary").click();
ok(await until(async () => state.settingsPosts.length === 1, 5000, "设置写进了桥"), "选完把模型写进了桥的设置");
ok(state.settingsPosts[0].model === "wb2api/kimi-k3", `存的是 provider/id（${state.settingsPosts[0].model}）`);
ok(
  state.settingsPosts[0].thinking === "high",
  `连思考档位一起存（${state.settingsPosts[0].thinking}＝这个模型的最高档，模型窗就是这么落的）`,
);
ok(
  await until(async () => (await frame.locator(".tp-chip").innerText()) === "kimi-k3", 4000, "按钮换成新模型"),
  "按钮就地换成新选的模型",
);
ok(await page.locator(".learning-back").evaluate((el) => el.contains(document.activeElement)), "关窗后焦点交回 iframe");

// 下一句带着它。
state.plan = { steps: [], gate: Promise.resolve(), full: JSON.stringify({ t: "text", md: "收到。" }) + "\n" };
await frame.locator("textarea.tp-input").fill("用新模型再说一句");
await frame.locator(".tp-send").click();
ok(await until(async () => state.asks.length >= 2, 5000, "第二句发出去"), "换完模型能接着问");
const lastAsk = state.asks[state.asks.length - 1];
ok(typeof lastAsk.ws === "string" && lastAsk.ws.length > 0, `提问带着工作区（${lastAsk.ws}）`);
ok(lastAsk.model === "wb2api/kimi-k3", `后面的提问带着新模型（${lastAsk.model}）`);
ok(lastAsk.thinking === "high", `也带着档位（${lastAsk.thinking}）`);

// ---------------------------------------------------------------- 停止：内容留着，标中断

let stopRelease = null;
state.plan = {
  steps: [{ frame: { delta: JSON.stringify({ t: "text", md: "说到一半就停。" }) + "\n" }, wait: 120 }],
  gate: new Promise((r) => {
    stopRelease = r;
  }),
  full: "",
  release: () => stopRelease?.(),
};
await frame.locator("textarea.tp-input").fill("停一下试试");
await frame.locator(".tp-send").click();
ok(
  await until(
    async () => (await frame.locator(".lp-text", { hasText: "说到一半就停" }).count()) === 1,
    5000,
    "半句出现",
  ),
  "停止之前，已经说的那半句在页面上",
);
await frame.locator(".tp-send", { hasText: "停止" }).click();
ok(
  await until(async () => (await frame.locator(".lp-flag", { hasText: "中断了" }).count()) === 2, 5000, "标了中断"),
  "点停止之后，那半句还在并标了「中断了」",
);
ok(
  (await frame.locator(".lp-text", { hasText: "说到一半就停" }).count()) === 1,
  "停下来不是把内容清掉（用户读的那句话还在）",
);
ok(state.stops.length === 1, "点停止会明着告诉桥（不是只掐本地这条流）");
state.plan = {
  steps: [],
  gate: Promise.resolve(),
  full: JSON.stringify({ t: "text", md: "接着问也行" }) + String.fromCharCode(10),
};
await frame.locator("textarea.tp-input").fill("停下来之后接着问");
await frame.locator(".tp-send").click();
ok(
  await until(
    async () => (await frame.locator(".ln-note.err", { hasText: "正在回答" }).count()) === 0,
    4000,
    "没有被 409 拒",
  ),
  "停下来之后能接着问（桥那边真的停了，不会被 409 挡回来）",
);
ok(
  await until(
    async () => (await frame.locator(".lp-text", { hasText: "接着问也行" }).count()) === 1,
    5000,
    "新的一句答上了",
  ),
  "停下之后新的一句照常出结果",
);

// ---------------------------------------------------------------- 一步步翻（#867）

const STEP_SVG =
  '<svg viewBox="0 0 200 100">' +
  '<g data-step="1" data-say="先有一个桶"><rect x="10" y="10" width="40" height="20" fill="var(--ink)"/></g>' +
  '<g data-step="2" data-say="再往里放键"><rect x="60" y="10" width="40" height="20" fill="var(--accent)"/></g>' +
  '<g data-step="3" data-say="冲突了就顺着链找"><rect x="110" y="10" width="40" height="20" fill="var(--r-causes)"/></g>' +
  "</svg>";
const BARE_SVG = '<svg viewBox="0 0 200 100"><rect x="10" y="10" width="40" height="20" fill="var(--ink)"/></svg>';

let stepRelease = null;
state.plan = {
  steps: [
    {
      frame: {
        delta:
          [
            JSON.stringify({
              t: "view",
              kind: "steps",
              title: "一步一页",
              alt: "三页",
              svg: STEP_SVG,
              steps: [{ say: "先有一个桶" }, { say: "再往里放键" }, { say: "冲突了就顺着链找" }],
            }),
            JSON.stringify({
              t: "view",
              kind: "steps",
              title: "没标页码",
              alt: "整张",
              svg: BARE_SVG,
              steps: [{ say: "整张" }],
            }),
          ].join(String.fromCharCode(10)) + String.fromCharCode(10),
      },
      wait: 80,
    },
  ],
  gate: new Promise((r) => {
    stepRelease = r;
  }),
  full: "",
};
await frame.locator("textarea.tp-input").fill("一步一步讲讲哈希表的插入");
await frame.locator(".tp-send").click();
await until(async () => (await frame.locator("[data-step]").count()) === 3, 8000, "三处标注");
ok((await frame.locator("[data-step]").count()) === 3, "带 data-step 的图按页走（不是整张）");

const fig = frame.locator(".lp-fig", { hasText: "一步一页" });
const inside = (sel) => fig.locator(sel);
ok((await inside("[data-step='1'].lp-new").count()) === 1, "第一页：第一处被点出来");
ok((await inside("[data-step='2'].lp-hide").count()) === 1, "第一页：后面的先藏着");
ok((await inside("[data-step='3'].lp-hide").count()) === 1, "第一页：第三处也藏着");
// 图里的那句话是这一页的说明，正文里不该再重复一遍。
const caption1 = await inside(".lp-say").innerText();
ok(caption1 === "先有一个桶", `这一页的说明就在图里（${caption1}）`);
ok((await frame.locator(".lp-text", { hasText: "先有一个桶" }).count()) === 0, "正文里没有把同一句话再说一遍");

// 打个记号：翻页之后还在 = 没有重画。
await inside("svg [data-step='1']").evaluate((el) => {
  el.dataset.marked = "keep";
});
await inside(".lp-pager").locator("button").nth(1).click(); // [0] 是「‹」
ok((await inside("[data-step='1'].lp-old").count()) === 1, "翻到第二页：刚才那处淡下去了");
ok((await inside("[data-step='2'].lp-new").count()) === 1, "翻到第二页：这一处被点出来");
ok(
  (await inside("[data-step='1']").evaluate((el) => el.dataset.marked)) === "keep",
  "翻页只切显隐（节点还是原来那个）",
);
ok((await inside(".lp-say").innerText()) === "再往里放键", "说明跟着换成了这一页那句");

// 键盘也能翻页。
await fig
  .locator("svg")
  .first()
  .evaluate((el) => el.closest("figure").focus());
await page.keyboard.press("ArrowRight");
ok((await inside("[data-step='3'].lp-new").count()) === 1, "键盘 → 翻到第三页");

// 一处标注都没有：降级成整张 + 一行原因。
const flat = frame.locator(".lp-fig", { hasText: "没标页码" });
ok((await flat.count()) === 1, "没标页码的那块还在（不是整块丢了）");
ok((await flat.locator(".lp-pager").count()) === 0, "没标页码就不摆翻页器");
const why = await flat.locator(".lp-note").innerText();
ok(/data-step/.test(why), `并写清为什么没有翻页（${why.slice(0, 40)}）`);
stepRelease();
await until(async () => (await frame.locator(".tp-send", { hasText: "发一句" }).count()) === 1, 6000, "答完");

// ---------------------------------------------------------------- 模型去查资料：之前那句作废

let resetRelease = null;
state.plan = {
  steps: [
    { frame: { delta: JSON.stringify({ t: "text", md: "我查一下资料。" }) + String.fromCharCode(10) }, wait: 150 },
    { frame: { status: "reset", reset: true }, wait: 150 },
    {
      frame: { delta: JSON.stringify({ t: "text", md: "查到了，重画这一句。" }) + String.fromCharCode(10) },
      wait: 100,
    },
  ],
  gate: new Promise((r) => {
    resetRelease = r;
  }),
  full: "",
};
await frame.locator("textarea.tp-input").fill("去查一下资料再答");
await frame.locator(".tp-send").click();
ok(
  await until(
    async () =>
      (
        await frame
          .locator(".lp-text")
          .last()
          .innerText()
          .catch(() => "")
      ).includes("重画这一句"),
    6000,
    "重置之后的新句子",
  ),
  "reset 之后的那句画出来了",
);
const lastTurn = await frame.locator(".lp-turn").last().innerText();
const flattened = lastTurn.split(String.fromCharCode(10)).join(" / ").slice(0, 60);
ok(!lastTurn.includes("我查一下资料"), `reset 之前那句作废了（${flattened}）`);
resetRelease();

// ---------------------------------------------------------------- 收尾

ok(errors.length === 0, `页面没有 JS 异常（${errors.join(" / ") || "无"}）`);
await browser.close();
wss.close();
for (const ws of clients) ws.terminate();
clients.clear();
server.closeAllConnections?.();
await Promise.race([new Promise((r) => server.close(r)), sleep(1500)]);
console.log(bad ? `\n${bad} 项不通过` : "\n全部通过");
process.exit(bad ? 1 : 0);
