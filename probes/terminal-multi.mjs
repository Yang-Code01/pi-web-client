/**
 * Probe: 终端多开 + C′ 双主控头部（#848 / D501 / C′）。
 *
 * 两层，因为 xterm 画在 canvas 上、DOM 里读不到字：
 *
 *   1. UI：一个终端时头部只有「我的」一个 chip；`＋` 再开一台 → 计数变 2、chip 还是只露当前那台；
 *      点 `⌄` 只展开这一组的列表、Esc / 点外部收起；行点击切 body；退出码画成 ✗7；
 *      「清掉已退出的」只清退出的；右键菜单四项、「关闭其他」只关同组；× 只关那一行；
 *      开到第 13 个只提醒一次，列表自己滚到当前那台。
 *   2. 协议层：另开一个 WS 客户端向两个 shell 各打一个标记，确认回显各回各的 id（两个真进程）。
 *
 * AI 那一组（AI 角标、分组隔离、「关闭其他」不连坐 AI）在 `probes/term-ai-tab.mjs` 里量 —— 那里是
 * 假桥，能直接推 AI 帧；这里要的是真 pty。
 *
 * Run: npm run build:web && npm run build:bridge && node probes/terminal-multi.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(REPO, "web/dist");
const ROOT = path.join(REPO, ".scratch/terminal-multi");
const STATE = path.join(ROOT, "state");
const WORK = path.join(ROOT, "work");
const PORT = 7896;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};

async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(150);
  }
  return false;
}

// --- a real bridge (node-pty lives there) with its own state, so nothing of yours is touched ------
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
const spawnEnv = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_ROOT: DIST,
  PI_WEB_NO_EXT: "1",
};
// 探针可能正跑在另一个 bridge 的子进程里：那份 `PI_HOST_LINK` 会让新桥以为自己是「脑」，
// 于是它去找别人的管道，而不是自己监听端口（实测：healthz 一直 000）。
delete spawnEnv.PI_HOST_LINK;
delete spawnEnv.PI_HOST_PID;
const child = spawn(process.execPath, [path.join(REPO, "bridge/dist/index.js")], {
  cwd: REPO,
  stdio: ["ignore", "pipe", "pipe"],
  env: spawnEnv,
});
const bridgeLog = [];
child.stdout.on("data", (b) => bridgeLog.push(String(b)));
child.stderr.on("data", (b) => bridgeLog.push(String(b)));
const stop = () => {
  try {
    child.kill();
  } catch {
    /* already gone */
  }
};
process.on("exit", stop);
let up = false;
for (let i = 0; i < 100; i += 1) {
  try {
    if ((await fetch(`${BASE}/healthz`)).ok) {
      up = true;
      break;
    }
  } catch {
    /* not up yet */
  }
  await sleep(200);
}
if (!up) {
  console.log(bridgeLog.join("").slice(-2000));
  throw new Error("the probe's bridge never came up");
}
const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
const login = await fetch(`${BASE}/api/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ passphrase: pass }),
});
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
ok(Boolean(cookie), "logged in");

// --- UI layer ------------------------------------------------------------------------------------
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const page = await (
  await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    permissions: ["clipboard-read", "clipboard-write"],
  })
).newPage();
page.on("pageerror", (e) => log("pageerror:", e.message));
await page.goto(BASE, { waitUntil: "domcontentloaded" });
// 登录表单是连上之后才画出来的：先等「要口令」或「已经在会话列表」二者之一，别抢在渲染前面探测。
await page.waitForSelector('.session-card, .new-session, input[type="password"]', { timeout: 20000 });
if (await page.locator('input[type="password"]').count()) {
  await page.fill('input[type="password"]', pass);
  await page.click('button:has-text("进入")');
}
await page.waitForSelector(".session-card, .new-session", { timeout: 20000 });

// A session whose cwd is the fixture dir, so the shells start somewhere harmless.
await page.evaluate(async (cwd) => {
  const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.send(JSON.stringify({ type: "create", cwd, name: "终端多开" }));
  await new Promise((r) => {
    ws.addEventListener("message", (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.type === "session" || m.type === "session.state") r();
      } catch {
        /* not ours */
      }
    });
    setTimeout(r, 15000);
  });
  ws.close();
}, WORK);
await sleep(1200);

const bodyCount = () => page.locator(".term-body").count();
const cardCount = () => page.locator(".term-blk").count();
const cardIds = () => page.locator(".term-blk").evaluateAll((ns) => ns.map((n) => n.dataset.id ?? ""));
const visibleBodyId = () => page.locator(".term-body:not([hidden])").getAttribute("data-id");
const mine = () => page.locator('.term-grp[data-group="mine"]');
const minePop = () => page.locator('.term-tray-sec[data-group="mine"]');
const chipName = (group = "mine") => page.locator(`.term-grp[data-group="${group}"] .term-fname`).innerText();
const groupCount = (group = "mine") => page.locator(`.term-grp[data-group="${group}"] .term-gnum`).innerText();

/** 点那一段的图标打开它的展开条（已经开着就不动）。 */
async function openPop(group = "mine") {
  const pop = page.locator(`.term-tray-sec[data-group="${group}"]`);
  if (await pop.isHidden()) await page.locator(`.term-grp[data-group="${group}"] .term-gbtn`).click();
  await pop.waitFor({ state: "visible", timeout: 4000 });
  return pop;
}

async function openDock() {
  await page.locator('[data-act="terminal"]').click();
  await page.waitForSelector(".term-dock:not([hidden])", { timeout: 20000 });
  // 多个标签时第一个 `.term-body` 可能正好是隐藏的那个，得点名「可见的」。
  await page.waitForSelector(".term-body:not([hidden]) .xterm", { timeout: 20000 });
}

/** ＋ 之后可能先弹 shell 菜单（本机两种以上 shell）；两种都算「再开一台」。 */
async function addShell() {
  const before = await bodyCount();
  await page.locator(".term-new").click();
  const item = page.locator(".term-menu-item").first();
  if (await item.count()) await item.click();
  return waitFor(async () => (await bodyCount()) > before, 25000);
}

await openDock();
ok((await bodyCount()) === 1, "顶栏「>_ 终端」给一台");
ok((await page.locator(".term-groups").isVisible()) && (await mine().count()) === 1, "头部是两段叠块（人 / AI）");
ok((await groupCount()) === "1", `人那段计数写着 1 (${await groupCount()})`);
ok((await chipName()).length > 0, `人那段的叠块露着当前那台 (${await chipName()})`);
ok(await minePop().isHidden(), "一上来展开条是收起的");
ok(
  (await page.locator(".term-fdot-run, .term-fdot-idle, .term-fdot-ok, .term-fdot-bad").count()) === 1,
  "叠块上带状态点",
);

// --- `⌄` opens the group's list, Esc / outside click closes it ------------------------------------
await openPop();
ok((await minePop().locator(".term-blk").count()) === 1, "列表里就这一台");
ok((await minePop().locator(".term-blk.on").count()) === 1, "当前那次在列表里是 on");
ok(
  (await minePop().locator(".term-tray-label").innerText()).includes("1"),
  `展开条写着台数 (${await minePop().locator(".term-tray-label").innerText()})`,
);
await page.locator('.term-grp[data-group="mine"] .term-gbtn').focus();
await page.keyboard.press("Escape");
ok(await waitFor(async () => minePop().isHidden(), 2000), "Esc 收起列表");
await openPop();
// 点终端正文（命令行那一块）不许把它收进去：展开发着还得能敲命令、拖选文本（用户 2026-12-03）。
await page.locator(".term-body:not([hidden])").click();
await sleep(300);
ok(await minePop().isVisible(), "点正文（命令行）展开条留着");
await page.mouse.click(5, 5);
ok(await waitFor(async () => minePop().isHidden(), 2000), "点 dock 外面才收起列表");

// --- the second shell bumps the count, chip still shows only the current one -----------------------
ok(await addShell(), "＋ 再开一台");
ok(await waitFor(async () => (await groupCount()) === "2", 5000), "「我的」计数变成 2");
ok(await minePop().isHidden(), "新开一台之后列表是收起的");
// #854：顶栏那颗「终端 2」会被 paintChrome() 重画（切会话 / 改语言 / 拖窗口都经过它）。
// 以前它直接 setWideLabel 成「终端」，数量与 AI 徽标一起消失 —— 拖一下窗口就能复现。
const termChipText = async () => (await page.locator('[data-act="terminal"]').innerText()).trim();
ok((await termChipText()).includes("2"), `顶栏按钮写着终端数量 (${await termChipText()})`);
await page.setViewportSize({ width: 1400, height: 900 });
await sleep(400);
ok((await termChipText()).includes("2"), `paintChrome 之后数量还在 (${await termChipText()})`);
await page.setViewportSize({ width: 1440, height: 900 });
await sleep(200);
ok((await page.locator(".term-body:not([hidden])").count()) === 1, "任何时刻只有一个 body 可见");

// --- switching: open the list, click the other row -------------------------------------------------
const [idA, idB] = await cardIds();
ok(Boolean(idA) && Boolean(idB) && idA !== idB, "每一行带着自己的 shell id");
await openPop();
const names = await minePop().locator(".term-blk-name").allTextContents();
const dirs = await minePop()
  .locator(".term-blk")
  .evaluateAll((ns) => ns.map((n) => n.dataset.cwd ?? ""));
ok(names.length === 2 && names[0] !== names[1], `两行名字可区分 (${JSON.stringify(names)})`);
ok(
  dirs.every((d) => d.trim().length > 0),
  `行上记得自己的目录 (${JSON.stringify(dirs)})`,
);
const target = (await visibleBodyId()) === idA ? idB : idA;
const targetName = (await minePop().locator(`.term-blk[data-id="${target}"] .term-blk-name`).innerText()).trim();
await minePop().locator(`.term-blk[data-id="${target}"]`).click();
ok(
  await waitFor(async () => (await visibleBodyId()) === target, 5000),
  `点一行切到那一台 (${await visibleBodyId()} vs ${target})`,
);
ok(await minePop().isVisible(), "切完展开条还开着（要连着点几台对比）");
ok((await chipName()).trim() === targetName, `chip 换成那一台的名字 (${await chipName()} vs ${targetName})`);
ok((await minePop().locator(`.term-blk[data-id="${target}"]`).getAttribute("class"))?.includes("on"), "那一行变成当前");

// --- one shell exits: its row says so, and the prune button appears --------------------------------
const { WebSocket } = await import(pathToFileURL(path.join(REPO, "bridge/node_modules/ws/wrapper.mjs")).href);
const sock = new WebSocket(`${BASE.replace("http", "ws")}/ws`, { headers: { cookie } });
const frames = [];
sock.on("message", (raw) => {
  try {
    frames.push(JSON.parse(String(raw)));
  } catch {
    /* not json */
  }
});
await new Promise((r) => sock.on("open", r));
await sleep(300);
ok(sock.readyState === 1, "协议层另开一个 WS 客户端连上了");

// 这条输出不触发任何页面事件：能不能看到 ● 全靠那个 1 秒的钟（收起再打开后它得自己回来）。
// 发几遍再等：钟是 1 秒一格、● 只亮 1.5 秒，一发一等都踩在窗口上就会假阳。
const clockId = (await cardIds())[0];
let sawRun = false;
for (let i = 0; i < 3 && !sawRun; i += 1) {
  sock.send(JSON.stringify({ type: "term.input", id: clockId, data: "echo clock-tick\n" }));
  sawRun = await waitFor(
    async () => (await page.locator(`.term-blk[data-id="${clockId}"].term-blk-run`).count()) === 1,
    2600,
  );
}
ok(sawRun, "行跟着输出亮起来（每秒重画）");
ok(
  await waitFor(async () => (await page.locator(`.term-blk[data-id="${clockId}"].term-blk-idle`).count()) === 1, 6000),
  "输出停下之后自己回到空闲（没有页面事件也会重画）",
);

// 每秒重画不许把行移走：焦点该留在原地（用 Tab 聚焦的人不该被打断）。
await openPop();
const focusId = (await cardIds())[0];
await minePop().locator(`.term-blk[data-id="${focusId}"]`).focus();
await sleep(2500);
const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-id") ?? "");
ok(focused === focusId, `每秒重画不抢行的焦点（activeElement=${focused}）`);
await page.locator('.term-grp[data-group="mine"] .term-gbtn').focus();
await page.keyboard.press("Escape");

const ids = await cardIds();
const exitId = ids[1];
// 跟用户一样：打开列表点那一行（切过去），敲 `exit 7`。
await openPop();
await minePop().locator(`.term-blk[data-id="${exitId}"]`).click();
await sleep(200);
await page.locator(".term-body:not([hidden])").click();
await page.keyboard.type("exit 7");
await page.keyboard.press("Enter");
const exitRow = () => page.locator(`.term-blk[data-id="${exitId}"]`);
const exited = await waitFor(
  async () => (await page.locator(`.term-blk[data-id="${exitId}"].term-blk-bad`).count()) === 1,
  15000,
);
// 失败时把现场写进断言：类名与行上的退出码，总比一句「变成 ✗」能定位。
const exitClass = (await exitRow().count())
  ? ((await exitRow().getAttribute("class")) ?? "")
  : "(这一行已经不在 DOM 里)";
const exitCode = (await exitRow().count()) ? ((await exitRow().locator(".term-blk-code").textContent()) ?? "") : "";
ok(exited, `退出的那一行变成 ✗（class=${exitClass}，行上写着 ${exitCode || "空"}）`);
ok((await page.locator(`.term-blk[data-id="${exitId}"] .term-blk-code`).textContent()) === "✗7", "行上写着退出码 7");
await openPop();
ok(await minePop().locator(".term-tray-prune").isVisible(), "有已退出的终端了，「清掉已退出的」露面");
await minePop().locator(".term-tray-prune").click();
if (!(await waitFor(async () => (await cardCount()) === 1, 5000))) {
  // 那次点击没生效：把现场写下来再补一次（真坏了的话第二次也过不了，不会是假绿）。
  log("prune: first click left", JSON.stringify(await cardIds()));
  await openPop();
  await minePop().locator(".term-tray-prune").click();
}
ok(await waitFor(async () => (await cardCount()) === 1, 5000), "清掉已退出的之后只剩一台");

// --- protocol layer: two processes, not one view ---------------------------------------------------
ok(await addShell(), "再开一台，回到两行");
ok(await waitFor(async () => (await cardCount()) === 2, 5000), "两行");
const [p1, p2] = await cardIds();
const marker = (tag) => `MK_${tag}_${Date.now().toString(36)}`;
const marks = { [p1]: marker("one"), [p2]: marker("two") };
const hits = (id) =>
  frames
    .filter((f) => f.type === "term.data" && f.id === id)
    .map((f) => String(f.data ?? ""))
    .join("");
for (const [id, text] of Object.entries(marks))
  sock.send(JSON.stringify({ type: "term.input", id, data: `echo ${text}\n` }));
const gotOne = await waitFor(() => hits(p1).includes(marks[p1]), 15000);
const gotTwo = await waitFor(() => hits(p2).includes(marks[p2]), 15000);
ok(gotOne, `第一台的 shell 把标记回给了自己 (${hits(p1).length} chars)`);
ok(gotTwo, `第二台的 shell 把标记回给了自己 (${hits(p2).length} chars)`);
ok(!hits(p1).includes(marks[p2]) && !hits(p2).includes(marks[p1]), "两条流不串线（真的是两个进程）");

// --- right-click menu: four items, and 复制目录 really copies --------------------------------------
await openPop();
await minePop().locator(`.term-blk[data-id="${p1}"]`).click({ button: "right" });
await page.waitForSelector(".term-blk-menu", { timeout: 5000 });
const menu = await page.locator(".term-blk-menu .term-menu-item").allTextContents();
ok(
  JSON.stringify(menu) === JSON.stringify(["切过去", "复制目录", "关闭", "关闭其他"]),
  `右键菜单四项 (${JSON.stringify(menu)})`,
);
await page.locator(".term-blk-menu .term-menu-item", { hasText: "复制目录" }).click();
const clip = await page.evaluate(() => navigator.clipboard.readText());
const cardDir = ((await page.locator(`.term-blk[data-id="${p1}"]`).getAttribute("data-cwd")) ?? "").trim();
ok(
  clip.replace(/[\\/]+$/, "") === cardDir.replace(/[\\/]+$/, ""),
  `剪贴板里是那一行的目录 (${clip} vs 行上的 ${cardDir})`,
);

// --- × closes just that one -----------------------------------------------------------------------
await openPop();
await minePop().locator(`.term-blk[data-id="${p2}"] .term-blk-x`).click();
ok(await waitFor(async () => (await cardCount()) === 1, 5000), "× 只关自己那一行");

// --- 关闭其他 only closes the same group ----------------------------------------------------------
ok((await addShell()) && (await addShell()), "再开两台（一共三行）");
ok(await waitFor(async () => (await cardCount()) === 3, 5000), "三行");
const three = await cardIds();
if (three.length !== 3) {
  log(
    "ID-MISMATCH",
    JSON.stringify(three),
    "count",
    await cardCount(),
    "dom",
    JSON.stringify(await page.locator(".term-blk").evaluateAll((ns) => ns.map((n) => n.outerHTML.slice(0, 90)))),
  );
}
await openPop();
await minePop().locator(`.term-blk[data-id="${three[1]}"]`).click({ button: "right" });
await page.waitForSelector(".term-blk-menu", { timeout: 5000 });
await page.locator(".term-blk-menu .term-menu-item", { hasText: "关闭其他" }).click();
ok(await waitFor(async () => (await cardCount()) === 1, 8000), "「关闭其他」关掉同组的另外两行");
ok((await cardIds())[0] === three[1], "留下的正是右键的那一行");

// --- 13 live terminals: no refusal, one reminder, and the list scrolls to the active one -----------
const openViaWs = async () => {
  const before = await cardCount();
  sock.send(JSON.stringify({ type: "term.open", cols: 80, rows: 24, cwd: WORK, shell: "cmd" }));
  return waitFor(async () => (await cardCount()) > before, 25000);
};
for (let i = 0; i < 12; i += 1) assert(await openViaWs(), `第 ${i + 2} 个终端`);
ok((await cardCount()) === 13, `13 个终端同时开着（${await cardCount()}）`);
ok((await groupCount()) === "13", `「我的」计数写着 13 (${await groupCount()})`);

// 当前那块必须整块落在展开条的可视范围里，而且展开条真的需要横滚（S1 的「跟着当前块走」）。
await openPop();
// 1440 宽下 13 块可能刚好排得开：先量一次，不溢就缩到 1100 再量，量完恢复。
const measureTray = () =>
  page.locator(".term-tray").evaluate((n) => {
    const a = n.querySelector(".term-tray-list .term-blk.on");
    const nr = n.getBoundingClientRect();
    const ar = a?.getBoundingClientRect();
    return { scrolls: n.scrollWidth > n.clientWidth + 2, nr, ar };
  });
let listMetrics = await measureTray();
if (!listMetrics.scrolls) {
  await page.setViewportSize({ width: 1100, height: 900 });
  await sleep(400);
  listMetrics = await measureTray();
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(200);
}
const within =
  listMetrics.ar && listMetrics.ar.left >= listMetrics.nr.left - 1 && listMetrics.ar.right <= listMetrics.nr.right + 1;
ok(
  Boolean(listMetrics.ar) && within,
  `当前那一块在展开条可视范围内（${JSON.stringify(listMetrics.ar)} / ${JSON.stringify(listMetrics.nr)}）`,
);
ok(listMetrics.scrolls, "13 个时展开条真的需要滚");
const toast = page.locator(".fail-toast");
ok(await waitFor(async () => (await toast.count()) > 0, 8000), "开到第 13 个时提醒了");
ok((await toast.textContent())?.includes("已经有 13 个终端在跑"), `提醒里写着 13 (${await toast.textContent()})`);
ok(await waitFor(async () => (await toast.count()) === 0, 9000), "提醒自己消失");
assert(await openViaWs(), "第 14 个照样能开");
await sleep(1500);
ok((await page.locator(".fail-toast").count()) === 0, "第 14 个不再重复提醒");

// --- 拖 dock 的全程不出「手」(用户 2026-12-03：抓在标题条上一拖就冒出手光标) ----------------------
const titleBox = await page.locator(".term-head-title").boundingBox();
if (titleBox) {
  const gx = titleBox.x + titleBox.width / 2;
  const gy = titleBox.y + titleBox.height / 2;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + 30, gy + 12);
  await sleep(150);
  const dragCur = await page.evaluate(() => ({
    dragging: document.body.classList.contains("win-dragging"),
    head: getComputedStyle(document.querySelector(".term-head")).cursor,
    bodies: getComputedStyle(document.querySelector(".term-bodies")).cursor,
  }));
  await page.mouse.up();
  ok(dragCur.dragging, "标题条按下去真的在拖（body.win-dragging）");
  ok(dragCur.head === "default" && dragCur.bodies === "default", `拖动时不出抓手 (${JSON.stringify(dragCur)})`);
} else {
  ok(false, "量不到标题条，拖动手势这条没测成");
}

// --- cleanup ---------------------------------------------------------------------------------------
for (const id of await cardIds()) sock.send(JSON.stringify({ type: "term.close", id }));
sock.close();
await browser.close();
stop();
console.log(bad ? `\n${bad} FAILURE(S)` : "\nall checks passed");
process.exitCode = bad ? 1 : 0;

/** 探针里的硬断言：和 `ok` 分开，失败时整条流程停在这里（下面的步骤没有意义）。 */
function assert(cond, what) {
  ok(cond, what);
  if (!cond) throw new Error(`stopped: ${what}`);
}
