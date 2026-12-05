/**
 * Probe: 三种关系图（#874）—— 层级树 / 关联 / 时序在真页面上画出来、越界那张只降级
 * （不连累同一条回答里的别的块）、窄窗不横滚、三套主题都读得清。
 *
 * 桥是假的（`/api/learning/*` 全在内存里）：不碰 pi、不花模型调用、不动这台机器上的学习记录。
 * 规则本身（哪种数据算越界、越界那句原因叫什么码）由 `web/tests/learning-views-unit.mjs` 钉，
 * 这里只看页面上**看得见**的行为。
 *
 * Run: npm run build:web && PW_PATH=… node probes/learning-views.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.LEARNING_DIST ? path.resolve(process.env.LEARNING_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7952));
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
const CWD = "F:/proj-08";
const GROUP = { id: "f:/proj-08", name: "proj-08", key: CWD, manual: false };
const SESSION = {
  id: "s-8",
  name: "关系图探针",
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

// ---------------------------------------------------------------- 假学习台

const SLUG = "db-index";

/** 六层：第 6 层还挂着孩子 —— 超出五层，整张降级。 */
function deepRoot() {
  let node = { name: "第 6 层", note: "太深了", children: [{ name: "第 7 层", note: "更深" }] };
  for (let i = 5; i >= 1; i -= 1) node = { name: `第 ${i} 层`, note: "一层套一层", children: [node] };
  return node;
}

