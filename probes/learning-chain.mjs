/**
 * Probe: 追问链（#868）—— 选中一段就冒出的入口、卡片里问、点划线、展开成整页、整页里再选中再问、
 * 两下删除与级联、回收处恢复、跨段落选区的锚点。
 *
 * 桥是假的（`/api/learning/*` 全在内存里 + 一条自己控制的 NDJSON 流）：不碰 pi、不花模型调用，
 * 也不会动这台机器上真的学习记录。真数据层（级联删 / 恢复的落盘）由
 * `bridge/tests/learning-store-unit.mjs` 与 `learning-http-unit.mjs` 钉，这里只看**页面上能看见的行为**。
 *
 * Run: npm run build:web && PW_PATH=… node probes/learning-chain.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.LEARNING_DIST ? path.resolve(process.env.LEARNING_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7947));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 页面脚本里拼换行：本文件是 `.mjs`，直接写 `\n` 在 heredoc 时代容易被写坏（交接里记过两次）。 */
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
const CWD = "F:/proj-03";
const GROUP = { id: "f:/proj-03", name: "proj-03", key: CWD, manual: false };
const SESSION = {
  id: "s-3",
  name: "追问链探针",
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
/** 主干那条回答：两段文字（跨段落选区的素材）。 */
const PARA_1 = "索引之所以快，是因为它跳过了大部分行。";
const PARA_2 = "就像查字典：知道字在哪儿，不用从头翻到尾。";
const MAIN_TEXT = [JSON.stringify({ t: "text", md: PARA_1 }), JSON.stringify({ t: "text", md: PARA_2 })].join(NL) + NL;
/** 追问链里的回答：短（提示词要求最多两句）。 */
const CHAIN_TEXT = JSON.stringify({ t: "text", md: "因为它只扫那一小段。" }) + NL;

const meta = () => ({
  slug: SLUG,
  title: "数据库索引为什么快",
  ask: "数据库索引为什么快",
  draft: "",
  createdAt: Date.now() - 60000,
  updatedAt: Date.now(),
});

const state = {
  /** 问答（一条一个对象，`thread` 与 `anchor` 跟真桥同一套字段）。 */
  qa: [{ id: "qa-1", at: Date.now() - 60000, q: "索引为什么快", thread: "main", text: MAIN_TEXT }],
  /** 追问链：`id` 就是 thread，`parent` 由锚点落在哪条问答上推出来（跟真桥一样，不另存一份）。 */
  chains: new Map(),
  deleted: [],
  asks: [],
  deletes: [],
  restores: [],
  seq: 1,
};

const threadOfQa = (id) => state.qa.find((row) => row.id === id)?.thread ?? "main";
const parentOfAnchor = (anchor) => {
  if (!anchor) return null;
  const thread = threadOfQa(anchor.qa);
  return thread === "main" ? null : thread;
};
const chainRows = () =>
  [...state.chains.values()].map((chain) => ({
    id: chain.id,
    at: chain.at,
    anchor: chain.anchor,
    parent: chain.parent,
    qaCount: chain.qa.length,
    lastQuestion: state.qa.filter((row) => row.thread === chain.id).at(-1)?.q ?? "",
  }));

/** 级联要挪走的链 id：它自己 + 一层层锚在它（或它的后代）上的链。 */
const cascadeOf = (chainId) => {
  const doomed = new Set([chainId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const chain of state.chains.values()) {
      if (doomed.has(chain.id) || !chain.parent || !doomed.has(chain.parent)) continue;
      doomed.add(chain.id);
      grew = true;
    }
  }
  return doomed;
};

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

/** `/ask`：先收参数，再把回答一段段写出去，最后落成一条问答（跟真桥同一个口径）。 */
async function askRoute(req, res) {
  const body = await readJson(req);
  state.asks.push(body);
  const thread = body.thread || "main";
  const isChain = thread !== "main";
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
  res.flushHeaders?.();
  const text = isChain ? CHAIN_TEXT : MAIN_TEXT;
  // 边收边画：切两段发。
  const half = Math.floor(text.length / 2);
  ndjson(res, { delta: text.slice(0, half) });
  await sleep(60);
  ndjson(res, { delta: text.slice(half) });
  const id = `qa-${++state.seq}`;
  const anchor = isChain && body.anchor ? body.anchor : undefined;
  state.qa.push({ id, at: Date.now(), q: String(body.q ?? ""), thread, text, ...(anchor ? { anchor } : {}) });
  if (isChain) {
    const known = state.chains.get(thread);
    if (!known)
      state.chains.set(thread, { id: thread, at: Date.now(), anchor, parent: parentOfAnchor(anchor), qa: [id] });
    else known.qa.push(id);
  }
  // 与真桥同一个口径：`done` 帧把落盘的 id 带回来（页面据此让刚答完的那一条当场能被选中）。
  ndjson(res, { done: true, text, interrupted: false, id });
  res.end();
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
          lastQuestion: "索引为什么快",
          qaCount: state.qa.length,
          updatedAt: Date.now(),
        },
      ],
      other: { location: "global", count: 0 },
    });
  }
  const ask = /^\/api\/learning\/topics\/([^/]+)\/ask$/.exec(pathname);
  if (ask && method === "POST") return askRoute(req, res);
  const del = /^\/api\/learning\/topics\/([^/]+)\/chains\/([^/]+)\/delete$/.exec(pathname);
  if (del && method === "POST") {
    const chainId = decodeURIComponent(del[2]);
    state.deletes.push(chainId);
    const doomed = cascadeOf(chainId);
    const moved = state.qa.filter((row) => doomed.has(row.thread));
    const at = state.chains.get(chainId)?.at ?? Date.now();
    state.deleted.unshift({
      name: `${Date.now()}-${chainId}.json`,
      chain: chainId,
      at,
      deletedAt: Date.now(),
      qa: moved,
      chains: [...doomed],
    });
    for (const id of doomed) state.chains.delete(id);
    state.qa = state.qa.filter((row) => !doomed.has(row.thread));
    return json(200, { ok: true, name: state.deleted[0].name, qa: moved.map((row) => row.id) });
  }
  const trash = /^\/api\/learning\/topics\/([^/]+)\/chains\/deleted$/.exec(pathname);
  if (trash && method === "GET") {
    return json(200, {
      ok: true,
      items: state.deleted.map((row) => ({
        name: row.name,
        chain: row.chain,
        at: row.at,
        deletedAt: row.deletedAt,
        qaCount: row.qa.length,
        lastQuestion: row.qa.at(-1)?.q ?? "",
      })),
    });
  }
  const back = /^\/api\/learning\/topics\/([^/]+)\/chains\/restore$/.exec(pathname);
  if (back && method === "POST") {
    const body = await readJson(req);
    const row = state.deleted.find((item) => item.name === body.name);
    state.restores.push(body.name);
    if (!row) return json(404, { ok: false, error: "回收处没有这一条" });
    state.deleted = state.deleted.filter((item) => item.name !== body.name);
    state.qa.push(...row.qa);
    for (const chainId of row.chains) {
      if (state.chains.has(chainId)) continue;
      const first = row.qa.find((qa) => qa.thread === chainId);
      state.chains.set(chainId, {
        id: chainId,
        at: first?.at ?? Date.now(),
        anchor: first?.anchor,
        parent: parentOfAnchor(first?.anchor),
        qa: [],
      });
    }
    return json(200, { ok: true, chain: row.chain, restored: row.qa.length, skipped: 0 });
  }
  const one = /^\/api\/learning\/topics\/([^/]+)$/.exec(pathname);
  if (one && method === "GET") {
    return json(200, { ok: true, meta: meta(), qa: state.qa, chains: chainRows() });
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
  await until(async () => (await frame.locator('[data-qa="qa-1"]').count()) === 1, 8000, "学习页与主干回答"),
  "学习页画出了主干那条回答",
);

