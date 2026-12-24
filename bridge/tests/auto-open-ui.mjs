/**
 * 待答自动呼出（#1115 / #1120 T4）Playwright UI 测试：
 * 真 Chromium（locale zh-CN）+ 隔离真桥 + fake-pi，覆盖深链变体 A 解释弹窗按钮与设置变体 D 卡片。
 *
 * 桥端 `openPage` / `focusWindow` 通过 `PI_WEB_AUTO_OPEN_TEST_LOG` 记入 JSONL（绝不弹真实窗口）。
 * 无 Playwright / Chromium 或 `web/dist` 未构建时打印 SKIP 并以 0 退出（CI 门禁安全）。
 *
 *   npm run build:web && npm run build:bridge && node bridge/tests/auto-open-ui.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { loadPlaywright } from "../../tools/playwright.mjs";
import { freePort } from "../../tools/free-port.mjs";

const DIST = path.join(REPO, "bridge", "dist", "index.js");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const WEB_DIST = path.join(REPO, "web", "dist");

if (!fs.existsSync(path.join(WEB_DIST, "index.html"))) {
  console.log("  --   SKIP auto-open UI：web/dist 尚未构建（先 npm run build 可启用）");
  process.exit(0);
}
if (!fs.existsSync(DIST)) {
  console.log("  --   SKIP auto-open UI：bridge/dist 尚未构建（先 npm run build:bridge 可启用）");
  process.exit(0);
}

let chromium;
try {
  ({ chromium } = await loadPlaywright());
} catch (err) {
  console.log(`  --   SKIP auto-open UI：无可用 Playwright/Chromium（${String(err?.message ?? err).split("\n")[0]}）`);
  process.exit(0);
}

const PORT = Number(process.env.AUTO_OPEN_UI_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(REPO, ".scratch", "auto-open-ui");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const PI_LOG = path.join(ROOT, "fake-pi.jsonl");
const AO_LOG = path.join(ROOT, "auto-open-actions.jsonl");
const AO_CTRL = path.join(ROOT, "auto-open-control.json");
const SESSION_NAME = "自动呼出UI会话";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_")));
let failed = 0;
function check(ok, name, detail = "") {
  if (ok) console.log(`  ok   ${name}${detail ? ` — ${detail}` : ""}`);
  else {
    failed += 1;
    console.error(` FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  let lastErr = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      lastErr = err;
    }
    await sleep(60);
  }
  throw new Error(`timeout waiting for ${what}${lastErr ? ` (${lastErr.message ?? lastErr})` : ""}`);
}

async function getAutoOpenState(ws, seen, mark) {
  ws.send(JSON.stringify({ type: "auto.open.get" }));
  return until(() => seen.slice(mark).find((m) => m.type === "auto.open.state"), 5000, "auto.open.state snapshot");
}

let bridge = null;
let bridgeLog = "";
let cookie = "";
let driver = null;
let driverSeen = [];
let browser = null;

async function startBridge() {
  const env = {
    ...cleanEnv(),
    PI_WEB_STATE: STATE,
    PI_WEB_PORT: String(PORT),
    PI_WEB_HOST: "127.0.0.1",
    PI_WEB_TUNNEL: "0",
    PI_WEB_WHATS_NEW: "0",
    PI_PEER: "0",
    PI_WEB_ROOT: WEB_DIST,
    PI_AGENT_DIR: AGENT,
    PI_BIN: FAKE_PI,
    FAKE_PI_LOG: PI_LOG,
    PI_WEB_AUTO_OPEN_TEST_LOG: AO_LOG,
    PI_WEB_AUTO_OPEN_TEST_CONTROL: AO_CTRL,
  };
  bridge = spawn(process.execPath, [DIST], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
  bridge.stdout.on("data", (b) => (bridgeLog += b.toString()));
  bridge.stderr.on("data", (b) => (bridgeLog += b.toString()));
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");

  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 10000, "passphrase");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  driverSeen = [];
  driver = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } });
  driver.on("message", (buf) => driverSeen.push(JSON.parse(buf.toString())));
  await new Promise((resolve, reject) => {
    driver.once("open", resolve);
    driver.once("error", reject);
  });
  await until(() => driverSeen.some((m) => m.type === "hello"), 10000, "driver hello");
}

async function openDeepLink(itemId, sessionId) {
  const page = await browserCtx.newPage();
  await page.goto(`${BASE}/?autoOpen=${encodeURIComponent(itemId)}#/s/${encodeURIComponent(sessionId)}`);
  return page;
}

let browserCtx = null;

try {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(STATE, { recursive: true });
  fs.mkdirSync(AGENT, { recursive: true });
  fs.writeFileSync(AO_CTRL, JSON.stringify({ focusResult: true, focusDelayMs: 0 }));

  await startBridge();
  browser = await chromium.launch();
  browserCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
  const [ckName, ckValue] = cookie.split("=");
  await browserCtx.addCookies([{ name: ckName ?? "", value: ckValue ?? "", domain: "127.0.0.1", path: "/" }]);

  // 每个审批造一条新会话：fake-pi 的 SILENT ask 会一直挂着不结束（running=true 时新 prompt 只作 steer）。
  const makeApproval = async (nameSuffix) => {
    const markCreate = driverSeen.length;
    const name = `${SESSION_NAME}${nameSuffix}`;
    driver.send(JSON.stringify({ type: "create", cwd: ROOT, name }));
    const createFrame = await until(
      () => driverSeen.slice(markCreate).find((m) => m.type === "session" && m.state?.name === name),
      15000,
      `session created ${name}`,
    );
    const sid = createFrame.sessionId ?? createFrame.state?.id;
    const mark = driverSeen.length;
    driver.send(JSON.stringify({ type: "prompt", sessionId: sid, text: "APPROVAL" }));
    const frame = await until(
      () => driverSeen.slice(mark).find((m) => m.type === "approval.add" && m.sessionId === sid),
      15000,
      "approval.add",
    );
    return { sessionId: sid, itemId: frame.approval?.id, name };
  };

  console.log("1. 深链落地：切会话、抹 query、变体 A 弹窗与「知道了」");
  const t1 = await makeApproval("1");
  const page = await openDeepLink(t1.itemId, t1.sessionId);
  await page.waitForSelector(".ao-box", { state: "visible", timeout: 15000 });
  check(
    !page.url().includes("autoOpen=") && page.url().includes(`#/s/${t1.sessionId}`),
    "深链抹掉 ?autoOpen= 且 hash 保留 #/s/<id>",
    page.url(),
  );
  const boxText = await page.locator(".ao-box").innerText();
  check(boxText.includes("为什么自动打开了这个页面？") && boxText.includes(t1.name), "变体 A 解释弹窗标题与会话名正确");
  await page.locator(".ao-primary").click();
  await page.waitForSelector(".ao-box", { state: "detached", timeout: 5000 });
  let st = await getAutoOpenState(driver, driverSeen, driverSeen.length);
  check(
    st.enabled === false && st.explainNever === false && st.explainMutedDay === null,
    "「知道了，去处理」不改任何配置（默认 enabled=false）",
  );

  console.log("2. 「今日不再提示」与「以后不再提示」写 B 层配置");
  await page.close();
  const t2 = await makeApproval("2");
  const page2 = await openDeepLink(t2.itemId, t2.sessionId);
  await page2.waitForSelector(".ao-box", { state: "visible", timeout: 15000 });
  await page2.getByRole("button", { name: "今日不再提示", exact: true }).click();
  await page2.waitForSelector(".ao-box", { state: "detached", timeout: 5000 });
  st = await getAutoOpenState(driver, driverSeen, driverSeen.length);
  check(st.explainMutedDay === st.today && st.explainNever === false, "「今日不再提示」把 explainMutedDay 写成今天");

  // 用 WS 清掉今日暂停再弹一次深链，测「以后不再提示」
  driver.send(JSON.stringify({ type: "auto.open.set", action: "explain-resume-today" }));
  await until(
    () => driverSeen.filter((m) => m.type === "auto.open.state").at(-1)?.explainMutedDay === null,
    5000,
    "explainMutedDay cleared",
  );
  const t3 = await makeApproval("3");
  await page2.goto(`${BASE}/?autoOpen=${encodeURIComponent(t3.itemId)}#/s/${encodeURIComponent(t3.sessionId)}`);
  await page2.waitForSelector(".ao-box", { state: "visible", timeout: 15000 });
  await page2.getByRole("button", { name: "以后不再提示", exact: true }).click();
  await page2.waitForSelector(".ao-box", { state: "detached", timeout: 5000 });
  st = await getAutoOpenState(driver, driverSeen, driverSeen.length);
  check(st.explainNever === true, "「以后不再提示」把 explainNever 写成 true");

  console.log("3. 设置 → 外观 → 对话：变体 D 卡片开关与恢复按钮");
  driver.send(JSON.stringify({ type: "auto.open.set", action: "explain-reset" }));
  await page2.bringToFront();
  await page2.locator("button.set-btn[data-act='look']").click();
  await page2.waitForSelector(".display-sheet", { state: "visible", timeout: 10000 });
  await page2.locator(".display-sheet .st-tabs__btn[data-tab='look']").click();
  await page2.locator(".display-sheet .st-nav__item[data-sec='chat']").click();

  const panelSel = ".set-sub[data-sec='chat'] > .settings-panel .ao-settings";
  await page2.waitForSelector(panelSel, { state: "visible", timeout: 10000 });
  const panelText = await page2.locator(panelSel).innerText();
  check(
    panelText.includes("待答自动呼出") && panelText.includes("当没有本机页面正被看着时"),
    "变体 D 卡片挂在 chat settings-panel 且说明文案正确",
  );
  const initChecked = await page2.locator(`${panelSel} [data-ao-row='enabled'] input[type='checkbox']`).isChecked();
  const initSub = await page2.locator(`${panelSel} [data-ao-row='enabled'] .ao-set-sub`).innerText();
  check(!initChecked && initSub === "已永久关闭。", "默认打开设置面板时开关为关闭态");

  // 条件行副行文案三态校验（设置 D 文案对齐）
  driver.send(JSON.stringify({ type: "auto.open.set", enabled: true, action: "mute-today" }));
  await until(
    () => driverSeen.filter((m) => m.type === "auto.open.state").at(-1)?.mutedDay !== null,
    5000,
    "mutedDay set",
  );
  await until(
    async () =>
      (await page2.locator(`${panelSel} [data-ao-row='enabled'] .ao-set-sub`).innerText()) ===
      "今日临时关闭中：今天不会自动呼出。",
    5000,
    "statusLine muted today",
  );
  driver.send(JSON.stringify({ type: "auto.open.set", enabled: false }));
  await until(
    async () =>
      (await page2.locator(`${panelSel} [data-ao-row='enabled'] .ao-set-sub`).innerText()) ===
      "已永久关闭；今日临时关闭也同时生效中。",
    5000,
    "statusLine enabled=false & muted",
  );
  driver.send(JSON.stringify({ type: "auto.open.set", action: "resume-today" }));
  await until(
    async () => (await page2.locator(`${panelSel} [data-ao-row='enabled'] .ao-set-sub`).innerText()) === "已永久关闭。",
    5000,
    "statusLine enabled=false only",
  );
  check(true, "设置 D 副行：今日临时关闭 / 永久+临时叠加 / 仅永久关闭三态文案正确");
  driver.send(JSON.stringify({ type: "auto.open.set", enabled: true, action: "explain-reset" }));
  await until(
    () => {
      const last = driverSeen.filter((m) => m.type === "auto.open.state").at(-1);
      return last?.enabled === true && !last?.mutedDay;
    },
    5000,
    "reset A layer",
  );

  // 开关 1：enabled true -> false -> true
  const sw1 = page2.locator(`${panelSel} [data-ao-row='enabled'] .st-switch`);
  await sw1.click();
  st = await until(
    async () => {
      const s = await getAutoOpenState(driver, driverSeen, driverSeen.length);
      return s.enabled === false ? s : null;
    },
    5000,
    "enabled false",
  );
  check(
    st.enabled === false &&
      (await page2.locator(`${panelSel} [data-ao-row='enabled'] .ao-set-sub`).innerText()) === "已永久关闭。",
    "行 1 开关关闭后桥端 enabled=false 且副行显示已永久关闭",
  );
  await sw1.click();
  st = await until(
    async () => {
      const s = await getAutoOpenState(driver, driverSeen, driverSeen.length);
      return s.enabled === true ? s : null;
    },
    5000,
    "enabled true",
  );
  check(st.enabled === true, "行 1 开关重新开启后 enabled=true");

  // 开关 2：关闭解释 / 开启解释
  await page2.locator(`${panelSel} [data-ao-row='explain'] .st-switch`).click();
  st = await until(
    async () => {
      const s = await getAutoOpenState(driver, driverSeen, driverSeen.length);
      return s.explainNever === true ? s : null;
    },
    5000,
    "explainNever true via switch",
  );
  check(st.explainNever === true && st.enabled === true, "行 2 开关关闭写 explainNever=true 且不动 A 层");

  // 条件行 1b：今日临时关闭 + 立即恢复
  driver.send(JSON.stringify({ type: "auto.open.set", action: "mute-today" }));
  await page2.locator(`${panelSel} [data-ao-row='muted-today']`).waitFor({ state: "visible", timeout: 5000 });
  await page2.locator(`${panelSel} [data-ao-action='resume-today']`).click();
  st = await until(
    async () => {
      const s = await getAutoOpenState(driver, driverSeen, driverSeen.length);
      return s.mutedDay === null ? s : null;
    },
    5000,
    "resume-today",
  );
  await page2.locator(`${panelSel} [data-ao-row='muted-today']`).waitFor({ state: "hidden", timeout: 5000 });
  check(st.mutedDay === null, "行 1b「立即恢复今日自动打开」清掉 mutedDay 并隐藏条件行");

  // 条件行 2b：今日恢复说明
  driver.send(JSON.stringify({ type: "auto.open.set", action: "explain-mute-today" }));
  await page2.locator(`${panelSel} [data-ao-row='explain-muted-today']`).waitFor({ state: "visible", timeout: 5000 });
  await page2.locator(`${panelSel} [data-ao-action='explain-resume-today']`).click();
  st = await until(
    async () => {
      const s = await getAutoOpenState(driver, driverSeen, driverSeen.length);
      return s.explainMutedDay === null ? s : null;
    },
    5000,
    "explain-resume-today",
  );
  check(st.explainMutedDay === null, "行 2b「今日恢复说明」清掉 explainMutedDay");

  // 行 3：恢复首次说明提示（explain-reset）
  driver.send(JSON.stringify({ type: "auto.open.set", action: "mute-today" }));
  await page2.locator(`${panelSel} [data-ao-row='muted-today']`).waitFor({ state: "visible", timeout: 5000 });
  await page2.locator(`${panelSel} [data-ao-action='explain-reset']`).click();
  st = await until(
    async () => {
      const s = await getAutoOpenState(driver, driverSeen, driverSeen.length);
      return !s.explainNever && s.explainMutedDay === null ? s : null;
    },
    5000,
    "explain-reset",
  );
  check(
    st.explainNever === false && st.explainMutedDay === null,
    "行 3「恢复首次说明提示」清 explainNever 与 explainMutedDay",
  );
  await page2.keyboard.press("Escape").catch(() => {});
  await page2.close();

  console.log("4. 深链弹窗：Esc / 今日不再打开 / 永久关闭 的配置语义");
  driver.send(JSON.stringify({ type: "auto.open.set", enabled: true, action: "resume-today" }));
  driver.send(JSON.stringify({ type: "auto.open.set", action: "explain-reset" }));
  await until(
    () => {
      const last = driverSeen.filter((m) => m.type === "auto.open.state").at(-1);
      return (
        last?.enabled === true &&
        last?.mutedDay === null &&
        last?.explainNever === false &&
        last?.explainMutedDay === null
      );
    },
    5000,
    "clean A/B state before section 4",
  );
  const t4 = await makeApproval("4");
  const page4 = await openDeepLink(t4.itemId, t4.sessionId);
  await page4.waitForSelector(".ao-box", { state: "visible", timeout: 15000 });
  await page4.keyboard.press("Escape");
  await page4.waitForSelector(".ao-box", { state: "detached", timeout: 5000 });
  st = await getAutoOpenState(driver, driverSeen, driverSeen.length);
  check(
    st.enabled === true && st.explainNever === false && st.mutedDay === null && st.explainMutedDay === null,
    "按 Esc 关闭弹窗后 enabled/explainNever/mutedDay/explainMutedDay 均不变",
  );

  // 再开一次同目标深链（itemId 仍挂着）测「今日不再打开」
  await page4.goto(`${BASE}/?autoOpen=${encodeURIComponent(t4.itemId)}#/s/${encodeURIComponent(t4.sessionId)}`);
  await page4.waitForSelector(".ao-box", { state: "visible", timeout: 15000 });
  await page4.getByRole("button", { name: "今日不再打开", exact: true }).click();
  await page4.waitForSelector(".ao-box", { state: "detached", timeout: 5000 });
  st = await getAutoOpenState(driver, driverSeen, driverSeen.length);
  check(
    st.mutedDay === st.today && st.explainMutedDay === null,
    "「今日不再打开」写 mutedDay=today 且不动 explainMutedDay",
  );

  // c. 设置里点「立即恢复今日自动打开」→ mutedDay 变回 null
  await page4.locator("button.set-btn[data-act='look']").click();
  await page4.waitForSelector(".display-sheet", { state: "visible", timeout: 10000 });
  await page4.locator(".display-sheet .st-tabs__btn[data-tab='look']").click();
  await page4.locator(".display-sheet .st-nav__item[data-sec='chat']").click();
  await page4.locator(`${panelSel} [data-ao-action='resume-today']`).waitFor({ state: "visible", timeout: 5000 });
  await page4.locator(`${panelSel} [data-ao-action='resume-today']`).click();
  st = await until(
    async () => {
      const s = await getAutoOpenState(driver, driverSeen, driverSeen.length);
      return s.mutedDay === null ? s : null;
    },
    5000,
    "resume-today from settings",
  );
  check(st.mutedDay === null, "设置面板「立即恢复今日自动打开」把 mutedDay 恢复为 null");
  await page4.keyboard.press("Escape");
  await page4
    .locator(".display-sheet")
    .waitFor({ state: "hidden", timeout: 5000 })
    .catch(() => {});

  // d. 打开弹窗 → 点「永久关闭」→ enabled === false，随后恢复 enabled: true
  await page4.goto(`${BASE}/?autoOpen=${encodeURIComponent(t4.itemId)}#/s/${encodeURIComponent(t4.sessionId)}`);
  await page4.waitForSelector(".ao-box", { state: "visible", timeout: 15000 });
  await page4.getByRole("button", { name: "永久关闭", exact: true }).click();
  await page4.waitForSelector(".ao-box", { state: "detached", timeout: 5000 });
  st = await getAutoOpenState(driver, driverSeen, driverSeen.length);
  check(st.enabled === false, "「永久关闭」把 enabled 写为 false");
  driver.send(JSON.stringify({ type: "auto.open.set", enabled: true }));
  await until(
    () => driverSeen.filter((m) => m.type === "auto.open.state").at(-1)?.enabled === true,
    5000,
    "enabled back true",
  );

  console.log("5. 待答移除自动关弹窗 + 420px / 1.5 倍字号下主按钮与底栏可见");
  const t5 = await makeApproval("5");
  const page5 = await openDeepLink(t5.itemId, t5.sessionId);
  await page5.waitForSelector(".ao-box", { state: "visible", timeout: 15000 });
  // 目标 approval 被应答移除 → 桥广播 approval.remove → 弹窗自动关闭（先 stepup 解锁敏感操作）
  driver.send(
    JSON.stringify({ type: "stepup", passphrase: fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim() }),
  );
  await until(() => driverSeen.some((m) => m.type === "stepup-ok"), 5000, "stepup-ok");
  driver.send(JSON.stringify({ type: "approve", sessionId: t5.sessionId, approvalId: t5.itemId, decision: "reject" }));
  await page5.waitForSelector(".ao-box", { state: "detached", timeout: 8000 });
  check(true, "弹窗开着时目标 approval 被移除，弹窗自动关闭");

  // f. 420px 窄视口 + --ui-scale 1.5：主按钮与底栏 boundingBox 在视口内
  const narrowCtx = await browser.newContext({ viewport: { width: 420, height: 800 }, locale: "zh-CN" });
  const [ckN, ckV] = cookie.split("=");
  await narrowCtx.addCookies([{ name: ckN ?? "", value: ckV ?? "", domain: "127.0.0.1", path: "/" }]);
  const narrowPage = await narrowCtx.newPage();
  // 关掉自动解释以免干扰直接测弹窗可见性：先用 explainMutedDay 关掉弹窗，改用页面里手动检查样式布局？
  // 直接深链真实弹窗测更真实：重新打开 B 层并造一个新 approval
  driver.send(JSON.stringify({ type: "auto.open.set", action: "explain-reset" }));
  await until(
    () => driverSeen.filter((m) => m.type === "auto.open.state").at(-1)?.explainNever === false,
    5000,
    "explain on",
  );
  const t6 = await makeApproval("6");
  await narrowPage.goto(`${BASE}/?autoOpen=${encodeURIComponent(t6.itemId)}#/s/${encodeURIComponent(t6.sessionId)}`);
  await narrowPage.waitForSelector(".ao-box", { state: "visible", timeout: 15000 });
  await narrowPage.waitForTimeout(300);
  const checkBoxInViewport = async (p, label) => {
    const boxes = await p.evaluate(() => {
      const rect = (sel) => {
        const r = document.querySelector(sel)?.getBoundingClientRect();
        return r ? { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, right: r.right } : null;
      };
      return {
        box: rect(".ao-box"),
        foot: rect(".ao-foot"),
        primary: rect(".ao-primary"),
        vw: innerWidth,
        vh: innerHeight,
      };
    });
    const ok =
      boxes.primary &&
      boxes.foot &&
      boxes.primary.w > 0 &&
      boxes.foot.h > 0 &&
      boxes.primary.y >= 0 &&
      boxes.primary.bottom <= boxes.vh &&
      boxes.foot.bottom <= boxes.vh &&
      boxes.primary.right <= boxes.vw + 1;
    check(ok, label, JSON.stringify(boxes.primary));
  };
  await checkBoxInViewport(narrowPage, "420px 窄视口下 .ao-primary 与 .ao-foot 底栏完整在视口内");
  await narrowPage.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1.5"));
  await narrowPage.waitForTimeout(200);
  await checkBoxInViewport(narrowPage, "420px 视口 + --ui-scale=1.5 下 .ao-primary 与底栏仍可见");
  await narrowCtx.close();
} catch (err) {
  failed += 1;
  console.error("FATAL", err, "\nbridge tail:\n", bridgeLog.slice(-2000));
} finally {
  await browser?.close().catch(() => {});
  driver?.close();
  if (bridge) {
    const dead = new Promise((r) => bridge.once("exit", r));
    bridge.kill();
    await Promise.race([dead, sleep(5000)]);
  }
  fs.rmSync(ROOT, { recursive: true, force: true });
}

console.log(failed === 0 ? "\nALL AUTO-OPEN UI CHECKS PASSED" : `\n${failed} UI CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
