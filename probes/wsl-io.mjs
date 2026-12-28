/**
 * Probe #1168: WSL 目录里的文件预览 / 编辑保存 / 冲突另存 / 新建文件夹与文件 / 二进制退路。
 *
 * 真桥 + fixture 宿主根（`PI_WSL_HOST_ROOT`）与假发行版列表（`PI_WSL_DISTROS`），不依赖本机 WSL：
 *   1. 进 WSL 目录（开开关 → 发行版 → home/me/proj），点二进制文件看退路卡片：新标签页打开 / 下载
 *      打开 `/raw/.../blob.bin`，在文件夹中显示发的是 `wsl://` 路径，用默认程序打开带凭据 token。
 *   2. md 预览 → 编辑 → Ctrl+S 保存写回宿主 fixture；磁盘被外部改过后 409 冲突条 → 另存副本。
 *   3. html 预览（iframe 渲染 + 相对 css 生效）、图片直出、代码文本预览。
 *   4. xlsx 在表格浮窗里打开（格子来自 fixture，副标题是虚拟路径）。
 *   5. 「＋ 文件夹」「＋ 文件」建在 WSL 目录里，停在原地并高亮新行。
 *
 * Run: npm run build && node probes/wsl-io.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { freePort } from "../tools/free-port.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { buildXlsx } from "../bridge/tests/fixtures/make-xlsx.mjs";

const { chromium } = await loadPlaywright();

const PORT = await freePort();
const ROOT = path.join(REPO, ".scratch/wsl-io-probe");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const WORK = path.join(ROOT, "work");
const HOST = path.join(ROOT, "host");
const BASE = `http://127.0.0.1:${PORT}`;
const SID = "zz-wsl-io";
const DISTROS = "Ubuntu-24.04,docker-desktop,Debian 12,docker-desktop-data";
const PROJ_VIRTUAL = "wsl://Ubuntu-24.04/home/me/proj";

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, SESSIONS, WORK, HOST]) fs.mkdirSync(d, { recursive: true });
// D332：顶栏「文件管理器」按钮默认隐藏，探针在临时 state 里显式打开它。
fs.writeFileSync(path.join(STATE, "ui.json"), JSON.stringify({ chrome: { files: true } }));

const hostProj = path.join(HOST, "Ubuntu-24.04", "home", "me", "proj");
fs.mkdirSync(hostProj, { recursive: true });
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const NOTES_HOST = path.join(hostProj, "notes.md");
fs.writeFileSync(NOTES_HOST, "# WSL 笔记\n\n第一行。\n", "utf8");
fs.writeFileSync(
  path.join(hostProj, "page.html"),
  '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><h1>WSL 页面</h1></body></html>',
  "utf8",
);
fs.writeFileSync(path.join(hostProj, "style.css"), "body { background: rgb(1, 2, 3); }\n", "utf8");
fs.writeFileSync(path.join(hostProj, "shot.png"), PNG);
fs.writeFileSync(path.join(hostProj, "code.ts"), "export const answer = 42;\n", "utf8");
fs.writeFileSync(path.join(hostProj, "book.xlsx"), buildXlsx());
fs.writeFileSync(path.join(hostProj, "blob.bin"), Buffer.from([0x00, 0x01, 0x02, 0xff, 0x41, 0x42]));
fs.writeFileSync(
  path.join(hostProj, "legacy.xls"),
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]),
);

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
    message: { role: "user", content: [{ type: "text", text: "wsl io" }] },
  },
  { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name: "WSL 读写出口" },
];
fs.writeFileSync(path.join(sdir, `${SID}.jsonl`), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
fs.writeFileSync(path.join(WORK, "readme.txt"), "work\n", "utf8");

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
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  // WSL 开关开在 localStorage（#1165 已验开关本身；这里直接开，省一步点了才发的请求）。
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.evaluate(() => localStorage.setItem("pi.web.wsl", "1"));
  await page.reload({ waitUntil: "networkidle" });

  // 记录 /api/dirs 响应，等某次目录请求回来。
  const dirLog = [];
  page.on("response", (res) => {
    if (!res.url().includes("/api/dirs")) return;
    const rec = { url: res.url(), body: null };
    dirLog.push(rec);
    res
      .text()
      .then((t) => {
        try {
          rec.body = JSON.parse(t);
        } catch {
          /* ignore */
        }
      })
      .catch(() => {});
  });
  const waitDir = (pred, label, from = 0, ms = 10000) =>
    until(() => dirLog.slice(from).find((r) => r.body && pred(r)), ms, label);

  await until(async () => (await page.locator(".session-card[data-id]").count()) >= 1, 12000, "session card");
  await page.locator(".session-card[data-id]").first().click();
  await page.locator(".hint-tools button", { hasText: "文件" }).waitFor({ timeout: 15000 });

  // ---- 进入 WSL 目录 proj
  const m0 = dirLog.length;
  await page.locator('.topbar [data-act="files"]').click();
  await page.locator(".viewer-browse .dirpicker").waitFor({ timeout: 10000 });
  await waitDir((r) => r.body.path === path.join(WORK), "file manager starts at cwd", m0);
  const mRoot = dirLog.length;
  await page.locator(".viewer-browse .crumb.root").first().click();
  await waitDir((r) => r.body.path === "" && r.body.wslDistros, "computer page with wsl", mRoot);
  await until(async () => (await page.locator(".viewer-browse .wsl-row").count()) === 2, 8000, "distro rows");
  const mDistro = dirLog.length;
  await page.locator(".viewer-browse .wsl-row", { hasText: "Ubuntu-24.04" }).click();
  await waitDir((r) => r.body.path === "wsl://Ubuntu-24.04/", "wsl root", mDistro);
  const clickDir = async (name, want) => {
    const from = dirLog.length;
    const hit = waitDir((r) => r.body && r.body.path === want, `enter ${want}`, from);
    await page.locator(".viewer-browse .dir-row .nm", { hasText: name }).first().click();
    await hit;
    await sleep(150);
  };
  await clickDir("home", "wsl://Ubuntu-24.04/home");
  await clickDir("me", "wsl://Ubuntu-24.04/home/me");
  const mProj = dirLog.length;
  const projHit = waitDir((r) => r.body && r.body.path === PROJ_VIRTUAL, "enter proj", mProj);
  await page.locator(".viewer-browse .dir-row .nm", { hasText: "proj" }).first().click();
  await projHit;
  await until(async () => (await page.locator(".viewer-browse .file-row").count()) === 8, 8000, "proj files");
  const listed = await page.$$eval(".viewer-browse .file-row .nm", (els) =>
    els.map((e) => (e.textContent ?? "").trim()),
  );
  must(
    ["notes.md", "page.html", "style.css", "shot.png", "code.ts", "book.xlsx", "blob.bin", "legacy.xls"].every((n) =>
      listed.includes(n),
    ),
    `WSL proj 列出 fixture 文件（${listed.join(",")}）`,
  );
  log("1 enter wsl proj ok");

  const backToBrowse = async () => {
    await page.locator(".viewer-head .pane-seg button", { hasText: "浏览" }).click();
    await until(async () => (await page.locator(".viewer-browse .file-row").count()) >= 8, 8000, "browse list");
  };
  const clickFile = async (name) => {
    await page.locator(".viewer-browse .file-row .nm", { hasText: name }).first().click();
  };

  // ---- 2. 二进制文件退路（blob.bin：下载 / 在文件夹中显示；legacy.xls：加「用默认程序打开」）
  let revealBody = null;
  await page.route("**/api/reveal", async (route) => {
    revealBody = JSON.parse(route.request().postData() ?? "{}");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, message: "已打开" }),
    });
  });
  await clickFile("blob.bin");
  await page.locator(".viewer-body .viewer-msg", { hasText: "二进制文件" }).waitFor({ timeout: 10000 });
  const binText = (await page.locator(".viewer-body .viewer-msg").textContent()) ?? "";
  must(binText.includes("二进制文件"), `.bin 走二进制退路卡片（${binText}）`);
  const binBtns = await page.$$eval(".viewer-body .viewer-msg .btn", (els) =>
    els.map((e) => (e.textContent ?? "").trim()),
  );
  ok(binBtns.includes("新标签页打开 / 下载"), `二进制卡片有「新标签页打开 / 下载」（${binBtns.join(" / ")}）`);
  ok(binBtns.includes("在文件夹中显示"), `二进制卡片有「在文件夹中显示」（${binBtns.join(" / ")}）`);
  ok(!binBtns.includes("用默认程序打开"), "普通二进制不显示「用默认程序打开」");
  must(
    (await page.locator(".viewer-path").textContent()).includes(`wsl://Ubuntu-24.04/home/me/proj/blob.bin`),
    "预览副标题是虚拟路径",
  );
  // 在文件夹中显示：页面递的是虚拟路径（桥端再翻成宿主路径）
  await page.locator(".viewer-body .viewer-msg .btn", { hasText: "在文件夹中显示" }).click();
  await until(() => revealBody !== null, 5000, "reveal request");
  ok(revealBody?.path === "wsl://Ubuntu-24.04/home/me/proj/blob.bin", `reveal 递虚拟路径（${revealBody?.path}）`);
  await page.unroute("**/api/reveal");

  // 新标签页打开 / 下载：页面去请求 /raw/<token>/blob.bin（headless 下也可能落成下载，不弹页签）
  const rawHits = [];
  const onRawReq = (req) => {
    if (/\/raw\/[^/]+\/blob\.bin$/.test(req.url())) rawHits.push(req.url());
  };
  context.on("request", onRawReq);
  const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
  await page.locator(".viewer-body .viewer-msg .btn", { hasText: "新标签页打开 / 下载" }).click();
  const popup = await popupPromise;
  await until(() => rawHits.length > 0, 5000, "raw request for blob");
  ok(rawHits.length > 0, `「新标签页打开 / 下载」请求了 raw 地址（${rawHits[0]?.slice(0, 90)}）`);
  context.off("request", onRawReq);
  if (popup) await popup.close().catch(() => {});

  // legacy.xls：可交给默认程序打开（拦 /api/open 防止真弹桌面窗口）
  await backToBrowse();
  let openToken = "";
  await page.route("**/api/open", async (route) => {
    openToken = JSON.parse(route.request().postData() ?? "{}").token ?? "";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, message: "已交给默认程序" }),
    });
  });
  await clickFile("legacy.xls");
  await page
    .locator(".viewer-body .viewer-msg.workbook", { hasText: "这个格式这里不支持" })
    .waitFor({ timeout: 10000 });
  const legacyBtns = await page.$$eval(".viewer-body .viewer-msg .btn", (els) =>
    els.map((e) => (e.textContent ?? "").trim()),
  );
  ok(
    ["用默认程序打开", "新标签页打开 / 下载", "在文件夹中显示"].every((b) => legacyBtns.includes(b)),
    `xls 退路卡片三颗按钮都在（${legacyBtns.join(" / ")}）`,
  );
  await page.locator(".viewer-body .viewer-msg .btn", { hasText: "用默认程序打开" }).click();
  await until(() => openToken !== "", 5000, "open request");
  ok(openToken.length > 0, "「用默认程序打开」带着预览凭据 token 调 /api/open");
  await page.unroute("**/api/open");
  log("2 binary fallbacks ok");

  // ---- 3. md 预览 → 编辑 → Ctrl+S 保存写回宿主 fixture
  await backToBrowse();
  await clickFile("notes.md");
  await page.locator(".viewer-body .md-doc").waitFor({ timeout: 10000 });
  ok((await page.locator(".viewer-name").textContent())?.trim() === "notes.md", "预览文件名是 notes.md");
  const pathLine = (await page.locator(".viewer-path").textContent()) ?? "";
  ok(pathLine.includes("wsl://Ubuntu-24.04/home/me/proj/notes.md"), `预览路径是虚拟路径（${pathLine.slice(0, 80)}）`);
  ok(!pathLine.includes(HOST), "预览路径不泄漏宿主 fixture 路径");
  ok(((await page.locator(".viewer-body .md-doc").textContent()) ?? "").includes("第一行。"), "md 正文渲染出来");

  await page.locator(".viewer-head .pane-seg button", { hasText: "编辑" }).click();
  await page.locator(".viewer-body .ed-ta").waitFor({ timeout: 8000 });
  ok(
    (await page.locator(".ed-path").textContent())?.trim() === "wsl://Ubuntu-24.04/home/me/proj/notes.md",
    "编辑页路径条是虚拟路径",
  );
  must((await page.locator(".viewer-body .ed-ta").inputValue()).includes("第一行。"), "编辑框初值是磁盘内容");
  await page.locator(".viewer-body .ed-ta").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("浏览器里加的一行。\n");
  await page.keyboard.press("Control+s");
  await until(async () => (await page.locator(".ed-msg.ok").count()) === 1, 8000, "saved message");
  must(fs.readFileSync(NOTES_HOST, "utf8").includes("浏览器里加的一行。"), "Ctrl+S 把改动写回 WSL 宿主 fixture 文件");
  log("3 md preview + edit + save ok");

  // ---- 4. 磁盘被外部改过 → 409 冲突条 → 另存副本（写到宿主 fixture 同目录）
  fs.writeFileSync(NOTES_HOST, "# WSL 笔记\n\npi 在我编辑时改的。\n", "utf8");
  await page.locator(".viewer-body .ed-ta").click();
  await page.keyboard.type("我的版本。\n");
  await page.keyboard.press("Control+s");
  await page.locator(".ed-conflict").waitFor({ timeout: 8000 });
  const ways = await page.$$eval(".ed-conflict-row .btn", (els) => els.map((e) => (e.textContent ?? "").trim()));
  must(ways.length === 3 && ways.includes("另存副本"), `冲突条三条出路（${ways.join(" / ")}）`);
  await page.locator(".ed-conflict-row .btn", { hasText: "另存副本" }).click();
  const copyHost = path.join(hostProj, "notes.copy.md");
  await until(() => fs.existsSync(copyHost), 8000, "copy file on host fixture");
  must(fs.readFileSync(copyHost, "utf8").includes("我的版本。"), "副本写到宿主 fixture");
  must(fs.readFileSync(NOTES_HOST, "utf8").includes("pi 在我编辑时改的"), "原文件保持 pi 的版本");
  await until(
    async () => (await page.locator(".viewer-name").textContent())?.trim() === "notes.copy.md",
    8000,
    "viewer shows copy",
  );
  ok(
    ((await page.locator(".viewer-path").textContent()) ?? "").includes(
      "wsl://Ubuntu-24.04/home/me/proj/notes.copy.md",
    ),
    "另存后预览的副本路径仍是虚拟路径",
  );
  log("4 conflict → 另存副本 ok");

  // ---- 5. html 预览：iframe 渲染 + 相对 css 生效
  await backToBrowse();
  await clickFile("page.html");
  await page.locator(".viewer-frame").waitFor({ timeout: 10000 });
  await until(
    async () => {
      const frame = page.frames().find((f) => f.url().includes("/raw/") && f.url().endsWith("/page.html"));
      if (!frame) return false;
      try {
        return await frame.evaluate(
          () =>
            document.querySelector("h1")?.textContent === "WSL 页面" &&
            getComputedStyle(document.body).backgroundColor === "rgb(1, 2, 3)",
        );
      } catch {
        return false;
      }
    },
    10000,
    "html frame rendered with relative css",
  );
  const htmlFrame = page.frames().find((f) => f.url().includes("/raw/") && f.url().endsWith("/page.html"));
  const bg = await htmlFrame.evaluate(() => getComputedStyle(document.body).backgroundColor);
  ok(bg === "rgb(1, 2, 3)", `html 相对资源 style.css 生效（body 背景 ${bg}）`);
  log("5 html preview + relative asset ok");

  // ---- 6. 图片直出 / 代码预览
  await backToBrowse();
  await clickFile("shot.png");
  await page.locator(".viewer-img").waitFor({ timeout: 10000 });
  await until(
    () => page.locator(".viewer-img").evaluate((el) => el.complete && el.naturalWidth > 0),
    8000,
    "image decoded",
  );
  ok(true, "WSL 图片在预览里解码出来");
  await backToBrowse();
  await clickFile("code.ts");
  await until(
    async () => ((await page.locator(".viewer-body").textContent()) ?? "").includes("export const answer = 42"),
    10000,
    "code text",
  );
  ok(true, "WSL 代码文件文本预览出来");
  log("6 image + code ok");

  // ---- 7. xlsx 在表格浮窗里打开（格子来自 fixture，副标题是虚拟路径）
  await backToBrowse();
  await clickFile("book.xlsx");
  await page.locator(".sd").waitFor({ timeout: 15000 });
  await page.locator('.sd-cell[data-r="0"][data-c="0"]').first().waitFor({ timeout: 15000 });
  ok((await page.locator(".sd-name").textContent())?.trim() === "book.xlsx", "表格浮窗标题是 book.xlsx");
  const sdPath = (await page.locator(".sd-path").textContent()) ?? "";
  ok(sdPath.includes("wsl://Ubuntu-24.04/home/me/proj/book.xlsx"), `表格浮窗副标题是虚拟路径（${sdPath}）`);
  const cell = (await page.locator('.sd-cell[data-r="0"][data-c="0"]').first().textContent())?.trim() ?? "";
  ok(cell === "地区", `表格格子来自 WSL fixture（A1=${cell}）`);
  await page.locator(".sd .sd-close").first().click();

  // ---- 8. 在 WSL 目录下「＋ 文件夹」「＋ 文件」建在宿主 fixture，停在原地并高亮新行
  const mBack = dirLog.length;
  await page.locator('.topbar [data-act="files"]').click();
  await page.locator(".viewer-browse .dirpicker").waitFor({ timeout: 10000 });
  // 文件管理器重开落在记住的目录（pi.fsDir 是 wsl://…/proj）；没记住就从 WSL 根一路点回来。
  const reopened = await waitDir((r) => r.body.path === PROJ_VIRTUAL, "reopen at wsl proj", mBack, 4000).catch(
    () => null,
  );
  if (!reopened) {
    await page.locator(".viewer-browse .crumb.root").first().click();
    await waitDir((r) => r.body.path === "" && r.body.wslDistros, "computer page again");
    await page.locator(".viewer-browse .wsl-row", { hasText: "Ubuntu-24.04" }).click();
    await until(async () => (await page.locator(".viewer-browse .dir-row").count()) >= 2, 8000, "wsl root");
    await clickDir("home", "wsl://Ubuntu-24.04/home");
    await clickDir("me", "wsl://Ubuntu-24.04/home/me");
    await clickDir("proj", PROJ_VIRTUAL);
  }
  await until(async () => await page.locator(".viewer-browse .dir-mk-dir").isVisible(), 8000, "mkdir button visible");
  const mDir = dirLog.length;
  await page.locator(".viewer-browse .dir-mk-dir").click();
  const mkInput = page.locator(".viewer-browse .dir-mkrow input");
  await mkInput.waitFor({ timeout: 5000 });
  await mkInput.fill("新目录");
  const refreshDir = waitDir((r) => r.body && r.body.path === PROJ_VIRTUAL, "list after mkdir", mDir);
  await page.locator(".viewer-browse .dir-mkrow .btn.primary", { hasText: "创建" }).click();
  await refreshDir;
  await until(() => fs.existsSync(path.join(hostProj, "新目录")), 8000, "new folder on host fixture");
  await until(
    async () =>
      (await page.locator(".viewer-browse .dir-row.hit .nm").allTextContents()).some((t) => t.trim() === "新目录"),
    8000,
    "new folder highlighted in place",
  );
  ok(
    ((await page.locator(".viewer-browse .dir-path").textContent()) ?? "").includes("proj"),
    "建完仍停在 WSL proj 目录",
  );
  ok(fs.statSync(path.join(hostProj, "新目录")).isDirectory(), "新文件夹落在 WSL 宿主 fixture");

  const mFile = dirLog.length;
  await page.locator(".viewer-browse .dir-mk-file").click();
  await mkInput.waitFor({ timeout: 5000 });
  await mkInput.fill("新文件.txt");
  const refreshFile = waitDir((r) => r.body && r.body.path === PROJ_VIRTUAL, "list after mkfile", mFile);
  await page.locator(".viewer-browse .dir-mkrow .btn.primary", { hasText: "创建" }).click();
  await refreshFile;
  await until(() => fs.existsSync(path.join(hostProj, "新文件.txt")), 8000, "new file on host fixture");
  await until(
    async () =>
      (await page.locator(".viewer-browse .file-row.hit .nm").allTextContents()).some((t) => t.trim() === "新文件.txt"),
    8000,
    "new file highlighted in place",
  );
  ok(fs.statSync(path.join(hostProj, "新文件.txt")).size === 0, "新文件是 0 字节且落在 WSL 宿主 fixture");
  ok(
    dirLog.slice(mFile).every((r) => r.body?.path !== "wsl://Ubuntu-24.04/home/me/proj/新文件.txt"),
    "建文件不替你进入/打开它（停在原目录）",
  );
  log("8 mkdir / mkfile in wsl ok");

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
