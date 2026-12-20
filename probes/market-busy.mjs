/**
 * Probe: 插件弹窗三个市场（插件市场 / MCP 市场 / 局域网市场）的安装、启停按钮必须有「进行中」态。
 *
 * 桩桥把 `picli` / `mcp.install` / `mcp.toggle` / `market.install` 全部挂起，由探针控制什么时候回执，
 * 好让断言看到「点下去那一刻」的按钮：
 *   1. 插件市场点「安装」：立刻禁用 + 写「排队中…」；picli.start 后写「安装中…」并带转圈动画；连点不重复发请求。
 *   2. MCP 市场安装表单点「安装到全局」：同上（排队中… → 安装中…），连点不重复发请求。
 *   3. MCP 市场已装服务器「启用」开关：点下去写着「开启中…」并禁用；连点不重复发 mcp.toggle。
 *   4. 局域网市场点「安装」→ 确认安装：行上的按钮写「安装中…」并禁用；连点不重复发 market.install。
 *
 * Run: npm run build:web && node probes/market-busy.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DIST, REPO, scratch, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const PORT = Number(process.env.PI_TEST_PORT ?? 7937);
const OUT = scratch("shots", "market-busy");
const BASE = `http://127.0.0.1:${PORT}`;
const CWD = REPO;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let bad = 0;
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
  id: "probe-market-busy",
  name: "市场",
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
const ITEMS = [
  { kind: "user", id: "u1", ts: Date.now() - 60_000, text: "市场" },
  { kind: "assistant", id: "a1", ts: Date.now() - 50_000, model: "pi", text: "测试。" },
];

const PKG = {
  name: "pi-demo-pkg",
  version: "1.0.0",
  description: "测试用的插件包。",
  link: "https://example.com/pi-demo-pkg",
  monthly: 1200,
  publisher: "probe",
};

const MCP_REGISTRY = {
  name: "io.github.probe/demo",
  title: "demo",
  description: "测试用的 MCP 服务。",
  version: "1.0.0",
  repo: "https://github.com/probe/demo",
  stars: 100,
  options: [
    {
      kind: "npm",
      label: "npx（npm 包）",
      identifier: "demo-mcp",
      version: "1.0.0",
      transport: "stdio",
      env: [],
      headers: [],
      args: [],
    },
  ],
};

const MCP_INSTALLED = {
  name: "exa",
  scope: "global",
  source: `${CWD}/mcp.json`,
  enabled: false,
  exposure: "codemode",
  transport: "npx -y exa-mcp-server@0.9.0",
  state: "connected",
  tools: [],
  error: null,
  version: { registry: "npm", identifier: "exa-mcp-server", version: "0.9.0", latest: "1.0.0", update: true },
};

const INSTALLED_PKG = {
  kind: "package",
  scope: "user",
  source: "npm:pi-demo-installed",
  path: null,
  name: "pi-demo-installed",
  version: "1.0.0",
  origin: "npm",
  pinned: false,
  latest: "2.0.0",
  update: true,
  disabled: false,
  alsoEnabled: false,
};

const LAN_ITEM = {
  key: "pub1:skill-1",
  schema: 1,
  action: "publish",
  publisher: "pub1",
  id: "skill-1",
  type: "skill",
  name: "演示技能",
  description: "局域网里的一个技能。",
  version: 1,
  category: "通用",
  nickname: "probe",
  hostname: "probe-host",
  at: Date.now(),
  delivery: "archive",
  size: 100,
  sha256: "a".repeat(64),
  requiredVars: [],
  providers: [{ nodeId: "n1", nickname: "probe", hostname: "probe-host", addr: "127.0.0.1", port: 1 }],
  providerLabel: "本机",
  installed: false,
  installedVersion: null,
  hasUpdate: false,
  needsNetwork: false,
  needsVars: false,
};

const LAN_LOCAL = {
  ...LAN_ITEM,
  key: "pub1:skill-local",
  id: "skill-local",
  name: "本地已有技能",
  description: "本机已经有同名目录，市场里还没装。",
  localExists: true,
};

const LAN_E2E = {
  key: "pub2:case-1",
  schema: 1,
  action: "publish",
  publisher: "pub2",
  id: "case-1",
  type: "e2e",
  name: "用例一",
  description: "局域网里的一个回归用例。",
  version: 1,
  category: "通用",
  nickname: "probe",
  hostname: "probe-host",
  at: Date.now(),
  delivery: "source-ref",
  size: 0,
  sha256: "b".repeat(64),
  requiredVars: [],
  providers: [],
  providerLabel: "本机",
  installed: false,
  installedVersion: null,
  hasUpdate: false,
  needsNetwork: false,
  needsVars: false,
  e2e: { group: "演示组", name: "用例一", command: "echo hi" },
};

const inventory = () => ({
  packages: [INSTALLED_PKG],
  extensions: [],
  mcp: [MCP_INSTALLED],
  mcpError: null,
  updates: 1,
  checkedAt: Date.now(),
  mcpReady: true,
  packagesReady: true,
  versionsChecked: true,
});

/** 挂起的写请求：picli（含 mcp.install）与文件写（ext.op）。 */
const world = { cli: [], ops: [], market: [] };
let sockets = new Set();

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

