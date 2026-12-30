/**
 * Probe: 局域网市场「技能与插件」主从视图 —— 点击下方条目 / 切详情页签后，左栏滚动位置不许跳回顶部。
 *
 * 回归：点选列表下方的条目时，`paintExtIfOpen` 整页重画，`.lan-md-items` 被重建、scrollTop 归零，
 * 用户得重新滚回刚才点的位置。详见 `ext-repaint-keep.ts` 的滚动恢复（`data-keep-scroll`）。
 *
 * Run: npm run build:web && node probes/lan-market-scroll.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DIST, REPO, scratch, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const PORT = Number(process.env.PI_TEST_PORT ?? 7951);
const OUT = scratch("shots", "lan-market-scroll");
const BASE = `http://127.0.0.1:${PORT}`;
const CWD = REPO;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let bad = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const check = (cond, msg) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${msg}`);
  if (!cond) bad += 1;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(50);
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

const SELF = "self-node";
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
  id: "probe-lan-scroll",
  name: "市场滚动",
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
  preview: "market",
};
const CHAT_ITEMS = [
  { kind: "user", id: "u1", ts: Date.now() - 60_000, text: "验收" },
  { kind: "assistant", id: "a1", ts: Date.now() - 50_000, model: "pi", text: "准备。" },
];

const COUNT = 30;
const MARKET_ITEMS = Array.from({ length: COUNT }, (_, i) => {
  const n = String(i).padStart(2, "0");
  return {
    key: `git:hyron\u0000skill-${n}`,
    schema: "pi-lan-market/1",
    action: "publish",
    publisher: "git:hyron",
    id: `skill-${n}`,
    type: "skill",
    name: `skill-${n}`,
    description: `第 ${i + 1} 个技能`,
    version: 1,
    category: "研发",
    nickname: "hyron",
    hostname: "gitea",
    at: 1000 - i,
    delivery: "git",
    size: 0,
    sha256: "a".repeat(64),
    providers: [],
    providerLabel: "—",
    installed: false,
    installedVersion: null,
    installedPath: null,
    hasUpdate: false,
    needsNetwork: true,
    needsVars: false,
    git: { url: `https://git.example.com/hyron/skill-${n}.git`, commit: "111111111111" },
  };
});

const SOURCES = { skills: [], extensions: [], mcp: [] };
const favSet = new Set();

const { WebSocketServer } = await import(pathToFileURL(wsWrapper()).href);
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
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (!req.url?.startsWith("/ws")) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

wss.on("connection", (ws) => {
  const send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === "subscribe") {
      send({
        type: "session",
        sessionId: SES.id,
        state: SES,
        items: CHAT_ITEMS,
        approvals: [],
        asks: [],
        budget: null,
      });
    } else if (msg.type === "settings.get") {
      send({
        type: "settings",
        scope: msg.scope ?? "global",
        cwd: msg.cwd,
        path: "probe",
        exists: false,
        values: {},
        raw: "{}",
      });
    } else if (msg.type === "lockext.get") {
      send({ type: "lockext", installed: false, path: "probe" });
    } else if (msg.type === "ext.inventory") {
      send({
        type: "ext.inventory",
        cwd: CWD,
        packages: [],
        extensions: [],
        mcp: [],
        updates: 0,
        checkedAt: Date.now(),
        mcpReady: true,
        versionsChecked: true,
      });
    } else if (msg.type === "ext.store") {
      send({ type: "ext.store", query: msg.query, items: [] });
    } else if (msg.type === "market.list") {
      send({
        type: "market.list",
        reqId: msg.reqId,
        items: MARKET_ITEMS,
        peers: [],
        self: { nodeId: SELF, nickname: "本机", hostname: "self" },
        generatedAt: Date.now(),
        truncated: false,
      });
    } else if (msg.type === "market.sources") {
      send({ type: "market.sources", reqId: msg.reqId, ...SOURCES });
    } else if (msg.type === "market.favorites.get") {
      send({ type: "market.favorites", reqId: msg.reqId, keys: [...favSet] });
    } else if (msg.type === "market.favorites.set") {
      const targets = [msg.key, ...(Array.isArray(msg.linkedKeys) ? msg.linkedKeys : [])];
      if (msg.on) for (const k of targets) favSet.add(k);
      else for (const k of targets) favSet.delete(k);
      send({ type: "market.favorites", reqId: msg.reqId, keys: [...favSet] });
    } else if (msg.type === "market.git.config") {
      send({
        type: "market.git.config",
        reqId: msg.reqId,
        org: "hyron",
        carriers: [{ id: "c1", url: "https://git.example.com", hasToken: true }],
      });
    } else if (msg.type === "market.git.inspect") {
      send({
        type: "market.git.res",
        reqId: msg.reqId,
        action: "market.git.inspect",
        ok: true,
        state: "synced",
        org: "hyron",
        id: msg.input?.id,
        repoUrl: `https://git.example.com/hyron/${msg.input?.id}.git`,
        htmlUrl: `https://git.example.com/hyron/${msg.input?.id}`,
        branch: "main",
        branches: ["main"],
        baseCommit: "1111111",
        remoteHead: "1111111",
        behindCount: 0,
        files: [],
        carriers: [],
      });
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

const { chromium } = await loadPlaywright();
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => {
    log("pageerror:", e.message);
    errors.push(e.message);
  });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
  await page.locator(".session-card").first().click();
  await until(async () => (await page.locator(".msg").count()) >= 2, 8000, "messages");
  await page.locator('.hint-tools [data-act="ext"]').click();
  await until(async () => (await page.locator(".ext-host").count()) === 1, 5000, "ext dialog");
  const host = page.locator(".ext-host");
  await host.locator(".ext-tabs .chip", { hasText: "局域网市场" }).click();
  await until(async () => (await host.locator(".lan-md-item").count()) === COUNT, 6000, "market items");

  const list = host.locator(".lan-md-items");
  const dims = await list.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  check(
    dims.scrollHeight > dims.clientHeight + 100,
    `左栏内容高度足够滚动（${dims.scrollHeight} > ${dims.clientHeight}）`,
  );

  // 1) 滚到下方，点选底部条目：重画后 scrollTop 不许归零
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await sleep(100);
  const targetIdx = COUNT - 1;
  const targetName = `skill-${String(targetIdx).padStart(2, "0")}`;
  const beforePick = await list.evaluate((el) => el.scrollTop);
  const lastRow = host.locator(".lan-md-item").nth(targetIdx);
  await lastRow.click();
  await until(
    async () => (await host.locator(".lan-dh-title").innerText()).includes(targetName),
    3000,
    "detail switched",
  );
  const afterPick = await list.evaluate((el) => el.scrollTop);
  check(beforePick > 200, `点选前确实在列表下方（scrollTop=${Math.round(beforePick)}）`);
  check(
    Math.abs(afterPick - beforePick) <= 4,
    `点选下方条目后左栏滚动位置保持（前 ${Math.round(beforePick)} → 后 ${Math.round(afterPick)}）`,
  );
  check((await host.locator(".lan-md-item.on").innerText()).includes(targetName), `重画后选中条目仍是 ${targetName}`);
  await page.screenshot({ path: path.join(OUT, "01-after-pick.png") });

  // 2) 切详情页签（概览 → 节点与校验）：左栏滚动位置同样保持，详情区回到新页签顶部
  await list.evaluate((el) => (el.scrollTop = 400));
  await sleep(100);
  const beforeTab = await list.evaluate((el) => el.scrollTop);
  await host.locator('.lan-dtab[data-tab="nodes"]').click();
  await sleep(100);
  const afterTab = await list.evaluate((el) => el.scrollTop);
  check(
    Math.abs(afterTab - beforeTab) <= 4,
    `切详情页签后左栏滚动位置保持（前 ${Math.round(beforeTab)} → 后 ${Math.round(afterTab)}）`,
  );
  check((await host.locator(".lan-dtab.on").getAttribute("data-tab")) === "nodes", "切页签后仍停在「节点与校验」");

  // 3) 收藏（不切选中）重画后左栏滚动位置也保持
  await list.evaluate((el) => (el.scrollTop = 500));
  await sleep(100);
  const favRow = host.locator(".lan-md-item").nth(COUNT - 3);
  await favRow.scrollIntoViewIfNeeded();
  await sleep(100);
  const beforeFav = await list.evaluate((el) => el.scrollTop);
  await favRow.locator(".lan-fav-btn").click();
  await sleep(200);
  const afterFav = await list.evaluate((el) => el.scrollTop);
  check(
    beforeFav > 500 && Math.abs(afterFav - beforeFav) <= 4,
    `点收藏重画后左栏滚动位置保持（前 ${Math.round(beforeFav)} → 后 ${Math.round(afterFav)}）`,
  );

  // 4) 换排序（筛选 key 变了）：左栏按新结果从顶部看起，不沿用旧滚动
  await host.locator(".lan-filter-btn").click();
  await host.locator(".lan-filter-pop .lan-sort").selectOption("name");
  await until(async () => (await list.evaluate((el) => el.scrollTop)) === 0, 3000, "list back to top after sort");
  check(true, "换排序后左栏回到顶部（筛选 key 变化不沿用旧滚动）");
  await host.locator(".lan-filter-btn").click();

  check(errors.length === 0, `零 pageerror（实际：${errors.join("; ")}）`);
} finally {
  if (browser) await browser.close();
  server.close();
}

if (bad) {
  console.error(`\nFAILED: ${bad} check(s) failed`);
  process.exit(1);
}
console.log("\nALL OK");
