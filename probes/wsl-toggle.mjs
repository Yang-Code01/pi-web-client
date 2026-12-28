/**
 * Probe #1165: 文件管理器 / 附件弹层「此电脑」页的 WSL 开关 + 发行版分组 + 进入根目录。
 *
 * 真桥 + fixture 宿主根（`PI_WSL_HOST_ROOT`）与假发行版列表（`PI_WSL_DISTROS`），不依赖本机装没装 WSL：
 *   1. 默认关：此电脑页没有 WSL 分组与发行版行，目录请求不带 `wsl=1`（零开销）；新会话「浏览」也不显示。
 *   2. 打开开关：盘符下方出现「WSL 发行版」分组与（过滤 docker-* 后的）发行版行，无容量条。
 *   3. 点发行版行进入 `wsl://<发行版>/` 根目录，面包屑显示「此电脑 / <发行版>」、行悬停是虚拟路径。
 *   4. 刷新后开关状态保持（localStorage）；附件弹层共用同一状态。
 *
 * Run: npm run build && node probes/wsl-toggle.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { freePort } from "../tools/free-port.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const PORT = await freePort();
const ROOT = path.join(REPO, ".scratch/wsl-toggle");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const WORK = path.join(ROOT, "work");
const HOST = path.join(ROOT, "host");
const BASE = `http://127.0.0.1:${PORT}`;
const SID = "zz-wsl-toggle";
const DISTROS = "Ubuntu-24.04,docker-desktop,Debian 12,docker-desktop-data";

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, SESSIONS, WORK, HOST]) fs.mkdirSync(d, { recursive: true });

// fixture：宿主根下的两个发行版根，Ubuntu 里有可浏览的目录、Debian 里有一个文件夹。
fs.mkdirSync(path.join(HOST, "Ubuntu-24.04", "home", "me", "proj"), { recursive: true });
fs.mkdirSync(path.join(HOST, "Ubuntu-24.04", "etc"), { recursive: true });
fs.mkdirSync(path.join(HOST, "Debian 12", "root"), { recursive: true });
fs.writeFileSync(path.join(HOST, "Ubuntu-24.04", "version.txt"), "24.04\n");
fs.writeFileSync(path.join(HOST, "Ubuntu-24.04", "home", "me", "proj", "file.txt"), "hello wsl\n");
fs.writeFileSync(path.join(HOST, "Ubuntu-24.04", "etc", "hosts"), "127.0.0.1 localhost\n");

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
  return cond;
};
const must = (cond, what) => {
  if (!ok(cond, what)) throw new Error(what);
};
async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not yet */
    }
    await sleep(120);
  }
  throw new Error(`timeout waiting for ${label}`);
}

// ---- fixture session（直接写一份会话记录，不拉真 pi）
const sdir = path.join(SESSIONS, `--${SID}--`);
fs.mkdirSync(sdir, { recursive: true });
const at = new Date().toISOString();
const rows = [
  { type: "session", version: 3, id: SID, timestamp: at, cwd: WORK },
  {
    type: "message",
    id: "m1",
    parentId: null,
    timestamp: at,
    message: { role: "user", content: [{ type: "text", text: "wsl toggle" }] },
  },
  { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name: "WSL 开关" },
];
fs.writeFileSync(path.join(sdir, `${SID}.jsonl`), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
// 文件管理器打开时的起始目录，避免落到一个不存在的目录。
fs.mkdirSync(path.join(WORK, "docs"), { recursive: true });
fs.writeFileSync(path.join(WORK, "readme.txt"), "work\n");

const bridgeEnv = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_AGENT_DIR: AGENT,
  PI_WSL_DISTROS: DISTROS,
  PI_WSL_HOST_ROOT: HOST,
};
// 从正在跑的 pi 会话里起探针时，父进程带着壳的连接缝；剥掉它，桥才会自己听端口。
delete bridgeEnv.PI_HOST_LINK;
delete bridgeEnv.PI_HOST_PID;
delete bridgeEnv.PI_WEB_LOOPBACK;

const bridge = spawn(process.execPath, ["bridge/dist/index.js"], {
  cwd: REPO,
  env: bridgeEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));
const stop = () => {
  try {
    bridge.kill();
  } catch {
    /* already gone */
  }
};
process.on("exit", stop);

