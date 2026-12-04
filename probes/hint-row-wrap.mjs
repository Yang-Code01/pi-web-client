/**
 * Probe: 输入框下面那一行（`.hint`）—— 左边的状态（目录 chip / 转圈 / 中断）和右边的技能、上下文、
 * 插件、文件、模型 chip、释放会话必须在同一行。
 *
 * 症状（用户 2026-11-30 报的）：目录 chip 只有一百多像素，右边那排按钮明明还有空地方，整排却被挤到
 * 第二行、右对齐，第二行左边空着一大截。
 *
 * 判据不靠眼睛，逐档视口量一次：
 *   - `statusNatural` = 状态行各子元素的自然宽度之和（它自己 flex-grow 撑满整行，量盒子没用）；
 *   - `need` = statusNatural + 8（`.hint` 的 gap）+ 工具行宽度；
 *   - `slack` = `.hint` 内容宽 - need。
 * `slack >= 0` 时工具箱必须和状态行在**同一条 flex 线**（`top` 相同）；`slack < 0` 时换行是正常行为
 * （D-「下沿按钮窄屏两行右对齐」）。另有一条恒成立的：状态行的子元素不许溢出自己的盒子（盒子被压扁的
 * 那种修法会在这里红）。
 *
 * 三段状态都要过：运行中（转圈 + 中断）、空闲（只有目录 chip）、等你批准（文案 + 秒数 + 中断）。
 *
 * Run: npm run build:web && node probes/hint-row-wrap.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7951));
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(REPO, ".scratch/hint-row-wrap/shots");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(60);
  }
  throw new Error(`timeout waiting for ${what}`);
};
let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};

// 调参用（不进盘点流程）：`HINT_CSS='.composer .hint-status{flex:1 1 260px}' node probes/hint-row-wrap.mjs`
// 在页面里压一条覆盖样式，对照「改前 / 改后」，不必来回重新构建。DIAG=1 再把这一行的构成打出来。
const OVERRIDE = process.env.HINT_CSS ?? "";

fs.rmSync(path.dirname(OUT), { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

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
// 运行中 + owned：状态行有转圈和「中断」，工具行有「释放会话」—— 和用户截图那一行同一副样子。
const SES = {
  id: "probe-hint",
  name: "下沿一行",
  cwd: REPO,
  file: null,
  owned: true,
  origin: "web",
  running: true,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "跑着",
};
// 空闲会话：状态行只剩目录 chip。切会话比给运行中的那条塞帧更接近真实路径，也不会重画掉工具箱。
const SES_IDLE = { ...SES, id: "probe-hint-idle", name: "下沿一行（空闲）", running: false, preview: "" };
const ITEMS = [{ kind: "user", id: "u1", ts: Date.now() - 30_000, text: "跑着的时候底下这一行被拆成两行了。" }];

let sock = null;
const send = (msg) => sock?.readyState === 1 && sock.send(JSON.stringify(msg));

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
  // `repo` 是仓库名（字符串），不是对象：目录 chip 上显示的正是这一颗。
  if (url.pathname === "/api/git") return json(200, { repo: "pi-web-client", branch: "fix/hint-row-wrap", dirty: 2 });
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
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
server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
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
        const one = msg.sessionId === SES_IDLE.id ? SES_IDLE : SES;
        ws.send(
          JSON.stringify({
            type: "session",
            sessionId: one.id,
            state: one,
            items: one === SES ? ITEMS : [],
            approvals: [],
            asks: [],
            budget: null,
          }),
        );
      }
      if (msg.type === "settings.get") {
        ws.send(
          JSON.stringify({
            type: "settings",
            scope: msg.scope ?? "global",
            cwd: msg.cwd,
            path: "probe",
            exists: false,
            values: {},
            raw: "{}",
          }),
        );
      }
      if (msg.type === "ext.inventory") {
        ws.send(
          JSON.stringify({
            type: "ext.inventory",
            cwd: msg.cwd ?? REPO,
            packages: [],
            packagesExtra: [],
            extensions: [],
            mcp: [],
            mcpError: null,
            updates: 0,
            checkedAt: Date.now(),
            mcpReady: true,
            versionsChecked: true,
          }),
        );
      }
    });
    ws.send(
      JSON.stringify({
        type: "hello",
        me: ME,
        sessions: [SES, SES_IDLE],
        manage: { pin: [], order: [SES.id, SES_IDLE.id], archived: [] },
        trash: [],
        tunnel: TUNNEL,
        ui: { chrome: {}, labels: true },
      }),
    );
  });
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();

/**
 * 量一次 `.hint`：状态行与工具行是不是同一条 flex 线，按自然宽度算它们本来该不该换行，
 * 以及状态行盒子有没有把子元素挤出去（`overflow`，被压扁的那种修法在这里现形）。
 */