// 刚答完的这一条也能当场被选中追问：桥把落盘的 id 带回来了，不必等刷新。
await frame.locator(".tp-input").fill("再用一句话讲");
await frame.locator(".tp-input").press("Enter");
ok(
  await until(
    async () => (await frame.locator('.lp-turn [data-qa]:not([data-qa="qa-1"])').count()) >= 1,
    8000,
    "新回答挂上了 data-qa",
  ),
  "刚答完的这一条也有 data-qa（能立刻选中追问）",
);

// ---------------------------------------------------------------- 选中一段 → 入口

/**
 * 在真实页面上拖选一段：按文字找偏移，造一个 Range，再补一次 `mouseup`（胶囊就是听这个事件）。
 * 返回这段文字的字符偏移与原文，供后面比对锚点。
 */
async function selectText(qaId, from, to) {
  return inner.evaluate(
    ({ qaId, from, to }) => {
      const root = document.querySelector(`[data-qa="${qaId}"]`);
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
      const at = flat.indexOf(from);
      // to 没找到时 indexOf 回 -1，end 会退化成 to.length - 1 —— 只判 end <= at 挡不住，会静默造出错位的 Range。
      const hit = at < 0 ? -1 : flat.indexOf(to, at);
      if (at < 0 || hit < at) return null;
      const end = hit + to.length;
      const point = (offset) => {
        let acc = 0;
        for (const node of nodes) {
          if (offset <= acc + node.data.length) return [node, offset - acc];
          acc += node.data.length;
        }
        return null;
      };
      const startPoint = point(at);
      const endPoint = point(end);
      if (!startPoint || !endPoint) return null;
      const range = document.createRange();
      range.setStart(startPoint[0], startPoint[1]);
      range.setEnd(endPoint[0], endPoint[1]);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
      return { start: at, end, text: flat.slice(at, end) };
    },
    { qaId, from, to },
  );
}

