/**
 * Probe: 设置 → 插件与 MCP 里「Git 技能载体（Gitea）」+ 市场主从区的布局。
 *
 * 复现过的问题：
 *   1. 设置页的 `.st-pane` 被当成「撑满宿主」（ext-md-fill：flex 列 + overflow hidden），
 *      Git 配置卡片（details.ext-form）作为 flex 项被压扁，内容溢出卡片、页签与 .md-root 被挤成 2px，
 *      保存按钮掉出裁切区且滚不到（用户看到的是「穿模」+ 没有保存按钮）；
 *   2. 第一次打开（git 配置还在回包路上）和第二次打开保存按钮都不可见 / 不可点。
 *
 * 断言：面板可以像别的设置页一样滚动；保存按钮滚到底可见可点；页签与市场区没被挤扁；
 * 卡片不压住市场区，卡片各段之间不重叠；切换市场页签、切走设置页后也不残留压扁布局。
 *
 * Run: npm run build:web && node probes/git-settings-layout.mjs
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

const PORT = Number(process.env.PI_TEST_PORT ?? 7955);
const BASE = `http://127.0.0.1:${PORT}`;
const CWD = REPO;
const OUT = path.join(REPO, ".scratch", "git-settings-layout");
fs.mkdirSync(OUT, { recursive: true });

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
  id: "probe-git-settings",
  name: "git 配置",
  cwd: CWD,
  file: null,
  owned: true,
  origin: "disk",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "git",
};
const ITEMS = [
  { kind: "user", id: "u1", ts: Date.now() - 60_000, text: "git 配置" },
  { kind: "assistant", id: "a1", ts: Date.now() - 50_000, model: "pi", text: "看设置。" },
];

const world = {
  gitConfigDelay: 250,
  gitConfigRequests: 0,
  savedConfig: {
    org: "CAS3",
    carriers: [{ id: "c1", url: "http://10.6.2.228:3080", hasToken: true }],
  },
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
  if (url.pathname === "/api/git") return json(200, { repo: null });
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
        cwd: msg.cwd,
        path: "probe",
        exists: false,
        values: {},
        raw: "{}",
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
    if (msg.type === "ext.inventory") {
      send({
        type: "ext.inventory",
        cwd: msg.cwd ?? CWD,
        packages: [],
        extensions: [],
        mcp: [],
        mcpError: null,
        updates: 0,
        checkedAt: Date.now(),
        mcpReady: true,
        versionsChecked: true,
      });
      return;
    }
    if (msg.type === "ext.store" || msg.type === "mcp.store") {
      send({ type: msg.type, query: msg.query ?? "", items: [], error: null });
      return;
    }
    if (msg.type === "market.list") {
      send({
        type: "market.list",
        reqId: msg.reqId,
        items: [],
        peers: [],
        self: null,
        generatedAt: Date.now(),
      });
      return;
    }
    if (msg.type === "market.sources") {
      send({ type: "market.sources", reqId: msg.reqId, skills: [], extensions: [], mcp: [] });
      return;
    }
    if (msg.type === "pi.update.check") {
      send({
        type: "pi.update.status",
        current: ME.pi,
        latest: ME.pi,
        source: "probe",
        checkedAt: Date.now(),
        update: false,
      });
      return;
    }
    if (msg.type === "market.git.config") {
      world.gitConfigRequests += 1;
      const reqId = msg.reqId;
      setTimeout(() => send({ type: "market.git.config", reqId, ...world.savedConfig }), world.gitConfigDelay);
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

/** 量布局：元素间有没有相交、保存按钮在不在可滚到的可视区里。 */
const measure = (page) =>
  page.evaluate(() => {
    const rect = (n) => {
      if (!n) return null;
      const r = n.getBoundingClientRect();
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
        bottom: Math.round(r.bottom),
      };
    };
    const card = document.querySelector(".git-settings-card");
    const pane = document.querySelector(".st-pane");
    const saveBtn = [...document.querySelectorAll(".git-settings-card button")].find(
      (b) => b.textContent?.trim() === "保存 Git 配置",
    );
    const kids = card
      ? [...card.children].map((n) => ({
          tag: n.tagName.toLowerCase(),
          cls: typeof n.className === "string" ? n.className : "",
          rect: rect(n),
        }))
      : [];
    const row = document.querySelector(".git-carrier-row");
    const rowKids = row
      ? [...row.children].map((n) => ({
          tag: n.tagName.toLowerCase(),
          cls: typeof n.className === "string" ? n.className : "",
          rect: rect(n),
        }))
      : [];
    const extHost = document.querySelector(".st-pane .ext-host");
    const hostKids = extHost
      ? [...extHost.children].map((n) => ({
          tag: n.tagName.toLowerCase(),
          cls: typeof n.className === "string" ? n.className : "",
          rect: rect(n),
        }))
      : [];
    const tabs = document.querySelector(".st-pane .ext-host .ext-tabs");
    const paneStyle = pane ? getComputedStyle(pane) : null;
    const saveRect = rect(saveBtn);
    const paneRect = rect(pane);
    const clip = pane
      ? {
          top: pane.getBoundingClientRect().top,
          bottom: pane.getBoundingClientRect().bottom,
        }
      : null;
    let saveHit = null;
    if (saveBtn && clip) {
      const r = saveBtn.getBoundingClientRect();
      const visible = r.top >= clip.top && r.bottom <= clip.bottom && r.top >= 0 && r.bottom <= window.innerHeight;
      if (visible) {
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        saveHit = { hit: hit === saveBtn || saveBtn.contains(hit), hitTag: hit?.className ?? null };
      } else {
        saveHit = { hit: false, hitTag: "offscreen" };
      }
    }
    return {
      card: rect(card),
      pane: paneRect,
      paneClass: pane?.className ?? null,
      paneOverflow: paneStyle ? paneStyle.overflowY : null,
      paneScroll: pane ? { scrollH: pane.scrollHeight, clientH: pane.clientHeight, top: pane.scrollTop } : null,
      kids,
      rowKids,
      hostKids,
      tabs: rect(tabs),
      saveBtn: saveRect,
      saveHit,
      hasSave: Boolean(saveBtn),
    };
  });

