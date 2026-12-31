/**
 * Probe: 设置 → 全局与项目「默认模型」行 → 主页面同款「模型与思考」窗（子层模式）。
 *
 * 覆盖（PR #1198 / feat/settings-model-dialog）：
 *   1. 模型行不再是内联 <select>，是「挑模型」按钮；
 *   2. 点按钮开 .model-sheet，且只是子层 —— 设置面板原样还在（同一块 DOM，没被拆掉重搭）；
 *   3. 子层里档地位藏着、也不进「未保存」提示（设置只写 defaultProvider/defaultModel）；
 *   4. 挑别的供应商下的模型 → 「用这个模型」→ 子层收掉，设置页就地更新（dirty + 新名字）；
 *   5. 「放弃」复原；Esc 只收子层；点字段名不弹窗（行不是 label）；「清空」就地变空态、放弃复原；
 *   6. 面板模式回归：关设置后点顶栏模型 chip，主页面那条路照旧开面板窗（档位条可见）。
 *
 * Run: npm run build:web && node probes/settings-model-pick.mjs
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

const PORT = Number(process.env.PI_TEST_PORT ?? 7957);
const BASE = `http://127.0.0.1:${PORT}`;
const CWD = REPO;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      /* keep polling */
    }
    await sleep(60);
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
const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
const ME = {
  version: "probe",
  pi: "1.4.0",
  public: false,
  tunnel: TUNNEL,
  pushKey: null,
  pushCount: 0,
  sessionsRoot: "probe",
};
const SES = {
  id: "probe-settings-model",
  name: "默认模型",
  cwd: CWD,
  model: "model-1",
  modelName: "Probe Alpha",
  provider: "probe-a",
  thinkingLevel: "medium",
  file: null,
  owned: true,
  origin: "disk",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  locked: false,
};
const ITEMS = [
  { kind: "user", id: "u1", ts: Date.now() - 60_000, text: "默认模型" },
  { kind: "assistant", id: "a1", ts: Date.now() - 50_000, model: "pi", text: "看设置。" },
];
const MODELS = [
  {
    id: "model-1",
    provider: "probe-a",
    name: "Probe Alpha · x1 · 1M",
    levels: ["low", "medium", "high"],
    contextWindow: 1_000_000,
  },
  { id: "model-2", provider: "probe-b", name: "Probe Beta", levels: ["minimal", "high"], contextWindow: 200_000 },
];
const SETTINGS_JSON = { defaultProvider: "probe-a", defaultModel: "model-1" };

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/login" && req.method === "POST") {
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax",
    });
    return res.end('{"ok":true}');
  }
  if (url.pathname === "/api/me") return json(200, ME);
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
  const send = (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === "subscribe") {
      send({ type: "session", sessionId: SES.id, state: SES, items: ITEMS, approvals: [], asks: [], budget: null });
      return;
    }
    if (msg.type === "settings.get") {
      send({
        type: "settings",
        scope: msg.scope ?? "global",
        cwd: msg.cwd ?? null,
        path: "probe",
        exists: true,
        json: SETTINGS_JSON,
        raw: JSON.stringify(SETTINGS_JSON),
        writable: true,
        error: null,
        defaults: {},
      });
      return;
    }
    if (msg.type === "lockext.get") {
      send({ type: "lockext", installed: false, path: "probe" });
      return;
    }
    if (msg.type === "trust.get") {
      send({ type: "trust", cwd: msg.cwd ?? CWD, trusted: true, option: 1 });
      return;
    }
    if (msg.type === "models") {
      send({ type: "catalog", models: MODELS, error: "" });
      return;
    }
  });
  send({
    type: "hello",
    me: ME,
    sessions: [SES],
    manage: { pin: [], order: [], archived: [] },
    trash: [],
    tunnel: TUNNEL,
  });
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

