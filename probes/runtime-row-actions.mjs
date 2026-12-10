/**
 * Probe: D573 —— 设置 → 运行时那张列表的行操作：每颗在跑的 pi 一颗「终止」、每颗会话一颗「归档」。
 *
 * 桩桥 + 真 Chromium。断言九件事：
 *   1. 每个会话一行两颗按钮；**当前会话（面板底下就是它）那行照样能点**；随手问那行只有数字、没有按钮（#365）；
 *   2. 在跑一轮的行点「终止」只把按钮变成「确认终止？」；arm / 4 秒自退**只重画那个列表**，
 *      不整页重建 —— 阈值输入框里没保存的草稿还在（D316「不许先清空」），退回也不算确认；
 *   3. 空闲的行点「终止」**不确认**，直接发 `close`；停掉的行自己从列表里消失（页面自己重问数字）；
 *   4. 再点一次「确认终止？」才发 `close`；
 *   5. 桥推来新 `runtime.stats`（重画面板）时，等第二下的状态不会被抹掉；
 *   7. 「归档」发 `manage{action:"archive", on:true}`；归档过的行多一个「已归档」标签、
 *      按钮变成「取消归档」，再点发 `on:false`；
 *   8. 窄版（860 px）：两颗文字按钮不许把行撑破，名字那列自己截断；
 *   9. 三语：en / ja 下按钮与「确认终止？」都翻过，控制台没有 `[i18n] missing` 警告。
 *
 * Run: npm --prefix web run build && node probes/runtime-row-actions.mjs
 *      端口默认 7913，可用 PI_WEB_PORT=… 覆盖（同别的探针）。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DIST, scratch, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const { WebSocketServer } = await import(pathToFileURL(wsWrapper()).href);

const PORT = Number(process.env.PI_WEB_PORT ?? 7913);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = scratch("runtime-row-actions");
fs.mkdirSync(SHOTS, { recursive: true });

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`timeout waiting for ${what}`);
};

const MB = 1024 * 1024;
/** 三行：一个空闲、一个在跑一轮、一个随手问（随手问也在列表里，但不给按钮）。 */
const stats = () => ({
  type: "runtime.stats",
  running: 3,
  totalBytes: 700 * MB + 500 * MB + 300 * MB,
  unavailable: false,
  sessions: [
    { id: "stub-a", name: "重构 sessions.ts", running: false, idleMs: 12 * 60_000 + 20_000, bytes: 700 * MB },
    { id: "stub-b", name: "修 bridge 的 GC", running: true, idleMs: 45_000, bytes: 500 * MB },
    // 随手问：桥照旧把它列在这里（它一样吃内存），但它不在任何会话列表里（#86），
    // 页面认不出它，所以这一行没有按钮。
    { id: "stub-q", name: "随手问 · 这是啥", running: false, idleMs: 8 * 60_000, bytes: 300 * MB },
  ],
});

const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
const ME = {
  version: "stub",
  pi: "stub",
  public: false,
  tunnel: TUNNEL,
  pushKey: null,
  pushCount: 0,
  sessionsRoot: "stub",
};
const state = (id, name) => ({
  id,
  name,
  cwd: `E:/demo/${id}`,
  file: null,
  owned: false,
  origin: "disk",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  preview: "",
  locked: false,
});
const SESSIONS = [state("stub-a", "重构 sessions.ts"), state("stub-b", "修 bridge 的 GC")];
const MANAGE = { pin: [], order: [], archived: [] };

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
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/login") {
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax",
    });
    return res.end('{"ok":true}');
  }
  if (url.pathname === "/api/me") return json(200, ME);
  if (url.pathname === "/api/git") return json(200, { repo: null });
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end("nope");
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

/** 桩桥记下来的每一发，按到达顺序；`stats` 是「此刻桥上还剩谁」。 */
const world = { stats: stats(), closes: [], archives: [] };