let browser = null;
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 15000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  // 每次新会话上下文都干净；用 cookie 登录，不碰真实实例的存储。
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  // 记录每一次 /api/dirs 的请求 URL 与响应体：判断带没带 wsl=1、有没有 wslDistros。
  const dirLog = [];
  page.on("response", (res) => {
    const url = res.url();
    if (!url.includes("/api/dirs")) return;
    const rec = { url, body: null };
    dirLog.push(rec);
    res
      .text()
      .then((t) => {
        try {
          rec.body = JSON.parse(t);
        } catch {
          /* 不是 JSON（不该发生） */
        }
      })
      .catch(() => {});
  });
  const waitDir = (pred, label, from = 0, ms = 10000) =>
    until(() => dirLog.slice(from).find((r) => r.body && pred(r)), ms, label);

  const openSession = async () => {
    await until(async () => (await page.locator(".session-card[data-id]").count()) >= 1, 12000, "session card");
    await page.locator(".session-card[data-id]").first().click();
    await page.locator(".hint-tools button", { hasText: "文件" }).waitFor({ timeout: 15000 });
  };

  await page.goto(BASE, { waitUntil: "networkidle" });
  // D332：文件管理器顶栏按钮默认不显示；本探针先在测试状态里显式打开它（改的是临时 state 的 ui.json）。
  await page.evaluate(async () => {
    const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("ui.set: WebSocket 3s 内没连上")), 3000);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("ui.set: WebSocket 握手失败"));
        },
        { once: true },
      );
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("ui.set: 3s 内没等到桥的 ui 广播")), 3000);
      ws.addEventListener("message", (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.type !== "ui") return;
        clearTimeout(timer);
        if (msg.ui?.chrome?.files === true) resolve();
        else reject(new Error(`ui.set: 桥回广播里 chrome.files=${String(msg.ui?.chrome?.files)}`));
      });
      ws.send(JSON.stringify({ type: "ui.set", chrome: { files: true } }));
    });
    ws.close();
  });
  await page.reload({ waitUntil: "networkidle" });
  await openSession();

  // ── 1. 文件管理器：默认关，零新请求、无 WSL 分组
  const m0 = dirLog.length;
  await page.locator('.topbar [data-act="files"]').click();
  await page.locator(".viewer-browse .dirpicker").waitFor({ timeout: 10000 });
  await waitDir((r) => r.body.path === path.join(WORK), "file manager starts at cwd", m0);
  const m1 = dirLog.length;
  await page.locator(".viewer-browse .crumb.root").first().click();
  await waitDir((r) => r.url.includes("path=&") || r.url.includes("path=%"), "computer page listed", m1);
  await sleep(300);

  const sw = page.locator(".viewer-browse .wsl-switch");
  must((await sw.count()) === 1, "此电脑工具条上有 WSL 开关");
  must(await sw.isVisible(), "此电脑页开关可见");
  must((await sw.getAttribute("aria-checked")) === "false", "开关默认关");
  must((await page.locator(".viewer-browse .wsl-row").count()) === 0, "默认关：没有发行版行");
  must((await page.locator(".viewer-browse .grp-head").count()) === 0, "默认关：没有分组标题");
  must(
    dirLog.every((r) => !r.url.includes("wsl=1")),
    `默认关：目录请求都不带 wsl=1（${dirLog.length} 次）`,
  );
  const rootRec = dirLog
    .slice(m1)
    .reverse()
    .find((r) => r.body && r.body.path === "");
  must(rootRec && !("wslDistros" in rootRec.body), "默认关：根响应里没有 wslDistros 字段");
  if (process.platform === "win32") {
    must((await page.locator(".viewer-browse .vol-row").count()) >= 1, "此电脑仍列出盘符");
  }
  log("1 default-off ok");

  // ── 2. 打开开关：出现分组与（过滤后的）发行版行，无容量条
  const m2 = dirLog.length;
  const toggled = waitDir((r) => r.url.includes("wsl=1") && r.body.wslDistros, "root with wsl=1", m2);
  await sw.click();
  await toggled;
  await until(async () => (await page.locator(".viewer-browse .wsl-row").count()) === 2, 8000, "distro rows");
  const rowNames = await page.$$eval(".viewer-browse .wsl-row .nm", (els) =>
    els.map((e) => (e.textContent ?? "").trim()),
  );
  ok(
    JSON.stringify(rowNames) === JSON.stringify(["Ubuntu-24.04", "Debian 12"]),
    `只列出过滤 docker-* 后的发行版（${JSON.stringify(rowNames)}）`,
  );
  ok((await page.locator(".viewer-browse .grp-head").textContent()).includes("WSL 发行版"), "有「WSL 发行版」分组标题");
  ok(
    (await page.locator(".viewer-browse .grp-head").textContent()).includes("已过滤 docker-*"),
    "分组标题带「已过滤 docker-*」附注",
  );
  ok(
    (await page.locator(".viewer-browse .wsl-row .vol-bar, .viewer-browse .wsl-row .vol-pct").count()) === 0,
    "发行版行不画容量条",
  );
  const titles = await page.$$eval(".viewer-browse .wsl-row", (els) => els.map((e) => e.getAttribute("title")));
  ok(titles.includes("wsl://Ubuntu-24.04/"), `发行版行悬停是虚拟根路径（${JSON.stringify(titles)}）`);
  log("2 toggle-on ok");

  // ── 3. 点发行版行进入 wsl://<发行版>/ 根目录
  const m3 = dirLog.length;
  const enter = waitDir((r) => r.body.path === "wsl://Ubuntu-24.04/", "wsl root listed", m3);
  await page.locator(".viewer-browse .wsl-row", { hasText: "Ubuntu-24.04" }).click();
  await enter;
  await until(
    async () => (await page.locator(".viewer-browse .dir-row, .viewer-browse .file-row").count()) >= 3,
    8000,
    "wsl entries",
  );
  const crumbs = await page.$$eval(".viewer-browse .dir-path .crumb", (els) =>
    els.map((e) => ({ text: (e.textContent ?? "").trim(), title: e.getAttribute("title") })),
  );
  ok(
    crumbs.length === 2 && crumbs[0].text === "此电脑" && crumbs[1].text === "Ubuntu-24.04",
    `面包屑是「此电脑 / Ubuntu-24.04」（${JSON.stringify(crumbs)}）`,
  );
  ok(crumbs[1]?.title === "wsl://Ubuntu-24.04/", `发行版段悬停是完整虚拟路径（${crumbs[1]?.title}）`);
  const kindRows = await page.$$eval(".viewer-browse .dir-row .nm, .viewer-browse .file-row .nm", (els) =>
    els.map((e) => (e.textContent ?? "").trim()),
  );
  ok(
    ["etc", "home", "version.txt"].every((n) => kindRows.includes(n)),
    `根目录条目来自 fixture（${kindRows.join(",")}）`,
  );
  const homeTitle = await page.evaluate(() => {
    const row = [...document.querySelectorAll(".viewer-browse .dir-row")].find(
      (tr) => tr.querySelector(".nm")?.textContent === "home",
    );
    return row?.getAttribute("title") ?? null;
  });
  ok(homeTitle === "wsl://Ubuntu-24.04/home", `目录行悬停是完整虚拟路径（${homeTitle}）`);
  log("3 enter root ok");

  // ── 4. 刷新后开关与分组都还在（localStorage 持久）
  await page.reload({ waitUntil: "networkidle" });
  await openSession();
  ok((await page.evaluate(() => localStorage.getItem("pi.web.wsl"))) === "1", "开关状态落进 localStorage");
  const m4 = dirLog.length;
  await page.locator('.topbar [data-act="files"]').click();
  await page.locator(".viewer-browse .dirpicker").waitFor({ timeout: 10000 });
  await page.locator(".viewer-browse .crumb.root").first().click();
  await waitDir(
    (r) => r.url.includes("wsl=1") && r.body.path === "" && r.body.wslDistros,
    "reloaded root with wsl",
    m4,
  );
  await until(
    async () => (await page.locator(".viewer-browse .wsl-row").count()) === 2,
    8000,
    "distro rows after reload",
  );
  must((await page.locator(".viewer-browse .wsl-switch").getAttribute("aria-checked")) === "true", "刷新后开关仍打开");
  log("4 persisted ok");

  // ── 5. 附件弹层共用同一状态
  await page.reload({ waitUntil: "networkidle" });
  await openSession();
  const m5 = dirLog.length;
  await page.locator(".hint-tools button", { hasText: "文件" }).click();
  await page.locator(".fc-back .dirpicker").waitFor({ timeout: 10000 });
  await page.locator(".fc-back .crumb.root").first().click();
  await waitDir((r) => r.url.includes("wsl=1") && r.body.path === "", "dialog root with wsl", m5);
  const dialogSwitch = page.locator(".fc-back .wsl-switch");
  must((await dialogSwitch.count()) === 1, "附件弹层此电脑也有 WSL 开关");
  must((await dialogSwitch.getAttribute("aria-checked")) === "true", "附件弹层共用「开」状态");
  await until(async () => (await page.locator(".fc-back .wsl-row").count()) === 2, 8000, "dialog distro rows");
  ok(true, "附件弹层也看到同一组发行版");
  log("5 dialog shares state ok");

  // ── 6. 新会话「浏览」等其它入口不显示 WSL 根（即便开关在 localStorage 里是开的）
  await page.reload({ waitUntil: "networkidle" });
  await openSession();
  const m6 = dirLog.length;
  await page.locator(".btn.primary", { hasText: "开新会话" }).first().click();
  await page.locator(".new-sheet").waitFor({ timeout: 10000 });
  await page.locator(".new-sheet .dir-path .crumb.root").first().click();
  const newRec = await waitDir(
    (r) => r.body.path === "" && r.body.entries && !r.url.includes("wsl=1"),
    "new-session root without wsl flag",
    m6,
  );
  await sleep(300);
  must((await page.locator(".new-sheet .wsl-switch").count()) === 0, "新会话入口没有 WSL 开关");
  must((await page.locator(".new-sheet .wsl-row").count()) === 0, "新会话入口没有发行版行");
  must(Array.isArray(newRec.body.wslDistros) === false, "新会话的目录请求没带 wsl=1、响应也没有 wslDistros");
  log("6 new session hides WSL ok");

  ok(pageErrors.length === 0, `页面没有未捕获的错误（${JSON.stringify(pageErrors)}）`);
} catch (err) {
  console.error("FAIL:", err?.message ?? err);
  if (bridgeOut.length) console.error(bridgeOut.join("").slice(-2000));
  bad += 1;
} finally {
  try {
    await browser?.close();
  } catch {
    /* ignore */
  }
  stop();
  try {
    fs.rmSync(ROOT, { recursive: true, force: true });
  } catch {
    /* Windows 偶尔占着文件 */
  }
}

console.log(bad ? `\n${bad} FAILURE(S)` : "\nall checks passed");
process.exitCode = bad ? 1 : 0;
