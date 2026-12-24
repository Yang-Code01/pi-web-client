/**
 * Probe: Q-009 — the 快捷键 sheet: bind a combo, see it in the tooltip, fire the action, survive a reload.
 *
 * A fake bridge serves `web/dist` and speaks just enough of the ws protocol to show one session;
 * nothing here needs pi to be running.
 *
 * Checks: the sheet lists every action, a combo can be captured and is refused for browser keys,
 * the combo survives a reload and actually fires the action, and the button tooltip shows it.
 *
 * Run: node probes/round6-keys.mjs   (needs `npm run build:web` first)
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

const PORT = Number(process.env.PI_WEB_PORT ?? 7897);
const OUT = path.join(REPO, ".scratch/round6-keys/shots");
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
const SESSION = {
  id: "probe-sess",
  name: "问卷探针",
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
  preview: "问两个问题",
};

const TUNNEL = { status: "off", url: null, error: null, updatedAt: Date.now() };
let sock = null;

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
    log("client →", msg.type);
    if (msg.type === "subscribe") {
      ws.send(
        JSON.stringify({
          type: "session",
          sessionId: SESSION.id,
          state: { ...SESSION, asks: 0 },
          items: [{ kind: "user", id: "u1", text: "帮我把问卷答了。" }],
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
    log("page error:", e.message, (e.stack ?? "").split(String.fromCharCode(10)).slice(0, 5).join(" | ")),
  );
  page.on("console", (m) => log("console:", m.type(), m.text().slice(0, 160)));
  page.on("requestfailed", (r) => log("request failed:", r.url(), r.failure()?.errorText));
  page.on("response", (r) => {
    if (r.status() >= 400) log("http", r.status(), r.url());
  });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
  // The 设置抽屉 no longer carries a 快捷键 card; `/hotkeys` is the remaining way in.
  await page.locator(".session-card").first().click();
  await until(async () => (await page.locator(".hint-tools").count()) === 1, 8000, "session loaded");
  const input = page.locator(".composer textarea");
  await input.fill("/hotkeys");
  await input.press("Enter");
  await until(async () => (await input.inputValue()) === "", 3000, "command accepted");
  const sheet = page.locator(".keys-sheet");
  await until(async () => sheet.isVisible(), 4000, "keys sheet");
  const rows = sheet.locator(".keys-row");
  assert((await rows.count()) === 20, `twenty actions are listed (got ${await rows.count()})`);
  for (const name of ["恢复默认", "全部清空", "完成"]) {
    assert((await sheet.getByRole("button", { name }).count()) === 1, `sheet has ${name}`);
  }
  log("sheet lists actions:", await rows.count());

  const row = (id) => sheet.locator(`.keys-row[data-shortcut="${id}"]`);

  // Bind 开新会话 → Ctrl+Shift+Y.
  await row("new").locator(".keys-chip").click();
  await until(async () => (await row("new").innerText()).includes("按下组合键"), 3000, "capture mode");
  await page.keyboard.press("Control+Shift+Y");
  await sleep(300);
  log("after press, stored:", await page.evaluate(() => localStorage.getItem("pi.keys")));
  log("row text:", await row("new").innerText());
  await until(async () => (await row("new").innerText()).includes("Ctrl+Shift+Y"), 3000, "combo shown");
  const stored = await page.evaluate(() => localStorage.getItem("pi.keys"));
  assert(stored?.includes("ctrl+shift+y"), `binding persisted (got ${stored})`);

  // A bare key is refused with a modifier notice but keeps recording; a browser key is refused and ends.
  await row("trash").locator(".keys-chip").click();
  await until(async () => (await row("trash").innerText()).includes("按下组合键"), 3000, "capture mode 2");
  await page.keyboard.press("a");
  await sleep(150);
  assert((await row("trash").innerText()).includes("按下组合键"), "bare key keeps capture active");
  assert((await sheet.locator(".keys-notice").innerText()).includes("组合要带"), "bare key shows modifier notice");
  await page.keyboard.press("Control+W");
  await sleep(200);
  assert((await row("trash").innerText()).includes("未设置"), "Ctrl+W is refused");
  const refuseNotice = await sheet.locator(".keys-notice").innerText();
  assert(refuseNotice.includes("不能绑"), `refused key shows a notice (got ${refuseNotice})`);
  await row("trash").locator(".keys-chip").click();

  // Bind 收起/展开左栏 → Ctrl+Shift+U (it has a platform default, so first click clears it).
  await row("sessions").locator(".keys-chip").click();
  await until(async () => (await row("sessions").innerText()).includes("未设置"), 3000, "sessions cleared");
  await row("sessions").locator(".keys-chip").click();
  await until(async () => (await row("sessions").innerText()).includes("按下组合键"), 3000, "sessions capture");
  await page.keyboard.press("Control+Shift+U");
  await until(async () => (await row("sessions").innerText()).includes("Ctrl+Shift+U"), 3000, "combo 2 shown");
  await page.screenshot({ path: path.join(OUT, "1-keys.png") });
  await sheet.getByRole("button", { name: "完成" }).click();
  await until(async () => (await page.locator(".keys-sheet").count()) === 0, 3000, "sheet closed");

  const tip = await page.locator('[data-act="sessions"]').first().getAttribute("title");
  assert(tip?.includes("Ctrl+Shift+U"), `tooltip carries the combo (got ${tip})`);
  log("tooltip:", tip);

  // The combo fires the action it was bound to.
  await page.keyboard.press("Control+Shift+U");
  await sleep(300);
  assert((await page.evaluate(() => localStorage.getItem("pi.collapse.sessions"))) === "1", "combo fired 收起左栏");
  await page.keyboard.press("Control+Shift+U");
  await sleep(300);

  // And it still works after a reload (the sheet + localStorage round trip).
  await page.reload({ waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card after reload");
  await page.keyboard.press("Control+Shift+Y");
  await until(
    async () => (await page.locator(".sheet .sheet-title").count()) > 0,
    5000,
    "new-session sheet from the shortcut",
  );
  log("combo still fires after reload:", await page.locator(".sheet .sheet-title").first().innerText());
  await page.screenshot({ path: path.join(OUT, "2-fired.png") });
  // 快捷键是开 ↔ 关：第二下关掉、第三下再打开。
  await page.keyboard.press("Control+Shift+Y");
  await until(
    async () => (await page.locator(".new-sheet").count()) === 0,
    4000,
    "new-session sheet closed on 2nd press",
  );
  await page.keyboard.press("Control+Shift+Y");
  await until(
    async () => (await page.locator(".new-sheet").count()) > 0,
    4000,
    "new-session sheet reopened on 3rd press",
  );
  await page.keyboard.press("Escape");
  await sleep(250);

  // 设置（默认 Ctrl+,）：开 → 停在别的页签时先切回「外观」→ 再按关 → 再按开。
  await page.keyboard.press("Control+Comma");
  await until(async () => (await page.locator(".display-sheet").count()) > 0, 4000, "settings from shortcut");
  await page.locator(".display-sheet .st-tabs__btn", { hasText: "连接与设置" }).click();
  await sleep(200);
  await page.keyboard.press("Control+Comma");
  await sleep(250);
  assert(
    (await page.locator(".display-sheet").count()) > 0,
    "settings stays open when the shortcut switches back to 外观",
  );
  const lookTab = await page.locator(".display-sheet .st-tabs__btn.on").getAttribute("data-tab");
  assert(lookTab === "look", `look shortcut switched to 外观 tab (got ${lookTab})`);
  const savedTab = await page.evaluate(() => JSON.parse(localStorage.getItem("pi.prefs") ?? "{}").settingsTab);
  assert(savedTab === "conn", `shortcut switch must not overwrite the gear's remembered tab (got ${savedTab})`);
  await page.keyboard.press("Control+Comma");
  await until(async () => (await page.locator(".display-sheet").count()) === 0, 4000, "settings closed on 2nd press");
  await page.keyboard.press("Control+Comma");
  await until(async () => (await page.locator(".display-sheet").count()) > 0, 4000, "settings reopened on 3rd press");
  await page.locator(".display-sheet .st-head .btn", { hasText: "关闭" }).click();
  await until(async () => (await page.locator(".display-sheet").count()) === 0, 3000, "settings closed by button");
  await page.locator('.icon-btn[data-act="look"]').click();
  await until(async () => (await page.locator(".display-sheet").count()) > 0, 4000, "settings reopened by gear");
  const gearTab = await page.locator(".display-sheet .st-tabs__btn.on").getAttribute("data-tab");
  assert(gearTab === "conn", `gear still opens its remembered tab (got ${gearTab})`);
  await page.locator(".display-sheet .st-head .btn", { hasText: "关闭" }).click();
  await until(async () => (await page.locator(".display-sheet").count()) === 0, 3000, "settings closed by gear test");

  // ---- 设置 →「主题与强调色」的「快捷键」分组键位板 ----
  const openTheme = async () => {
    if (!(await page.locator(".display-sheet").count())) {
      await page.locator('.icon-btn[data-act="look"]').click();
      await page.waitForSelector(".display-sheet", { timeout: 5000 });
    }
    // 外观页签不一定已选中（齿轮记的是上次页签；上面的快捷键测试把它留在了「连接与设置」）。
    if (!(await page.locator('.display-sheet .st-tabs__btn.on[data-tab="look"]').count())) {
      await page.locator('.display-sheet .st-tabs__btn[data-tab="look"]').click();
      await sleep(200);
    }
    const nav = page.locator(".display-sheet .st-nav__item", { hasText: "主题与强调色" });
    if (!(await page.locator(".display-sheet .st-nav__item.on", { hasText: "主题与强调色" }).count())) {
      await nav.click();
      await sleep(250);
    }
  };
  await openTheme();
  const board = page.locator(".display-sheet .keys-board");
  await until(async () => board.isVisible(), 3000, "keys board");
  assert((await board.locator(".keys-board__group").count()) === 3, "board has three groups");
  assert((await board.locator(".keys-tile[data-shortcut]").count()) === 20, "board lists twenty actions");
  const fixed = board.locator(".keys-tile.fixed");
  assert((await fixed.count()) === 1 && (await fixed.innerText()).includes("Esc"), "Esc is a fixed read-only tile");
  assert((await board.locator(".keys-board__status").innerText()).includes("已绑"), "board shows bound count");
  const tile = (id) => board.locator(`.keys-tile[data-shortcut="${id}"]`);
  assert((await tile("notes").innerText()).includes("Ctrl+Shift+B"), "notes defaults to Ctrl+Shift+B");
  assert((await tile("sessions").innerText()).includes("Ctrl+Shift+U"), "board reflects sheet binding");
  assert((await tile("scratch").innerText()).includes("设键"), "new actions default to unbound");

  // Closing the settings drawer or switching pages cancels capture instead of swallowing the next key.
  await tile("scratch").click();
  await until(async () => (await tile("scratch").innerText()).includes("按下组合键"), 3000, "scratch capture");
  await page.locator(".display-sheet .st-head .btn", { hasText: "关闭" }).click();
  await until(async () => (await page.locator(".display-sheet").count()) === 0, 3000, "settings drawer closed");
  await page.keyboard.press("Control+Shift+Q");
  await openTheme();
  await until(async () => board.isVisible(), 3000, "board reopened");
  assert((await tile("scratch").innerText()).includes("设键"), "capture cancelled on drawer close");
  assert(
    !(await page.evaluate(() => localStorage.getItem("pi.keys"))).includes("ctrl+shift+q"),
    "closed drawer did not swallow key",
  );

  await tile("scratch").click();
  await until(async () => (await tile("scratch").innerText()).includes("按下组合键"), 3000, "scratch capture 2");
  await page.locator(".display-sheet .st-nav__item", { hasText: "语言与字号" }).click();
  await sleep(200);
  await page.keyboard.press("Control+Shift+Q");
  await page.locator(".display-sheet .st-nav__item", { hasText: "主题与强调色" }).click();
  await sleep(250);
  await until(async () => board.isVisible(), 3000, "board after page switch");
  assert((await tile("scratch").innerText()).includes("设键"), "capture cancelled on page switch");
  assert(
    !(await page.evaluate(() => localStorage.getItem("pi.keys"))).includes("ctrl+shift+q"),
    "hidden page did not swallow key",
  );

  // Record from the settings board: 内网通 → Ctrl+Shift+M; focus stays on the tile, sheet shows it too.
  await tile("peer").click();
  await until(async () => (await tile("peer").innerText()).includes("按下组合键"), 3000, "board capture");
  assert(
    (await page.evaluate(() => document.activeElement?.getAttribute("data-shortcut"))) === "peer",
    "focus stays on the tile while recording",
  );
  await page.keyboard.press("Control+Shift+M");
  await until(async () => (await tile("peer").innerText()).includes("Ctrl+Shift+M"), 3000, "peer bound on board");
  assert(
    (await page.evaluate(() => document.activeElement?.getAttribute("data-shortcut"))) === "peer",
    "focus returns to the tile after repaint",
  );
  await page.screenshot({ path: path.join(OUT, "3-board.png") });
  await page.locator(".display-sheet .st-head .btn", { hasText: "关闭" }).click();
  await sleep(250);

  const composer2 = page.locator(".composer textarea");
  await composer2.fill("/hotkeys");
  await composer2.press("Enter");
  await until(async () => (await composer2.inputValue()) === "", 3000, "command accepted");
  await until(async () => await page.locator(".keys-sheet").isVisible(), 4000, "keys sheet 2");
  await until(
    async () => (await page.locator('.keys-row[data-shortcut="peer"]').innerText()).includes("Ctrl+Shift+M"),
    3000,
    "sheet synced from board",
  );
  const sheetRow = (id) => page.locator(`.keys-row[data-shortcut="${id}"]`);
  for (const [id, combo] of [
    ["manage", "Control+Shift+D"],
    ["trash", "Control+Shift+E"],
    ["scratch", "Control+Shift+W"],
  ]) {
    await sheetRow(id).locator(".keys-chip").click();
    await until(async () => (await sheetRow(id).innerText()).includes("按下组合键"), 3000, `${id} capture`);
    await page.keyboard.press(combo);
    await until(
      async () => (await sheetRow(id).innerText()).includes(combo.replace("Control", "Ctrl")),
      3000,
      `${id} bound`,
    );
  }
  await page.locator(".keys-sheet").getByRole("button", { name: "完成" }).click();
  await sleep(250);

  // 内网通：按一下开、再按关、第三下再开。
  await page.keyboard.press("Control+Shift+M");
  await until(async () => (await page.locator(".peer-sheet").count()) > 0, 4000, "peer sheet from shortcut");
  await page.keyboard.press("Control+Shift+M");
  await until(async () => (await page.locator(".peer-sheet").count()) === 0, 4000, "peer sheet closed on 2nd press");
  await page.keyboard.press("Control+Shift+M");
  await until(async () => (await page.locator(".peer-sheet").count()) > 0, 4000, "peer sheet reopened on 3rd press");
  await page.keyboard.press("Escape");
  await sleep(250);

  // 会话管理 / 垃圾箱共用一扇面板：停在列表按垃圾箱 = 切到垃圾箱（不关）；停在对应页再按才关。
  await page.keyboard.press("Control+Shift+D");
  await until(async () => (await page.locator(".mgr-sheet").count()) > 0, 4000, "manager from shortcut");
  assert((await page.locator(".mgr-sheet .mgr-bin.on").count()) === 0, "manager opened on the list page");
  await page.keyboard.press("Control+Shift+E");
  await until(async () => (await page.locator(".mgr-sheet .mgr-bin.on").count()) > 0, 4000, "trash switches to bin");
  assert((await page.locator(".mgr-sheet").count()) > 0, "manager stays open when switching to the bin");
  await page.keyboard.press("Control+Shift+E");
  await until(async () => (await page.locator(".mgr-sheet").count()) === 0, 4000, "trash closes on matching page");
  await page.keyboard.press("Control+Shift+D");
  await until(async () => (await page.locator(".mgr-sheet").count()) > 0, 4000, "manager reopened");
  await page.keyboard.press("Control+Shift+D");
  await until(async () => (await page.locator(".mgr-sheet").count()) === 0, 4000, "manager closed on 2nd press");

  // 随手问（不挡页面的浮窗）：设置开着时按它先收掉压着的弹层再打开；再按关、第三下再开。
  await page.keyboard.press("Control+Comma");
  await until(async () => (await page.locator(".display-sheet").count()) > 0, 4000, "settings open before scratch");
  await page.keyboard.press("Control+Shift+W");
  await until(
    async () => (await page.locator(".display-sheet").count()) === 0,
    4000,
    "settings closed by scratch open",
  );
  await until(
    async () => (await page.locator(".scratch-back:not([hidden])").count()) > 0,
    4000,
    "scratch opened over settings",
  );
  await page.keyboard.press("Control+Shift+W");
  await until(
    async () => (await page.locator(".scratch-back:not([hidden])").count()) === 0,
    4000,
    "scratch closed on 2nd press",
  );
  await page.keyboard.press("Control+Shift+W");
  await until(
    async () => (await page.locator(".scratch-back:not([hidden])").count()) > 0,
    4000,
    "scratch reopened on 3rd press",
  );
  await page.keyboard.press("Control+Shift+W");
  await until(
    async () => (await page.locator(".scratch-back:not([hidden])").count()) === 0,
    4000,
    "scratch closed again",
  );

  // 恢复默认 → 笔记 Ctrl+Shift+B、平台默认键回来，peer 变回未设置；全部清空 → 刷新后仍全空。
  await openTheme();
  await page.locator('.keys-board [data-role="keys-restore"]').click();
  await until(async () => (await tile("notes").innerText()).includes("Ctrl+Shift+B"), 3000, "restore defaults");
  assert((await tile("peer").innerText()).includes("设键"), "restore clears peer");
  assert((await tile("look").innerText()).includes("Ctrl+,"), "restore rewrites platform default");
  await page.locator('.keys-board [data-role="keys-clear-all"]').click();
  await until(
    async () => (await board.locator(".keys-board__status").innerText()).includes("已绑 0 / 20"),
    3000,
    "clear all",
  );
  assert((await tile("notes").innerText()).includes("设键"), "clear all unbinds notes");
  await page.reload({ waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card after clear reload");
  await openTheme();
  await until(async () => board.isVisible(), 3000, "board after reload");
  assert((await board.locator(".keys-board__status").innerText()).includes("已绑 0 / 20"), "clear all survives reload");
  assert((await tile("notes").innerText()).includes("设键"), "notes default not silently restored after clear all");
  await page.screenshot({ path: path.join(OUT, "4-cleared.png") });

  // 冲突转移：把已属于「开新会话」的组合录给「收起 / 展开左栏」，旧动作变空并提示搬走。
  await tile("new").click();
  await until(async () => (await tile("new").innerText()).includes("按下组合键"), 3000, "new capture");
  await page.keyboard.press("Control+Shift+Y");
  await until(async () => (await tile("new").innerText()).includes("Ctrl+Shift+Y"), 3000, "new bound");
  await tile("sessions").click();
  await until(async () => (await tile("sessions").innerText()).includes("按下组合键"), 3000, "sessions capture");
  await page.keyboard.press("Control+Shift+Y");
  await until(async () => (await tile("sessions").innerText()).includes("Ctrl+Shift+Y"), 3000, "sessions stole combo");
  assert((await tile("new").innerText()).includes("设键"), "conflict clears the old action");
  await until(
    async () => (await board.locator(".keys-board__notice").innerText()).includes("已移给"),
    3000,
    "conflict notice shown",
  );

  // 紧版：内容宽 ≤ 640 时键位板收成单列，并留一张窄版截图。
  await page.setViewportSize({ width: 600, height: 780 });
  await sleep(400);
  const narrow = await page.evaluate(() => {
    const grid = document.querySelector(".keys-board__grid");
    return {
      tight: document.documentElement.dataset.stTight,
      cols: grid ? getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length : null,
    };
  });
  assert(narrow.tight === "true" && narrow.cols === 1, `narrow board is one column (${JSON.stringify(narrow)})`);
  await page.screenshot({ path: path.join(OUT, "5-board-narrow.png") });
  await page.setViewportSize({ width: 1180, height: 860 });

  log("ALL OK");
} finally {
  await browser.close();
  server.close();
  wss.close();
}
