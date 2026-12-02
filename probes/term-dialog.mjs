/**
 * Probe: D92 — 终端是顶栏「产物」旁边那颗按钮弹出的 dialog。
 *
 * 要验四件事：
 *   1. 位置：顶栏 `[data-act]` 的顺序是 产物 → 终端 → 文件管理器，右栏（需要你）里那颗「打开终端」已经没了；
 *   2. 弹出 / 最小化：「－」只是把 dialog 收起来，标签还在，顶栏按钮亮着并写着数量；
 *   3. 进程一直在跑：收起期间从另一个 WS 往同一个 shell 打一条命令，再打开还能在同一个标签里看到它；
 *   4. 刷新页面后不自动弹窗，按钮上有数量，点一下回到同一个进程（桥把缓冲 replay 回来）。
 *
 * Run: npm run build:web && node probes/term-dialog.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(REPO, "web/dist");
const ROOT = path.join(REPO, ".scratch/term-dialog");
const STATE = path.join(ROOT, "state");
const WORK = path.join(ROOT, "work");
const SHOTS = path.join(ROOT, "shots");
const PORT = 7898;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(150);
  }
  log("timeout waiting for", what);
  return false;
};

// --- a real bridge (node-pty lives there) with its own state, so nothing of yours is touched ------
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
// 探针可能正跑在另一个 bridge 的子进程里：那份 PI_HOST_LINK 会让新桥以为自己是「脑」，
// 于是它去找别人的管道，而不是自己监听端口（实测：healthz 一直 000）。
const spawnEnv = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_ROOT: DIST,
  PI_WEB_NO_EXT: "1",
};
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
for (let i = 0; i < 100; i += 1) {
  try {
    if ((await fetch(`${BASE}/healthz`)).ok) break;
  } catch {
    /* not up yet */
  }
  await sleep(200);
}
const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
const login = await fetch(`${BASE}/api/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ passphrase: pass }),
});
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
ok(Boolean(cookie), "logged in");

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" })).newPage();
/**
 * 外观「字号」（`#app` 的 zoom，D441 之后默认 125%）。终端的几何一律按**布局 px** 存取（D93），
 * 而 `boundingBox()` 量到的是**视觉** px —— 两边要除一次才比得上。这个探针以前按 100% 写死，
 * 默认字号改成 1.25 之后整段几何断言都在拿两套单位对账。
 */
const uiScale = async () =>
  page.evaluate(() => {
    // `#app` 还没画出来时是 null：getComputedStyle(null) 会抛 —— 退回 1。
    const app = document.getElementById("app");
    const raw = app ? Number.parseFloat(getComputedStyle(app).getPropertyValue("--ui-scale")) : NaN;
    return Number.isFinite(raw) && raw > 0 ? raw : 1;
  });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => {
  // 页面先建 WS / 拉 /api/me 再被 401 挡在登录页，这条 401 是登录流程自己的，不算这次变更的错。
  // 「Failed to load resource」是网络层报的 HTTP 失败，不是脚本报错：隔离实例只用自己的 state，
  // 但会话列表用的是真的 `~/.pi/agent/sessions` —— 某条真实历史里带 GitHub 卡片 / 内网通线程，
  // 那些端点在这个例子里拿不到数据，于是 console 里落一条 500。真正的 JS 错误仍由 pageerror 抓。
  const text = m.text();
  const noisy = text.includes("401 (Unauthorized)") || text.startsWith("Failed to load resource");
  if (m.type() === "error" && !noisy) errors.push(text.slice(0, 200));
});
// 这个探针的几何断言是拿「视觉 px」跟「布局 px」直接对账的（写在默认字号还是 100% 的时候）。
// 外观字号默认已经是 125%：这里**尽量**把 `pi.prefs.scale` 钉回 100%，让两种 px 相等、读数好认。
// 但它不保证钉得住（`about:blank` / 跨源导航时 `localStorage` 会抛、被吞掉）—— 所以下面每条几何断言
// 仍然除以真实读到的 `uiScale()`。**别删那些 `÷ s`**：它们才是这条探针对 125% 的回归防线。
// 真在 150% / 控制台式宿主下验换算的是 `web/tests/dialog-geom-browser.mjs`。
await page.addInitScript(() => {
  try {
    localStorage.setItem(
      "pi.prefs",
      JSON.stringify({ ...(JSON.parse(localStorage.getItem("pi.prefs") ?? "{}") ?? {}), scale: 1 }),
    );
  } catch {
    /* 读不到就按默认来 */
  }
  // 这份 dist 是刚建出来的，「服务已更新，刷新后生效」那条 toast 会压住顶栏按钮（刷新之后也会再冒一次）。
  // 它跟终端无关，每次导航都藏掉。
  addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = ".update-bar { display: none !important; }";
    document.head.append(style);
  });
});
await page.goto(BASE, { waitUntil: "domcontentloaded" });
if (await page.locator('input[type="password"]').count()) {
  await page.fill('input[type="password"]', pass);
  await page.click('button:has-text("进入")');
}
await page.waitForSelector(".session-card, .new-session", { timeout: 15000 });