const picked = await selectText("qa-1", "大部分行", "不用从头翻");
ok(
  await until(async () => await frame.locator(".lp-pick").isVisible(), 3000, "追问入口"),
  "选中一段之后冒出了追问入口",
);
const pickedText = String(picked?.text ?? "");
ok(pickedText.includes("大部分行") && pickedText.includes("不用从头翻"), `选中的是跨段落那一整段（${pickedText}）`);

// 点它：先看「点击不丢选区」——mousedown 被拦下，选区还在（入口拿到的就是这段文字）。
await frame.locator('.lp-pick-btn[data-act="ask"]').click();
ok(
  await until(async () => (await frame.locator(".lp-card").count()) === 1, 3000, "卡片冒出来"),
  "点入口当场在旁边摆出一张卡片",
);
const quote = await frame.locator(".lp-card-quote").first().innerText();
ok(pickedText.startsWith("大部分行") && quote.length > 4, `卡片顶上引的是选中的那段（${quote}）`);
ok((await frame.locator(".lp-pick").isVisible()) === false, "点完之后入口自己收起来");

// ---------------------------------------------------------------- 卡片里问：短回答 + 对齐那段

await frame.locator(".lp-card textarea").fill("为什么说「跳过」？");
await frame.locator(".lp-card textarea").press("Enter");
ok(
  await until(async () => (await frame.locator(".lp-card .lp-text").count()) >= 1, 5000, "卡片里的回答"),
  "卡片里长出了回答",
);
const chainAsk = state.asks.find((body) => (body.thread ?? "main") !== "main") ?? {};
ok(String(chainAsk.thread ?? "").startsWith("c-"), `卡片里的提问走的是一条新链（thread=${chainAsk.thread}）`);
ok(chainAsk.anchor?.qa === "qa-1", "锚点落在那条主干回答上");
ok(
  Number(chainAsk.anchor?.start) === picked?.start && Number(chainAsk.anchor?.end) === picked?.end,
  `锚点偏移跟页面上选的一致（${chainAsk.anchor?.start}..${chainAsk.anchor?.end}）`,
);
ok(String(chainAsk.anchor?.text ?? "").includes("大部分行"), "锚点里存了选中的原文");
ok(/最多两句/.test(String(chainAsk.prompt ?? "")), "卡片里的提示词要求「最多两句」（比整页短是提示词争来的）");
const cardText = await frame.locator(".lp-card .lp-text").first().innerText();
ok(cardText.length < 40, `卡片里的回答短（${cardText.length} 字）`);

// 对齐：卡片紧挨着「它引用的那一块」后面。
const aligned = await inner.evaluate((needle) => {
  const card = document.querySelector(".lp-card");
  const root = document.querySelector('[data-qa="qa-1"]');
  if (!card || !root) return null;
  const blocks = Array.from(root.children).filter((node) => !node.hasAttribute("data-nosel"));
  const block = blocks.find((node) => node.textContent.includes(needle));
  if (!block) return null;
  const box = block.getBoundingClientRect();
  const at = card.getBoundingClientRect();
  return { blockTop: box.top, blockBottom: box.bottom, cardTop: at.top, cardInside: root.contains(card) };
}, "不用从头翻");
ok(aligned?.cardInside === true, "卡片长在那条回答里面（跟着那一段走，不是浮层）");
ok(
  !!aligned && aligned.cardTop >= aligned.blockTop - 2 && aligned.cardTop <= aligned.blockBottom + 60,
  `卡片对齐它引用的那一段（块 ${Math.round(aligned?.blockTop ?? 0)}..${Math.round(aligned?.blockBottom ?? 0)}，卡片 ${Math.round(aligned?.cardTop ?? 0)}）`,
);

