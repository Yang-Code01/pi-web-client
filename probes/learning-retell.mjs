/**
 * Probe: 复述与思维模型（#871）—— 看不到原回答、两张图的约定传到模型、全对时不硬找错、
 * 书签收进列表页并能取消、复述页里还能标黄与追问。
 *
 * 桥是假的（`/api/learning/*` 全在内存里）：不碰 pi、不花模型调用，也不会动这台机器上的学习记录。
 * 「kept 取块」那套规则由 `web/tests/learning-thoughts-unit.mjs` 在纯函数那层钉，这里只看真页面。
 *
 * Run: npm run build:web && PW_PATH=… node probes/learning-retell.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.LEARNING_DIST ? path.resolve(process.env.LEARNING_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7950));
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
const CWD = "F:/proj-06";
const GROUP = { id: "f:/proj-06", name: "proj-06", key: CWD, manual: false };
const SESSION = {
  id: "s-6",
  name: "复述探针",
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
const BODY = "索引之所以快，是因为它跳过了大部分行：先看大范围，再看小范围。";
const SOURCE_Q = "索引为什么快";
/** 模型写的那两张图（复述这一轮）：错的标红、漏的画虚线空框、改过的地方黄圈。 */
const SVG_WRONG =
  '<svg viewBox="0 0 480 240"><rect x="20" y="20" width="140" height="60" rx="4" fill="none" stroke="var(--bad)" stroke-width="2"/>' +
  '<text x="24" y="56" fill="var(--bad)" font-size="13">这里讲错了：比较一次跳一半，不是全扫</text>' +
  '<rect x="200" y="20" width="140" height="60" rx="4" fill="none" stroke="var(--ink-2)" stroke-dasharray="6 6"/>' +
  '<text x="204" y="56" fill="var(--ink-2)" font-size="13">漏掉了：分页</text></svg>';
const SVG_FIXED =
  '<svg viewBox="0 0 480 240"><circle cx="90" cy="50" r="56" fill="none" stroke="var(--marker)" stroke-width="3"/>' +
  '<text x="40" y="54" fill="var(--ink)" font-size="13">比较一次跳一半</text>' +
  '<text x="210" y="54" fill="var(--ink)" font-size="13">加上了分页</text></svg>';
const RETELL_TWO =
  [
    JSON.stringify({ t: "view", kind: "draw", title: "你讲的模型", alt: "照你的说法画的", svg: SVG_WRONG }),
    JSON.stringify({ t: "view", kind: "draw", title: "改过来的模型", alt: "改过的地方画了黄圈", svg: SVG_FIXED }),
    JSON.stringify({ t: "text", md: "你讲对了「跳过」，漏掉了分页；错的是一次的跨度。" }),
  ].join(NL) + NL;
const RETELL_ONE =
  [
    JSON.stringify({
      t: "view",
      kind: "draw",
      title: "你讲的模型",
      alt: "全对",
      svg: '<svg viewBox="0 0 480 240"><text x="20" y="40" fill="var(--ink)" font-size="13">跳过、分页、比较</text></svg>',
    }),
    JSON.stringify({ t: "text", md: "你讲到了：跳过的原因、分页、比较的方向 —— 都对了。" }),
  ].join(NL) + NL;

const state = {
  qa: [
    {
      id: "m1",
      at: 1_700_000_001_000,
      q: SOURCE_Q,
      thread: "main",
      text: JSON.stringify({ t: "text", md: BODY }) + NL,
    },
  ],
  asks: [],
  posts: [],
  seq: 0,
};

