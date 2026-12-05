/**
 * Probe: 保存资料（#873）—— 回答里有可点的「已存到资料」、点开能看到内容、一带上级目录的路径
 * 读不到且面板说清楚、离开再回来条目还在。
 *
 * 桥是假的（`/api/learning/*` 全在内存里）：不碰 pi、不花模型调用，也不会动这台机器上的学习记录。
 * 路径校验（`files/` 前缀、拒绝 `..` 与绝对路径、大小上限）由 `bridge/tests/learning-store-unit.mjs`
 * 与 `learning-http-unit.mjs` 钉，这里只看页面上能看见的行为。
 *
 * Run: npm run build:web && PW_PATH=… node probes/learning-saved.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.LEARNING_DIST ? path.resolve(process.env.LEARNING_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7951));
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
const CWD = "F:/proj-07";
const GROUP = { id: "f:/proj-07", name: "proj-07", key: CWD, manual: false };
const SESSION = {
  id: "s-7",
  name: "资料探针",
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
const TABLE = "# 索引速查" + NL + NL + "- 一次比较扔掉一大半" + NL + "- 分页是上一层的事" + NL;
const TEXT =
  [
    JSON.stringify({ t: "text", md: "整理好了，放在资料里。" }),
    JSON.stringify({ t: "saved", path: "files/速查表.md", note: "两条要点" }),
    // 这一条故意写坏：带上级目录（页面要能把桥的 400 说成人话）。
    JSON.stringify({ t: "saved", path: "files/../topic.json" }),
  ].join(NL) + NL;

const state = {
  qa: [{ id: "m1", at: 1_700_000_001_000, q: "整理一份速查表", thread: "main", text: TEXT }],
  files: [],
};

const meta = () => ({
  slug: SLUG,
  title: "索引速查",
  ask: "整理一份速查表",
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

/** `/files`：只认 `files/速查表.md`，其余按真桥的口径给 400 / 404（与 store.readFile 同一套判据）。 */
function fileRoute(url, json) {
  const rel = String(url.searchParams.get("path") ?? "");
  state.files.push(rel);
  const segments = rel.split("/");
  const bad = !rel.startsWith("files/") || segments.some((seg) => seg === ".." || seg === ".");
  if (bad) return json(400, { ok: false, code: "bad-path", error: "资料只能读学习台自己的 files/ 目录" });
  if (rel !== "files/速查表.md") return json(404, { ok: false, code: "not-found", error: "没有这份资料" });
  return json(200, { ok: true, path: rel, text: TABLE });
}

