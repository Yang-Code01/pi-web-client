/**
 * Probe: SSH 对话框（顶栏按钮 → 服务器清单 / 主机仪表盘 / 文件与编辑器 / 监视页 / 自定义命令 / 系统探测）。
 *
 * 桩桥只实现页面启动与 `/api/ssh*` 需要的那些端点，静态服务 `web/dist`：
 *   A 界面元素：默认不在顶栏，点亮「SSH」方块后出现；点开是专用 dialog；
 *   B 监视子页（默认打开 172.28.1.73）：8 KPI、环形仪表、三张 canvas、最近请求、日志易读翻译与四控件；
 *     WS 帧 `ssh.monitor` 推来新快照后模型名跟着变；
 *   C 常用动作仪表盘：卡片齐全、命令行输出区默认不存在 → 看命令出现 → 关闭消失；
 *     重新取数真发请求；自定义命令（带确认）弹确认卡并出输出；添加自定义命令保存成 tile；
 *   D 文件区：列目录 → 点文本文件进编辑器 → 保存撞冲突（409）→ 冲突条 → 载入服务器版本；
 *   E 系统自动探测：os=auto 的服务器首次打开会调 /api/ssh/detect 并变成 Windows；Windows 隐藏改权限；
 *     抬头「编辑服务器」打开预填表单；非 AI 服务器没有「监视」子页。
 *
 * Run: npm run build:web && node probes/ssh-dialog.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "./port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = process.env.SSH_DIALOG_DIST ? path.resolve(process.env.SSH_DIALOG_DIST) : path.join(REPO, "web/dist");
const PORT = await freePort(Number(process.env.PI_WEB_PORT ?? 7941));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};

const state = (id, name, cwd) => ({
  id,
  name,
  cwd,
  ws: "f:/proj-01",
  origin: "disk",
  running: false,
  done: false,
  updatedAt: Date.now(),
  approvals: 0,
  asks: 0,
  preview: "",
  locked: false,
  owned: true,
});
const SESSIONS = [state("s-1", "SSH 探针会话", "F:/proj-01")];
const GROUP = { id: "f:/proj-01", name: "proj-01", key: "F:/proj-01", manual: false };
const MANAGE = { pin: [], order: SESSIONS.map((s) => s.id), archived: [] };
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
const workspace = () => ({ groups: [GROUP], overrides: {}, keys: { "f:/proj-01": GROUP.id } });

let chrome = {};
const uiPayload = () => ({ showExtButton: chrome.ext !== false, chrome: { ...chrome }, labels: true });
function applyPatch(patch) {
  for (const [id, choice] of Object.entries(patch ?? {})) {
    if (choice === null || choice === undefined) delete chrome[id];
    else if (typeof choice === "boolean") chrome[id] = choice;
  }
}

/* ---------------------------------------------------------------- 假数据 */

const ai73 = {
  id: "ai-73",
  name: "172.28.1.73",
  label: "AI 推理",
  user: "ubuntu",
  host: "172.28.1.73",
  port: 22,
  os: "linux",
  monitor: true,
  auth: "key",
  keyPath: "~/.ssh/gpu_monitor_key",
  hasPassword: false,
  hasSudoPassword: false,
  commands: [{ id: "c1", label: "看负载", cmd: "uptime", confirm: true }],
  kind: "ninfer",
  logPath: "/home/ubuntu/ninfer.log",
  modelUrl: "http://127.0.0.1:8000",
  modelKind: "ninfer",
};
const ai33 = { ...ai73, id: "ai-33", name: "172.28.1.33", user: "root", host: "172.28.1.33", commands: [] };
const ai192 = {
  ...ai73,
  id: "ai-192",
  name: "10.6.2.192",
  user: "ubuntu",
  host: "10.6.2.192",
  commands: [],
  kind: "strata",
};
const winBox = {
  id: "w1",
  name: "win-box",
  label: "测试机",
  user: "admin",
  host: "10.6.8.50",
  port: 3389,
  os: "auto",
  monitor: false,
  auth: "password",
  keyPath: "",
  hasPassword: true,
  hasSudoPassword: false,
  commands: [],
};
let servers = [ai33, ai73, ai192, winBox];

let dashFetches = 0;
let dashServerIds = [];
let detectCalls = [];
let writeCalls = 0;
let previewCalls = [];
let conflictHappened = false;
let execCalls = [];

const DASH = {
  overview: { host: "ai-host-73", os: "Ubuntu 22.04.4 LTS", kernel: "Linux 5.15.0", uptime: "up 23 days, 4 hours" },
  disks: [{ mount: "/", usedGb: 61, totalGb: 98, pct: 62 }],
  mem: { totalGb: 8, usedGb: 3.2, swapTotalGb: 2, swapUsedGb: 0.06 },
  procs: [{ user: "ubuntu", pid: 4210, cpu: 6.1, mem: 2.2, cmd: "python3 agent.py" }],
  services: [{ name: "nginx.service", desc: "A high performance web server" }],
  ports: [{ proto: "tcp", addr: "0.0.0.0:22", proc: "sshd" }],
  logs: [{ t: "10:22:11", text: "nginx[1842]: GET /health 200", level: "info" }],
};

