/**
 * Probe: Learning 列表页（#865）。
 *
 * 一条真链路：顶栏开窗 → iframe 里是列表页 → 写一句建台 → 跳进占位学习页 → 回列表 → 两下删除 →
 * 回收处恢复 → 切存储位置 → 只读看另一套根 → 桥不回话时说清原因。
 *
 * 桥是假的（`/api/learning/*` 全在内存里），只服务真构建产物；这样不用 pi、不花模型调用，也不会
 * 碰这台机器上真的学习记录。
 *
 * Run: npm run build:web && node probes/learning-list.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.LEARNING_DIST ? path.resolve(process.env.LEARNING_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7945));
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
const CWD = "F:/proj-01";
const GROUP = { id: "f:/proj-01", name: "proj-01", key: CWD, manual: false };
const SESSION = {
  id: "s-1",
  name: "学习台探针",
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

// ---------------------------------------------------------------- 假桥里的学习台

/** 两套根与真桥同形（`workspace` / `global`），软删也分根。 */
const state = {
  location: "workspace",
  topics: { workspace: [], global: [] },
  deleted: { workspace: [], global: [] },
  /** 让 `/api/learning/*` 装作桥挂了：页面必须说清原因，而不是白屏。 */
  broken: false,
};
let seq = 1;
const stamp = () => Date.now() + seq * 1000;

function createTopic(title) {
  const slug = `topic-${seq++}`;
  const row = { slug, title: title.slice(0, 120), asks: title, lastQuestion: null, qaCount: 0, updatedAt: stamp() };
  state.topics[state.location].push(row);
  return row;
}

function deleteTopic(location, slug) {
  const list = state.topics[location];
  const at = list.findIndex((t) => t.slug === slug);
  if (at < 0) return null;
  const [row] = list.splice(at, 1);
  const name = `${stamp()}-${slug}`;
  state.deleted[location].push({ name, slug, title: row.title, deletedAt: Date.now() });
  return name;
}

function restoreTopic(location, name) {
  const at = state.deleted[location].findIndex((d) => d.name === name);
  if (at < 0) return null;
  const [row] = state.deleted[location].splice(at, 1);
  state.topics[location].push({
    slug: row.slug,
    title: row.title,
    asks: row.title,
    lastQuestion: null,
    qaCount: 0,
    updatedAt: stamp(),
  });
  return row.slug;
}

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

/** `/api/learning/*` 的假实现：形状与 `bridge/src/learning/http.ts` 一致。 */
async function learningApi(req, url, json) {
  if (state.broken) return json(500, { ok: false, error: "桥自己出错了" });
  const asked = url.searchParams.get("location");
  const current = asked === "workspace" || asked === "global" ? asked : state.location;
  const other = current === "global" ? "workspace" : "global";
  const method = req.method ?? "GET";
  const pathname = url.pathname;

  if (pathname === "/api/learning/settings") return settingsApi(req, method, json);
  if (pathname === "/api/learning/topics") return topicsApi(req, method, current, other, json);
  if (pathname === "/api/learning/deleted" && method === "GET") {
    return json(200, { ok: true, items: state.deleted[current] });
  }
  if (pathname === "/api/learning/deleted/restore" && method === "POST") return restoreApi(req, current, json);

  const del = /^\/api\/learning\/topics\/([^/]+)\/delete$/.exec(pathname);
  if (del && method === "POST") {
    const name = deleteTopic(current, decodeURIComponent(del[1]));
    return name ? json(200, { ok: true, name }) : json(404, { ok: false, error: "没有这个学习台" });
  }
  const one = /^\/api\/learning\/topics\/([^/]+)$/.exec(pathname);
  if (one && method === "GET") return topicApi(decodeURIComponent(one[1]), current, json);
  return json(404, { ok: false, error: "no route" });
}

async function settingsApi(req, method, json) {
  if (method === "GET") return json(200, { ok: true, settings: { location: state.location } });
  if (method !== "POST") return json(404, { ok: false, error: "no route" });
  const body = await readJson(req);
  if (body.location === "workspace" || body.location === "global") state.location = body.location;
  return json(200, { ok: true, settings: { location: state.location } });
}