// 答完之后页面重取一次：这条链从磁盘那边回来，卡片上多了「问过 1 轮」。
ok(
  await until(async () => (await frame.locator(".lp-card-meta").count()) === 1, 5000, "卡片重取之后带上轮数"),
  "答完重取：卡片上写着问过几轮",
);
ok(
  await until(async () => (await frame.locator(".lp-anchor").count()) >= 2, 5000, "点划线"),
  "被引用的那段文字变成了点划线（跨两段各一段）",
);
const anchorText = (await frame.locator(".lp-anchor").allInnerTexts()).join("");
ok(anchorText.replace(/\s+/g, "") === pickedText.replace(/\s+/g, ""), `点划线正好覆盖选中的那段（${anchorText}）`);

// 点划线点一下：打开它那张卡片并把输入框聚焦（不是跳到整页）。
await frame.locator(".lp-anchor").first().click();
const focused = await inner.evaluate(() => {
  const el = document.activeElement;
  return `${el?.tagName}.${el?.className} ${String(el?.outerHTML ?? "").slice(0, 80)}`;
});
ok(focused.includes("lp-card-input"), `点点划线打开卡片并聚焦输入框（${focused}）`);

// ---------------------------------------------------------------- 展开成一整页

await frame.locator(".lp-card .lp-card-btn", { hasText: "展开" }).first().click();
const chainId = String(chainAsk.thread ?? "");
ok(
  await until(async () => (await inner.evaluate(() => location.hash.includes("/c/"))) === true, 4000, "去整页"),
  "点展开去了那条链的整页",
);
ok((await inner.evaluate(() => location.hash)) === `#/t/db-index/c/${chainId}`, "地址记的是这条链（刷新也回得来）");
ok(
  await until(async () => (await frame.locator(".lp-turn [data-qa]").count()) === 1, 5000, "整页里的回答"),
  "整页里画出了这条链的问答",
);
// 链页上只有这一条回答：id 由页面按落盘那份给，别在探针里写死（主干那边又多问了一句，编号会挪）。
const chainQaId = String(await frame.locator(".lp-turn [data-qa]").first().getAttribute("data-qa"));
const fullText = await frame.locator(".lp-turn [data-qa] .lp-text").first().innerText();
ok(/只扫那一小段/.test(fullText), `整页里的回答是完整那条（${fullText}）`);

// ---------------------------------------------------------------- 整页里再选中再问：一层层挂下去

const nested = await selectText(chainQaId, "只扫那一小段", "只扫那一小段");
ok(!!nested, "整页里也能选中一段");
await until(async () => await frame.locator(".lp-pick").isVisible(), 3000, "整页里的追问入口");
await frame.locator('.lp-pick-btn[data-act="ask"]').click();
await frame.locator(".lp-card textarea").fill("那一段有多大？");
await frame.locator(".lp-card textarea").press("Enter");
ok(
  await until(
    async () => state.asks.filter((body) => (body.thread ?? "main") !== "main").length >= 2,
    5000,
    "第二层提问",
  ),
  "整页里又长出一条新链",
);
const nestedAsk = state.asks.filter((body) => (body.thread ?? "main") !== "main").at(-1) ?? {};
ok(nestedAsk.anchor?.qa === chainQaId, "第二层的锚点落在上一层链的问答上");
ok(nestedAsk.thread !== chainAsk.thread, "是一条新链（不是接在上一条里）");
await until(async () => state.chains.size >= 2, 5000, "两条链");
const childRow = chainRows().find((chain) => chain.id === nestedAsk.thread);
ok(childRow?.parent === chainId, `父链由锚点推出来（${childRow?.parent}）`);

// 回学习页：主干那条链的卡片还在，第二层挂在那条链自己的页里（不在主干页）。
await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
await until(async () => (await frame.locator(".lp-anchor").count()) >= 1, 5000, "回学习页");
ok((await frame.locator(".lp-card").count()) === 1, "主干页上只挂一张卡片（第二层属于链页）");
await inner.evaluate((id) => {
  location.hash = `#/t/db-index/c/${id}`;
}, chainId);
await until(async () => (await frame.locator(".lp-card-meta").count()) >= 1, 5000, "链页上的第二层卡片");
ok((await frame.locator(".lp-card").count()) === 1, "链页上挂着第二层那条链的卡片（一层层挂下去）");

// ---------------------------------------------------------------- 两下删除 + 级联 + 恢复