function snapshotOf(modelId) {
  const now = Math.floor(Date.now() / 1000);
  const hist = [];
  for (let i = 10; i >= 1; i -= 1) {
    hist.push({
      t: now - i * 10,
      gpu: [35],
      vram: [70],
      cpu: 20 + i,
      mem: 45,
      dec: 100 + i,
      pre: 900 + i,
      run: 1,
      wait: 0,
    });
  }
  return {
    now,
    interval: 5,
    servers: [
      {
        id: "ai-73",
        label: "172.28.1.73",
        host: "172.28.1.73",
        user: "ubuntu",
        status: "ok",
        err: "",
        last: now,
        gpus: [
          {
            name: "NVIDIA GeForce RTX 4090",
            util: 45,
            memU: 18000,
            memT: 24564,
            temp: 52,
            pow: 120,
            powL: 450,
            fan: 30,
            clk: 2100,
          },
          {
            name: "NVIDIA GeForce RTX 4090",
            util: 12,
            memU: 9000,
            memT: 24564,
            temp: 41,
            pow: 60,
            powL: 450,
            fan: 20,
            clk: 1500,
          },
        ],
        procs: [],
        load: [0.5],
        gpu_err: "",
        log_err: "",
        log_mtime: now,
        hist,
        logs: [
          [
            now - 20,
            "2025-12-18 10:22:10 INFO req#1 done | 10:00:00 | stop token | prompt 1200 | output 256 | TTFT 0.4s | total 3.2s | decode 80.0 tok/s",
          ],
          [
            now - 10,
            "2025-12-18 10:22:11 INFO throughput | 5.0s | prefill 900 tok/s (1200 tok), decode 100 tok/s (500 tok), running 1",
          ],
          ...Array.from({ length: 36 }, (_, i) => [now - 5, `2025-12-18 10:22:50 INFO filler line ${i}`]),
        ],
        sys: {
          cpu: 25,
          memT: 34359738368,
          memA: 17179869184,
          load: [0.52, 0.4, 0.3],
          swapT: 2147483648,
          swapF: 2000000000,
          uptime: 2000000,
          tx: 2048,
          rx: 4096,
          disks: [{ used: 60000000000, total: 100000000000 }],
        },
        sys_static: {
          host: "ai-host-73",
          cpu: "AMD EPYC 7B13",
          cores: 16,
          threads: 32,
          mhz_max: 2450,
          driver: "550.90",
          cuda: "12.4",
          os: "Ubuntu 22.04",
          kernel: "5.15.0",
        },
        model: {
          id: modelId,
          engine: "vllm",
          kind: "ninfer",
          spec: "eagle3",
          phase: "idle",
          ready: true,
          file: "qwen4_35b_a3b.ninfer",
          args: { "kv-dtype": "fp8" },
          started: now - 93700,
          proc: { rss: 17.6 * 1024 ** 3, cpu: 0.4 },
          ctx_max: 131072,
          running: 1,
          max_conc: 32,
          waiting: 0,
          decode_tps: 102,
          prefill_tps: 900,
          ttft_avg: 0.42,
          dur_avg: 3.2,
          accept: 0.72,
          cache_rate: 0.35,
          pools: [{ name: "KV 显存池", used: 18000000000, total: 24000000000 }],
          recent: [
            {
              ts: "2025-12-18T10:22:10",
              prompt: 1200,
              output: 256,
              cache_pct: 35,
              ttft_ms: 420,
              total_ms: 3200,
              decode_tps: 102,
            },
          ],
        },
      },
    ],
  };
}
let snapshot = snapshotOf("qwen-3-235b");
const snapshotV2 = snapshotOf("qwen-3-235b-v2");
const snapshotV3 = snapshotOf("qwen-3-235b-v2");
snapshotV3.servers[0].logs = [
  ...snapshotV3.servers[0].logs,
  [Math.floor(Date.now() / 1000), "2025-12-18 10:23:00 INFO req#2 done | 10:00:01 | stop token | prompt 10 | output 5"],
];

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
const readBody = (req) =>
  new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => resolve(raw));
  });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/me") return json(200, ME);
  if (url.pathname === "/api/git") return json(200, { repo: null });

  if (url.pathname === "/api/ssh/servers" && req.method === "GET") return json(200, { ok: true, servers });
  if (url.pathname === "/api/ssh/servers" && req.method === "POST") {
    const b = JSON.parse((await readBody(req)) || "{}");
    const at = servers.findIndex((s) => s.id === b.id);
    const next = {
      id: b.id ?? `u-${servers.length + 1}`,
      name: b.name || b.host,
      label: b.label ?? "",
      user: b.user,
      host: b.host,
      port: b.port ?? 22,
      os: b.os ?? "auto",
      monitor: false,
      auth: b.auth ?? "password",
      keyPath: b.keyPath ?? "",
      hasPassword: Boolean(b.password),
      hasSudoPassword: Boolean(b.sudoPassword),
      commands: at >= 0 ? servers[at].commands : [],
    };
    if (at >= 0) servers[at] = { ...servers[at], ...next };
    else servers.push(next);
    return json(200, { ok: true, server: at >= 0 ? servers[at] : next });
  }
  if (url.pathname === "/api/ssh/servers/delete") {
    const b = JSON.parse((await readBody(req)) || "{}");
    servers = servers.filter((s) => s.id !== b.id);
    return json(200, { ok: true });
  }
  if (url.pathname === "/api/ssh/detect") {
    const b = JSON.parse((await readBody(req)) || "{}");
    detectCalls.push(b.serverId);
    if (b.serverId === "w1") await sleep(300);
    const s = servers.find((x) => x.id === b.serverId);
    if (!s) return json(404, { ok: false, code: "not_found", error: "找不到这台服务器" });
    if (!s.monitor) s.os = "windows";
    return json(200, { ok: true, os: s.monitor ? "linux" : "windows", server: s });
  }
  if (url.pathname === "/api/ssh/commands") {
    const b = JSON.parse((await readBody(req)) || "{}");
    const s = servers.find((x) => x.id === b.serverId);
    if (!s) return json(404, { ok: false, code: "not_found", error: "找不到这台服务器" });
    const c = {
      id: b.command.id ?? `cmd-${Date.now()}`,
      label: b.command.label,
      cmd: b.command.cmd,
      confirm: b.command.confirm !== false,
    };
    const at = s.commands.findIndex((x) => x.id === c.id);
    if (at >= 0) s.commands[at] = c;
    else s.commands.push(c);
    return json(200, { ok: true, command: c, commands: s.commands });
  }
  if (url.pathname === "/api/ssh/commands/delete") {
    const b = JSON.parse((await readBody(req)) || "{}");
    const s = servers.find((x) => x.id === b.serverId);
    if (s) s.commands = s.commands.filter((x) => x.id !== b.id);
    return json(200, { ok: true, commands: s?.commands ?? [] });
  }
  if (url.pathname === "/api/ssh/exec") {
    const b = JSON.parse((await readBody(req)) || "{}");
    execCalls.push(b);
    const s = servers.find((x) => x.id === b.serverId);
    if (b.commandId) {
      const c = s?.commands.find((x) => x.id === b.commandId);
      if (!c) return json(400, { ok: false, code: "invalid_action", error: "没有这条自定义命令" });
      return json(200, {
        ok: true,
        label: c.label,
        cmd: c.cmd,
        output: " 10:00:00 up 1 day,  load average: 0.42",
        exitCode: 0,
      });
    }
    if (b.actionId) {
      return json(200, {
        ok: true,
        label: "磁盘空间",
        cmd: "df -h",
        output: "Filesystem Size Used Avail Use% Mounted on\n/dev/sda2 98G 61G 33G 66% /",
        exitCode: 0,
      });
    }
    return json(200, {
      ok: true,
      label: b.label || "自定义命令",
      cmd: b.command,
      output: `ran ${b.command}`,
      exitCode: 0,
    });
  }
  if (url.pathname === "/api/ssh/dashboard") {
    dashFetches += 1;
    dashServerIds.push(url.searchParams.get("serverId") ?? "");
    return json(200, { ok: true, dashboard: DASH, updatedAt: Date.now() });
  }
  if (url.pathname === "/api/ssh/activity") {
    return json(200, {
      ok: true,
      entries: [{ at: Date.now(), tool: "mcp__ssh__ssh_exec", detail: "uptime", ok: true }],
    });
  }
  if (url.pathname === "/api/ssh/drives") {
    return json(200, {
      ok: true,
      drives: [
        { name: "C:", path: "C:\\", usedGb: 540, freeGb: 192 },
        { name: "D:", path: "D:\\", usedGb: 112.5, freeGb: 86 },
      ],
    });
  }
  if (url.pathname === "/api/ssh/files") {
    const sid = url.searchParams.get("serverId");
    const p = url.searchParams.get("path");
    if (sid === "w1") {
      if (p === "D:\\") {
        return json(200, {
          ok: true,
          path: "D:\\",
          entries: [
            { name: "projects", dir: true, size: 0, perm: "", mtime: 1766000000 },
            { name: "readme.md", dir: false, size: 20, perm: "", mtime: 1766000500 },
          ],
        });
      }
      return json(200, {
        ok: true,
        path: p || "C:\\",
        entries: [
          { name: "docs", dir: true, size: 0, perm: "", mtime: 1766000000 },
          { name: "note.txt", dir: false, size: 10, perm: "", mtime: 1766000500 },
        ],
      });
    }
    const base = !p || p === "/" ? "/home/ubuntu" : p;
    return json(200, {
      ok: true,
      path: base,
      entries: [
        { name: "logs", dir: true, size: 0, perm: "755", mtime: 1766000000 },
        { name: "app.log", dir: false, size: 1234, perm: "644", mtime: 1766000500 },
      ],
    });
  }
  if (url.pathname === "/api/ssh/file/read") {
    return json(200, {
      ok: true,
      content: conflictHappened ? "server-new-content\n" : "Hello\n",
      mtime: 1766000500,
      size: 6,
    });
  }
  if (url.pathname === "/api/ssh/file/preview") {
    const b = JSON.parse((await readBody(req)) || "{}");
    previewCalls.push(b);
    return json(200, { ok: true, localPath: "C:\\Temp\\app.log", name: "app.log", size: 21 });
  }
  if (url.pathname === "/api/preview" && req.method === "POST") {
    const b = JSON.parse((await readBody(req)) || "{}");
    return json(200, {
      token: "t1",
      rel: "app.log",
      name: "app.log",
      abs: String(b.path ?? "C:\\Temp\\app.log"),
      root: "C:\\Temp",
      size: 21,
      mtime: 1766000500,
      kind: "text",
    });
  }
  if (url.pathname.startsWith("/raw/")) {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("cached remote content\n");
    return;
  }
  if (url.pathname === "/api/ssh/file/upload") {
    await readBody(req);
    return json(200, { ok: true });
  }
  if (url.pathname === "/api/ssh/file/write") {
    const b = JSON.parse((await readBody(req)) || "{}");
    writeCalls += 1;
    if (!conflictHappened && b.baseMtime === 1766000500) {
      conflictHappened = true;
      return json(409, { ok: false, code: "conflict", mtime: 2222, error: "服务器上的文件已被别人修改" });
    }
    return json(200, { ok: true, mtime: 1766000501 });
  }
  if (url.pathname === "/api/ssh/monitor" && req.method === "GET") return json(200, { ok: true, snapshot });
  if (url.pathname === "/api/ssh/monitor" && req.method === "POST") return json(200, { ok: true, on: true, snapshot });

  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end("nope");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

