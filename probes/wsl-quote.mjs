/**
 * Probe #1167: WSL 引用 / 复制路径 / 跳转框归一与关闭态提示。
 *
 * 真桥 + fixture 宿主根（`PI_WSL_HOST_ROOT`）与假发行版列表（`PI_WSL_DISTROS`）：
 *   1. 文件管理器：进 WSL 目录后界面显示仍是 `wsl://`；「⧉ 复制路径」复制当前目录是 UNC；
 *      行内「引用」、多选确认插入输入框的是 UNC；右键菜单「复制路径」也是 UNC；
 *      预览头部「复制路径」/「引用到输入框」对 WSL 文件同样走 UNC（`/api/preview` 的 WSL 翻译在 #1168，
 *      这里用路由桩给头部一份 `wsl://` 的 PreviewInfo，只验头部那条出口）。
 *   2. 跳转框（文件管理器）：粘 `\\wsl.localhost\…` / `\\wsl$\…` 自动归一成 `wsl://…` 并进入；
 *      直接粘 `wsl://…`（含编码发行版名）也能进入。
 *   3. 开关关着：粘 UNC / `wsl://` 不报「没有这个路径」，框下出现「WSL 功能未开启」+「打开并进入」，
 *      点按钮打开开关（拨杆同步为开）并直接进入；关着时输入框内容已归一成 `wsl://…`。
 *   4. 不存在的 WSL 路径（开关开着）报与 Windows 相同的「没有这个路径：{p1}」，停在原地不假进入。
 *   5. 附件弹层：跳转框粘 UNC 进入；单条引用 / 多选引用都插 UNC；关着时同样提示并可一键打开进入。
 *
 * Run: npm run build && node probes/wsl-quote.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { freePort } from "../tools/free-port.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const PORT = await freePort();
const ROOT = path.join(REPO, ".scratch/wsl-quote");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const WORK = path.join(ROOT, "work");
const HOST = path.join(ROOT, "host");
const BASE = `http://127.0.0.1:${PORT}`;
const SID = "zz-wsl-quote";
const DISTROS = "Ubuntu-24.04,docker-desktop,Debian 12";

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, SESSIONS, WORK, HOST]) fs.mkdirSync(d, { recursive: true });

// fixture：Ubuntu 里有 proj（两个文件 + 一个子目录），Debian 名称带空格（验证编码/引号）。
fs.mkdirSync(path.join(HOST, "Ubuntu-24.04", "home", "me", "proj", "sub"), { recursive: true });
fs.mkdirSync(path.join(HOST, "Debian 12", "root"), { recursive: true });
fs.writeFileSync(path.join(HOST, "Ubuntu-24.04", "home", "me", "proj", "file.txt"), "hello wsl\n");
fs.writeFileSync(path.join(HOST, "Ubuntu-24.04", "home", "me", "proj", "notes.md"), "# notes\n");
fs.writeFileSync(path.join(HOST, "Debian 12", "root", "x.txt"), "debian\n");

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
  return cond;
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
    message: { role: "user", content: [{ type: "text", text: "wsl quote" }] },
  },
  { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name: "WSL 引用" },
];
fs.writeFileSync(path.join(sdir, `${SID}.jsonl`), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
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

const UNC_DIR = "\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj";
const UNC_FILE = `${UNC_DIR}\\file.txt`;
const UNC_NOTES = `${UNC_DIR}\\notes.md`;
const WSL_PROJ = "wsl://Ubuntu-24.04/home/me/proj";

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
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  // 记录每一次 /api/dirs 请求 URL 与响应体：判断落到哪个虚拟路径、带没带 wsl=1。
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

  // 预览头部出口的桩：桥端 WSL 预览翻译在 #1168，这里只给头部一份 wsl:// 的 PreviewInfo。
  let previewStub = false;
  const PREVIEW_INFO = {
    token: "preview-token",
    rel: "file.txt",
    name: "file.txt",
    abs: `${WSL_PROJ}/file.txt`,
    root: WSL_PROJ,
    size: 6,
    mtime: 1,
    kind: "text",
  };
  await page.route("**/api/preview", (route) => {
    if (!previewStub) return route.continue();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(PREVIEW_INFO),
    });
  });
  await page.route("**/raw/preview-token/**", (route) => {
    if (!previewStub) return route.continue();
    return route.fulfill({ status: 200, contentType: "text/plain", body: "hello wsl\n" });
  });

  const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
  const waitClipboard = (want, label) => until(async () => (await readClipboard()) === want, 4000, label);
  const composer = () => page.locator(".composer textarea").first();
  const clearComposer = async () => {
    await composer().fill("");
  };
  const openSession = async () => {
    await until(async () => (await page.locator(".session-card[data-id]").count()) >= 1, 12000, "session card");
    await page.locator(".session-card[data-id]").first().click();
    await page.locator(".hint-tools button", { hasText: "文件" }).waitFor({ timeout: 15000 });
  };
  const openFiles = async () => {
    await page.locator('.topbar [data-act="files"]').click();
    await page.locator(".viewer-browse .fc-console.fc-pane-shell").waitFor({ timeout: 10000 });
    await page.locator(".viewer-browse .dirpicker").waitFor({ timeout: 10000 });
  };
  const jumpTo = async (scope, text, want) => {
    const from = dirLog.length;
    const input = page.locator(`${scope} .dir-jump-input`);
    await input.fill(text);
    await input.press("Enter");
    const rec = await waitDir((r) => r.body.path === want, `jump ${want}`, from);
    await sleep(220);
    return rec;
  };
  const wslCrumbs = (scope = ".viewer-browse") =>
    page.$$eval(`${scope} .dir-path .crumb`, (els) =>
      els.map((e) => ({ text: (e.textContent ?? "").trim(), title: e.getAttribute("title") })),
    );

  await page.goto(BASE, { waitUntil: "networkidle" });
  // D332：文件管理器顶栏按钮默认不显示；在测试状态里显式打开（改的是临时 state 的 ui.json）。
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

  // ── 1. 打开开关，进到 WSL proj；跳转框粘 UNC 自动归一成 wsl:// 并进入
  await openFiles();
  const m1 = dirLog.length;
  await page.locator(".viewer-browse .crumb.root").first().click();
  await waitDir((r) => r.body.path === "", "computer root", m1);
  const m2 = dirLog.length;
  const rootOn = waitDir((r) => r.url.includes("wsl=1") && r.body.path === "" && r.body.wslDistros, "root wsl", m2);
  await page.locator(".viewer-browse .wsl-switch").click();
  await rootOn;
  await until(async () => (await page.locator(".viewer-browse .wsl-row").count()) === 2, 8000, "distro rows");

  const recUnc = await jumpTo(".viewer-browse", UNC_DIR, WSL_PROJ);
  ok(recUnc.url.includes("wsl=1"), `粘 UNC 进入 WSL 目录且请求带 wsl=1（${recUnc.url.slice(0, 140)}）`);
  const c1 = await wslCrumbs();
  ok(
    c1.length === 5 && c1[4]?.text === "proj" && c1[4]?.title === WSL_PROJ,
    `粘 \\\\wsl.localhost\\… 归一成 wsl:// 并进入 proj（${c1.map((x) => x.text).join("/")}）`,
  );
  const titles = await page.$$eval(".viewer-browse .file-row", (els) => els.map((e) => e.getAttribute("title")));
  ok(
    titles.includes(`${WSL_PROJ}/file.txt`) && titles.every((t) => t && t.startsWith("wsl://")),
    `界面（行悬停）显示的仍是 wsl:// 虚拟路径（${JSON.stringify(titles)}）`,
  );
  ok(
    (await page.locator(".viewer-browse .file-row .nm").allTextContents()).join(",").includes("file.txt"),
    "proj 里列出 file.txt / notes.md",
  );

  // 旧写法 \\wsl$\… 也认；直接粘 wsl://（含编码发行版名）也能进
  const recOld = await jumpTo(".viewer-browse", "\\\\wsl$\\Ubuntu-24.04\\home\\me", "wsl://Ubuntu-24.04/home/me");
  ok(
    recOld.url.includes("path=wsl%3A%2F%2FUbuntu-24.04%2Fhome%2Fme") && recOld.url.includes("wsl=1"),
    "旧写法 \\\\wsl$\\… 归一成 wsl://Ubuntu-24.04/home/me 并进入",
  );
  const recEnc = await jumpTo(".viewer-browse", "wsl://Debian%2012/root", "wsl://Debian%2012/root");
  ok(
    recEnc.url.includes("wsl=1") && (await wslCrumbs()).at(-1)?.text === "root",
    "直接粘 wsl://（编码发行版名）可进入",
  );
  await jumpTo(".viewer-browse", WSL_PROJ, WSL_PROJ);
  log("1 jump normalization ok");

  // ── 2. 文件管理器复制路径（目录 / 右键文件）与行内引用（单条 / 多选）
  await page.locator(".viewer-browse .dir-copy").click();
  await waitClipboard(UNC_DIR, "dir-copy clipboard");
  ok(true, `文件管理器「⧉ 复制路径」在 WSL 目录复制 UNC（${UNC_DIR}）`);

  await page.locator(".viewer-browse .fc-table tbody tr.file-row", { hasText: "file.txt" }).click({ button: "right" });
  await page.locator(".ctx-menu").waitFor({ timeout: 5000 });
  await page.locator(".ctx-menu .ctx-item", { hasText: "复制路径" }).click();
  await waitClipboard(UNC_FILE, "ctx copy clipboard");
  ok(true, `右键「复制路径」对 WSL 文件复制 UNC（${UNC_FILE}）`);

  await page
    .locator(".viewer-browse .fc-table tbody tr.file-row", { hasText: "file.txt" })
    .locator(".fc-act.quote")
    .click();
  await until(async () => (await composer().inputValue()).includes("file.txt"), 5000, "single quote inserted");
  const q1 = await composer().inputValue();
  ok(q1.includes(UNC_FILE) && !q1.includes("wsl://"), `文件管理器行内「引用」插入 UNC（${q1.trim()}）`);
  await clearComposer();

  await openFiles();
  await jumpTo(".viewer-browse", "wsl://Ubuntu-24.04/home/me/proj", WSL_PROJ);
  await page.locator(".viewer-browse .fc-table tbody tr.file-row", { hasText: "file.txt" }).locator(".fc-cb").check();
  await page.locator(".viewer-browse .fc-table tbody tr.file-row", { hasText: "notes.md" }).click();
  await page.locator(".viewer-browse .sel-bar__go").click();
  await until(async () => (await composer().inputValue()).includes("notes.md"), 5000, "multi quote inserted");
  const q2 = await composer().inputValue();
  ok(
    q2.includes(UNC_FILE) && q2.includes(UNC_NOTES) && !q2.includes("wsl://"),
    `文件管理器多选引用插入 UNC（${q2.trim()}）`,
  );
  await clearComposer();
  log("2 file manager copy/quote ok");

  // ── 3. 预览头部复制路径 / 引用到输入框：对 wsl:// 文件也输出 UNC
  previewStub = true;
  await openFiles();
  await jumpTo(".viewer-browse", "wsl://Ubuntu-24.04/home/me/proj", WSL_PROJ);
  previewStub = true;
  await page.locator(".viewer-browse .fc-table tbody tr.file-row", { hasText: "file.txt" }).click();
  await page.locator('.viewer-head .viewer-btn[title="复制路径"]').waitFor({ timeout: 10000 });
  await page.locator('.viewer-head .viewer-btn[title="复制路径"]').click();
  await waitClipboard(UNC_FILE, "viewer header copy");
  ok(true, `预览头部「复制路径」对 WSL 文件复制 UNC（${UNC_FILE}）`);
  await page.locator('.viewer-head .viewer-btn[title="把这个路径引用到输入框"]').click();
  await until(async () => (await composer().inputValue()).includes(UNC_FILE), 4000, "viewer quote");
  const qv = await composer().inputValue();
  ok(qv.includes(UNC_FILE) && !qv.includes("wsl://"), `预览头部「引用到输入框」对 WSL 文件插 UNC（${qv.trim()}）`);
  await clearComposer();
  previewStub = false;
  await page.locator('.viewer-head .viewer-btn[title="关闭（Esc）"]').click();
  await until(async () => (await page.locator(".viewer-browse").count()) === 0, 6000, "viewer closed");
  log("3 viewer header copy/quote ok");

  // ── 4. 开关关着：粘 UNC / wsl:// 不报错，出现提示条并可「打开并进入」
  await openFiles();
  await jumpTo(".viewer-browse", "wsl://Ubuntu-24.04/home/me/proj", WSL_PROJ);
  const mOffRoot = dirLog.length;
  const offRoot = waitDir((r) => r.body.path === "", "root after switch off", mOffRoot);
  await page.locator(".viewer-browse .wsl-switch").click(); // 关掉：自动回到此电脑
  await offRoot;
  await until(
    async () => (await page.locator(".viewer-browse .wsl-switch").getAttribute("aria-checked")) === "false",
    6000,
    "switch off",
  );
  await sleep(250);

  const offInput = page.locator(".viewer-browse .dir-jump-input");
  const offLog = dirLog.length;
  await offInput.fill("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj");
  await offInput.press("Enter");
  await page.locator(".viewer-browse .dir-jump-wsl:not([hidden])").waitFor({ timeout: 5000 });
  const offText = (await page.locator(".viewer-browse .dir-jump-wsl").textContent()) ?? "";
  ok(
    offText.includes("WSL 功能未开启") && offText.includes("打开并进入"),
    `开关关着时提示条文案是「WSL 功能未开启」+「打开并进入」（${offText.trim()}）`,
  );
  ok((await page.locator(".viewer-browse .dir-jump-err").textContent()) === "", "关着时不报「没有这个路径」");
  ok((await offInput.inputValue()) === WSL_PROJ, "关着时输入框也自动归一成 wsl:// 路径");
  ok((await wslCrumbs()).length === 1 && dirLog.length === offLog, "关着时没有任何目录请求、没有假进入");
  const reopen = dirLog.length;
  const entered = waitDir((r) => r.body.path === WSL_PROJ && r.url.includes("wsl=1"), "enabled & entered", reopen);
  await page.locator(".viewer-browse .dir-jump-wsl__go").click();
  await entered;
  await until(
    async () => (await page.locator(".viewer-browse .wsl-switch").getAttribute("aria-checked")) === "true",
    6000,
    "switch synced on",
  );
  ok(true, "点「打开并进入」→ 开关打开（拨杆同步）并直接进入目标目录");
  ok((await page.evaluate(() => localStorage.getItem("pi.web.wsl"))) === "1", "开关状态写进 localStorage");
  ok(await page.locator(".viewer-browse .dir-jump-wsl").isHidden(), "进入后提示条收起");

  // 关着时直接粘 wsl:// 也一样
  await page.locator(".viewer-browse .wsl-switch").click(); // 关掉：回到此电脑
  await until(
    async () => (await page.locator(".viewer-browse .wsl-switch").getAttribute("aria-checked")) === "false",
    6000,
    "switch off again",
  );
  await sleep(300);
  await offInput.fill("wsl://Ubuntu-24.04/home/me");
  await offInput.press("Enter");
  await page.locator(".viewer-browse .dir-jump-wsl:not([hidden])").waitFor({ timeout: 5000 });
  ok((await offInput.inputValue()) === "wsl://Ubuntu-24.04/home/me", "关着时粘 wsl:// 也保留虚拟路径并提示");
  const reopen2 = dirLog.length;
  const entered2 = waitDir(
    (r) => r.body.path === "wsl://Ubuntu-24.04/home/me" && r.url.includes("wsl=1"),
    "entered home/me",
    reopen2,
  );
  await page.locator(".viewer-browse .dir-jump-wsl__go").click();
  await entered2;
  await sleep(200);
  ok((await wslCrumbs()).at(-1)?.text === "me", "关着时粘 wsl:// 点「打开并进入」进入目标目录");
  log("4 switch-off notice ok");

  // ── 5. 不存在的 WSL 路径（开关开着）报与 Windows 一致的错，不假进入
  const missingWin = path.join(WORK, "no-such-file.txt");
  await offInput.fill(missingWin);
  await offInput.press("Enter");
  await until(
    async () => (await page.locator(".viewer-browse .dir-jump-err").textContent()) !== "",
    5000,
    "win missing",
  );
  const winErr = await page.locator(".viewer-browse .dir-jump-err").textContent();
  ok(winErr === `没有这个路径：${missingWin}`, `Windows 不存在路径报错（${winErr}）`);
  ok((await wslCrumbs()).at(-1)?.text === "me", "Windows 路径不存在时停在原地");

  await offInput.fill("wsl://Ubuntu-24.04/home/me/no-such-thing");
  await offInput.press("Enter");
  await until(
    async () => (await page.locator(".viewer-browse .dir-jump-err").textContent())?.includes("no-such-thing"),
    5000,
    "wsl missing error",
  );
  const wslErr = await page.locator(".viewer-browse .dir-jump-err").textContent();
  ok(
    wslErr === "没有这个路径：wsl://Ubuntu-24.04/home/me/no-such-thing",
    `不存在的 WSL 路径报与 Windows 一致措辞（${wslErr}）`,
  );
  ok((await wslCrumbs()).at(-1)?.text === "me", "不存在的 WSL 路径不假进入（仍停在 home/me）");
  ok(await page.locator(".viewer-browse .dir-jump-wsl").isHidden(), "开关开着时不出现「未开启」提示条");
  log("5 missing wsl path error ok");

  // ── 6. 附件弹层：跳转框粘 UNC 进入、单条 / 多选引用插 UNC、关着时提示并可一键打开进入
  await page
    .locator('.viewer-head .viewer-btn[title="关闭（Esc）"]')
    .click()
    .catch(() => {});
  await until(async () => (await page.locator(".viewer").count()) === 0, 6000, "viewer closed before dialog");
  await page.locator(".hint-tools button", { hasText: "文件" }).click();
  await page.locator(".fc-back .dirpicker").waitFor({ timeout: 10000 });
  const dlJump = page.locator(".fc-back .dir-jump-input");
  const dFrom = dirLog.length;
  await dlJump.fill("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj");
  await dlJump.press("Enter");
  await waitDir((r) => r.body.path === WSL_PROJ && r.url.includes("wsl=1"), "dialog jump wsl", dFrom);
  await page.locator(".fc-back .fc-table tbody tr.file-row").first().waitFor({ timeout: 10000 });
  ok(true, "附件弹层跳转框粘 UNC 自动归一进入 WSL 目录");

  await page.locator(".fc-back .fc-table tbody tr.file-row", { hasText: "file.txt" }).locator(".fc-act.quote").click();
  await until(async () => (await composer().inputValue()).includes("file.txt"), 5000, "dialog single quote");
  await page.waitForSelector(".fc-back", { state: "detached", timeout: 4000 }).catch(() => {});
  const dq1 = await composer().inputValue();
  ok(dq1.includes(UNC_FILE) && !dq1.includes("wsl://"), `附件弹层单条「引用」插入 UNC（${dq1.trim()}）`);
  ok((await page.locator(".fc-back").count()) === 0, "附件弹层引用后面板关闭");
  await clearComposer();

  await page.locator(".hint-tools button", { hasText: "文件" }).click();
  await page.locator(".fc-back .fc-table tbody tr.file-row").first().waitFor({ timeout: 10000 });
  await page.locator(".fc-back .fc-table tbody tr.file-row", { hasText: "file.txt" }).locator(".fc-cb").check();
  await page.locator(".fc-back .fc-table tbody tr.file-row", { hasText: "notes.md" }).click();
  await page.locator(".fc-back .sel-bar__go").click();
  await until(async () => (await composer().inputValue()).includes("notes.md"), 5000, "dialog multi quote");
  await page.waitForSelector(".fc-back", { state: "detached", timeout: 4000 }).catch(() => {});
  const dq2 = await composer().inputValue();
  ok(
    dq2.includes(UNC_FILE) && dq2.includes(UNC_NOTES) && !dq2.includes("wsl://"),
    `附件弹层多选引用插入 UNC（${dq2.trim()}）`,
  );
  await clearComposer();

  // 附件弹层关着时提示 + 一键打开进入
  await page.locator(".hint-tools button", { hasText: "文件" }).click();
  await page.locator(".fc-back .fc-table tbody tr.file-row").first().waitFor({ timeout: 10000 });
  await page.locator(".fc-back .wsl-switch").click();
  await until(
    async () => (await page.locator(".fc-back .wsl-switch").getAttribute("aria-checked")) === "false",
    6000,
    "dialog switch off",
  );
  await sleep(300);
  const dlOff = page.locator(".fc-back .dir-jump-input");
  await dlOff.fill("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj");
  await dlOff.press("Enter");
  await page.locator(".fc-back .dir-jump-wsl:not([hidden])").waitFor({ timeout: 5000 });
  ok(
    ((await page.locator(".fc-back .dir-jump-wsl").textContent()) ?? "").includes("WSL 功能未开启"),
    "附件弹层关着时也出现「WSL 功能未开启」提示条",
  );
  const dReopen = dirLog.length;
  const dEntered = waitDir(
    (r) => r.body.path === WSL_PROJ && r.url.includes("wsl=1"),
    "dialog enable & enter",
    dReopen,
  );
  await page.locator(".fc-back .dir-jump-wsl__go").click();
  await dEntered;
  await until(
    async () => (await page.locator(".fc-back .wsl-switch").getAttribute("aria-checked")) === "true",
    6000,
    "dialog switch synced on",
  );
  ok(true, "附件弹层点「打开并进入」打开开关并直接进入");
  await page.locator(".fc-back .sys-head button", { hasText: "关闭" }).click();
  await until(async () => (await page.locator(".fc-back").count()) === 0, 6000, "dialog closed");
  log("6 attachment dialog ok");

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
