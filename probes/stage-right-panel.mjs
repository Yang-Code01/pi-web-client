/**
 * Probe: 台前调度右侧面板的滚动与「聊天里的计划卡 → 执行面板计划」跳转。
 *
 * 起一份 fixture 桥（临时状态目录 + fake-pi，不碰 ~/.pi/agent），打开台前调度：
 *   ① 右栏展开「执行」：内容高过面板时滚动条能滑到底（滚轮 / scrollTop 生效，末步滚入可视区）。
 *   ② 右栏展开「工作流」：同一块容器也能滚动（内容够高时），不只有执行页能滚。
 *   ③ 右栏收起时点聊天里的计划卡：右侧展开、切到「执行」并显示当前计划（不是只有页签高亮）。
 *   ④ 执行面板选了历史轮次后点计划卡：跳回当前轮并显示当前计划，而不是停在无计划的历史轮。
 *
 * Run: node probes/stage-right-panel.mjs
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";

const { chromium } = await loadPlaywright();
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-stage-right-"));
const STATE = path.join(ROOT, "state");
const DIST = path.join(REPO, "bridge", "dist", "index.js");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const PORT = Number(process.env.PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = "stage-right-probe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};

fs.mkdirSync(STATE, { recursive: true });
const env = {
  ...process.env,
  PI_WEB_STATE: STATE,
  PI_WEB_WHATS_NEW: "0",
  PI_AGENT_DIR: path.join(ROOT, "agent"),
  PI_WEB_PORT: String(PORT),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_TUNNEL: "0",
  PI_WEB_ROOT: path.join(REPO, "web", "dist"),
  PI_BIN: FAKE_PI,
};
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;
execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { env, stdio: ["ignore", "pipe", "pipe"] });
let bridgeLog = "";
bridge.stdout.on("data", (c) => (bridgeLog += c));
bridge.stderr.on("data", (c) => (bridgeLog += c));
let browser = null;
let socket = null;
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) break;
    } catch {
      /* bridge is starting */
    }
    await sleep(150);
  }
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  const [cookieName, cookieValue] = (login.headers.get("set-cookie") ?? "").split(";")[0].split("=");
  socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: `${cookieName}=${cookieValue}` } });
  const frames = [];
  socket.on("message", (chunk) => frames.push(JSON.parse(chunk.toString())));
  await new Promise((res, rej) => {
    socket.once("open", res);
    socket.once("error", rej);
  });
  socket.send(JSON.stringify({ type: "create", cwd: REPO, name: "stage-right-probe" }));
  let sessionId = null;
  for (let i = 0; i < 100 && !sessionId; i++) {
    sessionId = frames.find((f) => f.type === "session" && f.state?.id)?.state.id ?? null;
    if (!sessionId) await sleep(100);
  }
  if (!sessionId) throw new Error("fixture session was not created");

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 520 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
  await context.addInitScript(() => localStorage.setItem("pi.stage", "1"));
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto(`${BASE}/#/s/${sessionId}`);
  await page.waitForSelector(".composer-input textarea", { timeout: 20000 });
  // 先留一轮旧轮次（没有计划），再跑带计划的轮次。
  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "TOOLS" }));
  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "PLAN snapshot scenario" }));
  await page.waitForFunction(
    () => [...document.querySelectorAll(".todo-summary")].some((n) => n.textContent?.includes("计划 1/3")),
    null,
    { timeout: 20000 },
  );
  await sleep(500);
  check("① 台前调度已开", (await page.getAttribute("html", "data-stage")) === "on");

  const scrollPane = async (dx = 0, dy = 400) => {
    const box = await page.locator('.pane[data-region="queue"]').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(dx, dy);
    await sleep(250);
  };
  const paneMetrics = () =>
    page.evaluate(() => {
      const pane = document.querySelector('.pane[data-region="queue"]');
      return {
        overflowY: getComputedStyle(pane).overflowY,
        client: pane.clientHeight,
        scroll: pane.scrollHeight,
        top: pane.scrollTop,
      };
    });

  // ---- ① 执行页可滚到底
  await page.locator('.stage-rail-tab[data-tab="exec"]').click();
  await page.waitForSelector(".exec-plan", { timeout: 5000 });
  await sleep(300);
  const execBefore = await paneMetrics();
  await scrollPane(0, 800);
  const execAfter = await paneMetrics();
  check("① 执行页内容高过面板", execBefore.scroll > execBefore.client, JSON.stringify(execBefore));
  check(
    "① 执行页滚轮能让面板下滑",
    execAfter.top > execBefore.top && Math.abs(execAfter.top + execAfter.client - execAfter.scroll) <= 2,
    JSON.stringify({ execBefore, execAfter }),
  );
  const lastVisible = await page.evaluate(() => {
    const pane = document.querySelector('.pane[data-region="queue"]');
    const last = [...pane.querySelectorAll(".exec-timeline .exec-step")].at(-1);
    if (!last) return false;
    const pr = pane.getBoundingClientRect();
    const lr = last.getBoundingClientRect();
    return lr.top >= pr.top - 1 && lr.bottom <= pr.bottom + 1;
  });
  check("① 滚到底后末步完整进入可视区", lastVisible);

  // ---- ② 工作流页也能滚
  await page.locator('.stage-rail-tab[data-tab="workflow"]').click();
  await page.waitForSelector(".wf-panel", { timeout: 5000 });
  await sleep(250);
  const wfBefore = await paneMetrics();
  if (wfBefore.scroll > wfBefore.client) {
    await scrollPane(0, 800);
    const wfAfter = await paneMetrics();
    check(
      "② 工作流页滚轮能让面板下滑",
      wfAfter.top > wfBefore.top && wfAfter.top + wfAfter.client >= wfAfter.scroll - 2,
      JSON.stringify({ wfBefore, wfAfter }),
    );
  } else {
    check("② 工作流页在测试视口下够高可验滚动", false, JSON.stringify(wfBefore));
  }

  // ---- ③ 右栏收起时点计划卡：右侧展开且显示当前计划
  await page.locator('.stage-rail-tab[data-tab="workflow"]').click(); // 收起右栏
  await sleep(200);
  check("③ 前置：右栏已收起", (await page.getAttribute("html", "data-stage-right")) === "off");
  await page
    .locator(".todo-tool")
    .last()
    .evaluate((el) => el.click());
  await sleep(450);
  const closedClick = await page.evaluate(() => ({
    right: document.documentElement.dataset.stageRight,
    tab: document.querySelector(".exec-tabs button.on")?.dataset.execTab ?? "",
    plan: document.querySelector(".exec-plan")?.innerText ?? "",
    planVisible: (() => {
      const el = document.querySelector(".exec-plan");
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })(),
  }));
  check("③ 点计划卡会展开台前调度右栏", closedClick.right === "open", JSON.stringify(closedClick));
  check("③ 右栏切到执行页", closedClick.tab === "exec");
  check(
    "③ 展开后看得到当前计划",
    closedClick.planVisible && closedClick.plan.includes("计划 1/3") && closedClick.plan.includes("实现计划快照"),
    closedClick.plan.slice(0, 120),
  );

  // ---- ④ 选了历史轮再点计划卡：跳回当前轮（先确保右栏可见，让这一条独立于 ③）
  if ((await page.getAttribute("html", "data-stage-right")) !== "open") {
    await page.locator('.stage-rail-tab[data-tab="exec"]').click();
    await sleep(250);
  }
  const rounds = page.locator(".exec-rounds");
  const count = await rounds.locator("option").count();
  if (count >= 2) {
    await rounds.selectOption({ index: 0 });
    await sleep(250);
    check(
      "④ 前置：历史轮没有计划",
      !(await page.locator(".exec-plan").innerText()).includes("实现计划快照"),
      await page.locator(".exec-plan").innerText(),
    );
    await page
      .locator(".todo-tool")
      .last()
      .evaluate((el) => el.click());
    await sleep(450);
    const afterJump = {
      value: await rounds.inputValue(),
      current: await rounds.locator("option").last().getAttribute("value"),
      plan: await page.locator(".exec-plan").innerText(),
    };
    check("④ 点计划卡回到当前轮", afterJump.value === afterJump.current, JSON.stringify(afterJump));
    check("④ 当前轮的计划显示出来", afterJump.plan.includes("实现计划快照"), afterJump.plan.slice(0, 120));
  } else {
    check("④ 前置：至少有 2 轮可选", false, `options=${count}`);
  }
  check("无页面异常", pageErrors.length === 0, pageErrors.join(" | "));
} catch (err) {
  bad++;
  console.error("FAIL probe crashed:", err);
  console.error(bridgeLog.slice(-1500));
} finally {
  if (browser) await browser.close();
  if (socket) socket.close();
  bridge.kill();
}
console.log(bad ? `\n${bad} FAIL` : "\nall ok");
process.exit(bad ? 1 : 0);