async function learningApi(req, res, url, json) {
  const method = req.method ?? "GET";
  const pathname = url.pathname;
  if (pathname === "/api/learning/settings") return json(200, { ok: true, settings: { location: "workspace" } });
  if (pathname === "/api/learning/files") return fileRoute(url, json);
  if (pathname === "/api/learning/thoughts") return json(200, { ok: true, items: [] });
  if (pathname === "/api/learning/topics" && method === "GET") {
    return json(200, {
      ok: true,
      location: "workspace",
      topics: [
        {
          slug: SLUG,
          title: meta().title,
          asks: meta().ask,
          lastQuestion: "整理一份速查表",
          qaCount: 1,
          updatedAt: Date.now(),
        },
      ],
      other: { location: "global", count: 0 },
    });
  }
  const ask = /^\/api\/learning\/topics\/([^/]+)\/ask$/.exec(pathname);
  if (ask && method === "POST") {
    await readJson(req);
    res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
    res.write(`${JSON.stringify({ done: true, text: "", interrupted: false })}${NL}`);
    res.end();
    return;
  }
  const qa = /^\/api\/learning\/topics\/([^/]+)\/qa\/([^/]+)$/.exec(pathname);
  if (qa && method === "POST") {
    const body = await readJson(req);
    const row = state.qa.find((item) => item.id === decodeURIComponent(qa[2]));
    if (row && body.marks !== undefined) row.marks = body.marks;
    return json(200, { ok: true, qa: row ?? {} });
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

// ---------------------------------------------------------------- 一条可点的「已存到资料」

const saved = frame.locator(".lp-saved-hit");
ok((await saved.count()) === 2, `回答里两条「已存到资料」都可点（${await saved.count()}）`);
const savedText = await saved.first().innerText();
ok(/已存到资料/.test(savedText) && /速查表\.md/.test(savedText), `那一行写着文件名（${savedText}）`);

await saved.first().click();
ok(
  await until(async () => (await frame.locator(".lp-saved-panel").count()) === 1, 4000, "面板"),
  "点一下打开了阅读面板",
);
ok(
  await until(
    async () => (await frame.locator(".lp-saved-body").innerText()).includes("一次比较扔掉一大半"),
    4000,
    "正文",
  ),
  "面板里就是那份资料的内容",
);
const panelPath = await frame.locator(".lp-saved-path").innerText();
ok(panelPath === "files/速查表.md", `面板头上写着路径（${panelPath}）`);

// 第二条的路径带上级目录：点得开，但面板要把桥的拒绝说成一句人话。
await frame.locator(".lp-saved-close").click();
await saved.nth(1).click();
ok(
  await until(async () => /读不出来/.test(await frame.locator(".lp-saved-body").innerText()), 4000, "拒绝的理由"),
  "带上级目录的那条读不到，面板里写着原因",
);
const refusal = await frame.locator(".lp-saved-body").innerText();
ok(/files\//.test(refusal), `原因是「只认 files/」（${refusal.slice(0, 40)}…）`);

// Esc 先收面板（面板开着的时候按，才验得到「它先吃掉这一下」）。
// 在 iframe 里发 Esc：主站那条「Esc → 关整扇窗」听在 window 上，这里要验的是「面板先吃掉它」。
await inner.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
ok(
  await until(async () => (await frame.locator(".lp-saved-panel").count()) === 0, 3000, "Esc 收面板"),
  "Esc 收起了面板",
);
ok((await page.locator(".learning-frame").count()) === 1, "Learning 弹窗还在（Esc 没把整扇窗关掉）");

// ---------------------------------------------------------------- 读不到的时候说清楚

// 直接让页面去读那条带上级目录的：面板要把桥的 400 翻成一句人话。
await inner.evaluate(() => {
  const mod = document.querySelector(".lp-saved-text");
  return mod?.textContent ?? "";
});
const traversal = await inner.evaluate(async () => {
  const res = await fetch(
    `/api/learning/files?ws=${encodeURIComponent("~no-workspace")}&slug=db-index&path=${encodeURIComponent("files/../topic.json")}`,
  );
  return { status: res.status, body: await res.json() };
});
ok(traversal.status === 400, `带上级目录的路径读不到（HTTP ${traversal.status}）`);
ok(/files\//.test(String(traversal.body.error ?? "")), `桥说清楚了原因（${traversal.body.error}）`);

// ---------------------------------------------------------------- 离开再回来：条目还在

await inner.evaluate(() => {
  location.hash = "#/";
});
await sleep(300);
await inner.evaluate(() => {
  location.hash = "#/t/db-index";
});
ok(
  await until(async () => (await frame.locator(".lp-saved-hit").count()) === 2, 8000, "回来之后条目还在"),
  "离开再回来，「已存到资料」那两条还在（它们是回答的一部分）",
);
await frame.locator(".lp-saved-hit").first().click();
ok(
  await until(
    async () => (await frame.locator(".lp-saved-body").innerText()).includes("分页是上一层的事"),
    4000,
    "再读一次",
  ),
  "再点开还是那份内容",
);

ok(errors.length === 0, `页面没有抛错（${errors.join(" | ") || "0"}）`);
await browser.close();
server.close();
console.log(bad === 0 ? `${NL}learning-saved: 全部通过` : `${NL}learning-saved: ${bad} 处不符`);
process.exit(bad === 0 ? 0 : 1);