const TEXT =
  [
    JSON.stringify({ t: "text", md: "索引是一张排好序的目录，下面是它的位置、它像什么、以及一次查询怎么走。" }),
    // 好好的树：根 + 两个孩子 + 一个孙子。
    JSON.stringify({
      t: "view",
      kind: "tree",
      title: "存储结构：谁包着谁",
      alt: "数据库里装着索引和日志，索引下面是一棵 B+ 树",
      root: {
        name: "数据库",
        note: "存东西的地方",
        children: [
          {
            name: "索引",
            note: "排好序的目录",
            children: [{ name: "B+ 树", note: "三层，矮胖", children: [] }],
          },
          { name: "日志", note: "先记下来再改", children: [] },
        ],
      },
    }),
    // 好好的关联图：一条白名单关系、一条对照、一条模型自己造的（照原样显示）。
    JSON.stringify({
      t: "view",
      kind: "web",
      title: "索引跟谁有关",
      alt: "索引是 B+ 树的例子，和全表扫描对照着看，还和说不清有关",
      center: { name: "索引" },
      links: [
        { name: "B+ 树", note: "索引长这样", rel: "instance-of" },
        { name: "全表扫描", note: "它省掉的那些事", rel: "contrast" },
        { name: "缓存", note: "关系没写对", rel: "说不清" },
      ],
    }),
    // 好好的时序：两个角色、两步。
    JSON.stringify({
      t: "view",
      kind: "flow",
      title: "一次查询怎么走",
      alt: "应用把查询交给数据库，数据库把结果交给应用",
      actors: [
        { id: "app", name: "应用" },
        { id: "db", name: "数据库" },
      ],
      steps: [
        { from: "app", to: "db", at: "第 1 步", title: "发一条查询", body: "带上索引那几列" },
        { from: "db", to: "app", at: "第 2 步", title: "回一串行号" },
      ],
    }),
    // 对比表：两样东西 × 两个方面 + 一句结论。
    JSON.stringify({
      t: "view",
      kind: "compare",
      title: "索引和全表扫描差在哪",
      alt: "两样东西逐项对比，结论是索引拿空间换比较次数",
      items: [{ name: "索引" }, { name: "全表扫描" }],
      rows: [
        { aspect: "一次比较", values: ["扔掉一大半", "一行都不扔"] },
        { aspect: "额外占的地方", values: ["一棵树", "没有"] },
      ],
      bottom: "索引是拿空间换比较次数。",
    }),
    // 一层套一层：三层，外层包内层。
    JSON.stringify({
      t: "view",
      kind: "layers",
      title: "一次查询套着几层",
      alt: "从应用一层层套到页",
      layers: [
        { name: "应用", note: "你写的那句 SQL" },
        { name: "存储引擎", note: "决定数据怎么放" },
        { name: "页", note: "磁盘和内存之间搬东西的最小单位" },
      ],
    }),
    // 实物片段：30 行代码，第 29 行被截掉，但它的批注要照抄出来。
    JSON.stringify({
      t: "view",
      kind: "instance",
      title: "这种情况索引用不上",
      alt: "两段 SQL，第二段在列上做了函数运算，索引用不上",
      lang: "sql",
      code: Array.from({ length: 30 }, (_, i) => `  select col_${i + 1} from t where a = ${i + 1};`).join(NL),
      marks: [
        { line: 2, note: "这一句能走索引" },
        { line: 29, note: "这一行被截掉了，批注也要在" },
      ],
    }),
    // 「标签 - 值」那张表（没有代码的时候）。
    JSON.stringify({
      t: "view",
      kind: "instance",
      title: "这台机器上的数",
      rows: [
        { label: "端口", value: "17864" },
        { label: "口令", value: "test" },
      ],
    }),
    // 时间线：三件事。
    JSON.stringify({
      t: "view",
      kind: "timeline",
      title: "索引是怎么长出来的",
      events: [
        { at: "一开始", title: "全表扫描", body: "一行一行比，谁也快不了" },
        { at: "后来", title: "排好序的目录", body: "二分查找，少比一大半" },
        { at: "再后来", title: "B+ 树", body: "三层就能定位一行" },
      ],
    }),
    // 按比例：三个数量级。
    JSON.stringify({
      t: "view",
      kind: "scale",
      title: "三种读差几个数量级",
      items: [
        { name: "内存读（纳秒）", value: 100 },
        { name: "磁盘读（微秒）", value: 4000 },
        { name: "网络往返（毫秒）", value: 100000 },
      ],
    }),
    // 因果链：三环，两段之间各一支向下的箭头。
    JSON.stringify({
      t: "view",
      kind: "cause",
      title: "为什么索引快",
      alt: "三环相扣：先排好序、再少比几轮、最终少读很多行",
      chain: [
        { name: "目录排好序了", note: "按大小排好，不用一个个看" },
        "比到一半就能停",
        { name: "少读很多行", note: "比较次数掉下来" },
      ],
    }),
    // 比喻：像的地方 + 哪里不像（两半都得在）。
    JSON.stringify({
      t: "view",
      kind: "analogy",
      title: "索引就像字典的目录",
      alt: "索引像字典目录，但字典目录只给页码，索引还要自己判断这一行符不符合条件",
      pairs: [
        { left: "索引", right: "字典的目录" },
        { left: "全表扫描", right: "一页页翻" },
      ],
      breaks: "字典的目录只指向页码；索引还要自己判断这行符不符合条件。",
    }),
    // 公式：katex 排版 + 每个符号一句 + 一句大白话。
    JSON.stringify({
      t: "view",
      kind: "formula",
      title: "一页能装多少行，能省多少比较",
      alt: "T 等于 1 减 N 分之一，N 是一页能装的次数",
      tex: "T = 1 - \\frac{1}{N}",
      parts: [
        { sym: "T", means: "省下的比较次数（读得有多快）" },
        { sym: "N", means: "这一页能装几行" },
      ],
      read: "一页能装 N 行，那么最多比 N 次就找到，省下的是 1 减掉它的倒数。",
    }),
    // 比喻只讲了像的一半 → 拒绝画。
    JSON.stringify({
      t: "view",
      kind: "analogy",
      title: "只讲像的那一半",
      pairs: [{ left: "索引", right: "目录" }],
    }),
    // 公式没写大白话读法 → 拒绝画。
    JSON.stringify({
      t: "view",
      kind: "formula",
      title: "没写怎么读的那句公式",
      tex: "x = 1",
      parts: [{ sym: "x", means: "那个未知数" }],
    }),
    // 越界：对比表的行列对不齐 → 只降级这一张。
    JSON.stringify({
      t: "view",
      kind: "compare",
      title: "对不齐的那张表",
      items: [{ name: "索引" }, { name: "全表扫描" }],
      rows: [{ aspect: "一次比较", values: ["扔掉一大半"] }],
    }),
    // 越界：按比例的数值读不出来 → 只降级这一张。
    JSON.stringify({
      t: "view",
      kind: "scale",
      title: "数值写坏的那张",
      items: [
        { name: "内存读", value: 1 },
        { name: "磁盘读", value: "很快" },
      ],
    }),
    // 越界：层级太深 → 只降级这一张。
    JSON.stringify({ t: "view", kind: "tree", title: "太深的那棵树", root: deepRoot() }),
    // 越界：引用了不存在的角色 → 只降级这一张。
    JSON.stringify({
      t: "view",
      kind: "flow",
      title: "引用了不存在的角色",
      actors: [{ id: "app", name: "应用" }],
      steps: [{ from: "app", to: "cache", at: "第 1 步", title: "读缓存" }],
    }),
    JSON.stringify({ t: "text", md: "后面这段正文还在（降级的图不该把它一起吞掉）。" }),
  ].join(NL) + NL;