let browser;
let failed = false;
browser = await chromium.launch({ headless: true });
const check = (cond, msg) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${msg}`);
  if (!cond) failed = true;
};

/** 给设置面板打记号：之后还能找到同一块 DOM（属性还在）= 它从没被拆掉重搭。 */
const markSettings = (page) =>
  page.evaluate(() => {
    const el = document.querySelector(".settings-sheet:not(.model-sheet)");
    if (!el) return false;
    el.__probeMark = "same-node";
    return true;
  });
const settingsMarked = (page) =>
  page.evaluate(() => {
    const el = document.querySelector(".settings-sheet:not(.model-sheet)");
    return Boolean(el) && el.__probeMark === "same-node";
  });

try {
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  await page.goto(`${BASE}/?settings=global`, { waitUntil: "domcontentloaded" });
  await until(async () => (await page.locator(".st-console.settings-sheet").count()) === 1, 20000, "settings sheet");
  check(await markSettings(page), "设置面板已打开并打了记号");

  const row = page.locator('.settings-row[data-key="defaultModel"]');
  await until(async () => (await row.count()) === 1, 10000, "defaultModel row");
  check((await row.locator("select").count()) === 0, "模型行不再是内联 <select>");
  const pick = row.locator(".settings-model-pick");
  check((await pick.count()) === 1, "模型行有「挑模型」按钮");
  const firstText = (await pick.innerText()).trim();
  check(firstText.length > 0, `按钮有文字（「${firstText}」）`);

  // 回归：行不是 <label> —— 点字段名/提示文字不会转发给「挑模型」按钮（否则意外弹窗）。
  await row.locator(".settings-name").click();
  await sleep(300);
  check((await page.locator(".model-sheet").count()) === 0, "点字段名不弹模型窗（行不再是转发点击的 label）");

  // ---- 子层：开模型窗，设置面板原样还在 ----
  await pick.click();
  await until(async () => (await page.locator(".model-sheet").count()) === 1, 10000, "model sheet");
  check((await page.locator(".settings-sheet:not(.model-sheet)").count()) === 1, "设置面板原样还在（模型窗只是子层）");
  check(await settingsMarked(page), "设置面板还是同一块 DOM（没被拆掉）");
  check(await page.locator(".model-sheet .pm-lvbar").isHidden(), "子层里档地位藏着（设置只写模型，不骗人）");
  const hint0 = (await page.locator(".model-sheet .st-foot__hint").innerText()).trim();
  check(!hint0.includes("思考"), `底栏提示不计档位（「${hint0}」）`);

  // ---- 挑 probe-b 下的模型 → 用这个模型 ----
  await page.locator('.pm-rail__item[data-provider="probe-b"] .pm-rail__sel').click();
  await until(async () => (await page.locator(".model-sheet .pm-row").count()) === 1, 5000, "probe-b row");
  await page.locator(".model-sheet .pm-row").click();
  await sleep(150);
  const hint1 = (await page.locator(".model-sheet .st-foot__hint").innerText()).trim();
  check(hint1.includes("模型 →") && !hint1.includes("思考"), `未保存提示只报模型不报档位（「${hint1}」）`);
  const confirm = page.locator(".model-sheet .btn.primary", { hasText: "用这个模型" });
  check((await confirm.count()) === 1, "出现「用这个模型」确认钮");
  await confirm.click();
  await until(async () => (await page.locator(".model-sheet").count()) === 0, 10000, "sub-layer gone");
  check(await settingsMarked(page), "确认后设置面板还是同一块 DOM（没有重新打开）");
  const dirty = await row.evaluate((n) => n.classList.contains("dirty"));
  check(dirty, "模型行亮了「改过」点（草稿写回 defaultProvider/defaultModel）");
  const afterPick = (await pick.innerText()).trim();
  check(afterPick === "Probe Beta", `按钮文字就地换成新模型（「${afterPick}」）`);

  // ---- 放弃复原 ----
  const discard = page.locator(".st-dirty button", { hasText: "放弃" });
  check((await discard.count()) === 1, "有「放弃」按钮");
  await discard.click();
  await sleep(300);
  const restored = (await pick.innerText()).trim();
  check(restored === "Probe Alpha", `「放弃」后复原（「${restored}」）`);
  const dirty2 = await row.evaluate((n) => n.classList.contains("dirty"));
  check(!dirty2, "「放弃」后不再 dirty");

  // ---- Esc 只收子层 ----
  await pick.click();
  await until(async () => (await page.locator(".model-sheet").count()) === 1, 10000, "model sheet reopen");
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".model-sheet").count()) === 0, 10000, "sub-layer Esc gone");
  check(await settingsMarked(page), "Esc 只收子层，设置面板还是同一块 DOM");
  const afterEsc = (await pick.innerText()).trim();
  check(afterEsc === "Probe Alpha", `Esc 没动草稿（「${afterEsc}」）`);

  // ---- 清空：按钮文字就地变空态（不再「看着像没清掉」），放弃后复原 ----
  const clearBtn = row.locator(".btn.ghost", { hasText: "清空" });
  check((await clearBtn.count()) === 1, "有值时旁边有「清空」钮");
  await clearBtn.click();
  await sleep(300);
  const afterClear = (await pick.innerText()).trim();
  check(afterClear === "挑一个模型…", `清空后按钮文字就地变空态（「${afterClear}」）`);
  check((await clearBtn.count()) === 0, "清空后「清空」钮收起来");
  const discard2 = page.locator(".st-dirty button", { hasText: "放弃" });
  check((await discard2.count()) === 1, "清空后草稿脏了，有「放弃」");
  await discard2.click();
  await sleep(300);
  const restored2 = (await pick.innerText()).trim();
  check(restored2 === "Probe Alpha", `放弃后草稿复原（「${restored2}」）`);

  // ---- 面板模式回归：顶栏模型 chip 照旧开面板窗 ----
  // 会话要用哈希路由打开（同 chrome-sheet 探针）；open() 不关面板，设置页还在。
  await page.evaluate(() => {
    location.hash = "#/s/probe-settings-model";
  });
  await until(async () => await page.locator("button.model-chip").isVisible(), 10000, "model chip");
  await page.locator(".st-head__actions button", { hasText: "关闭" }).click();
  await until(
    async () => (await page.locator(".settings-sheet:not(.model-sheet)").count()) === 0,
    10000,
    "settings closed",
  );
  await page.locator("button.model-chip").click();
  await until(async () => (await page.locator(".model-sheet").count()) === 1, 10000, "panel model sheet");
  check(
    (await page.locator(".settings-sheet:not(.model-sheet)").count()) === 0,
    "面板模式：设置面板不在（chip 那条路没变）",
  );
  check(await page.locator(".model-sheet .pm-lvbar").isVisible(), "面板模式：档地位可见（主页面行为没变）");
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".model-sheet").count()) === 0, 10000, "panel sheet Esc");
} catch (e) {
  failed = true;
  console.error("probe error:", e);
} finally {
  await browser?.close();
  wss.close();
  server.close();
  process.exitCode = failed ? 1 : 0;
}
