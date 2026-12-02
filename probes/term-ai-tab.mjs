/**
 * Probe: #815 — AI 用 term_run 开的命令在终端 dock 里是一个「AI」标签，但不打扰用户：
 * dock 收着时不弹出来、开着时不抢当前标签（焦点留在用户的 shell 上），顶栏终端按钮挂「AI n」计数；
 * 命令退出后标签留着并显示退出码，term.gone 时标签消失。
 *
 * 假 bridge 只说够用的 ws 协议；term.opened / term.exit / term.gone 由探针主动推。
 *
 * Run: node probes/term-ai-tab.mjs   (needs `npm run build:web` first)
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

const PORT = Number(process.env.PI_WEB_PORT ?? 7903);
const OUT = path.join(REPO, ".scratch/term-ai-tab/shots");
const BASE = `http://127.0.0.1:${PORT}`;
fs.rmSync(path.dirname(OUT), { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const assert = (cond, msg) => {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
    throw new Error(msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${what}`);
};

const MIME = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};
const CWD = "C:/ai/library/performance/library";
const SESSION = {
  id: "probe-sess",
  name: "AI终端探针",
  cwd: CWD,
  file: null,
  owned: false,
  origin: "disk",
  running: false,
  done: true,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "点一下管理员，看线上发的是什么",
};

const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
let sock = null;
const seen = [];

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  if (url.pathname === "/healthz") return res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
  if (url.pathname === "/api/login" && req.method === "POST") {
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax",
    });
    return res.end('{"ok":true}');
  }
  if (url.pathname === "/api/me") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(
      JSON.stringify({
        version: "probe",
        pi: "probe",
        public: false,
        tunnel: TUNNEL,
        pushKey: null,
        pushCount: 0,
        sessionsRoot: "probe",
      }),
    );
  }
  if (url.pathname === "/api/dirs") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ path: CWD, parent: null, dirs: [], files: [] }));
  }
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
  if (!(req.url ?? "").startsWith("/ws")) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

wss.on("connection", (ws) => {
  sock = ws;
  const send = (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
  ws.on("close", () => {
    if (sock === ws) sock = null;
  });
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type !== "term.data") log("client →", msg.type, msg.admin === undefined ? "" : `admin=${msg.admin}`);
    if (msg.type === "term.open") {
      seen.push(msg);
      if (msg.admin)
        send({ type: "term.opened", id: "tadmin", shell: "powershell.exe", cwd: String(msg.cwd ?? ""), admin: true });
      else send({ type: "term.opened", id: "tprobe", shell: "powershell.exe", cwd: String(msg.cwd ?? "") });
      return;
    }
    if (msg.type === "term.elevate" || msg.type === "open.script") {
      seen.push(msg);
      send({ type: "notice", text: `记下了 ${msg.type}`, level: "info" });
      return;
    }
    if (msg.type === "subscribe") {
      send({
        type: "session",
        sessionId: SESSION.id,
        state: SESSION,
        items: [{ kind: "user", id: "u1", text: "开个管理员终端。" }],
        approvals: [],
        asks: [],
        budget: null,
      });
    }
  });
  send({
    type: "hello",
    me: {
      version: "probe",
      pi: "probe",
      public: false,
      tunnel: TUNNEL,
      pushKey: null,
      pushCount: 0,
      sessionsRoot: "probe",
    },
    sessions: [SESSION],
    manage: { pin: [], order: [], archived: [] },
    trash: [],
    tunnel: TUNNEL,
  });
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

const push = (msg) => sock && sock.readyState === 1 && sock.send(JSON.stringify(msg));
const aiOpened = (id, command) => ({
  type: "term.opened",
  id,
  shell: "pwsh",
  cwd: CWD,
  ai: true,
  owner: SESSION.id,
  command,
  running: true,
  exitCode: null,
  startedAt: Date.now(),
  endedAt: null,
});

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1180, height: 860 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));

  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
  await page.locator(".session-card").first().click();
  await until(
    async () => (await page.locator(".topbar .title").innerText()).includes("AI终端探针"),
    6000,
    "session opened",
  );
  const termBtn = page.locator('[data-act="terminal"]').first();
  await until(async () => termBtn.isVisible(), 6000, "terminal button");

  // 1. dock 收着：AI 开命令，dock 不弹出来，按钮挂计数。
  push(aiOpened("tai1", "npm run build"));
  await until(
    async () => (await termBtn.getAttribute("data-ai-running")) === "1",
    4000,
    "AI count on the terminal button",
  );
  assert(
    !(await page
      .locator(".term-dock")
      .isVisible()
      .catch(() => false)),
    "AI tab must not pop the dock open",
  );
  assert((await termBtn.locator(".term-ai-count").innerText()).includes("AI 1"), "button badge reads AI 1");
  await page.screenshot({ path: path.join(OUT, "1-collapsed.png") });

  // 2. 用户打开终端，自己的 shell 在前台；AI 再开一条，不抢标签。
  await termBtn.click();
  const dock = page.locator(".term-dock");
  await until(async () => dock.isVisible(), 8000, "dock opens on click");
  // 已有 AI 标签时点按钮只展开 dock；用户自己的 shell 由 ＋ 开，这里直接由假 bridge 回一个。
  push({ type: "term.opened", id: "tuser", shell: "powershell.exe", cwd: CWD });
  await until(async () => (await dock.locator(".term-tab").count()) >= 2, 8000, "user shell tab");
  const userTab = dock.locator(".term-tab:not(.term-tab-ai)").first();
  await userTab.click();
  await until(async () => (await userTab.getAttribute("class")).includes("on"), 4000, "user tab active");
  await page
    .locator(".term-dock .xterm-helper-textarea:visible")
    .first()
    .focus()
    .catch(() => {});
  push(aiOpened("tai2", "ping -n 30 127.0.0.1"));
  await until(async () => (await dock.locator(".term-tab.term-tab-ai").count()) === 2, 4000, "second AI tab");
  await sleep(300);
  assert((await userTab.getAttribute("class")).includes("on"), "user tab stays active after an AI tab arrives");
  assert(await dock.isVisible(), "dock stays open");
  assert((await termBtn.getAttribute("data-ai-running")) === "2", "count goes to 2");
  await page.screenshot({ path: path.join(OUT, "2-open.png") });

  // 3. 退出：标签留着，显示退出码，计数降下来。
  push({ type: "term.exit", id: "tai1", code: 0 });
  push({ type: "term.exit", id: "tai2", code: 3 });
  await until(async () => (await termBtn.getAttribute("data-ai-running")) === "0", 4000, "count back to 0");
  const t1 = dock.locator(".term-tab.term-tab-ai").nth(0);
  const t2 = dock.locator(".term-tab.term-tab-ai").nth(1);
  assert((await t1.locator(".term-tab-ai-state").innerText()).includes("✓"), "exit 0 shows ✓");
  assert((await t2.locator(".term-tab-ai-state").innerText()).includes("✗3"), "exit 3 shows ✗3");
  assert((await t2.getAttribute("class")).includes("term-tab-ai-failed"), "failed tab is marked");
  assert(String(await t2.getAttribute("title")).includes("ping -n 30"), "tab title names the command");
  assert((await termBtn.locator(".term-ai-count").count()) === 0, "no badge when nothing runs");
  await page.screenshot({ path: path.join(OUT, "3-exited.png") });

  // 4. bridge 收掉旧标签：页面跟着删。
  push({ type: "term.gone", id: "tai1" });
  await until(
    async () => (await dock.locator(".term-tab.term-tab-ai").count()) === 1,
    4000,
    "term.gone removes the tab",
  );

  // 5. 工具卡「在终端里看」：dock 收着、用户标签在前台；点了才弹出来并切到那个 AI 标签（按 command 找）。
  await userTab.click();
  await page.locator(".term-dock .min-btn").click();
  await until(async () => !(await dock.isVisible()), 4000, "dock minimized");
  push({
    type: "tool",
    sessionId: SESSION.id,
    phase: "start",
    toolCallId: "call-term-1",
    name: "term_run",
    args: { command: "ping -n 30 127.0.0.1" },
    summary: "ping -n 30 127.0.0.1",
  });
  const go = page.locator(".tool .tool-term").first();
  await until(async () => (await go.count()) === 1, 4000, "在终端里看 button on the tool card");
  await page.evaluate(() => document.querySelectorAll("details.ops").forEach((d) => (d.open = true)));
  assert(!(await dock.isVisible()), "a term_run tool card alone must not pop the dock");
  assert((await go.innerText()).includes("在终端里看"), "button label");
  await go.click();
  await until(async () => dock.isVisible(), 4000, "click opens the dock");
  const aiTab = dock.locator(".term-tab.term-tab-ai").first();
  await until(async () => (await aiTab.getAttribute("class")).includes("on"), 4000, "the AI tab is brought to front");
  await page.screenshot({ path: path.join(OUT, "5-view-in-terminal.png") });

  log("ALL OK");
} finally {
  await browser?.close();
  server.close();
  wss.close();
}
