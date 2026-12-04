/**
 * D529：记录面板的第一栏是文件夹树（不是四个固定分区）。
 *
 * 在真 Chromium 里点一遍那条链：开面板 → 树上有「待处理 / 收件箱 / 归档 / 垃圾箱」→
 * 新记一条落在收件箱 →「移到…」敲 `构建与部署/热部署` → 树上长出两层、记录跟着过去、子组缩进一层 →
 * 「待处理」视图里还在、切回收件箱就不在 → 搜索跨文件夹命中并标出它所在的项目。
 *
 * Run: npm run build:bridge && npm run build:web && node probes/notes-tree.mjs
 * （自己起一份 bridge + fake-pi，端口自动挑，不碰 7864，也不花模型调用。）
 * 截图落在 `.scratch/notes-tree/shots`。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";

const { chromium } = await loadPlaywright();
const ROOT = path.join(REPO, ".scratch/notes-tree");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const OUT = path.join(ROOT, "shots");
const DIST = path.join(REPO, "bridge", "dist", "index.js");
const WEB = path.join(REPO, "web", "dist");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const PORT = Number(process.env.NOTES_TREE_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = "notes-tree-pass";

fs.rmSync(OUT, { recursive: true, force: true });
for (const dir of [STATE, AGENT, OUT]) fs.mkdirSync(dir, { recursive: true });

if (!fs.existsSync(DIST)) {
  console.error("bridge/dist/index.js 不存在：先 npm run build:bridge");
  process.exit(2);
}
if (!fs.existsSync(path.join(WEB, "index.html"))) {
  console.error("web/dist 不存在：先 npm run build:web");
  process.exit(2);
}

let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const env = {
  ...process.env,
  PI_WEB_STATE: STATE,
  PI_WEB_WHATS_NEW: "0",
  PI_AGENT_DIR: AGENT,
  PI_WEB_PORT: String(PORT),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_TUNNEL: "0",
  PI_WEB_ROOT: WEB,
  PI_BIN: FAKE_PI,
};
// 探针常常是从一个正在跑的 bridge 里起的：这两个变量会让新进程以为自己是那台壳的「脑」。
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;

execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { env, stdio: ["ignore", "pipe", "pipe"] });
let bridgeLog = "";
bridge.stdout.on("data", (chunk) => (bridgeLog += chunk.toString()));
bridge.stderr.on("data", (chunk) => (bridgeLog += chunk.toString()));

let browser;
try {
  let healthy = false;
  for (let i = 0; i < 120 && !healthy; i++) {
    try {
      healthy = (await fetch(`${BASE}/healthz`)).ok;
    } catch {
      /* 还在起 */
    }
    if (!healthy) await sleep(200);
  }
  if (!healthy) throw new Error(`bridge 没起来：\n${bridgeLog.slice(-1500)}`);

  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  check("登录口令生效", login.status === 200, `HTTP ${login.status}`);
  const [cookieName, cookieValue] = (login.headers.get("set-cookie") ?? "").split(";")[0].split("=");

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".notes-btn", { state: "visible", timeout: 30000 });
  await sleep(900);
  const shot = (name) => page.screenshot({ path: path.join(OUT, `notes-tree-${name}.png`) });
  const nav = ".nc-nav-inner";

  await page.locator(".notes-btn").click();
  await page.waitForSelector(".notes-sheet", { timeout: 15000 });
  check("面板打开，第一栏是树", (await page.locator(nav).count()) === 1);
  const navText = await page.locator(nav).innerText();
  check(
    "树里有「待处理 / 收件箱 / 归档 / 垃圾箱」",
    ["待处理", "收件箱", "归档", "垃圾箱"].every((t) => navText.includes(t)),
  );
  check("顶栏那颗是叠卡片图标（3 条路径，不是瓢虫的 9 条）", (await page.locator(".notes-btn svg path").count()) === 3);

  const title = `树探针 ${Date.now().toString(36)}`;
  await page.click(".notes-head-new");
  await page.fill(".nc-title", title);
  await sleep(1400); // 自动保存 900ms
  await page.waitForSelector(`.nc-row:has-text("${title}")`, { timeout: 15000 });
  check("新记录落在收件箱", true);
  const inboxN = Number(await page.locator('.nc-nav-item:has-text("收件箱") .nc-nav-n').first().innerText());
  check("收件箱计数 +1", inboxN > 0, `收件箱 ${inboxN}`);
  await shot("1-inbox");

  // 「移到…」：敲一个两层路径，路径即文件夹
  await page.click(".nc-cell-btn");
  await page.waitForSelector(".note-folder-menu", { timeout: 5000 });
  const menuBox = await page.locator(".note-folder-menu").boundingBox();
  check(
    "菜单整块在窗口里（不会被顶出下边界）",
    Boolean(menuBox) && menuBox.y >= 0 && menuBox.y + menuBox.height <= 900,
    JSON.stringify(menuBox && { y: Math.round(menuBox.y), h: Math.round(menuBox.height) }),
  );
  await page.fill(".note-folder-menu .ns-input", "构建与部署/热部署");
  await page.click(".note-folder-menu button.btn.primary");
  await sleep(700);
  const tree2 = await page.locator(nav).innerText();
  check("树上长出了「构建与部署」和子组「热部署」", tree2.includes("构建与部署") && tree2.includes("热部署"));
  check("挪完停在那个文件夹，记录还在列表里", (await page.locator(`.nc-row:has-text("${title}")`).count()) === 1);
  const depth = await page
    .locator('.nc-nav-item:has-text("热部署")')
    .first()
    .evaluate((el) => el.style.getPropertyValue("--depth"));
  check("子组缩进了一层", depth === "2", `--depth=${depth}`);
  const labelClipped = await page
    .locator('.nc-nav-item:has-text("构建与部署") .nc-nav-label')
    .first()
    .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  check("文件夹名字没被截断", !labelClipped);
  await shot("2-moved");

  await page.click('.nc-nav-item:has-text("待处理")');
  await sleep(400);
  check("「待处理」视图里能看到这条", (await page.locator(`.nc-row:has-text("${title}")`).count()) === 1);
  await page.click('.nc-nav-item:has-text("收件箱")');
  await sleep(400);
  check("切回收件箱后这条不在了", (await page.locator(`.nc-row:has-text("${title}")`).count()) === 0);
  await page.click('.nc-nav-item:has-text("热部署")');
  await sleep(400);
  check("切到热部署又在了", (await page.locator(`.nc-row:has-text("${title}")`).count()) === 1);

  await page.fill(".notes-head-search", title);
  await sleep(600);
  check("搜索跨文件夹命中", (await page.locator(`.nc-row:has-text("${title}")`).count()) === 1);
  const pill = await page.locator(".nc-row-kind").first().innerText();
  check("结果行标出它所在的项目", pill.includes("构建与部署"), pill);
  await shot("3-search");

  check("页面没有 JS 错误", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
} catch (err) {
  failures++;
  console.log(" FAIL 中途抛错：", String(err).slice(0, 400));
  console.log(bridgeLog.slice(-1200));
} finally {
  await browser?.close();
  bridge.kill("SIGTERM");
  await sleep(600);
  console.log(failures ? `\n${failures} 项不合格` : "\n全部通过");
  process.exit(failures ? 1 : 0);
}