const { WebSocketServer } = await import(pathToFileURL(path.join(REPO, "bridge/node_modules/ws/wrapper.mjs")).href);
const wss = new WebSocketServer({ noServer: true });
const clients = new Set();
let monitorFrames = 0;
server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    clients.add(ws);
    ws.on("close", () => clients.delete(ws));
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type === "subscribe") {
        const s = SESSIONS.find((x) => x.id === msg.sessionId);
        if (s) {
          const plain = {
            id: s.id,
            name: s.name,
            cwd: s.cwd,
            origin: s.origin,
            running: false,
            done: false,
            updatedAt: s.updatedAt,
            approvals: 0,
            asks: 0,
            preview: "",
            locked: false,
            owned: true,
          };
          ws.send(
            JSON.stringify({
              type: "session",
              sessionId: s.id,
              state: plain,
              items: [],
              approvals: [],
              asks: [],
              budget: null,
            }),
          );
        }
      }
      if (msg.type === "ui.get") ws.send(JSON.stringify({ type: "ui", ui: uiPayload() }));
      if (msg.type === "ui.set") {
        applyPatch(msg.chrome);
        const all = JSON.stringify({ type: "ui", ui: uiPayload() });
        for (const c of clients) c.send(all);
      }
      if (msg.type === "ssh.monitor" && msg.on === true) {
        monitorFrames += 1;
        setTimeout(() => {
          snapshot = snapshotV2;
          const frame = JSON.stringify({ type: "ssh.monitor", snapshot });
          for (const c of clients) c.send(frame);
        }, 180);
      }
    });
    ws.send(
      JSON.stringify({
        type: "hello",
        me: ME,
        sessions: SESSIONS,
        manage: MANAGE,
        trash: [],
        tunnel: TUNNEL,
        workspace: workspace(),
        ui: uiPayload(),
      }),
    );
  });
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const errors = [];
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" })).newPage();
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.log("pageerror:", e.message);
});
await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForSelector(".session-card", { timeout: 15000 });
await sleep(250);
await page.evaluate(() => {
  location.hash = "#/s/s-1";
});
await page.waitForFunction(() => document.querySelector(".topbar .title")?.textContent !== "pi", null, {
  timeout: 8000,
});
await sleep(250);