const wsMod = await import(pathToFileURL(wsWrapper()).href);
const wss = new wsMod.WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});
wss.on("connection", (ws) => {
  sockets.add(ws);
  ws.on("close", () => sockets.delete(ws));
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
    if (msg.type === "ext.inventory") {
      send({ type: "ext.inventory", cwd: msg.cwd ?? CWD, ...inventory() });
      return;
    }
    if (msg.type === "ext.store") {
      send({ type: "ext.store", query: msg.query, items: [PKG] });
      return;
    }
    if (msg.type === "mcp.store") {
      send({
        type: "mcp.store",
        query: msg.query,
        items: [MCP_REGISTRY],
        starsComplete: true,
        building: false,
        hasToken: true,
        truncated: false,
      });
      return;
    }
    if (msg.type === "market.list") {
      send({
        type: "market.list",
        reqId: msg.reqId,
        items: [LAN_ITEM, LAN_E2E, LAN_LOCAL],
        peers: [],
        self: { nodeId: "self-node", nickname: "本机", hostname: "self-host" },
        generatedAt: Date.now(),
        truncated: false,
      });
      return;
    }
    if (msg.type === "market.sources") {
      send({ type: "market.sources", reqId: msg.reqId, skills: [], extensions: [], mcp: [] });
      return;
    }
    if (msg.type === "picli" || msg.type === "mcp.install") {
      const entry = {
        msg,
        start: () =>
          send({ type: "picli.start", reqId: msg.reqId, runId: `cli_${world.cli.length}`, op: msg.op ?? msg.type }),
        finish: () =>
          send({
            type: "picli.done",
            reqId: msg.reqId,
            runId: `cli_${world.cli.length}`,
            op: msg.op ?? msg.type,
            code: 0,
          }),
      };
      world.cli.push(entry);
      return;
    }
    if (
      msg.type === "mcp.toggle" ||
      msg.type === "ext.toggle" ||
      msg.type === "pkg.toggle" ||
      msg.type === "mcp.bump"
    ) {
      world.ops.push({
        msg,
        start: () => send({ type: "ext.op", reqId: msg.reqId, op: msg.type, state: "running" }),
        finish: () => {
          send({ type: "ext.op", reqId: msg.reqId, op: msg.type, state: "done", code: 0 });
        },
      });
      return;
    }
    if (msg.type === "market.install" || msg.type === "market.uninstall" || msg.type === "market.delete") {
      world.market.push({
        msg,
        finish: () => send({ type: "market.op", reqId: msg.reqId, op: msg.type, ok: true }),
      });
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

const { chromium } = await loadPlaywright();
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 8000, "session card");
  await page.locator(".session-card").first().click();
  await until(async () => (await page.locator(".msg").count()) >= 2, 8000, "messages");
  await page.locator('.hint-tools [data-act="ext"]').click();
  await until(async () => (await page.locator(".ext-host").count()) === 1, 5000, "ext dialog");
  const host = page.locator(".ext-host");
  const tab = (label) => host.locator(".ext-tabs .chip", { hasText: label });

  // ---------------------------------------------------------------- 1) 插件市场安装
  await until(async () => (await host.locator(".md-row").count()) >= 1, 6000, "plugin row");
  await host.locator(".md-row", { hasText: "pi-demo-pkg" }).first().click();
  const installBtn = () => host.locator(".md-dhead .md-dhead-acts .md-btn").first();
  await until(async () => (await installBtn().count()) === 1, 4000, "plugin install btn");
  await installBtn().click();
  await until(async () => world.cli.length === 1, 3000, "pkg.install request");
  await sleep(120);
  const busyLabel1 = (
    await installBtn()
      .innerText()
      .catch(() => "")
  )
    .replace(/\s+/g, " ")
    .trim();
  const busyDis1 = await installBtn()
    .isDisabled()
    .catch(() => false);
  check(/安装中|排队中/.test(busyLabel1), `1. 插件市场点「安装」按钮写「安装中…」（拿到「${busyLabel1}」）`);
  check(busyDis1, "1. 插件市场安装中按钮禁用");
  await installBtn()
    .click({ force: true })
    .catch(() => undefined);
  await sleep(120);
  check(world.cli.length === 1, `1. 插件市场安装中再点不会重复发请求（拿到 ${world.cli.length} 个）`);
  await page.screenshot({ path: path.join(OUT, "1-plugin-installing.png") });
  world.cli[0].start();
  await sleep(150);
  const runningLabel1 = (
    await installBtn()
      .innerText()
      .catch(() => "")
  )
    .replace(/\s+/g, " ")
    .trim();
  check(runningLabel1.includes("安装中"), `1. 插件市场 picli.start 后写「安装中…」（拿到「${runningLabel1}」）`);
  check(
    await installBtn()
      .isDisabled()
      .catch(() => false),
    "1. 插件市场安装中（running）按钮仍禁用",
  );
  const spin1 = await installBtn()
    .locator(".act-spin")
    .count()
    .catch(() => 0);
  check(spin1 === 1, `1. 插件市场安装中按钮有转圈动画（拿到 ${spin1} 个 .act-spin）`);
  await installBtn()
    .click({ force: true })
    .catch(() => undefined);
  await sleep(120);
  check(world.cli.length === 1, `1. 插件市场安装中（running）再点也不会重复发请求（拿到 ${world.cli.length} 个）`);
  world.cli[0].finish();
  world.cli.length = 0;

  // 1b) 插件市场的「全部更新」：点了也禁用 + 转圈，连点不重复
  const allUpd = host.locator(".md-banner .md-btn").first();
  await until(async () => (await allUpd.count()) === 1, 4000, "plugin update-all btn");
  await allUpd.click();
  await until(async () => world.cli.length === 1 && world.ops.length === 1, 3000, "update-all requests");
  await sleep(100);
  const updLabel = (await allUpd.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  check(/更新中|排队中/.test(updLabel), `1b. 插件市场点「全部更新」写忙碌态（拿到「${updLabel}」）`);
  check(await allUpd.isDisabled().catch(() => false), "1b. 插件市场「全部更新」在途时禁用");
  check(
    (await allUpd
      .locator(".act-spin")
      .count()
      .catch(() => 0)) === 1,
    "1b. 插件市场「全部更新」有转圈动画",
  );
  await allUpd.click({ force: true }).catch(() => undefined);
  await sleep(100);
  check(
    world.cli.length === 1 && world.ops.length === 1,
    `1b. 「全部更新」在途再点不重复发请求（cli=${world.cli.length} ops=${world.ops.length}）`,
  );
  world.cli[0].finish();
  world.ops[0].finish();
  world.cli.length = 0;
  world.ops.length = 0;
  await until(
    async () => (await host.locator(".md-banner .md-btn").first().innerText()).includes("全部更新"),
    3000,
    "update-all idle",
  );
  await sleep(150);

  // ---------------------------------------------------------------- 2) MCP 市场安装表单
  await tab("MCP 市场").click();
  await until(async () => (await host.locator(".md-row").count()) >= 1, 6000, "mcp row");
  await host.locator(".md-row", { hasText: "demo" }).first().click();
  const openInstall = host.locator(".md-dhead .md-btn", { hasText: "安装" }).first();
  await until(async () => (await openInstall.count()) === 1, 4000, "mcp open install");
  await openInstall.click();
  const formBtn = () => host.locator(".ext-form .settings-foot .btn.primary").first();
  await until(async () => (await formBtn().count()) === 1, 4000, "mcp install form");
  await formBtn().click();
  await until(async () => world.cli.length === 1, 3000, "mcp.install request");
  await sleep(120);
  const busyLabel2 = (
    await formBtn()
      .innerText()
      .catch(() => "")
  )
    .replace(/\s+/g, " ")
    .trim();
  const busyDis2 = await formBtn()
    .isDisabled()
    .catch(() => false);
  check(/安装中|排队中/.test(busyLabel2), `2. MCP 安装表单点安装按钮写「安装中…」（拿到「${busyLabel2}」）`);
  check(busyDis2, "2. MCP 安装中按钮禁用");
  await formBtn()
    .click({ force: true })
    .catch(() => undefined);
  await sleep(120);
  check(world.cli.length === 1, `2. MCP 安装中再点不会重复发请求（拿到 ${world.cli.length} 个）`);
  await page.screenshot({ path: path.join(OUT, "2-mcp-installing.png") });
  world.cli[0].start();
  await sleep(150);
  const runningLabel2 = (
    await formBtn()
      .innerText()
      .catch(() => "")
  )
    .replace(/\s+/g, " ")
    .trim();
  check(runningLabel2.includes("安装中"), `2. MCP 安装表单 picli.start 后写「安装中…」（拿到「${runningLabel2}」）`);
  const spin2 = await formBtn()
    .locator(".act-spin")
    .count()
    .catch(() => 0);
  check(spin2 === 1, `2. MCP 安装中按钮有转圈动画（拿到 ${spin2} 个 .act-spin）`);
  world.cli[0].finish();
  world.cli.length = 0;

  // ---------------------------------------------------------------- 3) MCP 已装服务器启停
  await host.locator(".md-row", { hasText: "exa" }).first().click();
  await host.locator(".md-detail .md-dtab", { hasText: "配置" }).first().click();
  const sw = host.locator(".md-switch").first();
  await until(async () => (await sw.count()) === 1, 3000, "mcp switch");
  await sw.click();
  await until(async () => world.ops.length === 1, 3000, "mcp.toggle request");
  await sleep(120);
  const switching = await host.locator(".md-detail .md-set", { hasText: "启用" }).first().innerText();
  const swDis = await host
    .locator(".md-switch")
    .first()
    .isDisabled()
    .catch(() => false);
  check(
    /开启中|启用中|处理中|停用中|排队中/.test(switching),
    `3. MCP 启用开关点下去写忙碌态（拿到「${switching.replace(/\s+/g, " ").trim()}」）`,
  );
  check(swDis, "3. MCP 启用开关在途时禁用");
  await host
    .locator(".md-switch")
    .first()
    .click({ force: true })
    .catch(() => undefined);
  await sleep(120);
  check(world.ops.length === 1, `3. MCP 启用开关在途时再点不会重复发 mcp.toggle（拿到 ${world.ops.length} 个）`);
  world.ops[0].start();
  await sleep(120);
  const switchingRun = await host.locator(".md-detail .md-set", { hasText: "启用" }).first().innerText();
  check(
    /开启中/.test(switchingRun),
    `3. MCP 启用开关 running 后写「开启中…」（拿到「${switchingRun.replace(/\s+/g, " ").trim()}」）`,
  );
  const spin3 = await host.locator(".md-detail .md-set", { hasText: "启用" }).first().locator(".act-spin").count();
  check(spin3 === 1, `3. MCP 启用开关有转圈动画（拿到 ${spin3} 个 .act-spin）`);
  await page.screenshot({ path: path.join(OUT, "3-mcp-toggling.png") });
  world.ops[0].finish();
  world.ops.length = 0;
  await sleep(150);

  // 3b) MCP 已装服务器的「更新到 …」：同样有忙碌态 + 转圈 + 禁用
  const updBtn = host.locator(".md-dhead-acts .md-btn").first();
  await until(async () => (await updBtn.count()) === 1, 3000, "mcp server update btn");
  await updBtn.click();
  await until(async () => world.ops.length === 1, 3000, "mcp.bump request");
  await sleep(100);
  world.ops[0].start();
  await sleep(120);
  const updRunLabel = (await updBtn.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  check(updRunLabel.includes("更新中"), `3b. MCP 服务器更新按钮 running 后写「更新中…」（拿到「${updRunLabel}」）`);
  check(await updBtn.isDisabled().catch(() => false), "3b. MCP 服务器更新按钮在途时禁用");
  check(
    (await updBtn
      .locator(".act-spin")
      .count()
      .catch(() => 0)) === 1,
    "3b. MCP 服务器更新按钮有转圈动画",
  );
  await updBtn.click({ force: true }).catch(() => undefined);
  await sleep(100);
  check(world.ops.length === 1, `3b. MCP 更新在途再点不重复发请求（拿到 ${world.ops.length} 个）`);
  world.ops[0].finish();
  world.ops.length = 0;
  await sleep(150);

  // ---------------------------------------------------------------- 4) 局域网市场安装（Variant A 主从详情）
  await tab("局域网市场").click();
  await until(async () => (await host.locator(".lan-md-item").count()) >= 1, 6000, "lan item");
  await host.locator(".lan-md-item", { hasText: "演示技能" }).first().click();
  const lanInstall = () => host.locator(".lan-detail-acts button", { hasText: "安装" }).first();
  await until(async () => (await lanInstall().count()) === 1, 3000, "lan install btn");
  await lanInstall().click();
  await until(async () => (await page.locator(".modal").count()) === 1, 3000, "lan confirm modal");
  await page.locator(".modal .btn.primary", { hasText: "确认安装" }).click();
  await until(async () => world.market.length === 1, 3000, "market.install request");
  await sleep(120);
  const lanLabel = (
    await host
      .locator(".lan-detail-acts button")
      .first()
      .innerText()
      .catch(() => "")
  )
    .replace(/\s+/g, " ")
    .trim();
  const lanDis = await host
    .locator(".lan-detail-acts button")
    .first()
    .isDisabled()
    .catch(() => false);
  check(/安装中|排队中/.test(lanLabel), `4. 局域网市场安装中详情按钮写「安装中…」（拿到「${lanLabel}」）`);
  check(lanDis, "4. 局域网市场安装中按钮禁用");
  await host
    .locator(".lan-detail-acts button")
    .first()
    .click({ force: true })
    .catch(() => undefined);
  await sleep(120);
  check(world.market.length === 1, `4. 局域网市场安装中再点不会重复发请求（拿到 ${world.market.length} 个）`);
  await page.screenshot({ path: path.join(OUT, "4-lan-installing.png") });
  world.market[0].finish();
  world.market.length = 0;
  await sleep(150);

  // 4b) 本地已有同名技能：安装按钮禁用并写「本地已有」，不弹确认也不发请求
  await host.locator(".lan-md-item", { hasText: "本地已有技能" }).first().click();
  const localBtn = host.locator(".lan-detail-acts button", { hasText: "本地已有" }).first();
  await until(async () => (await localBtn.count()) === 1, 3000, "local-exists button");
  check(await localBtn.isDisabled(), "4b. 本地已有同名技能时安装按钮禁用");
  check(((await localBtn.getAttribute("title")) ?? "").includes("同名技能"), "4b. 禁用按钮 title 说明同名冲突");
  await localBtn.click({ force: true }).catch(() => undefined);
  await sleep(120);
  check(world.market.length === 0, `4b. 本地已有同名技能点按钮不发 market.install（拿到 ${world.market.length} 个）`);

  // ---------------------------------------------------------------- 5) 局域网 · 回归用例市场的安装按钮
  await host.locator(".lan-subtabs .chip", { hasText: "回归用例" }).click();
  const e2eInstall = host.locator(".e2e-acts .btn").first();
  await until(async () => (await e2eInstall.count()) === 1, 4000, "e2e install btn");
  await e2eInstall.click();
  await until(async () => (await page.locator(".modal").count()) === 1, 3000, "e2e confirm modal");
  await page.locator(".modal .btn.primary", { hasText: "确认安装" }).click();
  await until(async () => world.market.length === 1, 3000, "e2e market.install request");
  await sleep(120);
  const e2eLabel = (
    await host
      .locator(".e2e-acts .btn")
      .first()
      .innerText()
      .catch(() => "")
  )
    .replace(/\s+/g, " ")
    .trim();
  check(/安装中/.test(e2eLabel), `5. 回归用例单条安装写「安装中…」（拿到「${e2eLabel}」）`);
  check(
    await host
      .locator(".e2e-acts .btn")
      .first()
      .isDisabled()
      .catch(() => false),
    "5. 回归用例单条安装中按钮禁用",
  );
  check(
    (await host
      .locator(".e2e-acts .btn")
      .first()
      .locator(".act-spin")
      .count()
      .catch(() => 0)) === 1,
    "5. 回归用例单条安装有转圈动画",
  );
  await host
    .locator(".e2e-acts .btn")
    .first()
    .click({ force: true })
    .catch(() => undefined);
  await sleep(120);
  check(world.market.length === 1, `5. 回归用例单条安装中再点不重复发请求（拿到 ${world.market.length} 个）`);
  world.market[0].finish();
  world.market.length = 0;
  await sleep(150);

  // 5b) 安装整组
  const gBtn = host.locator(".lan-e2e-foot .btn").first();
  await until(async () => (await gBtn.count()) === 1, 3000, "e2e group install btn");
  await gBtn.click();
  await until(async () => world.market.length === 1, 3000, "e2e group install request");
  await sleep(120);
  const gLabel = (
    await host
      .locator(".lan-e2e-foot .btn")
      .first()
      .innerText()
      .catch(() => "")
  )
    .replace(/\s+/g, " ")
    .trim();
  check(/安装中|更新中/.test(gLabel), `5b. 回归用例「安装整组」写「安装中…」（拿到「${gLabel}」）`);
  check(
    await host
      .locator(".lan-e2e-foot .btn")
      .first()
      .isDisabled()
      .catch(() => false),
    "5b. 整组安装中按钮禁用",
  );
  check(
    (await host
      .locator(".lan-e2e-foot .btn")
      .first()
      .locator(".act-spin")
      .count()
      .catch(() => 0)) === 1,
    "5b. 整组安装有转圈动画",
  );
  await host
    .locator(".lan-e2e-foot .btn")
    .first()
    .click({ force: true })
    .catch(() => undefined);
  await sleep(120);
  check(world.market.length === 1, `5b. 整组安装中再点不重复发请求（拿到 ${world.market.length} 个）`);
  world.market[0].finish();

  log(bad ? `${bad} FAILED` : "ALL OK");
} finally {
  await browser?.close();
  wss.close();
  server.close();
}
process.exit(bad ? 1 : 0);