// A session whose cwd is the fixture dir, so the shell starts somewhere harmless (and 产物 shows up).
await page.evaluate(async (cwd) => {
  const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.send(JSON.stringify({ type: "create", cwd, name: "终端 dialog" }));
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
await page.locator(".session-card").first().click();
await sleep(600);

// --- 1. placement --------------------------------------------------------------------------------
const acts = await page.locator(".topbar [data-act]").evaluateAll((ns) => ns.map((n) => n.dataset.act));
const iArt = acts.indexOf("artifacts");
const iTerm = acts.indexOf("terminal");
ok(iArt >= 0 && iTerm === iArt + 1, `顶栏 产物 右边就是 终端（${acts.join(" → ")}）`);
ok((await page.locator('.queue [data-act="terminal"]').count()) === 0, "右栏（需要你）里那颗「打开终端」已经搬走");
const termBtn = page.locator('.topbar [data-act="terminal"]');
ok((await termBtn.innerText()).includes("终端"), `按钮写着「${(await termBtn.innerText()).trim()}」`);
ok(!(await termBtn.getAttribute("class")).includes("term-live"), "还没有 shell 时按钮不亮");

// --- 2. open → minimize --------------------------------------------------------------------------
await termBtn.click();
ok(await until(async () => page.locator(".term-dock").isVisible(), 15000, "dialog visible"), "点按钮弹出 dialog");
ok(
  await until(async () => (await page.locator(".term-pile:not(.empty)").count()) === 1, 15000, "one tab"),
  "dialog 里一个标签",
);
const shellId = await page.locator(".term-pile:not(.empty)").getAttribute("data-id");
const rows = page.locator(".term-dock .xterm-rows");
await until(async () => (await rows.innerText()).trim().length > 0, 20000, "shell banner");

// --- 2b. dialog 顶边还是那条拖高度的抓取带（Q-026 的行为没被 dialog 改掉）-------------------
await sleep(300); // 弹出动画结束再量
const grip = page.locator(".term-grip");
const dock = page.locator(".term-dock");
const geom = () =>
  page.evaluate(() => {
    try {
      // #755：终端几何并进了 `pi.dialogGeom`，这一条是它自己的那份。
      return JSON.parse(localStorage.getItem("pi.dialogGeom") ?? "null")?.term ?? null;
    } catch {
      return null; // 存坏了就当没存
    }
  });
const h0 = (await dock.boundingBox()).height;
const gb = await grip.boundingBox();
await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
await page.mouse.down();
await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2 - 120, { steps: 8 });
await page.mouse.up();
await sleep(250);
const h1 = (await dock.boundingBox()).height;
const savedGrip = await geom();
ok(h1 > h0 + 60, `拖顶边把 dialog 拉高了（${Math.round(h0)} → ${Math.round(h1)}）`);
{
  const s = await uiScale();
  ok(
    savedGrip && Math.abs(savedGrip.h - h1 / s) <= 2,
    `高度进了存储（pi.dialogGeom.term.h=${savedGrip?.h}，视觉 ${Math.round(h1)} ÷ ${s}）`,
  );
}
await grip.dblclick();
await sleep(250);
ok((await geom()) === null, "双击抓取带忘掉几何");
ok((await dock.boundingBox()).height < h1 - 40, "双击回到默认高度");

// --- 2c. D93：标题栏能拖动整个 dialog，右下角能拖大拖小 ------------------------------------
const b0 = await dock.boundingBox();
const hb = await page.locator(".term-head").boundingBox();
// 标题栏中间是 spacer（两边分别是标签 / ＋ 和 管理员 / － / 关闭），那里才是「拖走」
await page.mouse.move(hb.x + hb.width * 0.55, hb.y + hb.height / 2);
await page.mouse.down();
await page.mouse.move(hb.x + hb.width * 0.55 - 60, hb.y + hb.height / 2 - 80, { steps: 10 });
await page.mouse.up();
await sleep(250);
const b1 = await dock.boundingBox();
// 往左上拖：x 撞到视口左缘就停在那儿（clamp 到 0 是设计），y 照常跟手。
ok(
  Math.abs(b1.x - Math.max(0, b0.x - 60)) <= 2 && Math.abs(b1.y - (b0.y - 80)) <= 2,
  `拖标题栏把 dialog 拖走了（${Math.round(b0.x)},${Math.round(b0.y)} → ${Math.round(b1.x)},${Math.round(b1.y)}）`,
);
ok(Math.abs(b1.width - b0.width) <= 2 && Math.abs(b1.height - b0.height) <= 2, "拖动时大小不变");
const moved = await geom();
{
  const s = await uiScale();
  ok(
    moved && Math.abs(moved.l - b1.x / s) <= 2 && Math.abs(moved.t - b1.y / s) <= 2,
    `位置进了存储（l=${moved?.l} t=${moved?.t}，视觉 ${Math.round(b1.x)},${Math.round(b1.y)} ÷ ${s}）`,
  );
}

// `.win-grip` 是全站共用的抓手类（内网通 / 记录 / 表格浮层都有）：限定在终端 dock 里，页面上同时开着
// 别的窗时 `boundingBox()` 才不会因为匹配到多个而抛错、量的也才是终端自己那只。
const corner = page.locator(".term-dock > .win-grip");
const cb = await corner.boundingBox();
await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
await page.mouse.down();
await page.mouse.move(cb.x + cb.width / 2 - 300, cb.y + cb.height / 2 - 100, { steps: 10 });
await page.mouse.up();
await sleep(250);
const b2 = await dock.boundingBox();
log(
  "resized:",
  Math.round(b1.width),
  "x",
  Math.round(b1.height),
  "→",
  Math.round(b2.width),
  "x",
  Math.round(b2.height),
);
ok(
  Math.abs(b2.width - (b1.width - 300)) <= 2 && Math.abs(b2.height - (b1.height - 100)) <= 2,
  "右下拉小：宽和高都跟着指针变",
);
ok(Math.abs(b2.x - b1.x) <= 2 && Math.abs(b2.y - b1.y) <= 2, "拉大小的时候左上角不动");
const resized = await geom();
const scale2 = await uiScale();
ok(
  resized && Math.abs(resized.w - b2.width / scale2) <= 2 && Math.abs(resized.h - b2.height / scale2) <= 2,
  `大小进了存储（${resized?.w}×${resized?.h}，视觉 ${Math.round(b2.width)}×${Math.round(b2.height)} ÷ ${scale2}）`,
);
{
  // 抓手是共用的 `.win-grip`（#755）：窗口那一支由 JS 按面板 rect 摆位，终端这一支靠 CSS
  // `.term-dock > .win-grip { right/bottom: 0 }` —— 少了那一行爪子会落在 flex 的静态位置上，
  // 这一条就是守它的（只量尺寸变化的话看不出来）。
  const db = await dock.boundingBox();
  const gb = await corner.boundingBox();
  ok(
    Math.abs(gb.x + gb.width - (db.x + db.width)) <= 2 && Math.abs(gb.y + gb.height - (db.y + db.height)) <= 2,
    `抓手贴在 dialog 的右下角（爪 ${Math.round(gb.x + gb.width)},${Math.round(gb.y + gb.height)} / dock ${Math.round(db.x + db.width)},${Math.round(db.y + db.height)}）`,
  );
}
await page.screenshot({ path: path.join(SHOTS, "2-dragged.png") });

await page.locator(".term-body").click();
await page.keyboard.type("echo MK_ALIVE_1");
await page.keyboard.press("Enter");
ok(
  await until(async () => (await rows.innerText()).includes("MK_ALIVE_1"), 20000, "first marker"),
  "shell 跑到命令并回显",
);
await page.screenshot({ path: path.join(SHOTS, "1-open.png") });

await page.locator(".term-btn.min-btn").click();
ok(
  await until(async () => !(await page.locator(".term-dock").isVisible()), 5000, "minimized"),
  "「－」把 dialog 收了起来",
);
ok((await page.locator(".term-pile:not(.empty)").count()) === 1, "收起只是藏视图，标签还在");
ok((await termBtn.getAttribute("class")).includes("term-live"), "收起后顶栏按钮亮着");
ok((await termBtn.innerText()).includes("终端"), `按钮还是那颗「${(await termBtn.innerText()).trim()}」`);

// --- 3. the shell kept running while minimized ----------------------------------------------------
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
await sleep(400);
sock.send(JSON.stringify({ type: "term.input", id: shellId, data: "echo MK_ALIVE_2\n" }));
const echoed = await until(
  async () =>
    frames.some((f) => f.type === "term.data" && f.id === shellId && String(f.data ?? "").includes("MK_ALIVE_2")),
  15000,
  "echo while minimized",
);
ok(echoed, "收起期间那个 shell 还在收输入、还回显（同一台 pty）");

await termBtn.click();
ok(await until(async () => page.locator(".term-dock").isVisible(), 8000, "reopened"), "再点顶栏按钮回到 dialog");
ok(
  (await page.locator(".term-pile:not(.empty)").getAttribute("data-id")) === shellId,
  "回来的还是同一个标签（没有重新开 shell）",
);
ok(
  await until(
    async () => (await page.locator(".term-dock .xterm-rows").innerText()).includes("MK_ALIVE_2"),
    15000,
    "buffered marker",
  ),
  "收起期间打的命令也在里面（缓冲没丢）",
);
await page.screenshot({ path: path.join(SHOTS, "2-reopened.png") });

// --- 4. reload: adopt the shell, but do not pop the dialog open -----------------------------------
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForSelector(".session-card", { timeout: 15000 });
const adopted = await until(
  async () => (await page.locator('.topbar [data-act="terminal"]').innerText()).includes("终端"),
  8000,
  "button back",
);
ok(adopted, "刷新后顶栏按钮回来了");
await sleep(1500);
ok(
  !(await page
    .locator(".term-dock")
    .isVisible()
    .catch(() => false)),
  "刷新后不自动弹窗（收起态起步）",
);
await page.locator('.topbar [data-act="terminal"]').click();
ok(
  await until(async () => page.locator(".term-dock").isVisible(), 8000, "dialog after reload"),
  "点按钮把 dialog 拿回来",
);
ok((await page.locator(".term-pile:not(.empty)").getAttribute("data-id")) === shellId, "刷新后接管的还是那个 shell id");
ok(
  await until(
    async () => (await page.locator(".term-dock .xterm-rows").innerText()).includes("MK_ALIVE_2"),
    15000,
    "replayed buffer",
  ),
  "桥把缓冲 replay 回来（进程一直在跑）",
);
await sleep(400);
// D93：拖走 / 拖出的位置和大小也是存在 localStorage 的，刷新回来要一模一样。
const b3 = await page.locator(".term-dock").boundingBox();
const scale3 = await uiScale();
ok(
  Math.abs(b3.x / scale3 - resized.l) <= 2 &&
    Math.abs(b3.y / scale3 - resized.t) <= 2 &&
    Math.abs(b3.width / scale3 - resized.w) <= 2 &&
    Math.abs(b3.height / scale3 - resized.h) <= 2,
  `拖走 / 拖出的几何跨刷新还在（${Math.round(b3.x)},${Math.round(b3.y)} ${Math.round(b3.width)}×${Math.round(b3.height)}）`,
);

// --- 4b. 窄屏：dialog 贴两侧，底边让开底部三标签 --------------------------------------------
await page.setViewportSize({ width: 390, height: 820 });
await sleep(600);
ok(await page.locator(".term-dock").isVisible(), "窄屏下 dialog 还在");
const box = await page.locator(".term-dock").boundingBox();
const tabsBox = await page.locator(".tabs").boundingBox();
log("mobile dock box:", JSON.stringify(box), "| tabs:", JSON.stringify(tabsBox));
ok(box.x >= -1 && box.x + box.width <= 391, `dialog 没超出屏幕（${Math.round(box.width)}px 宽）`);
ok(tabsBox && box.y + box.height <= tabsBox.y + 2, "dialog 底边在底部三标签上方，不压住它");
await page.screenshot({ path: path.join(SHOTS, "3-mobile.png") });

// --- 5. × kills it for real ----------------------------------------------------------------------
// 单个终端的 × 现在在展开条里：先展开「人开的」，再点第一个块的 ×。
await page.locator('.term-grp[data-group="mine"] .term-gbtn').click();
await page.locator(".term-tray:not([hidden]) .term-blk .term-blk-x").first().click();
ok(
  await until(async () => (await page.locator(".term-dock").count()) === 0, 6000, "dialog gone"),
  "× 结束了那个 shell，dialog 也收走",
);
{
  // 窄屏下顶栏只画图标（`setWideLabel`），所以这里守的是「没有残留的计数」，不是那几个字。
  const label = (await termBtn.innerText()).trim();
  ok(!/\d/.test(label), `按钮回到没有数字的「${label}」`);
}
ok(!(await termBtn.getAttribute("class")).includes("term-live"), "没有 shell 了，按钮不亮");

await page.screenshot({ path: path.join(SHOTS, "4-closed.png") });
sock.close();
await browser.close();
if (errors.length) log("page errors:", errors.slice(0, 4));
ok(errors.length === 0, "没有 pageerror / console error");
stop();
if (bad) console.log("\nbridge log tail:\n" + bridgeLog.join("").split("\n").slice(-12).join("\n"));
console.log(bad ? `\n${bad} FAILURE(S)` : "\nall checks passed");
process.exitCode = bad ? 1 : 0;