const meta = () => ({
  slug: SLUG,
  title: "索引为什么快",
  ask: SOURCE_Q,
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

const ndjson = (res, frame) => res.write(`${JSON.stringify(frame)}${NL}`);

/** `/ask`：复述那一轮按剧本回（用户说「全对」就回一张），别的回一句普通回答。 */
async function askRoute(req, res) {
  const body = await readJson(req);
  state.asks.push(body);
  const thread = body.thread || "main";
  const isRetell = thread.startsWith("retell-");
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
  res.flushHeaders?.();
  const allRight = String(body.q ?? "").includes("全对");
  const text = !isRetell
    ? JSON.stringify({ t: "text", md: "它跳过了大部分行。" }) + NL
    : allRight
      ? RETELL_ONE
      : RETELL_TWO;
  ndjson(res, { delta: text });
  const id = `qa-${++state.seq}`;
  state.qa.push({ id, at: Date.now(), q: String(body.q ?? ""), thread, text });
  ndjson(res, { done: true, text, interrupted: false, id });
  res.end();
}

/** `/qa/<id>`：三项各记各的（与真桥同一个口径）。 */
function patchQa(id, body) {
  const row = state.qa.find((item) => item.id === id);
  if (!row) return null;
  if (body.color !== undefined) {
    if (body.color === null) delete row.color;
    else row.color = body.color;
  }
  if (body.marks !== undefined) row.marks = body.marks;
  if (body.qmarks !== undefined) row.qmarks = body.qmarks;
  if (body.kept !== undefined) row.kept = body.kept;
  return row;
}

async function learningApi(req, res, url, json) {
  const method = req.method ?? "GET";
  const pathname = url.pathname;
  if (pathname === "/api/learning/settings") return json(200, { ok: true, settings: { location: "workspace" } });
  if (pathname === "/api/learning/thoughts") {
    const items = state.qa
      .filter((row) => Array.isArray(row.kept) && row.kept.length && typeof row.text === "string")
      .sort((a, b) => b.at - a.at)
      .map((row) => ({ slug: SLUG, title: meta().title, qaId: row.id, at: row.at, kept: row.kept, text: row.text }));
    return json(200, { ok: true, items });
  }
  if (pathname === "/api/learning/topics" && method === "GET") {
    const turns = state.qa.filter((row) => !String(row.thread).startsWith("retell-"));
    return json(200, {
      ok: true,
      location: "workspace",
      topics: [
        {
          slug: SLUG,
          title: meta().title,
          asks: meta().ask,
          lastQuestion: turns.at(-1)?.q ?? null,
          qaCount: turns.length,
          updatedAt: Date.now(),
        },
      ],
      other: { location: "global", count: 0 },
    });
  }
  const ask = /^\/api\/learning\/topics\/([^/]+)\/ask$/.exec(pathname);
  if (ask && method === "POST") return askRoute(req, res);
  const qa = /^\/api\/learning\/topics\/([^/]+)\/qa\/([^/]+)$/.exec(pathname);
  if (qa && method === "POST") {
    const body = await readJson(req);
    state.posts.push({ id: decodeURIComponent(qa[2]), body });
    const row = patchQa(decodeURIComponent(qa[2]), body);
    if (!row) return json(404, { ok: false, error: "没有这条问答" });
    return json(200, { ok: true, qa: row });
  }
  const one = /^\/api\/learning\/topics\/([^/]+)$/.exec(pathname);
  if (one && method === "GET") return json(200, { ok: true, meta: meta(), qa: state.qa, chains: [] });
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
ok(await until(async () => (await frame.locator('[data-qa="m1"]').count()) === 1, 8000, "学习页"), "学习页画出来了");

// ---------------------------------------------------------------- 入口：回答右上角那颗「复述」

ok((await frame.locator(".lp-retell").count()) === 1, "回答右上角有一颗「复述」");
await frame.locator(".lp-retell").click();
ok(
  await until(async () => (await inner.evaluate(() => location.hash)).includes("/r/"), 4000, "进复述页"),
  "点复述进了单独一页",
);
ok(
  await until(async () => (await frame.locator(".rl-question").count()) === 1, 5000, "复述页骨架"),
  "复述页上有「你刚才问的」那一行",
);
const askLine = await frame.locator(".rl-question").innerText();
ok(askLine.includes(SOURCE_Q), `那一行写的是问题，不是回答（${askLine}）`);

// 看不到原回答：页面里没有那条回答的正文（连一块文字都没有）。
const bodySeen = await inner.evaluate((body) => document.body.innerText.includes(body), BODY);
ok(!bodySeen, "复述页上看不到原回答的正文");

// ---------------------------------------------------------------- 讲一遍：两张图与标记约定

await frame.locator(".rl-input").fill("它跳过大部分行，因为它是排好序的。");
await frame.locator(".rl-send, .tp-send").first().click();
ok(
  await until(async () => state.asks.some((body) => String(body.thread ?? "").startsWith("retell-")), 6000, "复述请求"),
  "复述那一轮发出去了",
);
const ask = state.asks.find((body) => String(body.thread ?? "").startsWith("retell-")) ?? {};
ok(ask.thread === "retell-m1", `走的是这条问答的复述线程（${ask.thread}）`);
ok(String(ask.prompt ?? "").includes(BODY), "提示词里带上了原文（模型要拿它对账）");
ok(String(ask.prompt ?? "").includes("它跳过大部分行，因为它是排好序的。"), "提示词里带上了用户的复述");
ok(/复述/.test(String(ask.prompt ?? "")), "提示词说明了这一轮是复述");
ok(
  await until(async () => (await frame.locator(".lp-fig").count()) === 2, 8000, "两张图"),
  "画出了两张图（你讲的模型 / 改过来的模型）",
);
const caps = await frame.locator(".lp-fig-cap").allInnerTexts();
ok(caps.join(" / ") === "你讲的模型 / 改过来的模型", `两个标题（${caps.join(" / ")}）`);
const svg1 = await inner.evaluate(() => document.querySelectorAll(".lp-fig svg")[0]?.outerHTML ?? "");
const svg2 = await inner.evaluate(() => document.querySelectorAll(".lp-fig svg")[1]?.outerHTML ?? "");
ok(/var\(--bad\)/.test(svg1), "「你讲的模型」里讲错的地方是 --bad（红）");
ok(/stroke-dasharray/.test(svg1), "漏掉的地方是虚线空框");
ok(/var\(--marker\)/.test(svg2), "「改过来的模型」里改动处是黄圈（--marker）");

// ---------------------------------------------------------------- 全对：只说讲到了什么，不硬找错

await frame.locator(".rl-input").fill("全对：跳过、分页、比较的方向都对");
await frame.locator(".rl-send, .tp-send").first().click();
ok(
  await until(async () => (await frame.locator(".lp-turn").count()) === 2, 10000, "第二次复述"),
  "第二次复述也画出来了",
);
const lastCaps = await inner.evaluate(() => {
  const turn = Array.from(document.querySelectorAll(".lp-turn")).at(-1);
  return Array.from(turn?.querySelectorAll(".lp-fig-cap") ?? []).map((node) => node.textContent);
});
ok(lastCaps.length === 1 && lastCaps[0].includes("你讲的模型"), `全对时只画一张（${lastCaps.join(" / ")}）`);
const lastText = await inner.evaluate(() => {
  const turn = Array.from(document.querySelectorAll(".lp-turn")).at(-1);
  return turn?.querySelector(".lp-text")?.textContent ?? "";
});
ok(/讲到了/.test(lastText), `并且只说讲到了哪些要点（${lastText}）`);

// ---------------------------------------------------------------- 书签：收进思维模型 → 列表页 → 取消

const firstKeep = frame.locator(".lp-keep").first();
ok((await frame.locator(".lp-keep").count()) >= 3, "每张图右上角都有书签");
await firstKeep.click();
ok(
  await until(
    async () => {
      const post = state.posts.find((item) => item.body.kept?.length);
      return Boolean(post);
    },
    5000,
    "收藏落盘",
  ),
  "点书签把那块图的序号存进了 kept",
);
const keptIndex = state.posts.find((item) => item.body.kept?.length)?.body.kept?.[0];
ok(Number.isInteger(keptIndex), `存的是块序号（${keptIndex}）`);
ok(
  await until(async () => (await frame.locator(".lp-keep.on").count()) === 1, 6000, "书签变「已收进」"),
  "回来之后那颗书签写着「已收进思维模型」",
);

await inner.evaluate(() => {
  location.hash = "#/";
});
ok(
  await until(async () => (await frame.locator(".ln-thoughts").count()) === 1, 8000, "思维模型那一格"),
  "列表页最下面出现了「思维模型」",
);
const thoughts = await frame.locator(".ln-thought-grid .ln-thought-fig").count();
ok(thoughts === 1, `收的那一张图在列表页上（${thoughts}）`);
const thoughtCap = await frame.locator(".ln-thought-cap").first().innerText();
ok(thoughtCap.includes("索引为什么快"), `那一格写着它出自哪个学习台（${thoughtCap}）`);
await frame.locator(".ln-thought-off").first().click();
ok(
  await until(async () => (await frame.locator(".ln-thought-fig").count()) === 0, 6000, "取消收藏"),
  "点「取消收藏」之后那一张没了",
);
ok(
  state.posts.some((item) => Array.isArray(item.body.kept) && item.body.kept.length === 0),
  "取消是把 kept 存成空数组",
);

// ---------------------------------------------------------------- 看原回答：跳回并闪一下

await inner.evaluate(() => {
  location.hash = "#/t/db-index/r/m1";
});
await until(async () => (await frame.locator(".rl-question").count()) === 1, 6000, "复述页");
await frame.locator(".ln-head .ln-btn", { hasText: "看原回答" }).click();
ok(
  await until(async () => (await inner.evaluate(() => location.hash)) === "#/t/db-index", 4000, "回学习页"),
  "「看原回答」回到了学习页",
);
ok(
  await until(
    async () =>
      (await inner.evaluate(
        () => document.querySelector('[data-qa="m1"]')?.closest(".lp-turn")?.classList.contains("flash") ?? false,
      )) === true,
    3000,
    "那一条闪一下",
  ),
  "回去之后那一条回答闪了一下",
);

// ---------------------------------------------------------------- 复述页和普通页一样：标黄 + 追问

await inner.evaluate(() => {
  location.hash = "#/t/db-index/r/m1";
});
await until(async () => (await frame.locator(".lp-mark, .lp-fig").count()) >= 1, 6000, "复述页内容");
// 先把这一条滚到中间：胶囊是 `position: fixed` 挂在选区下方，回答贴着视口底时会落到屏幕外；
// 而且滚动本身会收起胶囊（`scroll` → `hide()`），所以滚完要等一拍再选。
await inner.evaluate(() => {
  const root = Array.from(document.querySelectorAll("[data-qa]")).at(-1);
  root?.scrollIntoView({ block: "center" });
});
await sleep(350);
const picked = await inner.evaluate(() => {
  const root = Array.from(document.querySelectorAll("[data-qa]")).at(-1);
  if (!root) return null;
  const nodes = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) nodes.push(child);
      else if (child.nodeType === 1 && !child.hasAttribute("data-nosel")) walk(child);
    }
  };
  walk(root);
  const flat = nodes.map((n) => n.data).join("");
  if (!flat.trim()) return null;
  const at = 0;
  const end = Math.min(flat.length, 5);
  const point = (offset) => {
    let acc = 0;
    for (const node of nodes) {
      if (offset <= acc + node.data.length) return [node, offset - acc];
      acc += node.data.length;
    }
    return null;
  };
  const from = point(at);
  const to = point(end);
  if (!from || !to) return null;
  const range = document.createRange();
  range.setStart(from[0], from[1]);
  range.setEnd(to[0], to[1]);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  return { qa: root.dataset.qa, text: flat.slice(at, end) };
});
ok(!!picked, `复述页的正文也能选中（${picked?.text ?? ""}）`);
if (picked) {
  await until(async () => await frame.locator(".lp-pick").isVisible(), 3000, "胶囊");
  ok((await frame.locator('.lp-pick-btn[data-act="mark"]').isVisible()) === true, "复述页里也能标黄");
  // 追问那颗也在（点它会开右栏；这里先点标黄，胶囊点一下就收起）。
  ok((await frame.locator('.lp-pick-btn[data-act="ask"]').isVisible()) === true, "复述页里也能追问");
  await frame.locator('.lp-pick-btn[data-act="mark"]').click();
  ok(
    await until(async () => state.posts.some((item) => item.body.marks?.length), 5000, "标黄落盘"),
    "复述页里标的黄也存下去了",
  );
}

ok(errors.length === 0, `页面没有抛错（${errors.join(" | ") || "0"}）`);
await browser.close();
server.close();
console.log(bad === 0 ? `${NL}learning-retell: 全部通过` : `${NL}learning-retell: ${bad} 处不符`);
process.exit(bad === 0 ? 0 : 1);