const sshBtnSeen = () =>
  page.evaluate(() => {
    const n = document.querySelector('.topbar [data-act="ssh"]');
    return Boolean(n) && n.getClientRects().length > 0;
  });

// ---------------------------------------------------------------- A 入口：默认隐藏，点亮后出现
{
  ok(chrome.ssh === undefined, "A 初始：桥的 chrome 偏好里没有 ssh 键（默认不显示）");
  ok(!(await sshBtnSeen()), "A 默认：顶栏没有 SSH 按钮");
  await page.locator('.icon-btn[data-act="look"]').click();
  await page.waitForSelector(".display-sheet", { timeout: 5000 });
  await page.locator('.display-sheet .st-nav__item[data-sec="chrome"]').click();
  await page.waitForSelector(".chrome-pane", { timeout: 5000 });
  await sleep(200);
  const tile = await page.evaluate(() => {
    const t = document.querySelector('.chrome-tile[data-chrome="ssh"]');
    return t ? { name: t.textContent?.trim(), on: !t.classList.contains("off") } : null;
  });
  ok(tile && tile.on === false, "A 界面元素里 SSH 方块默认不亮（默认隐藏）");
  await page.locator('.chrome-tile[data-chrome="ssh"]').click();
  await sleep(300);
  ok(chrome.ssh === true, "A 点方块：桥收到 chrome.ssh = true");
  await page
    .locator('.display-sheet .st-close, .display-sheet [data-act="close"]')
    .first()
    .click()
    .catch(() => {});
  await page.keyboard.press("Escape");
  await sleep(300);
  ok(await sshBtnSeen(), "A 点亮后真顶栏出现 SSH 按钮");
}

