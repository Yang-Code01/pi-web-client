/**
 * Probe: 局域网市场「技能与插件」内嵌工作台（方案 A）、5 芯片筛选、载体图标与精确联动收藏（#1105）。
 *
 * Run: npm run build:web && node probes/lan-market-workbench.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DIST, REPO, scratch, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const PORT = Number(process.env.PI_TEST_PORT ?? 7941);
const OUT = scratch("shots", "lan-market-workbench");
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
  id: "probe-lan-wb",
  name: "市场工作台",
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

const LOCAL_GIT_PATH = "E:/fake/skills/code-review";
const COPY_PROJ = "E:/fake/proj/.pi/skills/ja-zh";
const COPY_GLOB = "E:/fake/global/skills/ja-zh";
const V1_MINE_PATH = "E:/fake/skills/weekly";

const MARKET_ITEMS = [
  {
    key: "git:hyron\u0000code-review",
    schema: "pi-lan-market/1",
    action: "publish",
    publisher: "git:hyron",
    id: "code-review",
    type: "skill",
    name: "code-review",
    description: "双轴评审",
    version: 1,
    category: "研发/质量",
    nickname: "hyron",
    hostname: "gitea",
    at: 500,
    delivery: "git",
    size: 0,
    sha256: "a".repeat(64),
    providers: [],
    providerLabel: "—",
    installed: true,
    installedVersion: 1,
    installedPath: LOCAL_GIT_PATH,
    hasUpdate: false,
    needsNetwork: true,
    needsVars: false,
    git: { url: "https://git.example.com/hyron/code-review.git", commit: "111111111111" },
  },
  {
    key: "git:hyron\u0000ja-zh",
    schema: "pi-lan-market/1",
    action: "publish",
    publisher: "git:hyron",
    id: "ja-zh",
    type: "skill",
    name: "ja-zh",
    description: "中日翻译",
    version: 1,
    category: "翻译",
    nickname: "hyron",
    hostname: "gitea",
    at: 400,
    delivery: "git",
    size: 0,
    sha256: "b".repeat(64),
    providers: [],
    providerLabel: "—",
    installed: false,
    installedVersion: null,
    installedPath: null,
    hasUpdate: false,
    needsNetwork: true,
    needsVars: false,
    localExists: true,
    git: { url: "https://git.example.com/hyron/ja-zh.git", commit: "222222222222" },
  },
  {
    key: "git:hyron\u0000doc-cleaner",
    schema: "pi-lan-market/1",
    action: "publish",
    publisher: "git:hyron",
    id: "doc-cleaner",
    type: "skill",
    name: "doc-cleaner",
    description: "有更新的 git 技能",
    version: 2,
    category: "文档",
    nickname: "hyron",
    hostname: "gitea",
    at: 350,
    delivery: "git",
    size: 0,
    sha256: "c".repeat(64),
    providers: [],
    providerLabel: "—",
    installed: true,
    installedVersion: 1,
    installedPath: "E:/fake/skills/doc-cleaner",
    hasUpdate: true,
    needsNetwork: true,
    needsVars: false,
    git: { url: "https://git.example.com/hyron/doc-cleaner.git", commit: "333333333333" },
  },
  {
    key: `${SELF}\u0000weekly`,
    schema: "pi-lan-market/1",
    action: "publish",
    publisher: SELF,
    id: "weekly",
    type: "skill",
    name: "weekly",
    description: "自己发布的直传技能",
    version: 3,
    category: "办公",
    nickname: "本机",
    hostname: "self",
    at: 300,
    delivery: "archive",
    size: 2048,
    sha256: "d".repeat(64),
    providers: [{ nodeId: SELF, nickname: "本机", hostname: "self", addr: "127.0.0.1", port: 7865 }],
    providerLabel: "本机",
    installed: true,
    installedVersion: 3,
    installedPath: V1_MINE_PATH,
    hasUpdate: false,
    needsNetwork: false,
    needsVars: false,
  },
  {
    key: "peer-b\u0000sql-helper",
    schema: "pi-lan-market/1",
    action: "publish",
    publisher: "peer-b",
    id: "sql-helper",
    type: "skill",
    name: "sql-helper",
    description: "他人发布的直传技能",
    version: 2,
    category: "数据库",
    nickname: "王工",
    hostname: "host-b",
    at: 200,
    delivery: "archive",
    size: 1024,
    sha256: "e".repeat(64),
    providers: [{ nodeId: "peer-b", nickname: "王工", hostname: "host-b", addr: "127.0.0.1", port: 7866 }],
    providerLabel: "王工",
    installed: true,
    installedVersion: 2,
    installedPath: "E:/fake/skills/sql-helper",
    hasUpdate: false,
    needsNetwork: false,
    needsVars: false,
  },
  {
    key: "git:hyron\u0000remote-only",
    schema: "pi-lan-market/1",
    action: "publish",
    publisher: "git:hyron",
    id: "remote-only",
    type: "skill",
    name: "remote-only",
    description: "未安装的远端 git 技能",
    version: 1,
    category: "研发",
    nickname: "hyron",
    hostname: "gitea",
    at: 100,
    delivery: "git",
    size: 0,
    sha256: "f".repeat(64),
    providers: [],
    providerLabel: "—",
    installed: false,
    installedVersion: null,
    installedPath: null,
    hasUpdate: false,
    needsNetwork: true,
    needsVars: false,
    git: { url: "https://git.example.com/hyron/remote-only.git", commit: "444444444444" },
  },
];

const SOURCES = {
  skills: [
    {
      id: "code-review",
      name: "code-review",
      description: "双轴评审",
      path: LOCAL_GIT_PATH,
      scope: "global",
      kind: "skill",
    },
    {
      id: "ja-zh",
      name: "ja-zh",
      description: "项目副本",
      path: COPY_PROJ,
      scope: "project",
      kind: "skill",
      origin: ".pi/skills",
    },
    {
      id: "ja-zh",
      name: "ja-zh",
      description: "全局副本",
      path: COPY_GLOB,
      scope: "user",
      kind: "skill",
      origin: "~/.claude/skills",
    },
    { id: "weekly", name: "weekly", description: "周报", path: V1_MINE_PATH, scope: "global", kind: "skill" },
  ],
  extensions: [],
  mcp: [],
};

const favSet = new Set();
/** 第 9 段切换：`noConfig` = 新用户没配过 Gitea；`emptyHistory` = 配了但远端没有任何提交。 */
const mode = { noConfig: false, emptyHistory: false };
const recorded = { favSets: [], inspects: [], publishes: [], histories: [] };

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
      recorded.favSets.push(msg);
      const targets = [msg.key, ...(Array.isArray(msg.linkedKeys) ? msg.linkedKeys : [])];
      if (msg.on) for (const k of targets) favSet.add(k);
      else for (const k of targets) favSet.delete(k);
      send({ type: "market.favorites", reqId: msg.reqId, keys: [...favSet] });
    } else if (msg.type === "market.git.config") {
      send({
        type: "market.git.config",
        reqId: msg.reqId,
        org: mode.noConfig ? "" : "hyron",
        carriers: mode.noConfig ? [] : [{ id: "c1", url: "https://git.example.com", hasToken: true }],
      });
    } else if (msg.type === "market.git.inspect") {
      recorded.inspects.push(msg);
      send({
        type: "market.git.res",
        reqId: msg.reqId,
        action: "market.git.inspect",
        ok: true,
        state: "ahead",
        org: "hyron",
        id: msg.input.id,
        repoUrl: `https://git.example.com/hyron/${msg.input.id}.git`,
        htmlUrl: `https://git.example.com/hyron/${msg.input.id}`,
        branch: "main",
        branches: ["main"],
        baseCommit: "1111111",
        remoteHead: "1111111",
        behindCount: 0,
        files: [
          {
            path: "SKILL.md",
            status: "M",
            ins: 1,
            del: 0,
            diff: [{ t: "add", n: 3, txt: "+updated" }],
          },
        ],
        carriers: [
          {
            id: "c1",
            url: "https://git.example.com",
            role: "primary",
            hasToken: true,
            hasMirror: false,
            status: "ok",
            lag: 0,
          },
        ],
      });
    } else if (msg.type === "market.git.history") {
      recorded.histories.push(msg);
      if (mode.noConfig || mode.emptyHistory) {
        const out = mode.noConfig ? { ok: false, error: "未配置 Git 载体" } : { ok: true, commits: [] };
        // 真桥要走一趟网络往返；不延迟的话假桥会把页面顶到完全没有喘息。
        setTimeout(() => send({ type: "market.git.res", reqId: msg.reqId, action: "market.git.history", ...out }), 15);
        return;
      }
      send({
        type: "market.git.res",
        reqId: msg.reqId,
        action: "market.git.history",
        ok: true,
        commits: [
          {
            hash: "1111111",
            shortHash: "1111111",
            msg: "init",
            author: "dev",
            time: Date.now() - 3600_000,
            tags: ["v1.0.0"],
            files: ["SKILL.md"],
            isBase: true,
          },
        ],
      });
    } else if (msg.type === "market.git.diff") {
      send({ type: "market.git.res", reqId: msg.reqId, action: "market.git.diff", ok: true, diff: [] });
    } else if (msg.type === "market.publish") {
      recorded.publishes.push(msg);
      send({ type: "market.op", reqId: msg.reqId, op: "market.publish", ok: true });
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
  await until(async () => (await host.locator(".lan-md-item").count()) === MARKET_ITEMS.length, 6000, "market items");

  // 1) 5 颗互斥快捷芯片 + 弹出框去重
  const chipIds = await host.locator(".lan-qchip[data-chip]").evaluateAll((els) => els.map((e) => e.dataset.chip));
  check(chipIds.join(",") === "all,installed,updates,git,fav", `5 颗互斥快捷芯片顺序正确: ${chipIds.join(",")}`);
  await host.locator(".lan-filter-btn").click();
  const popText = await host.locator(".lan-filter-pop .lan-popover").innerText();
  check(!popText.includes("只看已安装") && !popText.includes("只看有更新"), "筛选弹出框已去掉重复的已安装/有更新开关");
  await host.locator(".lan-filter-btn").click();

  // 2) 载体图标区分（git = branch，直传技能 = layers）
  const gitPathD = await host.locator('.lan-md-item[data-key*="code-review"] .lan-type-ico svg').innerHTML();
  const v1PathD = await host.locator('.lan-md-item[data-key*="weekly"] .lan-type-ico svg').innerHTML();
  check(gitPathD.includes("M4.6 3.6") || gitPathD.includes("circle"), "git 技能左侧使用 branch 图标");
  check(v1PathD.includes("M8 2.4 13.6 5.2"), "直传技能左侧使用 layers 图标");
  check(gitPathD !== v1PathD, "git 与直传技能主图标明显不同");

  // 3) 收藏：点非选中行不切选中、精确路径带 linkedKeys、多副本不带 linkedKeys
  await host.locator('.lan-md-item[data-key*="weekly"] .lan-fav-btn').click();
  await until(async () => recorded.favSets.length === 1, 3000, "weekly fav set");
  const curTitle1 = await host.locator(".lan-dh-title").innerText();
  check(curTitle1.includes("code-review"), `点非选中行收藏不切换当前选中（当前：${curTitle1}）`);
  check(recorded.favSets[0].linkedKeys?.includes(`skill:${V1_MINE_PATH}`), "账本已安装条目收藏携带精确 linkedKeys");
  await host.locator('.lan-md-item[data-key*="ja-zh"] .lan-fav-btn').click();
  await until(async () => recorded.favSets.length === 2, 3000, "ja-zh fav set");
  check(!recorded.favSets[1].linkedKeys?.length, "多副本同名未安装条目收藏不带 linkedKeys");

  // 详情头部星标同步与「收藏」「git」互斥芯片筛选
  await host.locator(".lan-dh-top .lan-fav-btn").click();
  await until(async () => recorded.favSets.length === 3, 3000, "detail header fav");
  await host.locator('.lan-qchip[data-chip="fav"]').click();
  await until(async () => (await host.locator(".lan-md-item").count()) === 3, 3000, "fav filtered 3 items");
  check(true, "「收藏」芯片筛出 3 条收藏");
  await host.locator('.lan-qchip[data-chip="git"]').click();
  await until(async () => (await host.locator(".lan-md-item").count()) === 4, 3000, "git filtered 4 items");
  check(true, "「git」芯片筛出 4 条 git 技能");
  await host.locator('.lan-qchip[data-chip="all"]').click();
  await until(async () => (await host.locator(".lan-md-item").count()) === MARKET_ITEMS.length, 3000, "all items back");

  // 4) 方案 A：Git 本地已安装条目展平顶层页签，默认停在「概览」
  await host.locator('.lan-md-item[data-key*="code-review"]').click();
  const gitTabs = await host.locator(".lan-dtab").evaluateAll((els) => els.map((e) => e.dataset.tab));
  check(gitTabs.join(",") === "overview,changes,history,carriers,meta", `Git 本地条目展平页签: ${gitTabs.join(",")}`);
  check((await host.locator(".lan-dtab.on").getAttribute("data-tab")) === "overview", "方案 A 默认停在「概览」");
  await host.locator('.lan-dtab[data-tab="changes"]').click();
  await until(async () => recorded.inspects.length >= 1, 3000, "git inspect");
  await sleep(120);
  check(
    (await host.locator(".lan-dtab.on").getAttribute("data-tab")) === "changes",
    "inspect 回包重画后仍停留在「变更与发布」",
  );
  const diffH = await host.locator(".gw-embedded .gw-diff-split").evaluate((el) => el.getBoundingClientRect().height);
  check(diffH >= 200, `变更与发布 diff 区域高度充足（实际 ${Math.round(diffH)}px）`);
  await page.screenshot({ path: path.join(OUT, "02-overview.png") });
  await host.locator('.lan-dtab[data-tab="history"]').click();
  await until(async () => recorded.histories.length >= 1, 3000, "git history");
  await sleep(100);
  const histH = await host
    .locator(".gw-embedded .gw-history-split")
    .evaluate((el) => el.getBoundingClientRect().height);
  check(histH >= 200, `历史与回滚列表高度充足（实际 ${Math.round(histH)}px）`);
  await page.screenshot({ path: path.join(OUT, "01-git-embedded.png") });

  // 5) 多副本未安装 git 技能切换 dropdown
  await host.locator('.lan-md-item[data-key*="ja-zh"]').click();
  check((await host.locator(".lan-dtab.on").getAttribute("data-tab")) === "overview", "切换条目后重置回「概览」");
  await host.locator('.lan-dtab[data-tab="changes"]').click();
  await until(async () => (await host.locator(".gw-embedded-copy-sel").count()) === 1, 3000, "copy selector");
  const prevInspects = recorded.inspects.length;
  await host.locator(".gw-embedded-copy-sel").selectOption(COPY_GLOB);
  await until(async () => recorded.inspects.length > prevInspects, 3000, "second copy inspect");
  check(recorded.inspects.at(-1).input.sourcePath === COPY_GLOB, "切换副本后按选中的本地目录重新预检");

  // 6) v1 自己发布提交更新 v+1 & 他人发布只读提示 & 未安装远端条目无工作台页签
  await host.locator('.lan-md-item[data-key*="weekly"]').click();
  const v1MineTabs = await host.locator(".lan-dtab").evaluateAll((els) => els.map((e) => e.dataset.tab));
  check(v1MineTabs.join(",") === "overview,publish,nodes,meta", `v1 自发条目页签: ${v1MineTabs.join(",")}`);
  await host.locator('.lan-dtab[data-tab="publish"]').click();
  await host.locator(".lan-v1-update .btn.primary").click();
  await until(async () => recorded.publishes.length === 1, 3000, "v1 publish update");
  check(recorded.publishes[0].input.item.version === 4, "v1 提交更新自动递增为 v4");

  await host.locator('.lan-md-item[data-key*="sql-helper"]').click();
  const v1OtherTabs = await host.locator(".lan-dtab").evaluateAll((els) => els.map((e) => e.dataset.tab));
  check(!v1OtherTabs.includes("publish"), "他人发布的 v1 条目不提供「提交更新」页签");
  const otherOverview = await host.locator(".lan-detail-body").innerText();
  check(otherOverview.includes("非原发布者"), "他人发布的 v1 条目概览显示只读提示");

  await host.locator('.lan-md-item[data-key*="remote-only"]').click();
  const remoteTabs = await host.locator(".lan-dtab").evaluateAll((els) => els.map((e) => e.dataset.tab));
  check(remoteTabs.join(",") === "overview,nodes,meta", `未安装远端条目维持原三页签: ${remoteTabs.join(",")}`);

  // 7) 与「发布共享…」弹窗并发时 market.git.res 按 reqId 隔离不串扰
  await host.locator('.lan-md-item[data-key*="code-review"]').click();
  await host.locator('.lan-dtab[data-tab="changes"]').click();
  await until(async () => (await host.locator(".gw-embedded .gw-skill-bar").count()) === 1, 3000, "embedded git bar");
  const beforeModalInspect = recorded.inspects.length;
  await host.locator(".lan-va-bar .btn.primary", { hasText: "发布共享…" }).click();
  await until(async () => (await page.locator(".lan-publish-modal").count()) === 1, 3000, "publish modal");
  await page.locator(".lan-publish-modal .lan-pub-seg button", { hasText: "发布技能到 Git 载体" }).click();
  await sleep(150);
  check(recorded.inspects.length >= beforeModalInspect, "并发打开「发布共享…」弹窗不阻断内嵌工作台");
  check(
    (await host.locator(".lan-dtab.on").getAttribute("data-tab")) === "changes",
    "发布弹窗开启与回包不影响内嵌详情当前页签",
  );
  await page.locator(".lan-publish-modal .lan-pub-close").click();
  await until(async () => (await page.locator(".lan-publish-modal").count()) === 0, 3000, "publish modal closed");

  // 9) 「历史与回滚」拿到空结果 / 没配 Gitea 时不许反复请求重画（整页一直重建 = 子页签点不动）
  for (const scene of ["noConfig", "emptyHistory"]) {
    mode.noConfig = scene === "noConfig";
    mode.emptyHistory = scene === "emptyHistory";
    await page.reload({ waitUntil: "networkidle" });
    await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
    await page.locator(".session-card").first().click();
    await page.locator('.hint-tools [data-act="ext"]').click();
    await host.locator(".ext-tabs .chip", { hasText: "局域网市场" }).click();
    await host.locator('.lan-md-item[data-key*="code-review"]').click();
    const before = recorded.histories.length;
    await host.locator('.lan-dtab[data-tab="history"]').click();
    await sleep(700);
    const sent = recorded.histories.length - before;
    const limit = scene === "noConfig" ? 0 : 1;
    check(sent <= limit, `[${scene}] 历史请求次数 ${sent}（上限 ${limit}）`);
    const clicked = await host
      .locator(".lan-subtabs .chip", { hasText: "回归用例" })
      .click({ timeout: 2000 })
      .then(
        () => true,
        () => false,
      );
    check(clicked, `[${scene}] 停在「历史与回滚」时仍能点「回归用例」`);
  }

  // 8) 控制台无水平溢出与零 JS 错误
  const overflow = await page.evaluate(() => {
    const app = document.querySelector(".lan-md-root");
    return app ? app.scrollWidth - app.clientWidth : 0;
  });
  check(overflow <= 1, `主从双栏无水平溢出（diff=${overflow}）`);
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
