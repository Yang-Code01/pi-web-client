/**
 * Probe: 本机管理 → 考勤 → 请假申请表单，输入框不许被挤出自己那一格 / 卡片。
 *
 * 症状（用户 2026-12-28 报的）：「开始」那一行的日期框 + 钟点下拉本来就比 220px 的网格列宽，
 * 三列并排时最后一列的 `09:00` 被挤到卡片右边框外面。
 *
 * 判据不靠眼睛，按视口宽度逐档量一次：
 *   - 每个 `.at-field` 里的输入框 / 下拉 / chip 右沿不许超过自己那格（`field.right + 1px`）；
 *   - `.at-grid` 与 `.at-card` 都不许横向溢出（`scrollWidth <= clientWidth + 1`）；
 *   - 开始 / 结束都得同时有日期框和钟点下拉（别靠藏掉一个控件过关）。
 * 1200 / 1000 / 900 / 760 / 640 / 480 都扫一遍，另开一档字号 150%。加班申请共用 `.at-grid`，
 * 顺带量一下没被这轮改动带坏。
 *
 * Run: npm run build:web && node probes/attendance-leave-form.mjs
 *
 * `LEAVE_CSS='.at-grid{grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}'` 可把旧样式压回去，
 * 回放原症状（用来确认这条探针真的会红）。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DIST, REPO, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";

const PORT = Number(process.env.ATTENDANCE_LEAVE_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(REPO, ".scratch/attendance-leave-form");
const OVERRIDE = process.env.LEAVE_CSS ?? "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const ok = (cond, what, detail = "") => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`);
  if (!cond) bad += 1;
};

fs.rmSync(OUT, { recursive: true, force: true });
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
const NOW = Date.now();
const SES = {
  id: "probe-attendance-leave",
  name: "请假表单",
  cwd: REPO,
  file: null,
  owned: true,
  origin: "web",
  running: false,
  done: false,
  updatedAt: NOW,
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "",
};
const TODAY = "2026-12-28";
const STATE = {
  configured: true,
  problem: null,
  apiBase: "http://oa.invalid",
  pageBase: "http://oa.invalid",
  account: "JS***5",
  loggedIn: true,
  expiresAt: NOW + 3600_000,
  userName: "测试",
  workNoMask: "JS***5",
  cacheDays: 90,
  cacheFetchedAt: NOW,
  maxDay: "2026-12-31",
};
const PEOPLE = [
  { userId: 1, name: "江伟晨", workNo: "JS0654" },
  { userId: 2, name: "李庆", workNo: "JS0031" },
  { userId: 3, name: "徐凯", workNo: "JS0716" },
];
const LEAVE = {
  applyList: [],
  workflow: {},
  candidates: PEOPLE,
  defaultL1: PEOPLE.slice(0, 1),
  fixedL2: PEOPLE.slice(1),
  compensatory: 32,
  workdays: [TODAY, "2026-12-29", "2026-12-30", "2026-12-31"],
};
const OVERTIME = {
  applyList: [],
  workflow: {},
  reasons: ["项目加班"],
  admitTime: "",
  rule: "",
  candidates: { l1: PEOPLE, l2: PEOPLE },
  fixedL2: PEOPLE.slice(1),
  defaultL1: PEOPLE.slice(0, 1),
  userId: 1,
};
const RECORDS = {
  rows: [],
  summary: { days: 0, attended: 0, missing: 0, overtime: 0, weekendOvertime: 0, lastDay: TODAY },
  range: { start: "2026-12-15", end: TODAY, clamped: false, problem: null },
  source: "live",
  fetchedAt: NOW,
  stale: false,
  problem: null,
};
const REMINDER = {
  enabled: false,
  weekdays: [],
  time: "18:00",
  text: "",
  lastFired: "",
  todayFired: false,
  supported: true,
};
const OVERVIEW = {
  public: false,
  platform: "win32",
  supported: true,
  hostname: "PROBE-PC",
  os: { name: "Windows", version: "11", build: "26200", arch: "x64", uptime: 3600 },
  cpu: { model: "probe", threads: 8 },
  memory: { total: 16 * 2 ** 30, free: 8 * 2 ** 30 },
  disks: [{ root: "C:", total: 512 * 2 ** 30, free: 256 * 2 ** 30 }],
  bridge: { version: "0.1.0", pid: 1, port: PORT, node: "22" },
  updatedAt: NOW,
};
const NETWORK = {
  public: false,
  platform: "win32",
  supported: true,
  adapters: [],
  saved: [],
  winnat: null,
  updatedAt: NOW,
};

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
  if (url.pathname === "/api/sys") {
    const section = url.searchParams.get("section");
    if (section === "overview") return json(200, OVERVIEW);
    if (section === "network") return json(200, NETWORK);
    return json(200, {});
  }
  if (url.pathname === "/api/attendance/state") return json(200, STATE);
  if (url.pathname === "/api/attendance/leave") return json(200, LEAVE);
  if (url.pathname === "/api/attendance/overtime") return json(200, OVERTIME);
  if (url.pathname === "/api/attendance/records") return json(200, RECORDS);
  if (url.pathname === "/api/attendance/reminder") return json(200, REMINDER);
  if (url.pathname.startsWith("/api/attendance/")) return json(200, {});
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end("nope");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

const { WebSocketServer } = await import(pathToFileURL(wsWrapper()).href);
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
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
            sessionId: SES.id,
            state: SES,
            items: [],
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
        sessions: [SES],
        manage: { pin: [], order: [SES.id], archived: [] },
        trash: [],
        tunnel: TUNNEL,
        ui: { chrome: {}, labels: true },
      }),
    );
  });
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

/** 打开本机管理 → 考勤；页面是 SPA，刷新后要重走齿轮抽屉。 */
async function openAttendance(page) {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.locator(".session-card").first().click();
  await page.locator('[data-act="look"]').first().click();
  await page.locator('.st-tabs__btn[data-tab="conn"]').click();
  const conn = page.locator('.set-page[data-page="conn"]');
  await conn.waitFor({ timeout: 10_000 });
  await conn.getByRole("button", { name: "本机管理", exact: true }).first().click();
  await page.locator(".sys-console").waitFor({ timeout: 10_000 });
  await page.locator(".sys-nav__item", { hasText: "考勤" }).click();
  await page.locator(".at-page").waitFor({ timeout: 10_000 });
  if (OVERRIDE) await page.addStyleTag({ content: OVERRIDE });
}