const measure = (page) =>
  page.evaluate(() => {
    const hint = document.querySelector(".composer .hint");
    const status = hint?.querySelector(".hint-status");
    const tools = hint?.querySelector(".hint-tools");
    if (!hint || !status || !tools) return null;
    const shown = (box) =>
      [...box.children].filter((n) => n.getClientRects().length > 0 && getComputedStyle(n).display !== "none");
    const statusKids = shown(status);
    const statusGap = parseFloat(getComputedStyle(status).columnGap || "0") || 0;
    const natural =
      statusKids.reduce((sum, n) => sum + n.getBoundingClientRect().width, 0) +
      Math.max(0, statusKids.length - 1) * statusGap;
    const hr = hint.getBoundingClientRect();
    const sr = status.getBoundingClientRect();
    const tr = tools.getBoundingClientRect();
    const cs = getComputedStyle(hint);
    const inner = hr.width - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const gap = parseFloat(cs.columnGap || "0") || 0;
    const need = natural + gap + tr.width;
    return {
      hintWidth: Math.round(inner),
      statusNatural: Math.round(natural),
      statusBox: Math.round(sr.width),
      toolsWidth: Math.round(tr.width),
      need: Math.round(need),
      slack: Math.round(inner - need),
      // 比 top（D530）：`.hint` 是 `align-items: flex-start`，同一条 flex 线的两段 top 一样。
      // 比中心在工具行自己折成两排时会误判（状态行 21px、工具行 75px，中心差 27px，可它们明明并排）。
      // 真换行时 top 至少差一整行，8px 容差两头都够。
      sameRow: Math.abs(tr.top - sr.top) < 8,
      // 子元素被挤出去多少：`flex: 1 1 0` 那种「让状态行随便缩」的修法会在这里留一截。
      statusOverflow: Math.round(Math.max(0, status.scrollWidth - status.clientWidth)),
      statusText: (status.innerText || "").trim().replace(/\s+/g, " "),
    };
  });

/** 把这一行的构成打出来（DIAG 用）：换行决策跟哪个宽度有关，一眼能看到。 */
const dump = (page) =>
  page.evaluate(() => {
    const hint = document.querySelector(".composer .hint");
    const cs = getComputedStyle(hint);
    const kids = [...hint.children].map((n) => {
      const c = getComputedStyle(n);
      const w = Math.round(n.getBoundingClientRect().width);
      const parts = [...n.children]
        .filter((k) => k.getClientRects().length > 0)
        .map((k) => `${k.className || k.tagName}:${Math.round(k.getBoundingClientRect().width)}`)
        .join(",");
      return `${n.className} w=${w} flex=${c.flex} maxW=${c.maxWidth} gap=${c.columnGap} [${parts}]`;
    });
    return `hint w=${Math.round(hint.getBoundingClientRect().width)} gap=${cs.columnGap} display=${cs.display}\n    ${kids.join("\n    ")}`;
  });