// ---------------------------------------------------------------- B 打开对话框 → 默认 172.28.1.73 监视页
{
  await page.locator('.topbar [data-act="ssh"]').click();
  await page.waitForSelector(".ssh-win", { timeout: 5000 });
  await page.waitForSelector(".ssh-monitor-page .ssh-kpi-grid", { timeout: 5000 });
  await sleep(250);
  const head = await page.evaluate(() => ({
    srvRows: document.querySelectorAll('.ssh-srv[data-kind="srv"]').length,
    groups: [...document.querySelectorAll(".ssh-group-label")].map((n) => n.textContent?.trim() ?? ""),
    tabs: document.querySelectorAll(".ssh-tab").length,
    hero: document.querySelector(".ssh-hero h2")?.textContent?.trim() ?? "",
    sub: document.querySelector(".ssh-seg button.on")?.textContent?.trim() ?? "",
    isDialog: Boolean(document.querySelector(".ssh-win .ssh-body")) && !document.querySelector(".ssh-win .xterm"),
  }));
  ok(head.isDialog && head.srvRows === 4 && head.tabs === 1, "B 打开的是专用 dialog：左侧 4 台服务器、1 个标签");
  ok(
    head.groups.some((g) => g.includes("AI 服务器")) && head.groups.some((g) => g.includes("其他服务器")),
    "B 左侧分「AI 服务器 / 其他服务器」两组",
  );
  ok(head.hero.includes("172.28.1.73") && head.sub.includes("监视"), "B 默认打开 172.28.1.73 的「监视」子页");
  ok(monitorFrames >= 1, "B 打开对话框后向桥发了 ssh.monitor on=true");

  const headBlue = await page.evaluate(() => ({
    full: Boolean(document.querySelector(".ssh-wdot.full")),
    okDot: Boolean(document.querySelector(".ssh-wdot.ok")),
    title: document.querySelector(".ssh-wdot.full")?.title ?? "",
  }));
  ok(
    headBlue.full && !headBlue.okDot && headBlue.title.includes("全屏"),
    "B 右上角是「全屏」按钮（不再是不会动的绿点）",
  );
  await page.locator(".ssh-wdot.full").click();
  await sleep(200);
  ok(
    await page.evaluate(
      () =>
        document.querySelector(".ssh-back")?.classList.contains("full") &&
        Math.round(document.querySelector(".ssh-win")?.getBoundingClientRect().width ?? 0) > 1400,
    ),
    "B 点全屏：对话框铺满视口",
  );
  await page.locator(".ssh-wdot.full").click();
  await sleep(200);
  ok(await page.evaluate(() => !document.querySelector(".ssh-back")?.classList.contains("full")), "B 再点退出全屏");

  const mon = await page.evaluate(() => ({
    kpis: document.querySelectorAll(".ssh-kpi-grid .ssh-kpi").length,
    gauges: document.querySelectorAll(".ssh-gauges .ssh-gauge").length,
    canvases: [...document.querySelectorAll(".ssh-monitor-page canvas")].map((c) => ({
      k: c.dataset.chart,
      w: c.getBoundingClientRect().width,
      h: c.getBoundingClientRect().height,
    })),
    reqs: document.querySelectorAll(".ssh-req-scroll tbody tr").length,
    logText: document.querySelector(".ssh-log-terminal")?.textContent ?? "",
    modelChip: document.querySelector(".ssh-chip.accent")?.textContent ?? "",
    folded: Boolean(document.querySelector(".ssh-list-card.folded")),
    pausedOff: Boolean(document.querySelector(".ssh-log-terminal.off")),
  }));
  ok(mon.kpis === 8, "B 监视页 8 个 KPI");
  ok(mon.gauges >= 4, `B 环形仪表 ≥4（CPU/内存/2×GPU/显存）实际 ${mon.gauges}`);
  ok(
    mon.canvases.length === 3 && mon.canvases.every((c) => c.w > 40 && c.h > 20),
    "B 三张 canvas（生成/预填充/历史）有实际尺寸",
  );
  ok(mon.reqs >= 1, "B 最近请求表有行");
  ok(
    mon.logText.includes("请求 #1 完成（正常答完）") && mon.logText.includes("最近 5.0 秒"),
    "B 日志被翻译成中文易读说明",
  );
  const mhead = await page.evaluate(() => ({
    meta: document.querySelector(".ssh-model-meta")?.textContent ?? "",
    chips: [...document.querySelectorAll(".ssh-model-head .ssh-chip")].map((n) => n.textContent?.trim() ?? ""),
  }));
  ok(
    mhead.meta.includes("服务已运行") && mhead.meta.includes("进程内存 17.6 GB") && mhead.meta.includes("CPU 0.4%"),
    `B AI 模型头补齐 服务已运行/进程内存/CPU（实际：${mhead.meta}）`,
  );
  ok(
    mhead.chips.some((c) => c.includes("qwen4_35b_a3b.ninfer")) &&
      mhead.chips.some((c) => c.includes("KV fp8")) &&
      mhead.chips.some((c) => c.includes("上下文 131.1k")),
    "B AI 模型头补齐 file / KV / 上下文 标签",
  );

  // WS 帧推来新快照 → 模型名跟着变
  await page.waitForFunction(
    () => document.querySelector(".ssh-chip.accent")?.textContent?.includes("qwen-3-235b-v2"),
    null,
    { timeout: 4000 },
  );
  ok(true, "B WS 帧 ssh.monitor 推新快照 → 页面模型名更新");

  // 日志四控件
  const scrollBefore = await page.evaluate(() => {
    const pg = document.querySelector(".ssh-monitor-page");
    pg.scrollTop = 120;
    const term = document.querySelector(".ssh-log-terminal");
    return {
      page: Math.round(pg.scrollTop),
      logBottomGap: Math.round(term.scrollHeight - term.clientHeight - term.scrollTop),
    };
  });
  ok(scrollBefore.page > 50, `B 监视页内容够高可滚动（实际 ${scrollBefore.page}）`);
  ok(scrollBefore.logBottomGap <= 2, `B 自动滚动默认贴在日志底部（差 ${scrollBefore.logBottomGap}）`);
  await page.evaluate(() => document.querySelector("[data-log-raw]")?.click());
  await sleep(200);
  const scrollAfter = await page.evaluate(() => {
    const term = document.querySelector(".ssh-log-terminal");
    return {
      page: Math.round(document.querySelector(".ssh-monitor-page").scrollTop),
      logBottomGap: Math.round(term.scrollHeight - term.clientHeight - term.scrollTop),
    };
  });
  ok(
    Math.abs(scrollAfter.page - scrollBefore.page) <= 2,
    `B 点「看原文」不把整页滚回顶部（${scrollBefore.page}→${scrollAfter.page}）`,
  );
  ok(scrollAfter.logBottomGap <= 2, `B 点「看原文」日志仍贴底（差 ${scrollAfter.logBottomGap}）`);
  ok((await page.locator(".ssh-log-terminal").textContent())?.includes("req#1 done"), "B 点「看原文」显示原始日志行");
  await page.locator("[data-log-raw]").click();
  await sleep(200);
  ok((await page.locator(".ssh-log-terminal").textContent())?.includes("请求 #1 完成"), "B 再点回来显示易读");
  await page.locator("[data-log-pause]").click();
  await sleep(150);
  ok(
    await page.evaluate(() => document.querySelector(".ssh-log-terminal")?.classList.contains("off")),
    "B 点「暂停」→ 日志区暂停态",
  );
  for (const c of clients) c.send(JSON.stringify({ type: "ssh.monitor", snapshot: snapshotV3 }));
  await sleep(300);
  ok(
    !((await page.locator(".ssh-log-terminal").textContent()) ?? "").includes("请求 #2"),
    "B 暂停时新快照的日志不进来",
  );
  await page.locator("[data-log-pause]").click();
  await sleep(250);
  ok(((await page.locator(".ssh-log-terminal").textContent()) ?? "").includes("请求 #2"), "B 点「继续」后补上最新日志");
  await page.locator("[data-log-fold]").click();
  await sleep(150);
  ok(await page.evaluate(() => Boolean(document.querySelector(".ssh-list-card.folded"))), "B 点「折叠」→ 日志卡折叠");
  await page.locator('[data-field="logFollow"]').uncheck();
  await sleep(150);
  ok((await page.locator('[data-field="logFollow"]').isChecked()) === false, "B 取消「自动滚动」后开关保持未勾");
}