async function openTab(page, label, title) {
  await page.locator(".at-tab", { hasText: label }).click();
  await page.locator(".at-card__title", { hasText: title }).waitFor({ timeout: 10_000 });
  await sleep(200);
}

/** 量一张表单卡片：控件有没有越出自己那格 / 网格 / 卡片。 */
const measure = (page, title) =>
  page.evaluate((title) => {
    const card = [...document.querySelectorAll(".at-card")].find(
      (c) => c.querySelector(".at-card__title")?.textContent?.trim() === title,
    );
    if (!card) return null;
    const grid = card.querySelector(".at-grid");
    if (!grid) return null;
    const gr = grid.getBoundingClientRect();
    const fields = [...grid.querySelectorAll(".at-field")].map((f) => {
      const fr = f.getBoundingClientRect();
      const controls = [...f.querySelectorAll("input, select, .at-chip")];
      const widest = controls.length
        ? Math.round(Math.max(...controls.map((k) => k.getBoundingClientRect().right)))
        : Math.round(fr.right);
      return {
        label: (f.querySelector(".at-field__label")?.textContent ?? "").replace("*", "").trim(),
        fieldRight: Math.round(fr.right),
        widest,
        controls: controls.map((k) => ({
          name: k.dataset.field ?? k.className ?? k.tagName,
          left: Math.round(k.getBoundingClientRect().left),
          right: Math.round(k.getBoundingClientRect().right),
        })),
      };
    });
    return {
      grid: { left: Math.round(gr.left), right: Math.round(gr.right), scrollOver: grid.scrollWidth - grid.clientWidth },
      cardScrollOver: card.scrollWidth - card.clientWidth,
      fields,
      overflowing: fields.filter((f) => f.widest > f.fieldRight + 1.5),
      beyondGrid: fields.filter((f) => f.widest > gr.right + 1.5 || f.widest < gr.left - 1.5),
      cols: getComputedStyle(grid).gridTemplateColumns,
    };
  }, title);

