/**
 * Probe: 台前调度里归档 / 删除当前会话的落点按「缩略条里看到的邻居」算，不是主页面的 ★ 行。
 *
 * 回归场景（用户 2026-12-18）：台前调度缩到 2 张卡时归档其中一张，会冒出一个条子上根本没有的会话。
 * 原因：`switchAfterArchive()` / `session.gone` 用的是主页面 ★ 行的 `rowIds`，而 ★ 行里可能有
 * 不在缩略条里的会话（终端占用 / 非接管），落点就跳到它身上；缩略条里另一张卡反而被跳过。
 *
 * 假桥（只发事件、不点桥；html 从 web/dist 静态服务）：A(甲) / B(乙) 在「正在工作」，C(丙) 终端占用
 * （不进缩略条）但排在 ★ 行里；缩略条始终只有 甲、乙 两张卡。
 *   1. 归档当前（左端）甲 → 落到缩略条右邻乙，不冒出丙。
 *   2. 再归档最后一张乙 → 空态，不冒出丙。
 *   3. 新会话里归档当前（右端）乙 → 落到缩略条左邻甲，不冒出丙。
 *   4. 两步删除当前甲 → 同样落到缩略条右邻乙，不冒出丙。
 *
 * Run: npm run build:web && node probes/stage-archive-neighbor.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DIST, scratch, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

const PORT = Number(process.env.PI_WEB_PORT ?? 7963);
const OUT = scratch("stage-archive-neighbor");
const BASE = `http://127.0.0.1:${PORT}`;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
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
const now = Date.now();
const base = {
  owned: true,
  origin: "disk",
  file: null,
  preview: "",
  locked: false,
  done: false,
  running: true,
  approvals: 0,
  asks: 0,
};
/** A(甲) 最新、B(乙) 次之进缩略条；C(丙) 被终端占用，不进缩略条，但排在 ★ 行里。 */
let sessions = [
  { ...base, id: "s-a", name: "甲", cwd: "/proj/alpha", updatedAt: now - 1000 },
  { ...base, id: "s-b", name: "乙", cwd: "/proj/alpha", updatedAt: now - 2000 },
  { ...base, id: "s-c", name: "丙", cwd: "/proj/alpha", updatedAt: now - 3000, locked: true },
];
const TUNNEL = { status: "off", url: null, error: null, updatedAt: now };
let pin = ["s-c", "s-b"];
let archived = [];
let sock = null;
const send = (msg) => sock && sock.readyState === 1 && sock.send(JSON.stringify(msg));
const manageSnap = () => ({ pin: [...pin], order: [], archived: [...archived] });
const snapshot = (id) => {
  const s = sessions.find((x) => x.id === id);
  return {
    type: "session",
    sessionId: id,
    state: { ...s, archived: archived.includes(id) },
    items: [{ kind: "user", id: "u1", text: "先看看这个。" }],
    approvals: [],
    asks: [],
    budget: null,
  };
};
const resetState = () => {
  sessions = sessions.map((s) => ({ ...s }));
  pin = ["s-c", "s-b"];
  archived = [];
};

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
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});
wss.on("connection", (ws) => {
  sock = ws;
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
    if (msg.type === "subscribe") {
      send(snapshot(String(msg.sessionId)));
      return;
    }
    if (msg.type !== "manage") return;
    const ids = Array.isArray(msg.ids) ? msg.ids.map(String) : [];
    if (msg.action === "archive") {
      const on = msg.on !== false;
      archived = on ? [...new Set([...archived, ...ids])] : archived.filter((x) => !ids.includes(x));
      send({ type: "manage", manage: manageSnap() });
      return;
    }
    if (msg.action === "revive") {
      const id = String(msg.id ?? "");
      archived = archived.filter((x) => x !== id);
      pin = [id, ...pin.filter((x) => x !== id)];
      send({ type: "manage", manage: manageSnap() });
      return;
    }
    if (msg.action === "delete") {
      sessions = sessions.filter((s) => !ids.includes(s.id));
      send({ type: "session.gone", ids });
      send({ type: "manage", manage: manageSnap() });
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
    sessions: sessions.map((s) => ({ ...s })),
    manage: manageSnap(),
    trash: [],
    tunnel: TUNNEL,
  });
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: "zh-CN" });
  await context.addInitScript(() => localStorage.setItem("pi.stage", "1"));
  const openPage = async (id) => {
    const page = await context.newPage();
    page.on("pageerror", (e) => log("page error:", e.message));
    await page.goto(`${BASE}/#/s/${id}`, { waitUntil: "networkidle" });
    await until(async () => (await page.locator(".stage-thumb").count()) === 2, 8000, "2 stage thumbs");
    await until(
      async () => (await page.$eval(".stage-chat-name", (e) => e.textContent)) === nameOf(id),
      8000,
      `${id} is current`,
    );
    await sleep(500);
    return page;
  };
  const nameOf = (id) => sessions.find((s) => s.id === id)?.name ?? "";
  const thumbs = (page) => page.$$eval(".stage-thumb", (els) => els.map((e) => e.dataset.id));
  const curName = (page) => page.$eval(".stage-chat-name", (e) => e.textContent);
  const red = (page) => page.locator(".stage-light.red");

  // 1. 归档当前（左端）甲 → 落到缩略条右邻乙，不冒出条子外的丙。
  {
    const page = await openPage("s-a");
    check("① 初始缩略条只有 甲、乙（丙被终端占用不在条里）", (await thumbs(page)).join(",") === "s-a,s-b");
    await red(page).click();
    await until(() => archived.includes("s-a"), 4000, "s-a archived");
    await sleep(700);
    check("① 归档甲后当前是乙（不是丙）", (await curName(page)) === "乙", `current=${await curName(page)}`);
    check("① 缩略条只剩乙", (await thumbs(page)).join(",") === "s-b", (await thumbs(page)).join(","));

    // 2. 再归档最后一张乙 → 空态，不冒出丙。
    await red(page).click();
    await until(() => archived.includes("s-b"), 4000, "s-b archived");
    await until(async () => (await page.locator(".stage-empty").count()) === 1, 4000, "empty state");
    check("② 最后一张归档 → 空态（0 张卡）", (await thumbs(page)).length === 0, (await thumbs(page)).join(","));
    check("② 没有冒出丙", (await curName(page)) === "pi", `chat=${await curName(page)}`);
    await page.close();
  }

  // 3. 当前是缩略条右端那张（乙）→ 归档它落到左邻甲，不冒出条子外的丙。
  {
    resetState();
    const page = await openPage("s-b");
    check("③ 初始缩略条 甲、乙，当前乙（右端）", (await thumbs(page)).join(",") === "s-a,s-b");
    await red(page).click();
    await until(() => archived.includes("s-b"), 4000, "s-b archived");
    await sleep(700);
    check("③ 归档乙后当前是甲（左邻，不是丙）", (await curName(page)) === "甲", `current=${await curName(page)}`);
    check("③ 缩略条只剩甲", (await thumbs(page)).join(",") === "s-a", (await thumbs(page)).join(","));
    await page.close();
  }

  // 4. 删除当前甲（两步确认）→ 同样落到缩略条右邻乙，不冒出丙。
  {
    resetState();
    const page = await openPage("s-a");
    const del = page.locator('.stage-thumb[data-id="s-a"] .stage-thumb-act.del');
    await del.click();
    await sleep(200);
    check("④ 第一下删除还在列表里（两步确认）", (await thumbs(page)).includes("s-a"));
    await del.click();
    await until(async () => !sessions.some((s) => s.id === "s-a"), 4000, "s-a deleted");
    await sleep(700);
    check("④ 删除甲后当前是乙（不是丙）", (await curName(page)) === "乙", `current=${await curName(page)}`);
    check("④ 缩略条只剩乙", (await thumbs(page)).join(",") === "s-b", (await thumbs(page)).join(","));
    await page.screenshot({ path: path.join(OUT, "after-delete.png") });
    await page.close();
  }

  console.log(bad ? `\n${bad} 项失败` : "\n全过");
  if (bad) process.exitCode = 1;
} finally {
  await browser?.close();
  server.close();
}