// ---------------------------------------------------------------- C 常用动作仪表盘 + 输出区 + 自定义命令
{
  await page.locator('.ssh-seg [data-sub="actions"]').click();
  await page.waitForSelector(".ssh-dash-grid", { timeout: 5000 });
  await sleep(250);
  const dash = await page.evaluate(() => ({
    cards: document.querySelectorAll(".ssh-dash-grid .ssh-card").length,
    tiles: document.querySelectorAll(".ssh-act-tile").length,
    tileLabel: document.querySelector(".ssh-act-tile .ssh-tile-name")?.textContent?.trim() ?? "",
    out: document.querySelectorAll(".ssh-out-card").length,
  }));
  ok(dash.cards >= 8, `C 仪表盘卡片 ≥8（概况/磁盘/内存/进程/服务/端口/日志/自定义/AI记录）实际 ${dash.cards}`);
  ok(dash.tiles === 1 && dash.tileLabel.includes("看负载"), "C 自定义命令 tile 画出来（带「需确认」标记）");
  ok(dash.out === 0, "C 命令行输出区默认不出现");
  ok(
    await page.evaluate(() => !document.querySelector('[data-show-out="activity"]')),
    "C AI 操作记录卡没有会报 400 的「看命令」按钮",
  );

  const before = dashFetches;
  await page.locator('[data-show-out="disk"]').click();
  await page.waitForSelector(".ssh-out-card", { timeout: 5000 });
  const outText = await page.locator(".ssh-out-card .ssh-out-head").textContent();
  ok(outText?.includes("磁盘空间") && outText?.includes("$ df -h"), "C 点「看命令」：出现 `标签 $ 命令` 原始输出区");
  ok((await page.locator(".ssh-out-card pre").textContent())?.includes("Filesystem"), "C 输出区里是原始输出");
  await page.locator('[data-act="out-close"]').click();
  await sleep(200);
  ok((await page.locator(".ssh-out-card").count()) === 0, "C 点关闭：输出区消失");

  await page.locator('[data-dash-refresh="disk"]').click();
  await sleep(400);
  ok(dashFetches > before, "C 点「重新取数」真的重新请求了仪表盘");

  await page.locator('[data-run-cmd="c1"]').click();
  await page.waitForSelector(".ssh-modal", { timeout: 3000 });
  ok(
    (await page.locator(".ssh-modal h3").textContent())?.includes("执行自定义命令"),
    "C 执行带确认的自定义命令先弹确认卡",
  );
  await page.locator('.ssh-modal [data-modal="ok"]').click();
  await page.waitForSelector(".ssh-out-card", { timeout: 4000 });
  ok(
    (await page.locator(".ssh-out-card .ssh-out-head").textContent())?.includes("看负载"),
    "C 确认后执行并显示输出（标签/命令）",
  );

  // 添加自定义命令
  await page.locator("[data-cmd-add]").click();
  await page.waitForSelector(".ssh-command-form", { timeout: 3000 });
  await page.locator('.ssh-command-form [name="label"]').fill("重启服务");
  await page.locator('.ssh-command-form [name="cmd"]').fill("systemctl restart nginx");
  await page.locator('.ssh-command-form [data-modal="cmd-ok"]').click();
  await sleep(350);
  const tilesAfter = await page.evaluate(() =>
    [...document.querySelectorAll(".ssh-act-tile .ssh-tile-name")].map((n) => n.textContent?.trim() ?? ""),
  );
  ok(tilesAfter.length === 2 && tilesAfter.some((t) => t.includes("重启服务")), "C 添加自定义命令后保存成新 tile");
}