const state = {
  qaBySlug: {
    [SLUG]: [{ id: "m1", at: 1_700_000_001_000, q: "索引是什么", thread: "main", text: TEXT }],
    // 第二份学习台：只有一句正文，没有任何图 —— 用来验「没有公式就不下载 katex」。
    plain: [
      {
        id: "p1",
        at: 1_700_000_002_000,
        q: "索引是什么",
        thread: "main",
        text: JSON.stringify({ t: "text", md: "索引就是排好序的目录。" }),
      },
    ],
  },
};

const titleOf = (slug) => (slug === "plain" ? "没有公式的那份" : "关系图探针");
const meta = (slug = SLUG) => ({
  slug,
  title: titleOf(slug),
  ask: "索引是什么",
  draft: JSON.stringify({ t: "text", md: "底稿：索引是一张排好序的目录。" }) + NL,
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

async function learningApi(req, res, url, json) {
  const method = req.method ?? "GET";
  const pathname = url.pathname;
  if (pathname === "/api/learning/settings") return json(200, { ok: true, settings: { location: "workspace" } });
  if (pathname === "/api/learning/thoughts") return json(200, { ok: true, items: [] });
  if (pathname === "/api/learning/deleted") return json(200, { ok: true, items: [] });
  if (pathname === "/api/learning/topics" && method === "GET") {
    const topics = [SLUG, "plain"].map((slug) => ({
      slug,
      title: titleOf(slug),
      asks: "索引是什么",
      lastQuestion: "索引是什么",
      qaCount: 1,
      updatedAt: Date.now(),
    }));
    return json(200, { ok: true, location: "workspace", topics, other: { location: "global", count: 0 } });
  }
  const ask = /^\/api\/learning\/topics\/([^/]+)\/ask$/.exec(pathname);
  if (ask && method === "POST") {
    await readJson(req);
    res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
    res.write(`${JSON.stringify({ done: true, text: "", interrupted: false })}${NL}`);
    res.end();
    return;
  }
  const one = /^\/api\/learning\/topics\/([^/]+)$/.exec(pathname);
  if (one && method === "GET") {
    const slug = decodeURIComponent(one[1]);
    return json(200, { ok: true, meta: meta(slug), qa: state.qaBySlug[slug] ?? [], chains: [] });
  }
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
// 先记下 iframe 里所有请求：`katex`（连同它的样式与字体）只该在真有公式时才来。
const katexRequests = [];
page.on("request", (req) => {
  if (/katex/i.test(req.url())) katexRequests.push(req.url());
});

// 没有任何公式的那份学习台：一个 katex 字节都不下载（这是「关着的时候零痕迹」的一条）。
await inner.evaluate(() => {
  location.hash = "#/t/plain";
});
ok(
  await until(async () => (await frame.locator(".lp-text").count()) >= 1, 8000, "没有公式的那份"),
  "没有公式的那份也画得出来",
);
await sleep(600);
ok(katexRequests.length === 0, `没有公式的学习台不下载 katex（${katexRequests.length} 个请求）`);

await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
ok(
  await until(async () => (await frame.locator('figure[data-view="tree"]').count()) >= 1, 8000, "学习页"),
  "学习页画出来了",
);

// ---------------------------------------------------------------- 层级树

const tree = frame.locator('figure[data-view="tree"]').first();
ok((await tree.locator(".lp-fig-cap").innerText()) === "存储结构：谁包着谁", "树的标题画在图上");
const treeNames = await tree.locator(".lp-tree-name").allInnerTexts();
ok(
  JSON.stringify(treeNames) === JSON.stringify(["数据库", "索引", "B+ 树", "日志"]),
  `四个节点的名字都在、顺序是「根 → 子 → 孙」（${treeNames.join(" / ")}）`,
);
const treeNotes = await tree.locator(".lp-tree-note").allInnerTexts();
ok(treeNotes.includes("排好序的目录") && treeNotes.includes("三层，矮胖"), "每个节点都跟着一句大白话");
ok((await tree.locator(".lp-tree-node > .lp-tree-kids").count()) === 2, "两层缩进：根下一层、索引下再一层");

// ---------------------------------------------------------------- 关联

const web = frame.locator('figure[data-view="web"]').first();
ok((await web.locator(".lp-web-center").innerText()).includes("索引"), "关联图的中心那样东西写着名字");
const rels = await web.locator(".lp-web-rel").allInnerTexts();
ok(JSON.stringify(rels) === JSON.stringify(["例子", "对比", "说不清"]), `关系词念成人话（${rels.join(" / ")}）`);
ok(
  (await web.locator(".lp-web-rel").nth(2).innerText()) === "说不清",
  "不在白名单里的关系词照原样显示（不吞掉模型写的字）",
);
const webNames = await web.locator(".lp-web-name").allInnerTexts();
ok(webNames.length === 4 && webNames.includes("B+ 树") && webNames.includes("全表扫描"), "每条关系都挂着名字");

// ---------------------------------------------------------------- 时序

const flow = frame.locator('figure[data-view="flow"]').first();
ok((await flow.locator(".lp-flow-cast .lp-flow-actor").count()) === 2, "时序图先把两个角色认一遍");
const hands = await flow.locator(".lp-flow-hand").allInnerTexts();
ok(
  hands[0].includes("应用") && hands[0].includes("数据库"),
  `第一步是「应用 → 数据库」（${hands[0].replace(/\s+/g, " ")}）`,
);
ok((await flow.locator("svg.lp-arrow").count()) === 2, "两次交接各画了一支真箭头（不是 → 这个字）");
const ats = await flow.locator(".lp-flow-at").allInnerTexts();
ok(JSON.stringify(ats) === JSON.stringify(["第 1 步", "第 2 步"]), "先后写在每一行头上");
ok((await flow.locator(".lp-flow-title").nth(1).innerText()) === "回一串行号", "第二步的标题也在");

// ---------------------------------------------------------------- 越界只降级那一张

const deep = frame.locator('figure[data-view="view-bad"][data-why="too-deep"]');
ok((await deep.count()) === 1, "层级太深的那一张降级了");
ok(/层级太深了/.test(await deep.innerText()), `降级那一行说清了原因（${(await deep.innerText()).trim()}）`);
ok((await deep.locator("svg").count()) === 0, "降级的那张没有画半张残图");
const ghost = frame.locator('figure[data-view="view-bad"][data-why="unknown-actor"]');
ok((await ghost.count()) === 1, "引用不存在的角色那张也降级了");
ok(/cache/.test(await ghost.innerText()), "降级那一行写出了是哪个 id 找不到");
ok((await frame.locator(".lp-tree").count()) === 1, "降级的树不影响别处那张好好的树");
ok(/后面这段正文还在/.test(await frame.locator(".lp-text").last().innerText()), "降级也不吞掉后面的正文");

// ---------------------------------------------------------------- 对比 / 层 / 片段 / 时间线 / 按比例（#875）

const cmp = frame.locator('figure[data-view="compare"]').first();
const cmpNames = await cmp.locator(".lp-cmp-name").allInnerTexts();
ok(
  JSON.stringify(cmpNames) === JSON.stringify(["索引", "全表扫描"]),
  `对比表的列头是每样东西（${cmpNames.join(" | ")}）`,
);
const aspects = await cmp.locator(".lp-cmp-aspect").allInnerTexts();
ok(JSON.stringify(aspects) === JSON.stringify(["一次比较", "额外占的地方"]), "每行开头是「比哪个方面」");
ok((await cmp.locator(".lp-cmp-value").nth(1).innerText()) === "一行都不扔", "单元格按列对齐（第二样东西的第二格）");
ok((await cmp.locator("table").count()) === 1, "对比用的是真表格（读屏拿得到行列关系）");
ok((await cmp.locator(".lp-cmp-bottom").innerText()).includes("拿空间换比较次数"), "结论写在表下面");

const layers = frame.locator('figure[data-view="layers"]').first();
ok((await layers.locator(".lp-layer").count()) === 3, "一层套一层：三层都在");
ok((await layers.locator(".lp-layer .lp-layer").count()) === 2, "盒子是真嵌套（外层的框包着内层）");
ok((await layers.locator('[data-outer="0"] .lp-layer-name').innerText()) === "页", "最里面那层是「页」");

const inst = frame.locator('figure[data-view="instance"]').first();
ok(
  (await inst.locator(".lp-inst-line").count()) === 24,
  `长代码截到 24 行（${await inst.locator(".lp-inst-line").count()} 行）`,
);
ok(/还有 6 行没显示/.test(await inst.locator(".lp-inst-more").innerText()), "说清还有几行没显示");
ok((await inst.locator(".lp-inst-line[data-marked]").count()) === 1, "要看的那一行加了底色");
const instNotes = await inst.locator(".lp-inst-note").allInnerTexts();
ok(instNotes.length === 2, `两条批注都在（${instNotes.length}）`);
ok(
  instNotes.some((note) => note.includes("第 29 行") && note.includes("被截掉了")),
  "被截掉那行的批注照抄出来了",
);
const kv = frame.locator('figure[data-view="instance"]').nth(1);
ok(
  (await kv.locator(".lp-kv").count()) === 1 && (await kv.locator(".lp-kv-label").first().innerText()) === "端口",
  "没有代码时可以给一张「标签-值」表",
);

const time = frame.locator('figure[data-view="timeline"]').first();
ok((await time.locator(".lp-time-item").count()) === 3, "时间线三件事都在");
const whenList = await time.locator(".lp-time-at").allInnerTexts();
ok(
  JSON.stringify(whenList) === JSON.stringify(["一开始", "后来", "再后来"]),
  `先后写在每一件事头上（${whenList.join(" → ")}）`,
);

const scale = frame.locator('figure[data-view="scale"]').first();
ok((await scale.locator(".lp-scale-row").count()) === 3, "按比例：三样东西三根条");
const widths = await scale.evaluate((node) =>
  [...node.querySelectorAll(".lp-scale-fill")].map((el) => ({
    px: el.getBoundingClientRect().width,
    style: el.style.width,
  })),
);
// 比例写在 style 上（像素会被亚像素四舍五入，0.1% 那根量出来只剩几位小数，拿它算比例会失真）。
const pct = widths.map((item) => Number(item.style.replace("%", "")));
ok(
  widths.every((item, i) => i === 0 || item.px > widths[i - 1].px),
  "条的长度随数值变大而变长",
);
ok(
  Math.abs(pct[1] / pct[0] - 40) < 0.5 && Math.abs(pct[2] / pct[0] - 1000) < 10,
  `条的长度就是数值比（40× / 1000× 实测 ${pct.map((value) => value.toFixed(2)).join(" / ")}%）`,
);
ok(widths[0].px > 0, `最细的那根也画得出来（${widths[0].px.toFixed(2)}px）`);

// ---------------------------------------------------------------- 因果链 / 比喻 / 公式（#876）

const cause = frame.locator('figure[data-view="cause"]').first();
ok(
  (await cause.locator(".lp-cause-link").count()) === 3,
  `因果链三环都在（${await cause.locator(".lp-cause-link").count()}）`,
);
ok((await cause.locator("svg.lp-arrow-down").count()) === 2, "环与环之间各一支向下的箭头（最后一环后面没有）");
const causeTitles = await cause.locator(".lp-cause-title").allInnerTexts();
ok(
  causeTitles[0] === "目录排好序了" && causeTitles[2] === "少读很多行",
  `三环顺序对得上（${causeTitles.join(" → ")}）`,
);

const ana = frame.locator('figure[data-view="analogy"]').first();
ok((await ana.locator(".lp-analogy-pair").count()) === 2, "比喻：像的地方一行一对");
ok((await ana.locator(".lp-analogy-pair .lp-arrow").count()) === 2, "每对中间一支箭头（不是 ～ 这种字）");
const anaBreaks = await ana.locator(".lp-analogy-break").allInnerTexts();
ok(anaBreaks.length === 1 && anaBreaks[0].includes("只指向页码"), "「哪里不像」单独写在虚线框里");

const fm = frame.locator('figure[data-view="formula"]').first();
ok(await until(async () => (await fm.locator(".katex").count()) >= 1, 5000, "katex 排版"), "公式由 katex 排出来了");
ok((await fm.locator(".lp-formula-plain").count()) === 0, "排出来了就不该退回纯文本");
ok((await fm.locator(".lp-formula-sym").allInnerTexts()).join() === "T,N", "每个符号都列了出来");
ok((await fm.locator(".lp-formula-means").count()) === 2, "每个符号都有一句解释");
ok(/省下的是 1 减掉它的倒数/.test(await fm.locator(".lp-formula-read").innerText()), "最后那句大白话读法也在");
ok(katexRequests.length > 0, `真有公式时才去下载 katex（${katexRequests.length} 个请求）`);

const noBreak = frame.locator('figure[data-view="view-bad"][data-why="no-breaks"]');
ok((await noBreak.count()) === 1 && /哪里不像/.test(await noBreak.innerText()), "只讲像的比喻被拒了，并说清缺哪一半");
const noRead = frame.locator('figure[data-view="view-bad"][data-why="no-read"]');
ok((await noRead.count()) === 1 && /大白话/.test(await noRead.innerText()), "没写大白话读法的公式也被拒了");

const skew = frame.locator('figure[data-view="view-bad"][data-why="misaligned"]');
ok((await skew.count()) === 1 && /对不齐/.test(await skew.innerText()), "行列对不齐的那张表降级了，并说清原因");
const dumb = frame.locator('figure[data-view="view-bad"][data-why="bad-value"]');
ok((await dumb.count()) === 1 && /磁盘读/.test(await dumb.innerText()), "数值写坏的那张降级了，并点名是哪一项");

// ---------------------------------------------------------------- 三套主题都读得清

/**
 * 对比度：名字 / 标题的颜色 vs 它背后那层底色（往上找到第一个不透明的背景）。
 * 3:1 是「大字与图形」的线，正文用 4.5:1 —— 这里全按 4.5 量（窄窗下字也不变大）。
 */
const contrastOf = () =>
  inner.evaluate(() => {
    const lum = (rgb) => {
      const [r, g, b] = rgb.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const parse = (text) => (text.match(/[\d.]+/g) ?? []).slice(0, 4).map(Number);
    const bgOf = (node) => {
      for (let n = node; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c.length >= 3 && (c.length === 3 || c[3] > 0.9)) return c.slice(0, 3);
      }
      return [255, 255, 255];
    };
    const out = {};
    const pick = {
      treeName: 'figure[data-view="tree"] .lp-tree-name',
      webName: 'figure[data-view="web"] .lp-web-name',
      flowTitle: 'figure[data-view="flow"] .lp-flow-title',
      flowActor: 'figure[data-view="flow"] .lp-flow-hand .lp-flow-actor',
      cmpName: 'figure[data-view="compare"] .lp-cmp-name',
      layerName: 'figure[data-view="layers"] .lp-layer-name',
      instSrc: 'figure[data-view="instance"] .lp-inst-src',
      timeTitle: 'figure[data-view="timeline"] .lp-time-title',
      scaleName: 'figure[data-view="scale"] .lp-scale-name',
      causeTitle: 'figure[data-view="cause"] .lp-cause-title',
      analogyLeft: 'figure[data-view="analogy"] .lp-analogy-left',
      formulaRead: 'figure[data-view="formula"] .lp-formula-read',
    };
    for (const [key, sel] of Object.entries(pick)) {
      const node = document.querySelector(sel);
      if (!node) {
        out[key] = 0;
        continue;
      }
      const fg = lum(parse(getComputedStyle(node).color).slice(0, 3));
      const bg = lum(bgOf(node));
      out[key] = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    }
    // 那根竖线必须是主题的 `--line`：拿一个临时元素把变量解析出来对一下。
    const probe = document.createElement("div");
    probe.style.borderLeft = "1px solid var(--line)";
    document.body.append(probe);
    const line = getComputedStyle(probe).borderLeftColor;
    probe.remove();
    const kids = document.querySelector('figure[data-view="tree"] .lp-tree-node > .lp-tree-kids');
    out.lineMatches = getComputedStyle(kids).borderLeftColor === line;
    out.radius = getComputedStyle(document.querySelector('figure[data-view="web"] .lp-web-center')).borderRadius;
    return out;
  });

for (const theme of ["mac-light", "mac-dark", "mac-midnight"]) {
  await inner.evaluate((name) => {
    document.documentElement.dataset.theme = name;
    document.documentElement.style.colorScheme = name === "mac-light" ? "light" : "dark";
  }, theme);
  await sleep(150);
  const got = await contrastOf();
  const worst = Math.min(...Object.values(got).filter((value) => typeof value === "number"));
  const measured = Object.values(got).filter((value) => typeof value === "number").length;
  ok(worst >= 4.5, `${theme} 下 ${measured} 处字对比度 ≥ 4.5:1（最低 ${worst.toFixed(2)}:1）`);
  ok(got.lineMatches, `${theme} 下的竖线用的是主题的 --line（不是写死的颜色）`);
  ok(got.radius === "8px", `${theme} 下圆角只用既有刻度（${got.radius}）`);
}
await inner.evaluate(() => {
  document.documentElement.dataset.theme = "mac-light";
  document.documentElement.style.colorScheme = "light";
});

// ---------------------------------------------------------------- 窄窗：不横滚

await page.setViewportSize({ width: 420, height: 820 });
await sleep(500);
const narrow = await inner.evaluate(() => {
  const doc = document.documentElement;
  const figs = [...document.querySelectorAll("figure[data-view]")];
  return {
    overflow: doc.scrollWidth - doc.clientWidth,
    wide: figs.filter((fig) => fig.scrollWidth > fig.clientWidth + 1).length,
    figures: figs.length,
    root:
      (document.querySelector("#learning-root")?.scrollWidth ?? 0) -
      (document.querySelector("#learning-root")?.clientWidth ?? 0),
  };
});
ok(narrow.overflow <= 1, `窄窗（420px）下页面自己没有横向滚动（溢出 ${narrow.overflow}px）`);
ok(narrow.wide === 0, `没有一张图撑着横向滚（${narrow.figures} 张，${narrow.wide} 张溢出）`);
ok(narrow.root <= 1, `学习台这一列也没被图撑宽（溢出 ${narrow.root}px）`);

// ---------------------------------------------------------------- katex 加载失败：退回纯文本，不白屏

const offline = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 900 } });
// 把 katex 的 chunk 与字体一起掐掉：模拟「网断了 / 依赖没加载上」。
await offline.route("**/*katex*", (route) => route.abort());
await offline.route("**/*.woff2", (route) => route.abort());
const page2 = await offline.newPage();
await page2.goto(BASE + "/", { waitUntil: "domcontentloaded" });
await until(
  async () => (await page2.locator('.topbar [data-act="learning"]').count()) === 1,
  12000,
  "离线时顶栏还有 Learning 那颗",
);
await page2.click('.topbar [data-act="learning"]');
await until(async () => (await page2.locator(".learning-frame").count()) === 1, 6000, "离线时学习台弹窗也要起来");
const frame2 = page2.frameLocator(".learning-frame");
const inner2 = await (await page2.locator(".learning-frame").elementHandle()).contentFrame();
await inner2.evaluate(() => {
  location.hash = "#/t/db-index";
});
ok(
  await until(async () => (await frame2.locator(".lp-formula-plain").count()) === 1, 12000, "纯文本兜底"),
  "katex 加载失败时公式退回纯文本",
);
ok(/(1 -|frac)/.test(await frame2.locator(".lp-formula-plain").innerText()), "纯文本里就是模型写的 TeX 原文");
ok(
  /排版没加载出来/.test(await frame2.locator('figure[data-view="formula"] .lp-note').innerText()),
  "并写清了为什么退回",
);
ok((await frame2.locator('figure[data-view="formula"] .katex').count()) === 0, "没有半张排坏的公式");
await offline.close();

ok(errors.length === 0, `页面没有抛错（${errors.join(" | ") || "0"}）`);
await browser.close();
server.close();
console.log(bad === 0 ? `${NL}learning-views: 全部通过` : `${NL}learning-views: ${bad} 处不符`);
process.exit(bad === 0 ? 0 : 1);
