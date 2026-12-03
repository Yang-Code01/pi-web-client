/**
 * Probe: Q-023 — the terminal dock's 「管理员」 button must actually ask for elevation, and the
 * elevated shell must come back as a tab in the dock, not as a separate desktop window.
 *
 * A fake bridge serves `web/dist` and speaks just enough of the ws protocol to show one session and
 * to hand back a terminal. The dock's button only sends a ws message, so this probe records the
 * admin `term.open` frame instead of letting a real UAC prompt pop up on the desktop.
 *
 * Checks: opening the dock sends `term.open` with the session cwd, and clicking 「管理员」 sends
 * `term.open` with `admin: true` (the bridge turns it into UAC + an elevated relay, see
 * `Terminals.openAdmin` in bridge/src/terminal.ts); the reply shows up as a marked tab.
 *
 * The UAC / relay side is covered by bridge/tests/term-elevated-unit.mjs.
 *
 * Run: node probes/round14-admin.mjs   (needs `npm run build:web` first)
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

const PORT = Number(process.env.PI_WEB_PORT ?? 7902);
const OUT = path.join(REPO, ".scratch/round14-admin/shots");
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
  name: "提权探针",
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

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1180, height: 860 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) =>
    log("page error:", e.message, (e.stack ?? "").split(String.fromCharCode(10)).slice(0, 5).join(" | ")),
  );
  page.on("console", (m) => log("console:", m.type(), m.text().slice(0, 160)));
  page.on("requestfailed", (r) => log("request failed:", r.url(), r.failure()?.errorText));

  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
  await page.locator(".session-card").first().click();
  await until(
    async () => (await page.locator(".topbar .title").innerText()).includes("提权探针"),
    6000,
    "session opened",
  );

  // D92: 终端入口是顶栏那颗「>_ 终端」（在 产物 旁边），不再在右栏里。
  const termBtn = page.locator('[data-act="terminal"]').first();
  await until(async () => termBtn.isVisible(), 6000, "terminal button");
  await termBtn.click();
  await until(async () => (await page.locator(".term-dock").count()) > 0, 8000, "terminal dock");

  const open = seen.find((m) => m.type === "term.open");
  assert(open, "term.open reached the bridge");
  assert(open.cwd === CWD, `term.open carries the session cwd (got ${JSON.stringify(open.cwd)})`);

  const dock = page.locator(".term-dock");
  // 标题栏早拆了（D92），shell 与 cwd 写在标签的 title 上。
  const title = String(await dock.locator(".term-blk").first().getAttribute("title"));
  assert(title.includes(CWD), `the tab names the shell and its cwd (got ${title})`);
  log("dock:", title);

  const admin = dock.getByRole("button", { name: "管理员" });
  await until(async () => admin.isVisible(), 6000, "管理员 button");
  await admin.click();
  await until(
    async () => seen.some((m) => m.type === "term.open" && m.admin === true),
    4000,
    "admin term.open on the wire",
  );

  const sent = seen.find((m) => m.type === "term.open" && m.admin === true);
  assert(sent.cwd === CWD, `admin term.open carries the tab cwd (got ${JSON.stringify(sent.cwd)})`);
  assert(!seen.some((m) => m.type === "term.elevate"), "管理员 no longer asks for a desktop window (term.elevate)");
  // 管理员终端是 dock 里的一个新标签，带「管理员」标记。
  await until(
    async () => (await dock.locator(".term-blk:has(.term-blk-admin:not([hidden]))").count()) === 1,
    4000,
    "admin tab in the dock",
  );
  assert((await dock.locator(".term-blk").count()) === 2, "the admin tab is added next to the plain one");
  log("sent:", JSON.stringify(sent));
  await page.screenshot({ path: path.join(OUT, "1-admin.png") });

  assert((await dock.count()) === 1, "opening an admin tab must not close the dock");

  log("ALL OK");
} finally {
  await browser.close();
  server.close();
  wss.close();
}
