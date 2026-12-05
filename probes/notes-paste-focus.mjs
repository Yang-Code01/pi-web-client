/**
 * 记录面板：失焦后粘贴截图，图跑进了主会话的待发图片（2026-12-05 用户报的 bug）。
 *
 * 复现路径（用户原话）：打开记录面板 → 在正文里写点东西 → 鼠标点到别处让正文失焦 →
 * Ctrl+V 粘一张图。期望：图挂到这条记录上；实际：图进了背后主会话的「待发图片」徽标。
 *
 * 根因形状：`App.onPaste()` 是挂在 window 上的全局粘贴（焦点在哪都收图），它只认
 * `.modal` / 随手问 / 记录面板里的 contenteditable。记录面板是 `.sheet-back` 不是 `.modal`，
 * 正文一失焦，`ev.target` 就是 `body` —— 全局 handler 当成聊天区粘贴，`addImages()` 收下。
 *
 * 这里用隔离 bridge + fake-pi + 真 Chromium 复现，断言用户看到的两件事：
 *   1. 主会话待发图片徽标不出现（红：出现「+1 图」）；
 *   2. 记录编辑器的截图区多一张待保存图（红：0 张）。
 *
 * 跑：npm run build:bridge && npm run build:web && node probes/notes-paste-focus.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";
import { WebSocket } from "ws";

const { chromium } = await loadPlaywright();
const ROOT = path.join(REPO, ".scratch/notes-paste-focus");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const DIST = path.join(REPO, "bridge", "dist", "index.js");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const PORT = Number(process.env.NOTES_PASTE_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = "notes-paste-focus-pass";

fs.rmSync(ROOT, { recursive: true, force: true });
for (const dir of [STATE, AGENT]) fs.mkdirSync(dir, { recursive: true });

let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(DIST)) {
  console.error("bridge/dist/index.js 不存在：先 npm run build:bridge");
  process.exit(2);
}
if (!fs.existsSync(path.join(REPO, "web", "dist", "index.html"))) {
  console.error("web/dist 不存在：先 npm run build:web");
  process.exit(2);
}

const env = {
  ...process.env,
  PI_WEB_STATE: STATE,
  PI_WEB_WHATS_NEW: "0",
  PI_AGENT_DIR: AGENT,
  PI_WEB_PORT: String(PORT),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_TUNNEL: "0",
  PI_WEB_ROOT: path.join(REPO, "web", "dist"),
  PI_BIN: FAKE_PI,
};
// 从正在跑的 bridge 里起探针时，这两个变量会让新进程连回宿主壳而不是自己起一份。
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;

execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { env, stdio: ["ignore", "pipe", "pipe"] });
let bridgeLog = "";
bridge.stdout.on("data", (chunk) => (bridgeLog += chunk.toString()));
bridge.stderr.on("data", (chunk) => (bridgeLog += chunk.toString()));

let browser;
let socket;
try {
  let healthy = false;
  for (let i = 0; i < 100 && !healthy; i++) {
    try {
      healthy = (await fetch(`${BASE}/healthz`)).ok;
    } catch {
      /* 还在起 */
    }
    if (!healthy) await sleep(200);
  }
  if (!healthy) throw new Error(`bridge 没起来：\n${bridgeLog.slice(-2000)}`);

  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  const [cookieName, cookieValue] = (login.headers.get("set-cookie") ?? "").split(";")[0].split("=");

  // 一定要有当前会话：没有会话时 App.onPaste 在 `!this.currentId` 就 return 了，bug 根本走不到。
  socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: `${cookieName}=${cookieValue}` } });
  const frames = [];
  socket.on("message", (chunk) => frames.push(JSON.parse(chunk.toString())));
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  socket.send(JSON.stringify({ type: "create", cwd: REPO, name: "notes-paste-focus" }));
  let sessionId = null;
  for (let i = 0; i < 100 && !sessionId; i++) {
    sessionId = frames.find((frame) => frame.type === "session" && frame.state?.id)?.state.id ?? null;
    if (!sessionId) await sleep(100);
  }
  check("先开一个会话（bug 只在有当前会话时出现）", Boolean(sessionId));
  if (!sessionId) throw new Error("会话没建起来");

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`${BASE}/#/s/${sessionId}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".composer-input textarea", { timeout: 20000 });

  // ---- 1. 打开记录面板，在正文里写一句，然后把焦点点走
  await page.click('[data-act="notes"]');
  await page.waitForSelector(".notes-sheet", { timeout: 5000 });
  await page.click(".nc-body");
  await page.keyboard.type("失焦后粘贴截图的归属");
  await page.click(".nc-doc-head"); // 普通 div，点完 activeElement 回到 body
  const focused = await page.evaluate(() => ({
    tag: document.activeElement?.tagName ?? "",
    cls: typeof document.activeElement?.className === "string" ? document.activeElement.className : "",
  }));
  check("正文已经失焦（用户报的那一步）", !focused.cls.includes("nc-body"), `${focused.tag}.${focused.cls}`);

  // ---- 2. 在「没有输入框有焦点」的状态下粘一张图（用户报的那一步）
  const pasteImage = async (selector = null) => {
    await page.evaluate(async (sel) => {
      const dt = new DataTransfer();
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 200;
      const g = canvas.getContext("2d");
      g.fillStyle = "#c0392b";
      g.fillRect(0, 0, 320, 200);
      const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
      dt.items.add(new File([blob], "shot.png", { type: "image/png" }));
      const target = sel ? document.querySelector(sel) : (document.activeElement ?? document.body);
      const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      target.dispatchEvent(ev);
    }, selector);
    await sleep(500);
  };
  const dropDir = path.join(ROOT, "drops");
  fs.mkdirSync(dropDir, { recursive: true });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const dropA = path.join(dropDir, "drop-a.png");
  const dropB = path.join(dropDir, "drop-b.png");
  fs.writeFileSync(dropA, png);
  fs.writeFileSync(dropB, png);

  /**
   * 真拖拽：走 CDP 的 Input.dispatchDragEvent，浏览器会自己走 dragenter → dragover → drop。
   * 页面没在 dragover 上 preventDefault 时 drop 根本不会派发 —— 这才是用户拖动文件走的那条路，
   * 合成 DragEvent("drop") 绕过了这条规则，验不出 dragover 的门槛。
   */
  const dropFile = async (cdpSession, targetPage, selector, filePath) => {
    const box = await targetPage.locator(selector).boundingBox();
    if (!box) throw new Error(`drop 目标不在页面上：${selector}`);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const data = { items: [], files: [filePath], dragOperationsMask: 1 };
    await cdpSession.send("Input.dispatchDragEvent", { type: "dragEnter", x, y, data });
    await cdpSession.send("Input.dispatchDragEvent", { type: "dragOver", x, y, data });
    await cdpSession.send("Input.dispatchDragEvent", { type: "drop", x, y, data });
    await sleep(600);
  };
  const readState = () =>
    page.evaluate(() => ({
      chatBadge: document.querySelector(".composer .image-badge")?.textContent?.trim() ?? null,
      noteShots: document.querySelectorAll(".nc-shots .nc-shot img").length,
      hint: document.querySelector(".notes-hint")?.textContent?.trim() ?? "",
    }));

  await pasteImage();
  const state = await readState();

  // 用户看到的两件事：图没进记录（红）、图进了主会话（红）。
  check("图挂到这条记录上（截图区多一张待保存图）", state.noteShots === 1, `nc-shots=${state.noteShots}`);
  check(
    "主会话的待发图片徽标不出现",
    state.chatBadge === null,
    `badge=${state.chatBadge ?? "(无)"} hint=${state.hint}`,
  );

  // ---- 3. 焦点在正文里再粘一张：编辑器自己接走，App 的兜底不能再收一遍（不能变成两张）
  await page.click(".nc-body");
  await pasteImage();
  const focusedPaste = await readState();
  check(
    "正文有焦点时粘贴只收一张、不进主会话",
    focusedPaste.noteShots === 2 && focusedPaste.chatBadge === null,
    `nc-shots=${focusedPaste.noteShots} badge=${focusedPaste.chatBadge ?? "(无)"}`,
  );

  // ---- 4. 把文件拖到面板空白处 / 「＋图」tile：都归记录，且不重收
  const cdp = await context.newCDPSession(page);
  await dropFile(cdp, page, ".nc-doc-head", dropA);
  const dropped = await readState();
  check(
    "拖到面板空白处：图归记录、不进主会话",
    dropped.noteShots === 3 && dropped.chatBadge === null,
    `nc-shots=${dropped.noteShots} badge=${dropped.chatBadge ?? "(无)"}`,
  );
  await dropFile(cdp, page, ".nc-add-shot", dropB);
  const droppedTile = await readState();
  check(
    "拖到「＋图」tile：只收一张（tile 与全局 handler 不重复收）",
    droppedTile.noteShots === 4 && droppedTile.chatBadge === null,
    `nc-shots=${droppedTile.noteShots} badge=${droppedTile.chatBadge ?? "(无)"}`,
  );

  // ---- 5. 没有当前会话也要能拖进面板（openNotes 不要求 currentId，dragover 不能被会话门槛挡住）
  const page2 = await context.newPage();
  const page2Errors = [];
  page2.on("pageerror", (error) => page2Errors.push(error.message));
  await page2.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page2.waitForSelector('[data-act="notes"]', { timeout: 20000 });
  await page2.click('[data-act="notes"]');
  await page2.waitForSelector(".notes-sheet .nc-items .nc-row", { timeout: 8000 });
  // 没有会话时面板读的是全局那份（上一个页签存下的同一条记录）：先选中它。不选中时
  // attachFiles 按「先选一条记录再贴图」拒收，验不到 dragover 门槛；另外要等列表与正文
  // 都画完再数，否则数到的是加载中的 0，判定会假绿假红都随机。
  await page2.locator(".nc-items .nc-row", { hasText: "失焦后粘贴截图的归属" }).first().click();
  await page2.waitForSelector(".nc-shots .nc-shot img", { timeout: 5000 });
  const cdp2 = await context.newCDPSession(page2);
  const readShots2 = () => page2.evaluate(() => document.querySelectorAll(".nc-shots .nc-shot img").length);
  const beforeDrop = await readShots2();
  await dropFile(cdp2, page2, ".nc-doc-head", dropA);
  const afterDrop = await readShots2();
  check(
    "没有会话时拖进面板也收得下（dragover 放行）",
    afterDrop === beforeDrop + 1,
    `nc-shots=${beforeDrop} → ${afterDrop}`,
  );

  check(
    "页面没有 JS 异常",
    pageErrors.length === 0 && page2Errors.length === 0,
    [...pageErrors, ...page2Errors].join(" | "),
  );
} finally {
  try {
    socket?.close();
  } catch {
    /* gone */
  }
  try {
    await browser?.close();
  } catch {
    /* gone */
  }
  try {
    bridge.kill();
  } catch {
    /* gone */
  }
}

console.log(failures ? `\n${failures} 项失败` : "\n全部通过");
process.exit(failures ? 1 : 0);
