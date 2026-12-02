/**
 * Smoke the execution subtab and the folded plan card in the transcript against the local fake pi implementation (#341: one card per turn).
 *
 * Run after `npm run build:bridge && npm run build:web` with:
 *   node bridge/tests/exec-panel-ui.mjs
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { loadPlaywright } from "../../tools/playwright.mjs";
import { freePort } from "../../tools/free-port.mjs";

const { chromium } = await loadPlaywright();
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-exec-ui-"));
const STATE = path.join(ROOT, "state");
const DIST = path.join(REPO, "bridge", "dist", "index.js");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const PORT = Number(process.env.EXEC_UI_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = "exec-ui-pass";
const DONE_FILE = path.join(ROOT, "empty-child-done");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  ok   " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) throw new Error(`smoke failed: ${name}${detail ? ` — ${detail}` : ""}`);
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
  FAKE_PI_EMPTY_DONE_FILE: DONE_FILE,
};
// 在 bridge 自己拉起的 pi 会话里跑这份测试时，环境里带着 `PI_HOST_LINK` / `PI_HOST_PID`（指向真正在跑
// 的那个壳）：桩 bridge 会拿它去连真壳的 brain 管道、握手被拒（`host 连不上壳 … 壳拒绝握手：unexpected`），
// 之后健康检查就永远等不到。这份测试要的是一套独立的桩环境，探针脚本里也是这么清掉的。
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
  for (let i = 0; i < 100; i += 1) {
    try {
      healthy = (await fetch(`${BASE}/healthz`)).ok;
      if (healthy) break;
    } catch {
      /* bridge is starting */
    }
    await sleep(200);
  }
  check("bridge started", healthy);

  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  check("stub bridge login succeeded", login.ok, `HTTP ${login.status}`);
  const [cookieName, cookieValue] = (login.headers.get("set-cookie") ?? "").split(";")[0].split("=");
  socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: `${cookieName}=${cookieValue}` } });
  const frames = [];
  socket.on("message", (chunk) => frames.push(JSON.parse(chunk.toString())));
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  socket.send(JSON.stringify({ type: "create", cwd: REPO, name: "exec-panel-ui" }));
  let sessionId = null;
  for (let i = 0; i < 100 && !sessionId; i += 1) {
    sessionId = frames.find((frame) => frame.type === "session" && frame.state?.id)?.state.id ?? null;
    if (!sessionId) await sleep(100);
  }
  check("stub session created", Boolean(sessionId));

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`${BASE}/#/s/${sessionId}`);
  await page.waitForSelector(".app", { timeout: 20000 });
  await page.waitForSelector(".composer-input textarea", { timeout: 20000 });
  await page.waitForSelector('[data-exec-tab="needs"]', { timeout: 20000 });
  check(
    "needs-you remains the initial execution-pane tab",
    (await page.locator('[data-exec-tab="needs"]').getAttribute("aria-selected")) === "true",
  );
  for (let i = 0; i < 100 && !frames.some((frame) => frame.type === "stats" && frame.sessionId === sessionId); i += 1)
    await sleep(100);
  check(
    "initial stats snapshot arrived before the first turn",
    frames.some((frame) => frame.type === "stats" && frame.sessionId === sessionId),
  );
  await page.locator('[data-exec-tab="exec"]').click();
  await page.waitForFunction(() => document.querySelector(".exec-context-label")?.textContent?.includes("0.5%"), null, {
    timeout: 20000,
  });
  check(
    "browser received current stats before the round starts",
    (await page.locator(".exec-context-label").innerText()).includes("0.5%"),
  );

  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "TOOLS" }));
  await page.waitForSelector(".exec-now", { timeout: 20000 });
  await page.waitForSelector(".exec-timeline .exec-step", { timeout: 20000 });
  check(
    "execution tab shows the now card and loaded timeline",
    await page
      .locator(".exec-now")
      .innerText()
      .then((text) => text.includes("现在")),
  );
  check("timeline steps link to loaded chat cards", (await page.locator(".exec-timeline .exec-step").count()) > 0);
  check(
    "metrics count tools without treating skills as tools",
    await page
      .locator(".exec-metric-grid .exec-metric:nth-child(2)")
      .innerText()
      .then((text) => text.includes("工具 / 失败") && text.includes("3 / 0")),
  );
  check(
    "metrics show context usage and percent",
    await page
      .locator(".exec-context-label")
      .innerText()
      .then((text) => text.includes(" / ") && text.includes("0.5%")),
  );
  await page.locator(".exec-timeline .exec-step").first().click();
  await page.waitForSelector(".exec-flash", { timeout: 5000 });
  check("clicking a timeline step jumps to and flashes its chat card", (await page.locator(".exec-flash").count()) > 0);

  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "METRICS" }));
  const rounds = page.locator(".exec-rounds");
  await page.waitForFunction(() => document.querySelector(".exec-rounds")?.options.length === 2, null, {
    timeout: 20000,
  });
  await rounds.selectOption({ index: 1 });
  await page.waitForFunction(
    () => document.querySelector('[data-exec-metric="cost"] .exec-metric-value')?.textContent?.trim() === "$0.0100",
    null,
    { timeout: 20000 },
  );
  check(
    "cost rises at the first message-end stats frame while the run continues",
    (await page.locator('[data-exec-metric="cost"] .exec-metric-value').innerText()) === "$0.0100",
  );
  await page.waitForFunction(
    () => document.querySelector('[data-exec-metric="cost"] .exec-metric-value')?.textContent?.trim() === "$0.0400",
    null,
    { timeout: 20000 },
  );
  check(
    "cost updates again at the next message-end stats frame",
    (await page.locator('[data-exec-metric="cost"] .exec-metric-value').innerText()) === "$0.0400",
  );
  await rounds.selectOption({ index: 0 });
  check(
    "historical round shows its own saved metrics",
    (await page.locator('[data-exec-metric="cost"] .exec-metric-value').innerText()) === "$0.0000",
  );
  await rounds.selectOption({ index: 1 });
  check(
    "returning to the current round restores its metrics",
    (await page.locator('[data-exec-metric="cost"] .exec-metric-value').innerText()) === "$0.0400",
  );

  await page.reload();
  await page.waitForSelector(".app", { timeout: 20000 });
  await page.waitForSelector(".exec-now", { timeout: 20000 });
  check(
    "execution-tab selection survives reload",
    (await page.locator('[data-exec-tab="exec"]').getAttribute("aria-selected")) === "true",
  );
  await page.waitForFunction(
    () => document.querySelector('[data-exec-metric="cost"] .exec-metric-value')?.textContent?.trim() === "$0.0400",
    null,
    { timeout: 20000 },
  );
  check(
    "round metrics survive reload",
    (await page.locator('[data-exec-metric="cost"] .exec-metric-value').innerText()) === "$0.0400",
  );

  await page.locator('[data-exec-tab="needs"]').click();
  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "PLAN snapshot scenario" }));
  await page.waitForFunction(() => document.querySelector(".todo-tool")?.textContent?.includes("计划 1/3"), null, {
    timeout: 20000,
  });
  check(
    "todo tool is a compact one-line chat card",
    (await page.locator(".todo-tool").innerText()).includes("开始「实现计划快照」"),
  );
  await page.locator(".todo-tool").click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-exec-tab="exec"]')?.getAttribute("aria-selected") === "true" &&
      document.querySelector(".exec-plan.exec-flash"),
    null,
    { timeout: 5000 },
  );
  check(
    "clicking a todo card opens execution and flashes the plan",
    (await page.locator(".exec-plan.exec-flash").count()) === 1,
  );
  check(
    "current card title includes active plan task",
    (await page.locator(".exec-now h2").innerText()).includes("计划 2/3 · 实现计划快照"),
  );
  check(
    "plan item shows its attributed step count",
    (await page.locator('.exec-plan-task[data-plan-task-id="2"] .exec-plan-step-count').innerText()) === "1 步",
  );
  await page.locator('.exec-plan-task[data-plan-task-id="2"]').click();
  check(
    "selecting a plan item highlights matching steps and dims other steps",
    (await page.locator(".exec-step.selected").count()) === 1 &&
      (await page.locator(".exec-step.dimmed").count()) === 1,
  );
  await page.locator('.exec-plan-task[data-plan-task-id="2"]').click();
  check(
    "selecting the active plan item again clears step highlighting",
    (await page.locator(".exec-step.dimmed").count()) === 0,
  );

  // #341: 一轮里多次 todo 调用 —— 聊天里只留一张折叠卡，展开才看每次更新。
  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "PLANLOOP" }));
  await page.waitForFunction(
    () => [...document.querySelectorAll(".todo-summary")].some((node) => node.textContent?.includes("次更新")),
    null,
    { timeout: 20000 },
  );
  const planCards = page.locator(".todo-group");
  check("one folded plan card per turn", (await planCards.count()) === 2, `${await planCards.count()} cards`);
  const loopCard = planCards.last();
  const loopLabel = await loopCard.locator(".todo-summary").innerText();
  check("folded card keeps the latest snapshot", loopLabel.includes("计划 1/2 · 完成「甲」"), loopLabel);
  check("folded card counts the updates", loopLabel.includes("3 次更新"), loopLabel);
  check(
    "update rows start folded away",
    await loopCard
      .locator(".todo-updates")
      .evaluate((node) => node.hidden && getComputedStyle(node).display === "none"),
  );
  check(
    "a single-update turn gets no toggle",
    await planCards
      .first()
      .locator(".todo-toggle")
      .evaluate((node) => node.hidden),
  );
  await loopCard.locator(".todo-toggle").click();
  check("expanding lists every update", (await loopCard.locator(".todo-update").count()) === 3);
  const updates = await loopCard.locator(".todo-update").allInnerTexts();
  check(
    "updates read in order, newest last",
    updates[0].includes("计划 0/2 · 新增「计划项」") &&
      updates[1].includes("开始「甲」") &&
      updates[2].includes("完成「甲」"),
    updates.join(" | "),
  );
  check(
    "folded card labels the whole turn",
    (await loopCard.locator(".todo-tool").getAttribute("aria-label"))?.includes("3 次更新") === true,
  );
  await page.locator('[data-exec-tab="needs"]').click();
  await loopCard.locator(".todo-tool").click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-exec-tab="exec"]')?.getAttribute("aria-selected") === "true" &&
      document.querySelector(".exec-plan.exec-flash"),
    null,
    { timeout: 5000 },
  );
  check(
    "a todo card in the fold still opens the execution plan",
    (await page.locator(".exec-plan.exec-flash").count()) === 1,
  );

  // 图 1：派活任务很长、又没有会话记录时，「现在」卡只留一行，全文点开对话框读。
  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "BGEMPTY" }));
  await page.waitForFunction(
    () => {
      const row = document.querySelector(".exec-now-child");
      const args = row?.querySelector(".exec-args");
      return !!args && args.textContent?.includes("只读勘察") && args.getBoundingClientRect().height > 0;
    },
    null,
    { timeout: 20000 },
  );
  const emptyChild = page.locator(".exec-now-child").first();
  const childClamped = await emptyChild
    .locator(".exec-args")
    .evaluate((node) => ({
      height: node.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(node).lineHeight) || 0,
      over: node.scrollWidth > node.clientWidth + 1,
    }));
  check(
    "a long delegated task occupies one line in the now card",
    childClamped.line > 0 && childClamped.height <= childClamped.line * 1.5 && childClamped.over,
    JSON.stringify(childClamped),
  );
  check(
    "a long delegated task opens a dialog instead of expanding inline",
    (await emptyChild.evaluate(
      (node) => node.tagName === "BUTTON" && node.getAttribute("aria-haspopup") === "dialog",
    )) && (await emptyChild.locator(".exec-now-open").isVisible()),
  );
  const emptyCardHeight = (await page.locator(".exec-now").boundingBox())?.height ?? 0;
  await emptyChild.click();
  await page.waitForSelector(".argdialog", { timeout: 5000 });
  check(
    "the dialog shows the full delegated task exactly once",
    (await page.locator(".argdialog-text").count()) === 1 &&
      (await page.locator(".argdialog-text").first().innerText()).length > 120,
  );
  check(
    "the now card keeps its height while the child task dialog is up",
    ((await page.locator(".exec-now").boundingBox())?.height ?? 0) === emptyCardHeight,
  );
  await page.keyboard.press("Escape");
  check("Escape closes the child task dialog", (await page.locator(".argdialog").count()) === 0);

  // 图 2：转录文件迟迟不出现时不要停在「等待」，跑完给明确终态。
  const emptySubagent = page.locator(".exec-subagent").filter({ hasText: "只读勘察" });
  await emptySubagent.locator(".exec-subagent-toggle").click();
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".exec-subagent .exec-empty")].some((node) =>
        node.textContent?.includes("等待子代理会话…"),
      ),
    null,
    { timeout: 20000 },
  );
  check(
    "a running child without a transcript says it is waiting",
    (await emptySubagent.locator(".exec-empty").innerText()).includes("等待子代理会话…"),
  );
  // 完成通知由扩展以 custom 消息注入本轮，不是又发一条用户 prompt；写哨兵让 fixture 发它。
  fs.writeFileSync(DONE_FILE, "done");
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".exec-subagent .exec-empty")].some((node) =>
        node.textContent?.includes("没有可用的会话记录"),
      ),
    null,
    { timeout: 20000 },
  );
  check(
    "a finished child without a transcript gets a terminal empty state",
    (await emptySubagent.locator(".exec-empty").innerText()).includes("子代理已结束，没有可用的会话记录"),
  );
  await page.waitForFunction(
    () => ![...document.querySelectorAll(".exec-now-child")].some((node) => node.textContent?.includes("只读勘察")),
    null,
    { timeout: 20000 },
  );
  check(
    "the now card drops the finished child",
    (await page.locator(".exec-now-child").filter({ hasText: "只读勘察" }).count()) === 0,
  );

  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "BGCHILD" }));
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".exec-subagent-task")].some((row) =>
        row.textContent?.includes("inspect child updates"),
      ),
    null,
    { timeout: 20000 },
  );
  const childToggle = page
    .locator(".exec-subagent")
    .filter({ hasText: "inspect child updates" })
    .locator(".exec-subagent-toggle");
  await childToggle.click();
  await page.waitForFunction(
    () =>
      document.querySelector(".exec-plan.mini .exec-plan-task") !== null &&
      document.querySelector(".exec-subagent-plan")?.textContent === "计划 2/2",
    null,
    { timeout: 20000 },
  );
  await page.waitForFunction(() => document.querySelector(".exec-now")?.textContent?.includes("child_lookup"), null, {
    timeout: 20000,
  });
  check(
    "now card shows a running child agent and its subscribed transcript step",
    (await page.locator(".exec-now").innerText()).includes("researcher") &&
      (await page.locator(".exec-now").innerText()).includes("child_lookup"),
  );
  check(
    "child plan badge shows the latest snapshot progress",
    (await page.locator(".exec-subagent-plan").last().innerText()) === "计划 2/2",
  );
  check(
    "expanded child renders its compact read-only plan",
    (await page.locator(".exec-plan.mini .exec-plan-task").count()) === 2 &&
      (await page
        .locator(".exec-plan.mini .exec-plan-task")
        .first()
        .evaluate((row) => row.tagName === "DIV" && row.onclick === null)),
  );
  const childStep = page.locator(".exec-child-step").first();
  await childStep.click();
  await page.waitForSelector(".argdialog", { timeout: 5000 });
  const stepDialog = await page.locator(".argdialog").innerText();
  check(
    "a child step opens its arguments in the dialog",
    (await page.locator(".argdialog-text").count()) === 1 &&
      stepDialog.includes("参数") &&
      stepDialog.includes("current step"),
    stepDialog,
  );
  await page.keyboard.press("Escape");
  check(
    "the child step no longer expands inside the panel",
    (await page.locator(".exec-child-step-detail").count()) === 0,
  );
  check("Escape closes the child step dialog", (await page.locator(".argdialog").count()) === 0);
  await childToggle.click();
  check(
    "child plan badge remains visible when collapsed",
    (await page.locator(".exec-subagent-plan").last().innerText()) === "计划 2/2",
  );
  // D481：「思考中 · 已 N 字」点开是**阅读框**（无衬线正文 / 跟随最新 / 跳到底部），不是参数窗；
  // 跑完之后那张卡上还留一个「上一轮思考」的入口，点开读到的是落定的全文。
  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "THINKDIALOG" }));
  const thinkRow = page.locator(".exec-now .exec-now-think").first();
  await thinkRow.waitFor({ timeout: 20000 });
  // 摘要那一行（`.exec-now-summary`）要等有句子才出现，卡的高度会跟着多一行 —— 量高度前先等它到场。
  await page.locator(".exec-now .exec-now-summary").waitFor({ timeout: 20000 });
  check(
    "the thinking line is an openable row",
    await thinkRow.evaluate(
      (node) =>
        node.tagName === "BUTTON" &&
        node.getAttribute("aria-haspopup") === "dialog" &&
        node.querySelector(".exec-now-open") !== null,
    ),
  );
  // D481 复审：按住这一行的 200 毫秒里卡片会被重画（每个 delta 与每秒时钟都走 `refreshExecClock()`）。
  // 整块 `replaceWith()` 会把这颗按钮换掉，而按下目标被移出文档之后浏览器连捕获阶段的 click 都不派发
  // （`document` 上的监听也收不到），人点起来就是「点了没反应」。这里按住、等一次重画窗口过去、再松手。
  const pressBox = await thinkRow.boundingBox();
  if (!pressBox) throw new Error("the thinking row has no box to press (not laid out yet)");
  const liveThinking = () =>
    page.evaluate(() => (document.querySelector(".exec-now")?.textContent ?? "").includes("思考中"));
  check("the card is still streaming when we press it", await liveThinking());
  await page.evaluate(() => {
    globalThis.__pressedThinkRow = document.querySelector(".exec-now .exec-now-think");
  });
  await page.mouse.move(pressBox.x + pressBox.width / 2, pressBox.y + pressBox.height / 2);
  await page.mouse.down();
  // 最多按 1.2 秒（流式阶段每 100ms 重画一次、静止时靠 1 秒时钟），一旦节点真被换掉就提前收手。
  // 再按下去只会撞上「这一轮跑完、卡片合法地变成空闲态」，那和本用例守的东西无关。
  let swapped = false;
  for (let i = 0; i < 12 && !swapped; i += 1) {
    swapped = await page.evaluate(() => globalThis.__pressedThinkRow?.isConnected === false);
    if (!swapped) await sleep(100);
  }
  await page.mouse.up();
  check("the round is still streaming after the press window", await liveThinking());
  await page.waitForSelector(".thinkdialog", { timeout: 3000 }).catch(() => {});
  check("holding the row through a repaint still opens the reader", (await page.locator(".thinkdialog").count()) === 1);
  check("the pressed row is patched in place instead of swapped out", swapped === false);
  await page.keyboard.press("Escape");
  await page.waitForSelector(".thinkdialog", { state: "detached", timeout: 3000 }).catch(() => {});
  await thinkRow.click();
  await page.waitForSelector(".thinkdialog", { timeout: 5000 });
  // 流式时「现在」卡的正文每秒都在变（摘要、子代理行），卡高不可比 —— 这里守的是 D232 的不变量：
  // 点开**不许把正文塞回卡里**，读全文只在模态里。
  check(
    "opening the reader does not expand the now card in place",
    (await page.locator(".exec-now .think-text, .exec-now .argdialog-body").count()) === 0,
  );
  check(
    "the reader reads as prose, not the mono args paper",
    (await page.locator(".thinkdialog .argdialog-text").count()) === 0 &&
      (await page.locator(".thinkdialog .think-p").count()) >= 1 &&
      (await page
        .locator(".thinkdialog .think-text")
        .evaluate((node) => getComputedStyle(node).fontFamily.toLowerCase().includes("mono") === false)),
  );
  // 开窗要把**已经流出的那半段**一起交进来：只覆盖「开窗后新到的 delta」的话，空正文也能过上面那条
  //（`paint()` 无论如何都会挂一个空尾段）。所以拿卡片上写的字数当尺子量一次正文长度。
  const charsAtOpen = Number((/已 ?([\d,]+) 字/.exec(await thinkRow.innerText())?.[1] ?? "0").replace(/,/g, ""));
  const handedOver = (await page.locator(".thinkdialog .think-text").evaluate((node) => node.textContent ?? "")).length;
  check(
    "the reader is handed the text that already streamed",
    charsAtOpen > 0 && handedOver >= charsAtOpen - 20,
    `${charsAtOpen} 字 → ${handedOver} 字符`,
  );
  check(
    "a streaming reader is marked live (caret + follow pressed)",
    (await page.locator(".thinkdialog .think-caret").count()) === 1 &&
      (await page.locator(".thinkdialog-follow").evaluate((node) => node.getAttribute("aria-pressed") === "true")),
  );
  const thinkSub = await page.locator(".thinkdialog .argdialog-sub").innerText();
  check("the reader labels chars and seconds", /\d+ 字 · \d+\.\d 秒/.test(thinkSub), thinkSub);
  // 跟随 / 暂停：先点那颗开关（暂停是确定态），再撑高正文、滚上去，验证「跳到底部」与滚动位置。
  await page.locator(".thinkdialog-follow").click();
  check(
    "the follow switch pauses on click",
    await page.locator(".thinkdialog-follow").evaluate((node) => node.getAttribute("aria-pressed") === "false"),
  );
  const scrollBox = page.locator(".thinkdialog .argdialog-body");
  const followPressed = () => page.locator(".thinkdialog-follow").evaluate((node) => node.getAttribute("aria-pressed"));
  // 正文短的时候滚不动：塞一块「不许缩」的占位把纸面撑高（flex 列里 height 会被压扁）。
  await scrollBox.evaluate((node) => {
    const filler = document.createElement("div");
    filler.style.flex = "0 0 600px";
    node.append(filler);
  });
  // 用真滚轮滚到底（程序式设 scrollTop 会被合并、偶尔不派发 scroll 事件）：到底了跟随自己回来。
  for (let i = 0; i < 10 && (await followPressed()) !== "true"; i += 1) {
    await scrollBox.hover();
    await page.mouse.wheel(0, 400);
    await sleep(150);
  }
  const backToBottom = await scrollBox.evaluate((node) => ({
    top: Math.round(node.scrollTop),
    height: node.scrollHeight,
    client: node.clientHeight,
  }));
  check(
    "scrolling back to the bottom resumes the follow on its own",
    (await followPressed()) === "true",
    JSON.stringify(backToBottom),
  );
  // 再真的往上滚：位置一变，跟随停、露出「跳到底部」。
  // 流还在走，偶尔会有一颗 delta 抢在 scroll 事件之前把位置拉回底部 —— 那就再滚一次，
  // 直到「暂停」真的立住（真人也一样，滚一下没停住就再滚一下）。
  for (let i = 0; i < 12 && (await followPressed()) === "true"; i += 1) {
    await scrollBox.hover();
    await page.mouse.wheel(0, -120);
    await sleep(150);
  }
  await sleep(200);
  const pausedTop = await scrollBox.evaluate((node) => node.scrollTop);
  const boxMetrics = await scrollBox.evaluate((node) => ({
    height: node.scrollHeight,
    client: node.clientHeight,
    top: node.scrollTop,
  }));
  check(
    "scrolling up pauses the follow and offers the jump",
    (await followPressed()) === "false" && (await page.locator(".thinkdialog-jump").isVisible()),
    JSON.stringify(boxMetrics),
  );
  await sleep(500);
  check(
    "a paused reader stays where the user left it",
    (await scrollBox.evaluate((node) => node.scrollTop)) === pausedTop,
    `scrollTop=${pausedTop}`,
  );
  await page.locator(".thinkdialog-jump").click();
  await sleep(150);
  check(
    "jump-to-bottom resumes the follow",
    (await followPressed()) === "true" && (await page.locator(".thinkdialog-jump").isHidden()),
  );
  // 三个段落是按空行切出来的（前两段定稿、最后一段还在长）。
  await page.waitForFunction(() => document.querySelectorAll(".thinkdialog .think-p").length >= 3, null, {
    timeout: 20000,
  });
  check("blank lines split the thinking into paragraphs", (await page.locator(".thinkdialog .think-p").count()) >= 3);
  check(
    "everything behind the thinking reader is inert",
    await page.evaluate(() => {
      const scrim = document.querySelector(".thinkdialog");
      const peers = [...(scrim?.parentElement?.children ?? [])].filter((node) => node !== scrim);
      return peers.length > 0 && peers.every((node) => node.hasAttribute("inert"));
    }),
  );
  // 这一段思考说完就转去跑工具：开着的窗必须当场冻住（光标与「跟随最新」退场、正文留在原地），
  // 不能一边闪着光标一边字数秒数都不再动（D481 复审第 2 条）。
  await page.waitForFunction(() => document.querySelector(".exec-now .exec-now-tool") !== null, null, {
    timeout: 30000,
  });
  const frozenWhileOpen = await page.evaluate(() => {
    const scrim = document.querySelector(".thinkdialog");
    return {
      caret: scrim?.querySelectorAll(".think-caret").length ?? -1,
      follow: scrim?.querySelectorAll(".thinkdialog-follow").length ?? -1,
      text: scrim?.querySelector(".think-text")?.textContent ?? "",
    };
  });
  check(
    "the reader freezes the moment the thinking stretch ends",
    frozenWhileOpen.caret === 0 && frozenWhileOpen.follow === 0 && frozenWhileOpen.text.includes("thinking.tail"),
    JSON.stringify({ ...frozenWhileOpen, text: undefined }),
  );
  await page.locator(".thinkdialog .argdialog-close").click();
  check("the close button dismisses the thinking reader", (await page.locator(".thinkdialog").count()) === 0);

  // 这一轮跑完：卡片变回「空闲」，但留一行「上一轮思考 · N 字」，点开是全量、冻结的正文。
  await page.waitForFunction(
    () => document.querySelector(".exec-now .exec-now-think")?.textContent?.includes("上一轮思考"),
    null,
    { timeout: 40000 },
  );
  const idleRow = page.locator(".exec-now .exec-now-think").first();
  check("after the round the card keeps a way back to the thinking", (await idleRow.innerText()).includes("字"));
  // 空闲卡是静态的，这里才比得动高度：点开阅读框不该让卡自己长高。
  // 刚关掉上一扇窗时这一栏可能正在重画：量到 0 是「还没画出来」，不是「卡变矮了」，先等它落地。
  // 高度是带小数的布局尺寸，比的时候留 1px 余量，别拿浮点相等当判据（实测 133.875 / 134 会在两帧之间跳）。
  const nowHeight = async () => (await page.locator(".exec-now").boundingBox())?.height ?? 0;
  let idleCardHeight = 0;
  for (let i = 0; i < 20 && idleCardHeight <= 0; i += 1) {
    idleCardHeight = await nowHeight();
    if (idleCardHeight <= 0) await sleep(100);
  }
  await idleRow.click();
  await page.waitForSelector(".thinkdialog", { timeout: 5000 });
  const openCardHeight = await nowHeight();
  check(
    "the idle card keeps its height while the reader is up",
    Math.abs(openCardHeight - idleCardHeight) <= 1,
    `${idleCardHeight} → ${openCardHeight}`,
  );
  check(
    "a finished reader has no follow button and no caret",
    (await page.locator(".thinkdialog-follow").count()) === 0 &&
      (await page.locator(".thinkdialog .think-caret").count()) === 0,
  );
  const frozenText = await page.locator(".thinkdialog .think-text").innerText();
  check(
    "the finished reader shows the whole thinking text",
    frozenText.includes("thinking.tail") && frozenText.includes("exec-now-summary"),
    frozenText.slice(0, 120),
  );
  await page.keyboard.press("Escape");
  check(
    "Escape dismisses the thinking reader and leaves the panel on screen",
    (await page.locator(".thinkdialog").count()) === 0 && (await page.locator(".exec-now").count()) === 1,
  );
  socket.send(JSON.stringify({ type: "prompt", sessionId, text: "NOWARGS" }));
  // 子代理那轮还在推更新，面板会重渲染；等「现在」卡真换上 ask_user_question 那一行再量。
  await page.waitForFunction(
    () => {
      const row = [...document.querySelectorAll(".exec-now-tool")].find((node) =>
        node.textContent?.includes("ask_user_question"),
      );
      const args = row?.querySelector(".exec-args");
      return !!args && args.getBoundingClientRect().height > 0;
    },
    null,
    { timeout: 20000 },
  );
  const nowTool = page.locator(".exec-now-tool", { hasText: "ask_user_question" }).first();
  const clamped = await nowTool
    .locator(".exec-args")
    .evaluate((node) => ({
      height: node.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(node).lineHeight) || 0,
      over: node.scrollWidth > node.clientWidth + 1,
    }));
  check(
    "long tool args occupy one line",
    clamped.line > 0 && clamped.height <= clamped.line * 1.5 && clamped.over,
    JSON.stringify(clamped),
  );
  check(
    "long tool args get an open affordance, not an inline toggle",
    (await nowTool.evaluate((node) => node.tagName === "BUTTON" && node.getAttribute("aria-haspopup") === "dialog")) &&
      (await nowTool.locator(".exec-now-open").isVisible()),
  );
  check("no inline expansion before the click", (await page.locator(".exec-now-args").count()) === 0);
  const nowCardHeight = (await page.locator(".exec-now").boundingBox())?.height ?? 0;
  await nowTool.click();
  await page.waitForSelector(".argdialog", { timeout: 5000 });
  check(
    "the dialog shows the full argument text",
    (await page.locator(".argdialog-text").first().innerText()).length > 120,
  );
  check(
    "the now card keeps its height while the dialog is up",
    ((await page.locator(".exec-now").boundingBox())?.height ?? 0) === nowCardHeight,
  );
  check(
    "everything behind the dialog is inert",
    await page.evaluate(() => {
      const scrim = document.querySelector(".argdialog");
      const peers = [...(scrim?.parentElement?.children ?? [])].filter((node) => node !== scrim);
      return peers.length > 0 && peers.every((node) => node.hasAttribute("inert"));
    }),
  );
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  check(
    "Tab stays inside the dialog",
    await page.evaluate(() => document.querySelector(".argdialog")?.contains(document.activeElement) === true),
  );
  await page.locator(".argdialog-close").click();
  check("the close button dismisses the dialog", (await page.locator(".argdialog").count()) === 0);
  await nowTool.click();
  await page.waitForSelector(".argdialog", { timeout: 5000 });
  await page.keyboard.press("Escape");
  check(
    "Escape dismisses the dialog and leaves the panel on screen",
    (await page.locator(".argdialog").count()) === 0 && (await page.locator(".exec-now").count()) === 1,
  );
  check("page has no uncaught errors", pageErrors.length === 0, pageErrors.join("; "));
  console.log("All execution-panel smoke checks passed.");
} finally {
  if (browser) await browser.close();
  if (socket?.readyState === WebSocket.OPEN) socket.close();
  bridge.kill();
  await sleep(150);
  fs.rmSync(ROOT, { recursive: true, force: true });
  if (bridgeLog.includes("Error:")) console.error(bridgeLog.slice(-3000));
}
