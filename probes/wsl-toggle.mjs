/**
 * Probe #1165 / #1166: 文件管理器 / 附件弹层「此电脑」页的 WSL 开关 + 发行版分组 + 逐层浏览与导航。
 *
 * 真桥 + fixture 宿主根（`PI_WSL_HOST_ROOT`）与假发行版列表（`PI_WSL_DISTROS`），不依赖本机装没装 WSL：
 *   1. 默认关：此电脑页没有 WSL 分组与发行版行，目录请求不带 `wsl=1`（零开销）；新会话「浏览」也不显示。
 *   2. 打开开关：盘符下方出现「WSL 发行版」分组与（过滤 docker-* 后的）发行版行，无容量条。
 *   3. 点发行版行进入 `wsl://<发行版>/` 根目录，面包屑显示「此电脑 / <发行版>」、行悬停是虚拟路径。
 *   3b. 逐层进子目录 / 上一级 / 面包屑跳段 / 此电脑跳回盘符页；WSL 目录隐藏「包含子目录」且不带 `sub=1`；
 *       筛选 / 排序带分页与 `wsl=1`；「最近」记住 `wsl://` 并能点回。
 *   4. 刷新后开关状态保持（localStorage）；附件弹层共用同一状态。
 *   5. 附件弹层：进 WSL 深目录，「最近」记住 `wsl://` 点回去，关闭重开从记住的 WSL 目录开始。
 *   6. 新会话「浏览」里没有 WSL 根。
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
fs.mkdirSync(path.join(HOST, "Ubuntu-24.04", "home", "me", "proj", "sub"), { recursive: true });
fs.mkdirSync(path.join(HOST, "Ubuntu-24.04", "etc"), { recursive: true });
fs.mkdirSync(path.join(HOST, "Debian 12", "root"), { recursive: true });
fs.writeFileSync(path.join(HOST, "Ubuntu-24.04", "version.txt"), "24.04\n");
fs.writeFileSync(path.join(HOST, "Ubuntu-24.04", "home", "me", "proj", "file.txt"), "hello wsl\n");
fs.writeFileSync(path.join(HOST, "Ubuntu-24.04", "home", "me", "proj", "notes.md"), "notes\n");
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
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
  // 先把普通目录的「包含子目录」勾上（并记住）：进入 WSL 目录后要验它被隐藏且请求不再带 sub=1。
  const subBox = page.locator(".viewer-browse .dir-sub input");
  must(await subBox.isVisible(), "普通目录的「包含子目录」复选框可见");
  const mSub = dirLog.length;
  await subBox.check();
  await waitDir(
    (r) => r.body && r.url.includes("sub=1") && r.body.path === path.join(WORK),
    "sub=1 request in work dir",
    mSub,
  );
  ok(true, "普通目录可以勾「包含子目录」（WSL 下要禁用的对照）");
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

  // ── 3b. 逐层进入 / 上一级 / 面包屑跳段 / 递归搜索不可用 / 最近跳回（#1166）
  const wslCrumbs = () =>
    page.$$eval(".viewer-browse .dir-path .crumb", (els) =>
      els.map((e) => ({
        text: (e.textContent ?? "").trim(),
        title: e.getAttribute("title"),
        root: e.classList.contains("root"),
      })),
    );
  const clickDirRow = async (scope, name, want) => {
    const from = dirLog.length;
    const hit = waitDir((r) => r.body && r.body.path === want, `enter ${want}`, from);
    await page.locator(`${scope} .dir-row .nm`, { hasText: name }).first().click();
    await hit;
    await sleep(200);
  };
  await clickDirRow(".viewer-browse", "home", "wsl://Ubuntu-24.04/home");
  let c = await wslCrumbs();
  ok(
    c.length === 3 && c.map((x) => x.text).join("/") === "此电脑/Ubuntu-24.04/home",
    `进入 home：面包屑是「此电脑 / Ubuntu-24.04 / home」（${c.map((x) => x.text).join("/")}）`,
  );
  ok(
    c[1]?.title === "wsl://Ubuntu-24.04/" && c[2]?.title === "wsl://Ubuntu-24.04/home",
    `面包屑每段悬停是完整 wsl:// 路径（${JSON.stringify(c.map((x) => x.title))}）`,
  );
  ok(c.filter((x) => x.root).length === 1 && c[0].root, "只有「此电脑」段是 root（发行版段不是）");
  await clickDirRow(".viewer-browse", "me", "wsl://Ubuntu-24.04/home/me");
  await clickDirRow(".viewer-browse", "proj", "wsl://Ubuntu-24.04/home/me/proj");
  c = await wslCrumbs();
  ok(
    c.length === 5 && c.map((x) => x.text).join("/") === "此电脑/Ubuntu-24.04/home/me/proj",
    `进到第 4 层：面包屑五段（${c.map((x) => x.text).join("/")}）`,
  );
  ok(c[4]?.title === "wsl://Ubuntu-24.04/home/me/proj", `末段悬停是完整虚拟路径（${c[4]?.title}）`);
  const projRows = await page.$$eval(".viewer-browse .dir-row .nm, .viewer-browse .file-row .nm", (els) =>
    els.map((e) => (e.textContent ?? "").trim()),
  );
  ok(
    ["sub", "file.txt", "notes.md"].every((n) => projRows.includes(n)) && projRows.length === 3,
    `proj 里列出 sub / file.txt / notes.md（${projRows.join(",")}）`,
  );

  // WSL 目录里「包含子目录」隐藏且不可勾，所有 WSL 路径请求都不带 sub=1（即便记忆里是开的）
  must(!(await page.locator(".viewer-browse .dir-sub").isVisible()), "WSL 目录隐藏「包含子目录」");
  must(await page.locator(".viewer-browse .dir-sub input").isDisabled(), "WSL 目录复选框不可勾");
  const wslUrls = dirLog.filter((r) => r.url.includes("path=wsl"));
  must(wslUrls.length >= 4, `WSL 目录请求已记录（${wslUrls.length} 次）`);
  must(
    wslUrls.every((r) => !r.url.includes("sub=1")),
    `WSL 目录请求都不带 sub=1（${wslUrls.length} 次）`,
  );

  // 筛选 + 排序在 WSL 目录可用，请求同时带分页 / 筛选 / 排序 / wsl=1
  const filterInput = page.locator(".viewer-browse .fc-filter");
  const mF = dirLog.length;
  const hitF = waitDir(
    (r) =>
      r.body &&
      r.body.path === "wsl://Ubuntu-24.04/home/me/proj" &&
      r.url.includes("q=file") &&
      r.url.includes("wsl=1"),
    "filter in wsl dir",
    mF,
  );
  await filterInput.fill("file");
  await hitF;
  await until(async () => (await page.locator(".viewer-browse .file-row").count()) === 1, 6000, "filtered wsl rows");
  ok(
    (await page.locator(".viewer-browse .file-row .nm").allTextContents()).map((s) => s.trim()).join(",") ===
      "file.txt",
    `筛选在 WSL 目录生效（sub 目录与 notes.md 被筛掉，${await page.locator(".viewer-browse .file-row .nm").count()} 行）`,
  );
  ok((await page.locator(".viewer-browse .dir-row").count()) === 0, "筛选后目录行不匹配 sub");
  const mS = dirLog.length;
  const hitS = waitDir(
    (r) =>
      r.body &&
      r.body.path === "wsl://Ubuntu-24.04/home/me/proj" &&
      r.url.includes("sort=size") &&
      r.url.includes("wsl=1") &&
      r.url.includes("page=1"),
    "sort in wsl dir",
    mS,
  );
  await page.locator('.viewer-browse .fc-table th[data-sort="size"]').click();
  const sortRec = await hitS;
  ok(
    /limit=\d+/.test(sortRec.url) && sortRec.url.includes("q=file") && !sortRec.url.includes("sub=1"),
    `WSL 目录排序带 page/limit/q/wsl=1 且不带 sub（${sortRec.url.slice(0, 160)}）`,
  );
  const mC = dirLog.length;
  const hitC = waitDir(
    (r) =>
      r.body &&
      r.body.path === "wsl://Ubuntu-24.04/home/me/proj" &&
      r.url.includes("q=&offset") &&
      r.url.includes("wsl=1"),
    "clear filter in wsl dir",
    mC,
  );
  await filterInput.fill("");
  await hitC;

  // 上一级：回到父目录
  const mUp = dirLog.length;
  const hitUp = waitDir((r) => r.body && r.body.path === "wsl://Ubuntu-24.04/home/me", "up to me", mUp);
  await page.locator(".viewer-browse .fc-up").click();
  await hitUp;
  await sleep(200);
  c = await wslCrumbs();
  ok(c.length === 4 && c[3]?.text === "me", `上一级回到 wsl://…/home/me（${c.map((x) => x.text).join("/")}）`);

  // 面包屑每段可点：home → 发行版根 → 此电脑
  const mCrumbHome = dirLog.length;
  const hitCrumbHome = waitDir((r) => r.body && r.body.path === "wsl://Ubuntu-24.04/home", "crumb home", mCrumbHome);
  await page.locator(".viewer-browse .dir-path .crumb", { hasText: "home" }).click();
  await hitCrumbHome;
  await sleep(200);
  const mCrumbDistro = dirLog.length;
  const hitCrumbDistro = waitDir(
    (r) => r.body && r.body.path === "wsl://Ubuntu-24.04/",
    "crumb distro root",
    mCrumbDistro,
  );
  await page.locator(".viewer-browse .dir-path .crumb", { hasText: "Ubuntu-24.04" }).click();
  await hitCrumbDistro;
  await sleep(200);
  const mCrumbRoot = dirLog.length;
  const hitCrumbRoot = waitDir((r) => r.body && r.body.path === "", "crumb computer", mCrumbRoot);
  await page.locator(".viewer-browse .dir-path .crumb.root").click();
  await hitCrumbRoot;
  await sleep(250);
  ok(
    (await page.locator(".viewer-browse .dir-path .crumb").count()) === 1,
    "「此电脑」段跳回盘符页（面包屑只剩此电脑）",
  );

  // 「最近」记住 wsl:// 路径，一下点回去（浏览页默认 760px 宽不够立左栏，先全屏让最近目录可见）
  await page.locator('.viewer .viewer-btn[title="全屏"]').click();
  await until(
    async () => (await page.locator(".viewer-browse .fc-console.fc-rail").count()) === 1,
    6000,
    "viewer fullscreen rail",
  );
  const recentSel = '.viewer-browse .fc-nav .fc-sub[title="wsl://Ubuntu-24.04/home/me/proj"]';
  await until(async () => (await page.locator(recentSel).count()) === 1, 8000, "recent wsl item");
  must(await page.locator(recentSel).isVisible(), "最近目录里的 WSL 项可见");
  const recentLabel = (await page.locator(`${recentSel} .sys-nav__label`).textContent()) ?? "";
  ok(recentLabel.trim() === "proj", `最近项标签取最后一段（${recentLabel.trim()}）`);
  const mRec = dirLog.length;
  const hitRec = waitDir((r) => r.body && r.body.path === "wsl://Ubuntu-24.04/home/me/proj", "recent jump back", mRec);
  await page.locator(recentSel).click();
  const recRec = await hitRec;
  ok(recRec.url.includes("wsl=1") && !recRec.url.includes("sub=1"), "从最近跳回 WSL 目录仍带 wsl=1、不带 sub");
  await sleep(200);
  c = await wslCrumbs();
  ok(c.length === 5 && c[4]?.text === "proj", `最近跳回后停在 proj（${c.map((x) => x.text).join("/")}）`);

  // 回到普通目录：递归复选框恢复可见且仍勾着（WSL 下的禁用不改写记忆）
  const mWork = dirLog.length;
  const hitWork = waitDir((r) => r.body && r.body.path === path.join(WORK), "back to work dir via nav", mWork);
  await page.locator(".viewer-browse .fc-nav .sys-nav__item", { hasText: "工作目录" }).click();
  const workRec = await hitWork;
  ok(workRec.url.includes("sub=1"), "回到普通目录后仍带 sub=1（记忆没被 WSL 改写）");
  must(await page.locator(".viewer-browse .dir-sub").isVisible(), "普通目录恢复「包含子目录」可见");
  must(await page.locator(".viewer-browse .dir-sub input").isChecked(), "普通目录里复选框仍是勾着的");
  log("3b wsl browse/nav/sub/recents ok");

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
  // 附件弹层：进入 WSL 深目录，「最近目录」记住 wsl:// 并能点回去；关闭重开从记住的 WSL 目录开始
  const mD0 = dirLog.length;
  const dEnter = waitDir((r) => r.body && r.body.path === "wsl://Ubuntu-24.04/", "dialog wsl root", mD0);
  await page.locator(".fc-back .wsl-row", { hasText: "Ubuntu-24.04" }).click();
  await dEnter;
  await sleep(200);
  await clickDirRow(".fc-back", "home", "wsl://Ubuntu-24.04/home");
  await clickDirRow(".fc-back", "me", "wsl://Ubuntu-24.04/home/me");
  await clickDirRow(".fc-back", "proj", "wsl://Ubuntu-24.04/home/me/proj");
  const dRecentSel = '.fc-back .fc-nav .fc-sub[title="wsl://Ubuntu-24.04/home/me/proj"]';
  const mDHome = dirLog.length;
  const dHome = waitDir((r) => r.body && r.body.path === "", "dialog back to computer", mDHome);
  await page.locator(".fc-back .dir-path .crumb.root").click();
  await dHome;
  await sleep(250);
  await until(async () => (await page.locator(dRecentSel).count()) === 1, 8000, "dialog recent wsl item");
  must(await page.locator(dRecentSel).isVisible(), "附件弹层「最近」里的 WSL 项可见");
  const mDJump = dirLog.length;
  const dJump = waitDir(
    (r) => r.body && r.body.path === "wsl://Ubuntu-24.04/home/me/proj",
    "dialog recent jump back",
    mDJump,
  );
  await page.locator(dRecentSel).click();
  await dJump;
  await sleep(200);
  ok(true, "附件弹层「最近」记住 wsl:// 并能点回去");
  // 关闭弹层再打开：从记住的 WSL 目录直接进入
  await page.locator(".fc-back .sys-head button", { hasText: "关闭" }).click();
  await until(async () => (await page.locator(".fc-back").count()) === 0, 6000, "dialog closed");
  const mDRe = dirLog.length;
  const dRe = waitDir(
    (r) => r.body && r.body.path === "wsl://Ubuntu-24.04/home/me/proj",
    "dialog reopens at wsl dir",
    mDRe,
  );
  await page.locator(".hint-tools button", { hasText: "文件" }).click();
  await dRe;
  await until(async () => (await page.locator(".fc-back .dirpicker").count()) === 1, 8000, "dialog reopened");
  await sleep(200);
  const dc = await page.$$eval(".fc-back .dir-path .crumb", (els) => els.map((e) => (e.textContent ?? "").trim()));
  ok(dc.length === 5 && dc[4] === "proj", `重开附件弹层停在记住的 WSL 目录（${dc.join("/")}）`);
  await page.locator(".fc-back .sys-head button", { hasText: "关闭" }).click();
  await until(async () => (await page.locator(".fc-back").count()) === 0, 6000, "dialog closed again");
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
  // 6b. 非 WSL 入口手工敲 wsl:// 直接拒收：不进入、不请求、也不选成工作目录（#1170 review）
  const jumpDenyFrom = dirLog.length;
  const newJump = page.locator(".new-sheet .dir-jump-input");
  await newJump.fill("wsl://Ubuntu-24.04/home/me");
  await newJump.press("Enter");
  await until(
    async () => (await page.locator(".new-sheet .dir-jump-err").textContent()) !== "",
    5000,
    "wsl denied in new sheet",
  );
  const deniedText = (await page.locator(".new-sheet .dir-jump-err").textContent()) ?? "";
  ok(deniedText.includes("不能选 WSL 目录"), `新会话跳转框拒收 wsl:// 并给出提示（${deniedText.trim()}）`);
  await sleep(250);
  ok(
    dirLog.slice(jumpDenyFrom).every((r) => !r.url.includes("path=wsl") && !r.url.includes("wsl=1")),
    "新会话拒收 wsl:// 后不发目录请求、不做 wsl=1 浏览",
  );
  const deniedCrumbs = await page.$$eval(".new-sheet .dir-path .crumb", (els) =>
    els.map((e) => (e.textContent ?? "").trim()),
  );
  ok(
    deniedCrumbs.length === 1 && deniedCrumbs[0] === "此电脑",
    `新会话拒收后仍停在盘符页（${deniedCrumbs.join("/")}）`,
  );
  ok(
    await page.locator(".new-sheet .sheet-foot .btn.primary").isDisabled(),
    "拒收 wsl:// 后不会把它当成新会话工作目录（主按钮禁用）",
  );
  log("6 new session hides WSL ok");

  // ── 7. 关开关回退（#1169）：停在 WSL 路径时关开关 → 自动回「此电脑」；关着时最近不列 / 不跳进 WSL；
  //    记住的 WSL 起始目录（浏览页 pi.fsDir / 附件弹层记忆）在关着时不静默落回去
  await page.reload({ waitUntil: "networkidle" });
  await openSession();
  const m7 = dirLog.length;
  await page.locator('.topbar [data-act="files"]').click();
  await page.locator(".viewer-browse .dirpicker").waitFor({ timeout: 10000 });
  await waitDir((r) => r.body && r.body.path === path.join(WORK), "file manager at cwd before switch off", m7);
  await page.locator(".viewer-browse .crumb.root").first().click();
  await waitDir((r) => r.url.includes("wsl=1") && r.body.path === "", "root with wsl on", m7);
  await until(
    async () => (await page.locator(".viewer-browse .wsl-row").count()) === 2,
    8000,
    "wsl rows before switch off",
  );
  const m7Enter = dirLog.length;
  const enter7 = waitDir((r) => r.body && r.body.path === "wsl://Ubuntu-24.04/", "enter wsl root 7", m7Enter);
  await page.locator(".viewer-browse .wsl-row", { hasText: "Ubuntu-24.04" }).click();
  await enter7;
  await sleep(200);
  await clickDirRow(".viewer-browse", "home", "wsl://Ubuntu-24.04/home");
  await clickDirRow(".viewer-browse", "me", "wsl://Ubuntu-24.04/home/me");
  await clickDirRow(".viewer-browse", "proj", "wsl://Ubuntu-24.04/home/me/proj");
  // 回上一级（仍停在 WSL 路径里）：此时「最近」里能看到刚访问的 proj
  const m7Up = dirLog.length;
  const up7 = waitDir((r) => r.body && r.body.path === "wsl://Ubuntu-24.04/home/me", "up to me 7", m7Up);
  await page.locator(".viewer-browse .fc-up").click();
  await up7;
  await sleep(250);
  if ((await page.locator(".viewer-browse .fc-console.fc-rail").count()) === 0) {
    await page.locator('.viewer .viewer-btn[title="全屏"]').click();
  }
  await until(
    async () => (await page.locator(".viewer-browse .fc-console.fc-rail").count()) === 1,
    6000,
    "rail before switch off",
  );
  must(
    (await page.locator('.viewer-browse .fc-nav .fc-sub[title="wsl://Ubuntu-24.04/home/me/proj"]').count()) >= 1 &&
      (await page
        .locator('.viewer-browse .fc-nav .fc-sub[title="wsl://Ubuntu-24.04/home/me/proj"]')
        .first()
        .isVisible()),
    "开着时最近里有 WSL 项",
  );
  const mOff = dirLog.length;
  const hitOff = waitDir((r) => r.body && r.body.path === "", "switch off back to computer", mOff);
  await page.locator(".viewer-browse .wsl-switch").click();
  const offRec = await hitOff;
  await sleep(350);
  ok(!offRec.url.includes("wsl=1"), "关开关回「此电脑」的请求不带 wsl=1");
  const offCrumbs = await wslCrumbs();
  ok(
    offCrumbs.length === 1 && offCrumbs[0]?.root === true,
    `关开关后自动回到「此电脑」（${offCrumbs.map((x) => x.text).join("/")}）`,
  );
  must((await page.locator(".viewer-browse .wsl-row").count()) === 0, "关开关后此电脑没有 WSL 发行版行");
  must(
    (await page.locator('.viewer-browse .fc-nav .fc-sub[title^="wsl://"]').count()) === 0,
    "关着时「最近」不再列出 wsl:// 目录",
  );
  ok((await page.evaluate(() => localStorage.getItem("pi.web.wsl"))) === "0", "开关状态落进 localStorage 为关");
  log("7a switch off from WSL falls back to computer ok");

  // 7b. 记住的 WSL 起始目录（文件管理器 pi.fsDir）在开关关着时不静默进入
  await page.reload({ waitUntil: "networkidle" });
  await openSession();
  const savedFsDir = (await page.evaluate(() => localStorage.getItem("pi.fsDir"))) ?? "";
  ok(savedFsDir.startsWith("wsl://"), `pi.fsDir 记着 WSL 目录（${savedFsDir}）`);
  const m7b = dirLog.length;
  await page.locator('.topbar [data-act="files"]').click();
  await page.locator(".viewer-browse .dirpicker").waitFor({ timeout: 10000 });
  const first7b = await waitDir(
    (r) => r.body && r.body.path === "",
    "remembered wsl start falls back to computer",
    m7b,
  );
  await sleep(400);
  ok(!first7b.url.includes("wsl=1"), "回退后的根请求不带 wsl=1");
  ok(!dirLog.slice(m7b).some((r) => r.url.includes("path=wsl")), "开关关着时不请求记住的 WSL 路径");
  const c7b = await wslCrumbs();
  ok(
    c7b.length === 1 && c7b[0]?.root === true,
    `重开文件管理器没落进已关闭的 WSL（${c7b.map((x) => x.text).join("/")}）`,
  );
  log("7b remembered wsl start falls back ok");

  // 7c. 附件弹层记住的 WSL 目录在开关关着时也不静默进入（回退到会话 cwd）
  await page.reload({ waitUntil: "networkidle" });
  await openSession();
  const savedAttachDir = (await page.evaluate(() => localStorage.getItem("pi.attachDir:zz-wsl-toggle"))) ?? "";
  ok(savedAttachDir.startsWith("wsl://"), `附件弹层记忆记着 WSL 目录（${savedAttachDir}）`);
  const m7c = dirLog.length;
  await page.locator(".hint-tools button", { hasText: "文件" }).click();
  await page.locator(".fc-back .dirpicker").waitFor({ timeout: 10000 });
  await waitDir((r) => r.body && r.body.path === path.join(WORK), "dialog falls back to cwd", m7c);
  await sleep(400);
  ok(!dirLog.slice(m7c).some((r) => r.url.includes("path=wsl")), "附件弹层重开时不请求记住的 WSL 路径");
  const d7 = await page.$$eval(".fc-back .dir-path .crumb", (els) => els.map((e) => (e.textContent ?? "").trim()));
  ok(d7.length >= 2, `附件弹层回退到会话工作目录（${d7.join("/")}）`);
  must((await page.locator('.fc-back .fc-nav .fc-sub[title^="wsl://"]').count()) === 0, "附件弹层「最近」不列 wsl://");
  await page.locator(".fc-back .sys-head button", { hasText: "关闭" }).click();
  await until(async () => (await page.locator(".fc-back").count()) === 0, 6000, "dialog closed 7c");
  log("7c remembered attach dir falls back ok");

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