/** 任意两个元素矩形是否相交（有面积的重叠）。 */
const overlaps = (a, b) => {
  if (!a || !b) return 0;
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
};

let browser;
let failed = false;
const check = (cond, msg) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${msg}`);
  if (!cond) failed = true;
};

const openSettingsExt = async (page) => {
  const look = page.locator('.icon-btn[data-act="look"]');
  await look.click();
  await page.locator('.display-sheet .st-tabs__btn[data-tab="conn"]').click();
  await page.locator('.display-sheet .st-nav__item[data-sec="tools"]').click();
  await page.getByRole("button", { name: "pi 设置", exact: true }).click();
  await until(
    async () => (await page.locator(".settings-sheet:not(.display-sheet) .st-pane").count()) === 1,
    5000,
    "settings console",
  );
  await page.locator('.st-nav__item[data-tab="ext"]').click();
  await until(async () => (await page.locator(".git-settings-card").count()) === 1, 5000, "git settings card");
};

try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
  await page.locator(".session-card").first().click();
  await until(async () => (await page.locator(".msg").count()) >= 2, 8000, "messages");

  // 第一次打开：git 配置还在回包路上
  await openSettingsExt(page);
  log(
    "first paint (config pending):",
    JSON.stringify(await measure(page).then((m) => ({ paneClass: m.paneClass, save: m.saveBtn }))),
  );
  await until(async () => (await page.locator(".git-carrier-row input").count()) >= 1, 5000, "carrier row");
  await sleep(150);
  const m1 = await measure(page);
  await page.screenshot({ path: path.join(OUT, "1-first-open.png") });

  // 能滚：滚轮滚一下，保存按钮必须进到可视区并可点
  const pane = page.locator(".st-pane:has(.git-settings-card)");
  const box = await pane.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 900);
  await sleep(300);
  const m1scrolled = await measure(page);
  await page.screenshot({ path: path.join(OUT, "2-scrolled.png") });
  await page.evaluate(() => {
    document.querySelector(".st-pane")?.scrollTo({ top: 0 });
  });

  // 第二次打开
  await page.locator(".settings-sheet:not(.display-sheet) .st-head__actions button", { hasText: "关闭" }).click();
  await until(
    async () => (await page.locator(".settings-sheet:not(.display-sheet) .git-settings-card").count()) === 0,
    5000,
    "closed",
  );
  const reopen = page.locator(".display-sheet").getByRole("button", { name: "pi 设置", exact: true });
  await reopen.click();
  await until(
    async () => (await page.locator(".settings-sheet:not(.display-sheet) .st-pane").count()) === 1,
    5000,
    "reopened",
  );
  await page.locator('.st-nav__item[data-tab="ext"]').click();
  await until(
    async () => (await page.locator(".git-settings-card .git-carrier-row input").count()) >= 1,
    5000,
    "carrier row reopen",
  );
  await sleep(150);
  const m2 = await measure(page);

  // ---- 断言 1：保存按钮存在，面板可滚，滚到底可见可点
  check(m1.hasSave, "第一次打开就有保存按钮");
  check(m1.paneOverflow === "auto" || m1.paneOverflow === "scroll", `设置页可滚动（overflow-y=${m1.paneOverflow}）`);
  check(
    (m1scrolled.paneScroll?.top ?? 0) > (m1.paneScroll?.top ?? 0),
    `滚轮真的滚得动（${m1.paneScroll?.top} → ${m1scrolled.paneScroll?.top}）`,
  );
  check(
    Boolean(m1scrolled.saveHit?.hit),
    `滚到底保存按钮可点到（save=${JSON.stringify(m1scrolled.saveBtn)} hit=${JSON.stringify(m1scrolled.saveHit)}）`,
  );
  check(m2.hasSave && JSON.stringify(m1.saveBtn) === JSON.stringify(m2.saveBtn), "两次打开保存按钮位置一致");

  // ---- 断言 2：卡片没被压扁、内容在自己的盒子里
  check(
    m1.card && m1.kids.every((k) => k.rect && k.rect.bottom <= m1.card.bottom + 1),
    `卡片子块都在卡片盒内（card.bottom=${m1.card?.bottom} foot.bottom=${m1.kids.at(-1)?.rect?.bottom}）`,
  );
  for (let i = 0; i < m1.kids.length; i++) {
    for (let j = i + 1; j < m1.kids.length; j++) {
      check(
        overlaps(m1.kids[i].rect, m1.kids[j].rect) === 0,
        `卡片子块 ${i}:${m1.kids[i].cls} 与 ${j}:${m1.kids[j].cls} 不重叠`,
      );
    }
  }
  const rk = m1.rowKids;
  for (let i = 0; i < rk.length; i++) {
    for (let j = i + 1; j < rk.length; j++) {
      check(
        overlaps(rk[i].rect, rk[j].rect) === 0,
        `载体行 ${i}:${rk[i].tag}.${rk[i].cls} 与 ${j}:${rk[j].tag}.${rk[j].cls} 不重叠`,
      );
    }
  }

  // ---- 断言 3：页签与市场区没被挤扁，也不跟卡片穿模
  check((m1.tabs?.h ?? 0) >= 28, `市场页签有高度（${m1.tabs?.h}px）`);
  const marketKid = m1.hostKids.find((k) => k.cls.includes("md-root") || k.cls.includes("lan-va-page"));
  check(Boolean(marketKid), `市场主从区在（${m1.hostKids.map((k) => k.cls).join(" | ")}）`);
  check((marketKid?.rect?.h ?? 0) >= 300, `市场主从区有高度（${marketKid?.rect?.h}px）`);
  const cardKid = m1.hostKids.find((k) => k.cls.includes("git-settings-card"));
  check(
    !cardKid || !marketKid || cardKid.rect.bottom <= marketKid.rect.y + 1,
    `卡片与市场区不穿模（card.bottom=${cardKid?.rect?.bottom} market.top=${marketKid?.rect?.y}）`,
  );

  // ---- 断言 4：切到局域网市场 / MCP 市场，布局同样撑得开
  await page.locator(".st-pane .ext-host .ext-tabs .chip", { hasText: "局域网市场" }).click();
  await until(async () => (await page.locator(".st-pane .lan-va-page").count()) === 1, 5000, "lan market page");
  await sleep(150);
  const mLan = await measure(page);
  const lanKid = mLan.hostKids.find((k) => k.cls.includes("lan-va-page"));
  check((mLan.tabs?.h ?? 0) >= 28, `局域网市场页签有高度（${mLan.tabs?.h}px）`);
  check((lanKid?.rect?.h ?? 0) >= 300, `局域网市场内容有高度（${lanKid?.rect?.h}px）`);
  check(mLan.paneOverflow === "auto" || mLan.paneOverflow === "scroll", `局域网市场页仍可滚动（${mLan.paneOverflow}）`);

  await page.locator(".st-pane .lan-subtabs .chip", { hasText: "我的用例库" }).click();
  await until(async () => (await page.locator(".st-pane .e2e-page").count()) === 1, 5000, "e2e library page");
  await sleep(150);
  const mLib = await measure(page);
  const libKid = mLib.hostKids.find((k) => k.cls.includes("lan-va-page"));
  const e2eH = await page.locator(".st-pane .e2e-page").evaluate((n) => Math.round(n.getBoundingClientRect().height));
  check((libKid?.rect?.h ?? 0) >= 300, `我的用例库容器有高度（${libKid?.rect?.h}px）`);
  check(e2eH >= 250, `我的用例库三栏有高度（${e2eH}px）`);
  check(mLib.paneOverflow === "auto" || mLib.paneOverflow === "scroll", `我的用例库页仍可滚动（${mLib.paneOverflow}）`);

  await page.locator(".st-pane .ext-host .ext-tabs .chip", { hasText: "插件市场" }).click();
  await until(async () => (await page.locator(".st-pane .md-root").count()) === 1, 5000, "plugin market md-root");
  await sleep(150);
  const mExt = await measure(page);
  const extKid = mExt.hostKids.find((k) => k.cls.includes("md-root"));
  check((extKid?.rect?.h ?? 0) >= 300, `插件市场主从区有高度（${extKid?.rect?.h}px）`);
  check(mExt.paneOverflow === "auto" || mExt.paneOverflow === "scroll", `插件市场页仍可滚动（${mExt.paneOverflow}）`);

  // ---- 断言 5：切走设置页后不残留「撑满裁切」类名
  await page.locator('.st-nav__item[data-tab="global"]').click();
  await until(async () => (await page.locator(".git-settings-card").count()) === 0, 5000, "global tab");
  const paneCls = await page.locator(".st-pane").getAttribute("class");
  check(!/ext-(md|lib)-fill/.test(paneCls ?? ""), `切走 ext 页后 .st-pane 不残留 fill 类（${paneCls}）`);
  const globalOverflow = await page.locator(".st-pane").evaluate((n) => getComputedStyle(n).overflowY);
  check(globalOverflow === "auto", `全局与项目页仍可滚动（${globalOverflow}）`);
} catch (e) {
  failed = true;
  console.error("probe error:", e);
} finally {
  await browser?.close();
  wss.close();
  server.close();
  process.exitCode = failed ? 1 : 0;
}