async function topicsApi(req, method, current, other, json) {
  if (method === "GET") {
    return json(200, {
      ok: true,
      location: current,
      topics: state.topics[current],
      other: { location: other, count: state.topics[other].length },
    });
  }
  if (method !== "POST") return json(404, { ok: false, error: "no route" });
  const body = await readJson(req);
  const topic = createTopic(String(body.title ?? ""));
  return json(200, { ok: true, topic: { slug: topic.slug, title: topic.title } });
}

async function restoreApi(req, current, json) {
  const body = await readJson(req);
  const slug = restoreTopic(current, String(body.name ?? ""));
  return slug ? json(200, { ok: true, slug }) : json(404, { ok: false, error: "回收处没有这一份" });
}

function topicApi(slug, current, json) {
  const row = state.topics[current].find((t) => t.slug === slug);
  if (!row) return json(404, { ok: false, error: "没有这个学习台" });
  return json(200, {
    ok: true,
    meta: { slug, title: row.title, ask: row.asks, createdAt: row.updatedAt, updatedAt: row.updatedAt },
    qa: [],
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname.startsWith("/api/learning")) {
    void learningApi(req, url, json);
    return;
  }
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/me") return json(200, ME);
  if (url.pathname === "/api/git") return json(200, { repo: null });
  // 桥的 serveStatic 对 `/learning` 的改写：不这么写就会给 index.html（聊天界面）。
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
// 字号钉在 100%：`#app` 挂着 `zoom: var(--ui-scale)`（这台机器默认 125%），Playwright 在
// 「zoom 子树 + iframe」里算鼠标落点会差一个倍率（页面自己的 `elementFromPoint` 是对的）。
// 这一条验的是列表页行为，不是 zoom 换算 —— 换算那一档归 `probes/viewport-*` 管。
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
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".topbar", { timeout: 15000 });
await sleep(500);
broadcast({ type: "ui", ui: uiPayload() });
await sleep(300);

// ---------------------------------------------------------------- 开窗

await page.click('.topbar [data-act="learning"]');
await until(async () => (await page.locator(".learning-frame").count()) === 1, 5000, "弹窗起来");
const frame = page.frameLocator(".learning-frame");
const input = frame.locator(".ln-input");
ok(await until(() => input.isVisible(), 8000, "列表页出现输入框"), "开窗后是列表页（有「想学什么？」）");
ok((await input.getAttribute("placeholder")) === "想学什么？", "输入框写着「想学什么？」");
const placeholder = frame.locator("p.ln-muted").first();
ok(
  await until(() => placeholder.textContent().then((t) => /还没有学习台/.test(t ?? "")), 4000, "空态"),
  "还没有学习台时说一句怎么开始",
);

// ---------------------------------------------------------------- 建台 → 跳进去 → 回来

await input.fill("数据库索引为什么快");
await frame.locator(".ln-go").click();
ok(
  await until(async () => /#\/t\//.test(await frame.locator("body").evaluate(() => location.hash)), 5000, "跳进学习页"),
  "建完就跳进学习页（地址变成 #/t/<slug>）",
);
const title = frame.locator(".ln-title").first();
ok(
  await until(() => title.textContent().then((t) => (t ?? "").includes("数据库索引为什么快")), 5000, "标题"),
  "学习页上有标题",
);

await frame.locator(".ln-head .ln-btn", { hasText: "返回" }).click();
ok(await until(async () => (await frame.locator(".ln-row").count()) === 1, 5000, "回到列表"), "返回列表后有一行");
const rowText = await frame.locator(".ln-row").first().innerText();
ok(rowText.includes("数据库索引为什么快"), `行上的标题是用户写的那句话（${rowText.replace(/\n/g, " / ")}）`);
ok(rowText.includes("0 个问答"), "行上写着几个问答");

// ---------------------------------------------------------------- 两下删除 → 回收处 → 恢复

const firstRow = frame.locator(".ln-row").first();
await firstRow.locator("button", { hasText: "删除" }).click();
ok(
  await until(async () => (await firstRow.locator("button", { hasText: "删掉" }).count()) === 1, 3000, "第一下"),
  "点一下「删除」只是变成「删掉 / 取消」，还没删",
);
await firstRow.locator("button", { hasText: "取消" }).click();
ok(
  await until(async () => (await firstRow.locator("button", { hasText: "删除" }).count()) === 1, 3000, "取消"),
  "点「取消」退回未确认的样子",
);

await firstRow.locator("button", { hasText: "删除" }).click();
await firstRow.locator("button", { hasText: "删掉" }).click();
ok(
  await until(async () => (await frame.locator(".ln-row").count()) === 0, 5000, "删掉之后列表空了"),
  "第二下才真的删掉（列表里没了）",
);

await frame.locator(".ln-btn", { hasText: "回收处" }).click();
ok(
  await until(async () => (await frame.locator(".ln-row").count()) === 1, 5000, "回收处有一行"),
  "回收处里躺着刚删掉的那份",
);
await frame.locator(".ln-restore").first().click();
ok(
  await until(async () => (await frame.locator(".ln-row").count()) === 0, 5000, "回收处空了"),
  "点「恢复」之后回收处空了",
);
await frame.locator(".ln-btn", { hasText: "回到列表" }).click();
ok(await until(async () => (await frame.locator(".ln-row").count()) === 1, 5000, "列表回来了"), "恢复的那份回到列表里");

// ---------------------------------------------------------------- 切存储位置 → 另一份只读可见

await frame.locator(".ln-btn", { hasText: "存储位置" }).click();
await frame.locator('.ln-pop-item[data-location="global"]').click();
ok(
  await until(async () => (await frame.locator(".ln-row").count()) === 0, 5000, "切到全局之后列表是空的"),
  "切到「全局一份」之后看不到工作区那份",
);
const banner = await frame.locator(".ln-banner").innerText();
ok(/另有一份在「跟着工作区」，共 1 个学习台/.test(banner), `列表告诉你另一份在哪（${banner}）`);

await frame.locator("button", { hasText: "只读看一眼" }).click();
ok(
  await until(async () => (await frame.locator(".ln-row").count()) === 1, 5000, "只读看到另一份"),
  "只读能看到工作区那份",
);
const roBanner = await frame.locator(".ln-banner").innerText();
ok(/只看不改/.test(roBanner), `只读视图写着「只看不改」（${roBanner}）`);
ok((await frame.locator(".ln-row button", { hasText: "删除" }).count()) === 0, "只读视图里没有删除按钮");

// ---------------------------------------------------------------- 桥不回话：说清原因，不白屏

state.broken = true;
await frame.locator(".ln-btn", { hasText: "回收处" }).click();
ok(
  await until(async () => (await frame.locator(".ln-note.err").count()) === 1, 5000, "错误提示"),
  "桥回错误时页面上写着原因",
);
const errText = await frame.locator(".ln-note.err").innerText();
ok(/桥自己出错了/.test(errText), `错误文案用桥自己那句话（${errText}）`);
ok((await frame.locator(".ln-head").count()) === 1, "出错时列表页的骨架还在（重试点得到）");
state.broken = false;
await frame.locator(".ln-note.err button", { hasText: "再试一次" }).click();
ok(
  await until(async () => (await frame.locator(".ln-note.err").count()) === 0, 5000, "重试后恢复"),
  "桥回话之后「再试一次」把页面拉回来",
);

// ---------------------------------------------------------------- 桥整个不见了：连都连不上

// 先把活着的连接全掐掉：`closeAllConnections()` 不管 upgrade 过的 WebSocket，主页面那条 WS 留着
// 就会让 `server.close()` 永远等下去（探针会挂在最后一步）。所以先 terminate 客户端，再关 HTTP。
for (const ws of clients) ws.terminate();
clients.clear();
server.closeAllConnections?.();
await Promise.race([new Promise((r) => server.close(r)), sleep(1500)]);

// 用「开一个」这条路径撞上去 —— 它一定会发请求，结果要写在页面上（`.ln-notes`），
// 而不是白屏或一句英文的 `Failed to fetch`。
await input.fill("桥挂了也得说清楚");
await frame.locator(".ln-go").click();
ok(
  await until(
    async () =>
      /桥没有回话/.test(
        await frame
          .locator(".ln-notes")
          .innerText()
          .catch(() => ""),
      ),
    5000,
    "连不上时",
  ),
  "桥连不上时页面上写的是「桥没有回话」，不是白屏",
);

// ---------------------------------------------------------------- 收尾

ok(errors.length === 0, `页面没有 JS 异常（${errors.join(" / ") || "无"}）`);
await browser.close();
wss.close();
console.log(bad ? `\n${bad} 项不通过` : "\n全部通过");
process.exit(bad ? 1 : 0);