// ---------------------------------------------------------------- D 文件区（面包屑 / 勾选引用 / 预览 / 编辑器冲突）
{
  await page.locator('.ssh-seg [data-sub="files"]').click();
  await page.waitForSelector(".ssh-file-wrap table", { timeout: 5000 });
  await sleep(200);
  const names = await page.evaluate(() =>
    [...document.querySelectorAll(".ssh-fname-btn")].map((n) => n.textContent?.trim() ?? ""),
  );
  ok(names.includes("logs") && names.includes("app.log"), "D 文件表列出目录与文件");
  ok(
    await page.evaluate(() => Boolean(document.querySelector('[data-file-act="chmod"]'))),
    "D Linux 文件行显示「权限」按钮",
  );
  ok(
    await page.evaluate(() => document.querySelectorAll("[data-field='fileCheck']").length === 2),
    "D 每行都有勾选框（目录与文件都能勾）",
  );
  await page.locator('[data-file-act="edit"][data-name="app.log"]').click();
  await page.waitForSelector("textarea[data-ed-text]", { timeout: 5000 });
  await sleep(150);
  ok((await page.locator("textarea[data-ed-text]").inputValue()) === "Hello\n", "D 点「编辑」进编辑器，载入内容");
  await page.locator("textarea[data-ed-text]").fill("my edit\n");
  await page.locator("[data-ed-save]").click();
  await page.waitForSelector(".ssh-conflict-bar", { timeout: 5000 });
  ok(writeCalls === 1, "D 保存撞冲突（409）后出现冲突条");
  await page.locator('[data-ed-conflict="reload"]').click();
  await sleep(350);
  ok(
    (await page.locator("textarea[data-ed-text]").inputValue()).includes("server-new-content"),
    "D 点「载入服务器版本」换成服务器内容",
  );
  ok((await page.locator(".ssh-conflict-bar").count()) === 0, "D 冲突条消失");
  await page.locator("[data-ed-close]").click();
  await sleep(200);
  ok((await page.locator(".ssh-file-wrap").count()) === 1, "D 点「文件列表」回到列表");
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator('[data-act="file-upload"]').click(),
  ]);
  await chooser.setFiles({ name: "app.log", mimeType: "text/plain", buffer: Buffer.from("up") });
  await page.waitForSelector(".ssh-modal", { timeout: 3000 });
  ok((await page.locator(".ssh-modal h3").textContent())?.includes("覆盖上传"), "D 上传同名文件先弹覆盖确认");
  await page.locator('.ssh-modal [data-modal="ok"]').click();
  await sleep(300);
  ok(((await page.locator(".ssh-toast").textContent()) ?? "").includes("已上传"), "D 确认后上传并提示已上传");
  await page.locator('[data-file-act="preview"][data-name="app.log"]').click();
  await page.waitForSelector(".viewer", { timeout: 5000 });
  await sleep(300);
  ok(
    previewCalls.some((c) => c.path === "/home/ubuntu/app.log"),
    "D 预览先调 /api/ssh/file/preview 把远程文件缓存到桥端",
  );
  ok(
    ((await page.locator(".viewer").textContent()) ?? "").includes("cached remote content"),
    "D 用本项目的预览面板显示远程文件内容",
  );
  ok((await page.locator(".viewer.hi").count()) === 1, "D 预览浮窗在 SSH 上方（hi 层）");
  ok((await page.locator(".ssh-win").count()) === 1, "D 预览打开时 SSH 对话框仍在下方");
  await page.locator('.viewer-head button[title*="返回上一个面板"]').click();
  await sleep(300);
  ok(
    (await page.locator(".ssh-win").count()) === 1,
    "D 预览点「← 返回上一个面板」直接回到 SSH 对话框（不用重新点顶栏）",
  );
  ok(((await page.locator(".ssh-crumbs").textContent()) ?? "").includes("ubuntu"), "D 回到预览前的原目录");
  await page.locator('[data-field="fileCheck"][data-name="logs"]').check();
  await sleep(150);
  await page.locator('[data-field="fileCheck"][data-name="app.log"]').check();
  await sleep(150);
  ok(
    ((await page.locator(".ssh-pick-bar").textContent()) ?? "").includes("已选 2 项"),
    "D 勾选目录与文件：底部显示已选 2 项",
  );
  await page.locator('[data-act="picked-quote"]').click();
  await sleep(300);
  const quoted = await page.evaluate(() => document.querySelector(".composer-input textarea")?.value ?? "");
  ok(
    quoted.includes("ubuntu@172.28.1.73:/home/ubuntu/logs") &&
      quoted.includes("ubuntu@172.28.1.73:/home/ubuntu/app.log"),
    "D 引用文件、文件夹到输入框",
  );
  ok((await page.locator(".ssh-win").count()) === 0, "D 引用后对话框收起");
}

