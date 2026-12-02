/**
 * Probe: 终端多开 + 卡片行（#848 / D501）。
 *
 * 两层，因为 xterm 画在 canvas 上、DOM 里读不到字：
 *
 *   1. UI：一个终端时还是原来的标签条；`＋` 出第二台 → 卡片行接管、标签条收起；点卡片切 body；
 *      折叠 / 展开（含刷新后记住）；退出码画成 ✗7；「清掉已退出的」只清退出的；右键菜单四项、
 *      「关闭其他」只关同组；× 只关那一张；开到第 13 个只提醒一次。
 *   2. 协议层：另开一个 WS 客户端向两个 shell 各打一个标记，确认回显各回各的 id（两个真进程）。
 *
 * AI 那一组（AI 角标、「关闭其他」不连坐 AI）在 `probes/term-ai-tab.mjs` 里量 —— 那里是假桥，
 * 能直接推 AI 帧；这里要的是真 pty。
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
const cardCount = () => page.locator(".term-card").count();
const cardIds = () => page.locator(".term-card").evaluateAll((ns) => ns.map((n) => n.dataset.id ?? ""));
const visibleBodyId = () => page.locator(".term-body:not([hidden])").getAttribute("data-id");
const bodyBox = async () => (await page.locator(".term-bodies").boundingBox())?.height ?? 0;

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
const cardsState = await page.evaluate(() => {
  const row = document.querySelector(".term-cards");
  return row ? { hidden: row.hidden, display: getComputedStyle(row).display } : null;
});
ok(
  cardsState?.hidden === true && (await page.locator(".term-card:visible").count()) === 0,
  `一台时卡片行不露出来 ${JSON.stringify(cardsState)}`,
);
ok(await page.locator(".term-tabs").isVisible(), "一台时还是原来的标签条");
ok(await page.locator(".term-fold").isHidden(), "一台时没有折叠按钮");
ok(await page.locator(".term-prune").isHidden(), "没有已退出的终端时不出现「清掉已退出的」");

// --- the second shell switches the dock to cards ---------------------------------------------------
ok(await addShell(), "＋ 再开一台");
ok(await waitFor(async () => (await cardCount()) === 2), "两张卡片");
ok(await page.locator(".term-cards").isVisible(), "卡片行露出来了");
// #854：顶栏那颗「终端 2」会被 paintChrome() 重画（切会话 / 改语言 / 拖窗口都经过它）。
// 以前它直接 setWideLabel 成「终端」，数量与 AI 徽标一起消失 —— 拖一下窗口就能复现。
const termChipText = async () => (await page.locator('[data-act="terminal"]').innerText()).trim();
ok((await termChipText()).includes("2"), `顶栏按钮写着终端数量 (${await termChipText()})`);
await page.setViewportSize({ width: 1400, height: 900 });
await sleep(400);
ok((await termChipText()).includes("2"), `paintChrome 之后数量还在 (${await termChipText()})`);
await page.setViewportSize({ width: 1440, height: 900 });
await sleep(200);
ok(await page.locator(".term-tabs").isHidden(), "标签条收起（同一个名字不出现两次）");
ok(await page.locator(".term-fold").isVisible(), "多了折叠按钮");
ok((await page.locator(".term-body:not([hidden])").count()) === 1, "任何时刻只有一个 body 可见");

const names = await page.locator(".term-card-name").allTextContents();
const dirs = await page.locator(".term-card-dir").allTextContents();
ok(names.length === 2 && names[0] !== names[1], `两张卡的名字可区分 (${JSON.stringify(names)})`);
ok(
  dirs.every((d) => d.trim().length > 0),
  `卡片上写着目录 (${JSON.stringify(dirs)})`,
);
ok((await page.locator(".term-card.on").count()) === 1, "只有一张卡片是当前的");

const [idA, idB] = await cardIds();
ok(Boolean(idA) && Boolean(idB) && idA !== idB, "每张卡带着自己的 shell id");
await page.locator(`.term-card[data-id="${idA}"]`).click();
await sleep(200);
ok((await visibleBodyId()) === idA, `点卡片切到那一台 (${await visibleBodyId()} vs ${idA})`);
ok((await page.locator(`.term-card[data-id="${idA}"]`).getAttribute("class"))?.includes("on"), "点了的那张变成当前");

// --- fold: the row goes away and the body gets the height back -------------------------------------
const tallBefore = await bodyBox();
await page.locator(".term-fold").click();
await waitFor(async () => await page.locator(".term-cards").isHidden(), 3000);
ok(await page.locator(".term-cards").isHidden(), "折叠后卡片行藏起来");
const tallAfter = await bodyBox();
ok(tallAfter > tallBefore + 20, `折叠把高度还给正文 (${Math.round(tallBefore)} → ${Math.round(tallAfter)})`);

// --- it remembers across a reload -----------------------------------------------------------------
await page.reload({ waitUntil: "domcontentloaded" });
// 刷新后偶尔会先落在登录页（桥那一刻的 cookie 验不过），跟首次登录同一条路再进一次。
await page.waitForSelector('.session-card, .new-session, input[type="password"]', { timeout: 20000 });
if (await page.locator('input[type="password"]').count()) {
  await page.fill('input[type="password"]', pass);
  await page.click('button:has-text("进入")');
}
await page.waitForSelector(".session-card, .new-session", { timeout: 20000 });
await sleep(1200);
await openDock();
ok(await waitFor(async () => (await cardCount()) >= 2, 15000), "刷新后接管回两台（卡片行还在）");
ok(await page.locator(".term-cards").isHidden(), "折叠状态记住了");
ok((await page.locator(".term-fold").textContent()) === "▸", "折叠按钮换成 ▸");
await page.locator(".term-fold").click();
await waitFor(async () => await page.locator(".term-cards").isVisible(), 3000);

// --- 收起再打开：「正在输出」的每秒重画要自己恢复（否则卡片会一直停在旧状态） ---------------------
await page.locator(".term-dock .min-btn").click();
await waitFor(async () => !(await page.locator(".term-dock").isVisible()), 5000);
await page.locator('[data-act="terminal"]').click();
await waitFor(async () => page.locator(".term-dock").isVisible(), 8000);

// --- one shell exits: the card says so, and the prune button appears -------------------------------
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
    async () => (await page.locator(`.term-card[data-id="${clockId}"].term-card-run`).count()) === 1,
    2600,
  );
}
ok(sawRun, "重新打开后卡片跟着输出亮起来（每秒重画恢复了）");
ok(
  await waitFor(
    async () => (await page.locator(`.term-card[data-id="${clockId}"].term-card-idle`).count()) === 1,
    6000,
  ),
  "输出停下之后自己回到空闲（没有页面事件也会重画）",
);

// 每秒重画不许把卡片移走：焦点该留在原地（用 Tab 聚焦的人不该被打断）。
const focusId = (await cardIds())[0];
await page.locator(`.term-card[data-id="${focusId}"]`).focus();
await sleep(2500);
const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-id") ?? "");
ok(focused === focusId, `每秒重画不抢卡片焦点（activeElement=${focused}）`);

const ids = await cardIds();
const exitId = ids[1];
// 跟用户一样：点进那一台（卡片 → 终端正文），敲 `exit 7`。
await page.locator(`.term-card[data-id="${exitId}"]`).click();
await sleep(200);
await page.locator(".term-body:not([hidden])").click();
await page.keyboard.type("exit 7");
await page.keyboard.press("Enter");
const exited = await waitFor(async () => (await page.locator(".term-card-bad").count()) === 1, 15000);
ok(exited, `退出的那张变成 ✗${exited ? "" : ` (frames: ${[...new Set(frames.map((f) => f.type))].join(",")})`}`);
ok(
  (await page.locator(`.term-card[data-id="${exitId}"] .term-card-code`).textContent()) === "✗7",
  "卡片上写着退出码 7",
);
ok(await page.locator(".term-prune").isVisible(), "有已退出的终端了，「清掉已退出的」露面");

await page.locator(".term-prune").click();
if (!(await waitFor(async () => (await cardCount()) === 1, 5000))) {
  // 那次点击没生效：把现场写下来再补一次（真坏了的话第二次也过不了，不会是假绿）。
  log("prune: first click left", JSON.stringify(await cardIds()));
  await page.locator(".term-prune").click();
}
ok(await waitFor(async () => (await cardCount()) === 1, 5000), "清掉已退出的之后只剩一台");
ok(await page.locator(".term-tabs").isVisible(), "回到一台时标签条又回来了");
ok(await page.locator(".term-cards").isHidden(), "一台时卡片行收起");

// --- protocol layer: two processes, not one view ---------------------------------------------------
ok(await addShell(), "再开一台，回到卡片形态");
ok(await waitFor(async () => (await cardCount()) === 2), "两张卡片");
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
await page.locator(`.term-card[data-id="${p1}"]`).click({ button: "right" });
await page.waitForSelector(".term-card-menu", { timeout: 5000 });
const menu = await page.locator(".term-card-menu .term-menu-item").allTextContents();
ok(
  JSON.stringify(menu) === JSON.stringify(["切过去", "复制目录", "关闭", "关闭其他"]),
  `右键菜单四项 (${JSON.stringify(menu)})`,
);
await page.locator(".term-card-menu .term-menu-item", { hasText: "复制目录" }).click();
const clip = await page.evaluate(() => navigator.clipboard.readText());
const cardDir = ((await page.locator(`.term-card[data-id="${p1}"] .term-card-dir`).textContent()) ?? "").trim();
ok(
  clip.replace(/[\\/]+$/, "").endsWith(cardDir) && clip.length > cardDir.length,
  `剪贴板里是那张卡的目录 (${clip} vs 卡片上的 ${cardDir})`,
);

// --- × closes just that one -----------------------------------------------------------------------
await page.locator(`.term-card[data-id="${p2}"] .term-card-x`).click();
ok(await waitFor(async () => (await cardCount()) === 1, 5000), "× 只关自己那一张");

// --- 关闭其他 only closes the same group ----------------------------------------------------------
ok((await addShell()) && (await addShell()), "再开两台（一共三张卡）");
ok(await waitFor(async () => (await cardCount()) === 3), "三张卡片");
const three = await cardIds();
await page.locator(`.term-card[data-id="${three[1]}"]`).click({ button: "right" });
await page.waitForSelector(".term-card-menu", { timeout: 5000 });
await page.locator(".term-card-menu .term-menu-item", { hasText: "关闭其他" }).click();
ok(await waitFor(async () => (await cardCount()) === 1, 8000), "「关闭其他」关掉同组的另外两张");
ok((await cardIds())[0] === three[1], "留下的正是右键的那一张");

// --- 13 live terminals: no refusal, and exactly one reminder ---------------------------------------
const openViaWs = async () => {
  const before = await cardCount();
  sock.send(JSON.stringify({ type: "term.open", cols: 80, rows: 24, cwd: WORK, shell: "cmd" }));
  return waitFor(async () => (await cardCount()) > before, 25000);
};
for (let i = 0; i < 12; i += 1) assert(await openViaWs(), `第 ${i + 2} 个终端`);
ok((await cardCount()) === 13, `13 个终端同时开着（${await cardCount()}）`);
// 当前那张卡片必须整张落在可见窗口里，而且这一行真的需要横滚（D501 的「跟着当前卡片走」）。
const rowBox = await page.locator(".term-cards").boundingBox();
const activeBox = await page.locator(".term-card.on").boundingBox();
const right = (activeBox?.x ?? 0) + (activeBox?.width ?? 0);
const rowRight = (rowBox?.x ?? 0) + (rowBox?.width ?? 0);
ok(
  Boolean(activeBox) && activeBox.x >= (rowBox?.x ?? 0) - 1 && right <= rowRight + 1,
  `当前卡片在可见范围内（${Math.round(activeBox?.x ?? 0)}..${Math.round(right)} 落在 ${Math.round(rowBox?.x ?? 0)}..${Math.round(rowRight)}）`,
);
ok(await page.locator(".term-cards").evaluate((n) => n.scrollWidth > n.clientWidth), "13 张卡时卡片行真的需要横滚");
const toast = page.locator(".fail-toast");
ok(await waitFor(async () => (await toast.count()) > 0, 8000), "开到第 13 个时提醒了");
ok((await toast.textContent())?.includes("已经有 13 个终端在跑"), `提醒里写着 13 (${await toast.textContent()})`);
ok(await waitFor(async () => (await toast.count()) === 0, 9000), "提醒自己消失");
assert(await openViaWs(), "第 14 个照样能开");
await sleep(1500);
ok((await page.locator(".fail-toast").count()) === 0, "第 14 个不再重复提醒");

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
