/**
 * Probe: the composer's running line. It is deliberately thin now — the cwd chip, a green spinner and
 * 「中断」; the activity text, the clock and the hover card are gone (the 执行 → 现在 panel carries
 * the same live detail). Waiting for an approval still gets its label and clock, because there is
 * nowhere else on screen saying "it is waiting for you".
 *
 * Stands in for the bridge so it can drive tool / approval frames at a chosen moment.
 *
 * Run: node probes/composer-busy-row.mjs   (needs `npm run build:web` first)
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

const PORT = Number(process.env.PI_WEB_PORT ?? (await freePort()));
const OUT = path.join(REPO, ".scratch/composer-busy-row/shots");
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
    await sleep(80);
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
const SESSION = {
  id: "probe-busy",
  name: "状态行探针",
  cwd: REPO,
  file: null,
  owned: false,
  origin: "disk",
  running: true,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "跑测试",
};
const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
const ME = {
  version: "probe",
  pi: "probe",
  public: false,
  tunnel: TUNNEL,
  pushKey: null,
  pushCount: 0,
  sessionsRoot: "probe",
};
const ITEMS = [
  { kind: "user", id: "u1", ts: Date.now() - 30_000, text: "跑一下测试，看看改完还绿不绿。" },
  { kind: "assistant", id: "a1", ts: Date.now() - 20_000, model: "pi", text: "" },
];

let sock = null;
const seen = [];
const send = (msg) => sock?.readyState === 1 && sock.send(JSON.stringify(msg));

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
  if (url.pathname === "/api/me")
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(ME));
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
  // 前缀要带目录分隔符，否则同级的 dist-evil/ 也会被 startsWith 放行。
  const root = path.resolve(DIST);
  const file = path.resolve(DIST, rel);
  if ((file !== root && !file.startsWith(root + path.sep)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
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
    seen.push(msg);
    if (msg.type === "subscribe") {
      ws.send(
        JSON.stringify({
          type: "session",
          sessionId: SESSION.id,
          state: SESSION,
          items: ITEMS,
          approvals: [],
          asks: [],
          budget: null,
        }),
      );
    }
  });
  ws.send(
    JSON.stringify({
      type: "hello",
      me: ME,
      sessions: [SESSION],
      manage: { pin: [], order: [], archived: [] },
      trash: [],
      tunnel: TUNNEL,
    }),
  );
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1180, height: 860 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) =>
    log("page error:", e.message, (e.stack ?? "").split(String.fromCharCode(10)).slice(0, 4).join(" | ")),
  );
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
  await page.locator(".session-card").first().click();
  await until(async () => (await page.locator(".hint-status.busy").count()) >= 1, 8000, "busy hint");

  // A run in progress: thinking, then a tool that streams output. None of that may show up as text.
  send({
    type: "delta",
    sessionId: SESSION.id,
    id: "a1",
    field: "thinking",
    text: "先把测试脚本读一遍，确认没有环境依赖，再跑 npm test。",
  });
  send({
    type: "tool",
    sessionId: SESSION.id,
    phase: "start",
    toolCallId: "t1",
    name: "bash",
    args: { command: "npm test", cwd: REPO },
    summary: "npm test",
  });
  for (const line of ["· bridge up on 7867", "· session created", "PASS 3 checks"]) {
    send({ type: "tool", sessionId: SESSION.id, phase: "update", toolCallId: "t1", partial: `${line}\n` });
    await sleep(40);
  }
  await sleep(300);

  const hint = page.locator(".hint-status.busy").first();
  assert((await hint.count()) === 1, "the running line exists");
  assert((await hint.locator(".act-spin").count()) === 1, "the spinner is still there");
  assert(
    (await hint.locator(".act-text").count()) === 0,
    `the activity text is gone (got ${JSON.stringify(await hint.innerText())})`,
  );
  assert((await hint.locator(".act-time").count()) === 0, "the clock is gone while running");
  assert((await page.locator(".act-pop").count()) === 0, "the hover card is gone");
  assert(
    !/(思考中|正在执行|正在写回复|运行中|\d+秒)/.test(await hint.innerText()),
    `no activity text or clock is left besides the chip (got ${JSON.stringify(await hint.innerText())})`,
  );
  log("busy line:", (await hint.innerText()).trim());

  const style = await hint.evaluate((box) => {
    const spin = box.querySelector(".act-spin");
    const probeEl = document.createElement("span");
    probeEl.style.color = "var(--accent)";
    box.append(probeEl);
    const out = {
      color: getComputedStyle(box).color,
      accent: getComputedStyle(probeEl).color,
      spinColor: spin ? getComputedStyle(spin).borderTopColor : null,
      spinAnim: spin ? getComputedStyle(spin).animationName : null,
    };
    probeEl.remove();
    return out;
  });
  assert(style.spinColor === style.color, `spinner uses the row colour (${style.spinColor} vs ${style.color})`);
  assert(
    style.color === style.accent,
    `the running row is the accent colour (${style.color} vs accent ${style.accent})`,
  );
  assert(style.spinAnim === "act-spin", `the spinner animates while running (${style.spinAnim})`);
  const box = await hint.boundingBox();
  assert(box !== null, "the running line is visible (boundingBox returned null)");
  assert((box?.height ?? 0) < 40, `the running line stays compact (${Math.round(box?.height ?? 0)}px)`);
  await page.screenshot({ path: path.join(OUT, "1-busy.png") });

  // 中断 still reaches the bridge.
  await hint.locator('[data-act="interrupt"]').click();
  await until(() => seen.some((m) => m.type === "abort" && m.sessionId === SESSION.id), 3000, "abort frame");
  log("interrupt sends abort ✓");

  // Waiting for an approval keeps its label and clock — the one place those still earn their keep.
  const approval = {
    id: "ap1",
    sessionId: SESSION.id,
    title: "允许执行 bash？",
    message: "npm test",
    createdAt: Date.now(),
  };
  send({ type: "approval.add", sessionId: SESSION.id, approval });
  await until(async () => (await page.locator(".hint-status.busy.wait").count()) === 1, 5000, "waiting line");
  const wait = page.locator(".hint-status.busy.wait").first();
  assert((await wait.locator(".act-text").innerText()).includes("等你批准"), "the waiting line says what it waits for");
  assert(/\d+秒|\d+分\d+秒/.test(await wait.locator(".act-time").innerText()), "the waiting line keeps the clock");
  const waitAnim = await wait.evaluate((el) => getComputedStyle(el.querySelector(".act-spin")).animationName);
  assert(waitAnim === "none", `the waiting spinner is static (${waitAnim})`);
  await page.screenshot({ path: path.join(OUT, "2-waiting.png") });

  send({ type: "approval.remove", sessionId: SESSION.id, id: "ap1", decision: "allow" });
  await until(async () => (await page.locator(".hint-status.busy:not(.wait)").count()) === 1, 5000, "back to running");
  const back = page.locator(".hint-status.busy").first();
  assert((await back.locator(".act-text").count()) === 0, "the label is dropped again after the approval");
  assert((await back.locator(".act-time").count()) === 0, "the clock is dropped again after the approval");
  log("waiting → running drops label and clock ✓");

  log("ALL OK");
} finally {
  await browser?.close();
  server.close();
  wss.close();
}