// ---------------------------------------------------------------- E 自动探测 / Windows 隐藏改权限 / 编辑服务器 / 无监视子页
{
  await page.locator('.topbar [data-act="ssh"]').click();
  await page.waitForSelector(".ssh-win", { timeout: 5000 });
  await sleep(200);
  const w1DashBefore = dashServerIds.filter((id) => id === "w1").length;
  await page.locator('.ssh-srv[data-server="w1"]').click();
  await sleep(120);
  ok(detectCalls.includes("w1"), "E os=auto 的服务器首次打开调用 /api/ssh/detect");
  ok(
    dashServerIds.filter((id) => id === "w1").length === w1DashBefore,
    "E 探测返回前不先按 Linux 拉仪表盘（否则 Windows 上报路径错误）",
  );
  await page.waitForFunction(() => document.querySelector(".ssh-hero")?.textContent?.includes("Windows"), null, {
    timeout: 5000,
  });
  await page.waitForSelector(".ssh-dash-grid", { timeout: 5000 });
  await sleep(150);
  ok(dashServerIds.filter((id) => id === "w1").length === w1DashBefore + 1, "E 探测成 Windows 后才按 Windows 拉仪表盘");
  ok((await page.locator(".ssh-error-card").count()) === 0, "E 自动探测流程不出现连接错误卡");
  ok(
    await page.evaluate(() => !document.querySelector('.ssh-seg [data-sub="monitor"]')),
    "E 非 AI 服务器没有「监视」子页",
  );
  await page.locator('.ssh-seg [data-sub="files"]').click();
  await page.waitForSelector(".ssh-file-wrap table", { timeout: 5000 });
  await sleep(200);
  ok(
    await page.evaluate(() => document.querySelectorAll('[data-file-act="chmod"]').length === 0),
    "E 探测成 Windows 后：隐藏改权限",
  );
  await page.locator('.ssh-crumb[data-crumb=""]').click();
  await page.waitForSelector(".ssh-drives", { timeout: 5000 });
  await sleep(200);
  const driveText = (await page.locator(".ssh-drives").textContent()) ?? "";
  ok(driveText.includes("C:") && driveText.includes("D:"), "E 点面包屑「此电脑」列出盘符");
  await page.locator(".ssh-drive", { hasText: "D:" }).click();
  await page.waitForFunction(() => document.body.textContent?.includes("readme.md"), null, { timeout: 5000 });
  ok(((await page.locator(".ssh-file-wrap").textContent()) ?? "").includes("projects"), "E 点 D: 盘符切到 D: 盘目录");
  await page.locator('[data-field="filePath"]').fill("C:\\");
  await page.locator('[data-field="filePath"]').press("Enter");
  await page.waitForFunction(() => document.body.textContent?.includes("note.txt"), null, { timeout: 5000 });
  ok(true, "E 路径框输入路径回车可跳转");
  await page.locator('[data-act="edit-server"]').click();
  await page.waitForSelector(".ssh-server-form", { timeout: 3000 });
  const edit = await page.evaluate(() => ({
    title: document.querySelector(".ssh-server-form h3")?.textContent?.trim() ?? "",
    host: document.querySelector('.ssh-server-form [name="host"]')?.value ?? "",
    port: document.querySelector('.ssh-server-form [name="port"]')?.value ?? "",
    del: Boolean(document.querySelector('.ssh-server-form [data-modal="delete"]')),
  }));
  ok(
    edit.title.includes("编辑服务器") && edit.host === "10.6.8.50" && edit.port === "3389" && edit.del,
    "E 抬头「编辑服务器」打开预填表单并带删除按钮",
  );
  await page.locator(".ssh-server-form [data-pwd-toggle]").first().click();
  ok(
    (await page.locator('.ssh-server-form [name="password"]').getAttribute("type")) === "text",
    "E 密码框旁眼睛：点一下显示密码",
  );
  await page.locator(".ssh-server-form [data-pwd-toggle]").first().click();
  ok((await page.locator('.ssh-server-form [name="password"]').getAttribute("type")) === "password", "E 再点隐藏密码");
  await page.locator('.ssh-server-form [data-modal="cancel"]').click();
  await sleep(150);

  await page.locator('[data-act="close"]').click();
  await sleep(400);
  ok((await page.locator(".ssh-win").count()) === 0, "E 关闭对话框");

  await page.locator('.topbar [data-act="ssh"]').click();
  await page.waitForSelector(".ssh-win", { timeout: 5000 });
  await sleep(600);
  const reopened = await page.evaluate(() => ({
    hero: document.querySelector(".ssh-hero")?.textContent ?? "",
    path: document.querySelector('[data-field="filePath"]')?.value ?? "",
    table: document.querySelector(".ssh-file-wrap")?.textContent ?? "",
  }));
  ok(reopened.hero.includes("10.6.8.50") && reopened.path === "C:\\", "E 关闭再开：回到上次那台服务器的文件页与原目录");
  ok(reopened.table.includes("note.txt"), "E 重新打开后原目录文件列表直接恢复");
  await page.locator('[data-act="close"]').click();
  await sleep(300);
}

ok(errors.length === 0, `无 pageerror（${errors.length} 个）`);
await page.context().close();
await browser.close();
server.close();
console.log(bad === 0 ? "\nSSH dialog probe: all ok" : `\nSSH dialog probe: ${bad} FAILED`);
process.exit(bad === 0 ? 0 : 1);