/** 逐档量一遍，返回每一档的结果；`slack >= 0` 的档位顺手断言「必须同一行」。 */
const sweep = async (page, widths, label) => {
  console.log(`\n== ${label}\nwidth | hint | 状态(自然/盒子) | 工具 | need | slack | 溢出 | 同一行`);
  const rows = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 860 });
    await sleep(160);
    const m = await measure(page);
    if (!m) throw new Error("composer hint row not found");
    rows.push({ width, ...m });
    console.log(
      `${String(width).padStart(5)} | ${String(m.hintWidth).padStart(5)} | ${String(m.statusNatural).padStart(4)}/${String(m.statusBox).padStart(4)} | ${String(m.toolsWidth).padStart(4)} | ${String(m.need).padStart(4)} | ${String(m.slack).padStart(4)} | ${String(m.statusOverflow).padStart(4)} | ${m.sameRow ? "是" : "否 ← 换行了"}  ${m.statusText}`,
    );
    if (process.env.DIAG) console.log(`    ${await dump(page)}`);
    if (m.slack >= 0) ok(m.sameRow, `${label} ${width}px：自然宽度够一行（还空 ${m.slack}px），两段必须同一行`);
    ok(m.statusOverflow <= 1, `${label} ${width}px：状态行没被压得溢出（溢出 ${m.statusOverflow}px）`);
  }
  return rows;
};

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(
    () =>
      page
        .locator(".session-card")
        .count()
        .then((n) => n > 0),
    8000,
    "session card",
  );
  await page.locator(".session-card").first().click();
  await until(
    () =>
      page
        .locator(".hint-tools")
        .count()
        .then((n) => n === 1),
    8000,
    "composer",
  );
  await until(
    () =>
      page
        .locator(".hint-status.busy")
        .count()
        .then((n) => n === 1),
    5000,
    "running line",
  );
  if (OVERRIDE) {
    await page.addStyleTag({ content: OVERRIDE });
    console.log(`覆盖样式：${OVERRIDE}`);
  }
  await sleep(300);

  // 1) 运行中：转圈 + 中断。用户截图就是这个状态。
  const WIDTHS = [1600, 1440, 1366, 1280, 1200, 1120, 1024, 960, 900];
  const running = await sweep(page, WIDTHS, "运行中");
  // 这一条是这个 bug 的本体：改前 `flex: 1 1 260px` 预留了 260px，自然宽度明明够，tools 却被挤下去。
  ok(
    running.some((r) => r.sameRow && r.slack >= 0),
    "运行中：至少有一档「够宽且同一行」（改前整列都换行）",
  );
  // 960 这一档正好落在「自然宽度够、旧写法却换行」的窗口里，留张图做改前 / 改后的对照。
  await page.setViewportSize({ width: 960, height: 860 });
  await sleep(200);
  await page.locator(".composer").screenshot({ path: path.join(OUT, "1-running.png") });

  // 2) 空闲：状态行只剩目录 chip，不该因为换行决策变了就塌成一条缝。
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.locator(`.session-card[data-id="${SES_IDLE.id}"]`).dispatchEvent("click");
  await until(
    () =>
      page
        .locator(".hint-status.busy")
        .count()
        .then((n) => n === 0),
    8000,
    "idle line",
  );
  await until(
    () =>
      page
        .locator(".composer .hint-tools")
        .count()
        .then((n) => n === 1),
    8000,
    "idle composer",
  );
  await sleep(200);
  await sweep(page, [1600, 1024, 900], "空闲");
  await page.setViewportSize({ width: 1024, height: 860 });
  await sleep(200);
  await page.locator(".composer").screenshot({ path: path.join(OUT, "2-idle.png") });

  // 3) 等你批准：状态行多了文案和秒数，同样不许溢出、不许把工具行无故挤下去。
  await page.locator(`.session-card[data-id="${SES.id}"]`).dispatchEvent("click");
  await until(
    () =>
      page
        .locator(".hint-status.busy")
        .count()
        .then((n) => n === 1),
    8000,
    "running again",
  );
  await until(
    () =>
      page
        .locator(".composer .hint-tools")
        .count()
        .then((n) => n === 1),
    8000,
    "composer after switch",
  );
  send({
    type: "approval.add",
    sessionId: SES.id,
    approval: { id: "ap1", sessionId: SES.id, title: "允许执行 bash？", message: "npm test", createdAt: Date.now() },
  });
  await until(
    () =>
      page
        .locator(".hint-status.busy.wait")
        .count()
        .then((n) => n === 1),
    5000,
    "waiting line",
  );
  await sleep(200);
  await sweep(page, [1600, 1280, 1024, 760], "等你批准");
  await page.setViewportSize({ width: 1280, height: 860 });
  await sleep(200);
  await page.locator(".composer").screenshot({ path: path.join(OUT, "3-waiting.png") });

  // 4) 极窄：换行是允许的，但工具行不许横向溢出 composer、状态行也不许被压扁。
  const narrow = await sweep(page, [560, 390], "极窄");
  ok(
    narrow.every((r) => r.toolsWidth <= r.hintWidth + 1),
    "极窄：工具行没横向溢出 composer",
  );

  console.log(`\n截图：${OUT}/1-running.png …`);
  console.log(bad === 0 ? "\nALL OK" : `\n${bad} 处不合格`);
  if (bad) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
  wss.close();
}