// 回主干页（上一段停在链页上）：主干那条链下面挂着第二层，删它应该一次把两条一起搬走。
await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
await until(async () => (await frame.locator(".lp-card").count()) === 1, 5000, "回主干页");
const delBtn = frame.locator(".lp-card .lp-card-btn", { hasText: "删除" }).first();
await delBtn.click();
ok(state.deletes.length === 0, "第一下不发请求（删不掉才点得回来）");
ok(
  (await frame.locator(".lp-card .lp-card-btn", { hasText: "真的删掉" }).count()) === 1,
  "第一下之后按钮问「真的删掉」",
);
await frame.locator(".lp-card .lp-card-btn", { hasText: "取消" }).click();
ok(
  (await frame.locator(".lp-card .lp-card-btn", { hasText: "真的删掉" }).count()) === 0 && state.deletes.length === 0,
  "点取消就回到原样（第二下之前什么都没发生）",
);

await frame.locator(".lp-card .lp-card-btn", { hasText: "删除" }).first().click();
await frame.locator(".lp-card .lp-card-btn", { hasText: "真的删掉" }).click();
ok(await until(async () => state.deletes.length === 1, 4000, "DELETE 发出去"), "第二下才真删");
ok(state.deletes[0] === chainId, "删的是那条链");
ok(
  state.deleted[0]?.chains.length === 2,
  `挂在它下面的链一起进回收处（${String(state.deleted[0]?.chains.join(" + "))}）`,
);
ok(await until(async () => (await frame.locator(".lp-card").count()) === 0, 4000, "卡片消失"), "两条链都不在页面上");
ok((await frame.locator(".lp-anchor").count()) === 0, "点划线也一起没了");

// 回收处：这一页的抽屉，能看到刚删的那条（两条合成一条），点恢复就一起回来。
await frame.locator(".ln-head .ln-btn", { hasText: "回收处" }).click();
ok(
  await until(async () => (await frame.locator(".ln-row").count()) === 1, 4000, "回收处那一行"),
  "回收处只多了一条（级联进来的合成一条）",
);
const trashRow = await frame.locator(".ln-row").first().innerText();
ok(/2 轮/.test(trashRow) && /删于/.test(trashRow), `回收处写着几轮、什么时候删的（${trashRow.split(NL).join(" / ")}）`);
await frame.locator(".ln-restore").first().click();
ok(await until(async () => state.restores.length === 1, 4000, "恢复"), "点恢复真的发了请求");
ok(await until(async () => (await frame.locator(".ln-row").count()) === 0, 4000, "回收处空了"), "恢复之后回收处空了");
await frame.locator(".ln-head .ln-btn", { hasText: "回到这一页" }).click();
ok(
  await until(async () => (await frame.locator(".lp-card").count()) === 1, 5000, "恢复回来的卡片"),
  "恢复之后卡片回到那一页（两条一起回来）",
);
ok((await frame.locator(".lp-anchor").count()) >= 1, "点划线也跟着回来了");

// 只删一层：去第二层那一页，头上那颗删除删的是它自己（不再级联）。
await inner.evaluate((id) => {
  location.hash = `#/t/db-index/c/${id}`;
}, nestedAsk.thread);
await until(async () => (await frame.locator(".ln-title").count()) === 1, 5000, "第二层那一页");
await frame.locator(".ln-head .ln-btn", { hasText: "删除" }).click();
ok(state.deletes.length === 1, "链页上的删除也要点两下");
await frame.locator(".ln-head .ln-btn", { hasText: "真的删掉" }).click();
ok(await until(async () => state.deletes.length === 2, 4000, "删第二层"), "链页上删掉了那一层");
ok(state.deleted[0].chains.length === 1, "只挪走它自己（下面没挂链）");
ok(
  await until(
    async () => (await inner.evaluate(() => location.hash)) === `#/t/db-index/c/${chainId}`,
    4000,
    "回到上一层",
  ),
  "删完回到上一层那一页（不是停在「不在了」）",
);
ok(
  await until(async () => (await frame.locator(".lp-card").count()) === 0, 4000, "上一层没有卡片了"),
  "第二层删掉之后，上一层那页上不再挂它",
);

// ---------------------------------------------------------------- 收尾

ok(errors.length === 0, `页面没有抛错（${errors.join(" | ") || "0"}）`);
await browser.close();
server.close();
console.log(bad === 0 ? `${NL}learning-chain: 全部通过` : `${NL}learning-chain: ${bad} 处不符`);
process.exit(bad === 0 ? 0 : 1);