const assertNoOverflow = (m, tag) => {
  if (!m) {
    ok(false, `${tag}：找到表单卡片`);
    return;
  }
  ok(m.overflowing.length === 0, `${tag}：每个控件都在自己那一格里`, JSON.stringify(m.overflowing));
  ok(m.beyondGrid.length === 0, `${tag}：没有控件伸出网格右边`, JSON.stringify(m.beyondGrid));
  ok(m.grid.scrollOver <= 1, `${tag}：网格不横向溢出`, `scrollOver=${m.grid.scrollOver} cols=${m.cols}`);
  ok(m.cardScrollOver <= 1, `${tag}：卡片不横向溢出`, `scrollOver=${m.cardScrollOver}`);
};

const leaveFieldsComplete = async (page) => {
  for (const title of ["开始", "结束"]) {
    const counts = await page.evaluate((title) => {
      const card = [...document.querySelectorAll(".at-card")].find(
        (c) => c.querySelector(".at-card__title")?.textContent?.trim() === "新的请假申请",
      );
      const f = [...(card?.querySelectorAll(".at-field") ?? [])].find((x) =>
        (x.querySelector(".at-field__label")?.textContent ?? "").includes(title),
      );
      return {
        day: f?.querySelectorAll('input[type="date"]').length ?? 0,
        hour: f?.querySelectorAll("select.at-hour").length ?? 0,
      };
    }, title);
    ok(counts.day === 1 && counts.hour === 1, `请假「${title}」同时有日期框和钟点下拉`, JSON.stringify(counts));
  }
};

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  await openAttendance(page);

  // 1) 请假申请：逐档宽度量一遍。改前 1600 档「开始」的钟点就出了卡片右边框 65px。
  await openTab(page, "请假申请", "新的请假申请");
  for (const width of [1600, 1440, 1280, 1120, 1024, 900, 760, 640, 480]) {
    await page.setViewportSize({ width, height: 1000 });
    await sleep(220);
    const m = await measure(page, "新的请假申请");
    assertNoOverflow(m, `请假 ${width}px`);
    if (width === 1600) {
      await leaveFieldsComplete(page);
      await page.locator(".sys-console").screenshot({ path: path.join(OUT, "leave-1600.png") });
    }
  }

  // 2) 加班申请共用同一套 .at-grid：顺带确认没被挤坏。
  await page.setViewportSize({ width: 1600, height: 1000 });
  await sleep(200);
  await openTab(page, "加班申请", "新的加班申请");
  for (const width of [1600, 1280, 1024]) {
    await page.setViewportSize({ width, height: 1000 });
    await sleep(220);
    assertNoOverflow(await measure(page, "新的加班申请"), `加班 ${width}px`);
  }

  // 3) 字号 150%：控制台整体缩放，量到的仍是视觉 px；不变量和 100% 一样。
  const zoomCtx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: "zh-CN" });
  await zoomCtx.addInitScript(() => {
    const p = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
    p.scale = 1.5;
    localStorage.setItem("pi.prefs", JSON.stringify(p));
  });
  const zoomPage = await zoomCtx.newPage();
  zoomPage.on("pageerror", (e) => console.log("pageerror:", e.message));
  await openAttendance(zoomPage);
  await openTab(zoomPage, "请假申请", "新的请假申请");
  for (const width of [1600, 1280, 1024]) {
    await zoomPage.setViewportSize({ width, height: 1000 });
    await sleep(220);
    const z = await zoomPage.evaluate(() => getComputedStyle(document.getElementById("app")).zoom);
    assertNoOverflow(await measure(zoomPage, "新的请假申请"), `请假 150% ${width}px`);
    if (width === 1280) {
      ok(Math.abs(Number(z) - 1.5) < 0.01, "字号 150% 真的生效", `zoom=${z}`);
      await zoomPage.locator(".sys-console").screenshot({ path: path.join(OUT, "leave-150-1280.png") });
    }
  }
  await zoomCtx.close();

  console.log(`\n截图：${OUT}/leave-1600.png · leave-150-1280.png`);
  console.log(bad === 0 ? "\nALL OK" : `\n${bad} 处不合格`);
  if (bad) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
  wss.close();
}