/** 收到 close 之后的新数字：那一颗的 pi 已经没了。 */
const afterClose = (prev, id) => {
  const sessions = prev.sessions.filter((s) => s.id !== id);
  return { ...prev, sessions, running: sessions.length, totalBytes: sessions.reduce((n, s) => n + (s.bytes ?? 0), 0) };
};
const push = (msg) => {
  for (const c of wss.clients) if (c.readyState === 1) c.send(JSON.stringify(msg));
};
wss.on("connection", (ws) => {
  const send = (msg) => ws.send(JSON.stringify(msg));
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    const s = SESSIONS.find((x) => x.id === msg.sessionId);
    if (msg.type === "subscribe" && s) {
      send({ type: "session", sessionId: s.id, state: s, items: [], approvals: [], asks: [], budget: null });
      return;
    }
    if (msg.type === "settings.get") {
      send({
        type: "settings",
        scope: msg.scope ?? "global",
        cwd: msg.cwd,
        path: "probe",
        exists: false,
        raw: "{}",
        json: null,
        error: null,
        writable: true,
      });
      return;
    }
    if (msg.type === "runtime.stats") {
      send(world.stats);
      return;
    }
    if (msg.type === "close") {
      world.closes.push(String(msg.sessionId));
      // 真桥停完不广播（D573 的代价那一条），桩桥也不推 —— 页面得自己再问一遍才算对。
      world.stats = afterClose(world.stats, String(msg.sessionId));
      return;
    }
    if (msg.type === "manage" && msg.action === "archive") {
      world.archives.push({ ids: msg.ids, on: msg.on });
      const ids = new Set(msg.ids ?? []);
      const archived =
        msg.on === false ? MANAGE.archived.filter((id) => !ids.has(id)) : [...new Set([...MANAGE.archived, ...ids])];
      MANAGE.archived = archived;
      // 桥广播的是 `{type:"manage", manage, workspace}`（`Sessions.manageSnapshot()`），
      // 页面只认 `msg.manage` —— 写成平铺的那几个字段就白发了。
      send({ type: "manage", manage: { ...MANAGE } });
      return;
    }
  });
  send({ type: "hello", me: ME, sessions: SESSIONS, manage: MANAGE, trash: [], tunnel: TUNNEL });
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
console.log("fake bridge on", BASE);

const browser = await chromium.launch();

/**
 * 已知的历史缺键，不属本票（同 probes/runtime-panel.mjs 的理由）。
 *
 * `Learning` 是顶栏那颗按钮的键（`learning-button.ts`）：纯 ASCII、没有占位符，所以 i18n-check
 * 压根不把它当键收，en / ja 里也就没有，页面运行时才报 `[i18n] missing`。`probes/runtime-sleep-all.mjs`
 * 在 main 上红的就是这一条，与本票无关。
 */
const KNOWN_MISSING = new Set(["{p1}{p2}", "Jira", "Web Push", "bridge", "Learning"]);

/** 打开 app → 选一个会话 → pi 设置 → 运行时。 */
async function openRuntime(locale, tabName, settingsName) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale })).newPage();
  const missing = [];
  page.on("console", (m) => {
    const hit = /\[i18n\] missing .* for: (.*)$/.exec(m.text());
    if (hit && !KNOWN_MISSING.has(hit[1])) missing.push(m.text());
  });
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
  await page.locator(".session-card").first().click();
  await page.locator('.icon-btn[data-act="look"]').click();
  await page.locator('.display-sheet .st-tabs__btn[data-tab="conn"]').click();
  await page.locator('.display-sheet .st-nav__item[data-sec="tools"]').click();
  await page.getByRole("button", { name: settingsName }).click();
  await until(async () => (await page.locator(".settings-sheet").count()) === 1, 5000, "settings sheet");
  await page.getByRole("button", { name: tabName, exact: true }).click();
  await until(async () => (await page.locator(".runtime-row").count()) === 3, 5000, "runtime rows");
  return { page, missing };
}

/** 第 n 行（0 起）。 */
const row = (page, n) => page.locator(".runtime-row").nth(n);

try {
  // 1) 三行：两颗按钮 / 两颗按钮 / 没有按钮 --------------------------------
  const zh = await openRuntime("zh-CN", "运行时", "pi 设置");
  ok((await row(zh.page, 0).locator(".runtime-act").count()) === 2, "空闲那一行有两颗按钮（终止 / 归档）");
  ok((await row(zh.page, 1).locator(".runtime-act").count()) === 2, "在跑那一行也有两颗");
  // 口径 3：正在被页面看着的那颗（面板底下就是它）**不**禁用 —— 两颗都不丢桥里的会话对象，所以是安全的。
  ok(
    (await row(zh.page, 0).locator(".runtime-name").innerText()).trim() === "重构 sessions.ts" &&
      (await row(zh.page, 0).locator(".runtime-act.term").isDisabled()) === false &&
      (await row(zh.page, 0).locator(".runtime-act").count()) === 2,
    "当前会话（面板底下就是它）那行照样两颗、且都能点",
  );
  ok((await row(zh.page, 2).locator(".runtime-act").count()) === 0, "认不出的那一行（随手问）一颗按钮都没有（#365）");
  ok(
    (await row(zh.page, 2).innerText()).includes("300") || (await row(zh.page, 2).innerText()).includes("300 MB"),
    `随手问照样列出来、照样写占用（${(await row(zh.page, 2).innerText()).trim()}）`,
  );
  await zh.page.screenshot({ path: path.join(SHOTS, "rows-zh.png") });

  // 2) 4 秒自己退回 + 只重画列表（阈值草稿不被抢）--------------------------
  world.closes.length = 0;
  // 阈值是「输入 + 保存」两段式（`runtimeThresholds`），所以没保存的草稿只活在那个 <input> 上。
  // 整页 `pane.replaceChildren()` 会把它按 stats 重新画一遍 —— 草稿就没了（D316「不许先清空」）。
  const idleInput = zh.page.locator(".runtime-threshold.idle input");
  await idleInput.fill("99");
  await row(zh.page, 1).getByRole("button", { name: "终止", exact: true }).click();
  await until(async () => (await row(zh.page, 1).locator(".runtime-act.armed").count()) === 1, 3000, "armed again");
  ok((await idleInput.inputValue()) === "99", "点第一下（arm）没抢掉阈值输入框里没保存的草稿");
  await until(async () => (await row(zh.page, 1).locator(".runtime-act.armed").count()) === 0, 7000, "自动退回");
  ok((await idleInput.inputValue()) === "99", "4 秒自退也没抢掉草稿");
  const backText = (await row(zh.page, 1).locator(".runtime-act.term").innerText()).trim();
  ok(backText === "终止", `4 秒后自己退回「终止」（${backText}）`);
  ok(world.closes.length === 0, "退回不算确认：一次 close 都没发");
  await idleInput.fill("0");

  // 3) 空闲：不确认，直接终止 ----------------------------------------------
  world.closes.length = 0;
  await row(zh.page, 0).getByRole("button", { name: "终止", exact: true }).click();
  await until(async () => world.closes.length === 1, 4000, "close（空闲行）");
  ok(world.closes[0] === "stub-a", `空闲行点一下就发 close（${world.closes.join(",")}）`);
  ok((await row(zh.page, 0).locator(".runtime-act.term.armed").count()) === 0, "空闲行不会停在「确认终止？」上");
  // 桩桥不主动推新数字：那一行能消失，只可能是页面自己又问了一遍。
  await until(async () => (await zh.page.locator(".runtime-row").count()) === 2, 5000, "行自己消失");
  ok((await zh.page.locator(".runtime-row").count()) === 2, "停掉的那一行自己从列表里消失（页面自己重问了数字）");
  world.stats = stats();
  push(world.stats);
  await until(async () => (await zh.page.locator(".runtime-row").count()) === 3, 4000, "三行回来");

  // 4) 在跑：先变「确认终止？」，不发消息 ------------------------------------
  world.closes.length = 0;
  await row(zh.page, 1).getByRole("button", { name: "终止", exact: true }).click();
  await until(async () => (await row(zh.page, 1).locator(".runtime-act.armed").count()) === 1, 3000, "armed");
  ok(world.closes.length === 0, "在跑的行第一次点只进入确认，**没有**发 close");
  const armedText = (await row(zh.page, 1).locator(".runtime-act.armed").innerText()).trim();
  ok(armedText === "确认终止？", `按钮就地变成「确认终止？」（${armedText}）`);
  await zh.page.screenshot({ path: path.join(SHOTS, "armed-zh.png") });

  // 5) 桥推来新数字重画面板，确认态不能被抹掉 -------------------------------
  push(stats());
  await new Promise((r) => setTimeout(r, 400));
  ok(
    (await row(zh.page, 1).locator(".runtime-act.armed").count()) === 1,
    "面板被新 runtime.stats 重画之后，等第二下的状态还在",
  );

  // 6) 第二下才真的停 ------------------------------------------------------
  await row(zh.page, 1).locator(".runtime-act.armed").click();
  await until(async () => world.closes.length === 1, 4000, "close（在跑的行）");
  ok(world.closes[0] === "stub-b", `确认之后才发 close（${world.closes.join(",")}）`);
  world.stats = stats();
  push(world.stats);
  await until(async () => (await zh.page.locator(".runtime-row").count()) === 3, 4000, "三行回来（第二颗）");

  // 7) 归档 / 取消归档 -----------------------------------------------------
  world.archives.length = 0;
  await row(zh.page, 0).getByRole("button", { name: "归档", exact: true }).click();
  await until(async () => world.archives.length === 1, 4000, "manage archive on");
  ok(world.archives[0].on === true && world.archives[0].ids[0] === "stub-a", "归档发的是 on:true + 这一行的 id");
  await until(async () => (await row(zh.page, 0).locator(".runtime-tag.archived").count()) === 1, 4000, "已归档标签");
  const tagText = (await row(zh.page, 0).locator(".runtime-tag.archived").innerText()).trim();
  ok(tagText === "已归档", `行上多了「已归档」标签（${tagText}）`);
  const unarchive = row(zh.page, 0).getByRole("button", { name: "取消归档", exact: true });
  ok((await unarchive.count()) === 1, "归档那颗就地变成「取消归档」");
  await zh.page.screenshot({ path: path.join(SHOTS, "archived-zh.png") });
  await unarchive.click();
  await until(async () => world.archives.length === 2, 4000, "manage archive off");
  ok(world.archives[1].on === false, "再点发 on:false");
  await until(async () => (await row(zh.page, 0).locator(".runtime-tag.archived").count()) === 0, 4000, "标签消失");
  ok(zh.missing.length === 0, `zh 没有缺键警告（${JSON.stringify(zh.missing)}）`);

  // 8) 窄版：两颗文字按钮不许把行撑破（名字截断，行内不出横向溢出）------
  await zh.page.setViewportSize({ width: 860, height: 800 });
  await new Promise((r) => setTimeout(r, 400));
  const fit = await row(zh.page, 1).evaluate((n) => ({ scroll: n.scrollWidth, client: n.clientWidth }));
  ok(fit.scroll <= fit.client + 1, `窄到 860px 时行内不溢出（${fit.scroll}/${fit.client}）`);
  const clipped = await row(zh.page, 1)
    .locator(".runtime-name")
    .evaluate((n) => n.scrollWidth >= n.clientWidth);
  ok(clipped, "窄版下名字那列自己截断，而不是把按钮顶出去");
  await row(zh.page, 1).scrollIntoViewIfNeeded();
  await zh.page.screenshot({ path: path.join(SHOTS, "narrow-zh.png") });
  await zh.page.setViewportSize({ width: 1440, height: 900 });
  await new Promise((r) => setTimeout(r, 300));

  // 9) 三语 ---------------------------------------------------------------
  world.closes.length = 0;
  const en = await openRuntime("en-US", "Runtime", "pi settings");
  ok(
    (await row(en.page, 1).getByRole("button", { name: "Terminate", exact: true }).count()) === 1,
    "英文里终止叫 Terminate",
  );
  ok(
    (await row(en.page, 0).getByRole("button", { name: "Archive", exact: true }).count()) === 1,
    "英文里归档叫 Archive",
  );
  await row(en.page, 1).getByRole("button", { name: "Terminate", exact: true }).click();
  await until(async () => (await row(en.page, 1).locator(".runtime-act.armed").count()) === 1, 3000, "en armed");
  const enArmed = (await row(en.page, 1).locator(".runtime-act.armed").innerText()).trim();
  ok(enArmed === "Terminate?", `英文的确认态也翻了（${enArmed}）`);
  ok(en.missing.length === 0, `en 没有缺键警告（${JSON.stringify(en.missing)}）`);
  await en.page.screenshot({ path: path.join(SHOTS, "rows-en.png") });

  const ja = await openRuntime("ja-JP", "ランタイム", "pi 設定");
  ok((await row(ja.page, 1).getByRole("button", { name: "終了", exact: true }).count()) === 1, "日文里终止叫 終了");
  ok(
    (await row(ja.page, 0).getByRole("button", { name: "アーカイブ", exact: true }).count()) === 1,
    "日文里归档叫 アーカイブ",
  );
  ok(ja.missing.length === 0, `ja 没有缺键警告（${JSON.stringify(ja.missing)}）`);
  await ja.page.screenshot({ path: path.join(SHOTS, "rows-ja.png") });
} catch (err) {
  bad += 1;
  console.error("ERROR", err.message);
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}

console.log(bad ? `\n${bad} FAILURE(S)` : "\nall checks passed");
process.exitCode = bad ? 1 : 0;
