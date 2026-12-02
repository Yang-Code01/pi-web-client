/**
 * The inline ask panel, driven in real Chromium against its own throwaway bridge.
 *
 *   node bridge/tests/ask-ui.mjs
 *
 * Costs three model turns (a live pi child has to actually call `question` / `questionnaire`).
 * Screenshots land in .scratch/shots/ask-*.png.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { loadPlaywright } from "../../tools/playwright.mjs";
import { freePort } from "../../tools/free-port.mjs";

const { chromium } = await loadPlaywright();

const ROOT = REPO;
const DIST = path.join(ROOT, "bridge", "dist", "index.js");
const PORT = Number(process.env.ASK_UI_PORT ?? (await freePort()));
const STATE = path.join(ROOT, ".scratch", "ask-ui-state");
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, ".scratch", "shots");
const PASS = "ask-ui-pass";
const ASK_WAIT = 90000; // the model needs a turn or two to call the tool
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(STATE, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });

const env = {
  ...process.env,
  PI_WEB_STATE: STATE,
  PI_WEB_WHATS_NEW: "0",
  PI_WEB_PORT: String(PORT),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_TUNNEL: "0",
  PI_WEB_ROOT: path.join(ROOT, "web", "dist"),
};
execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { env, stdio: ["ignore", "pipe", "pipe"] });
let bridgeLog = "";
bridge.stdout.on("data", (b) => (bridgeLog += b.toString()));
bridge.stderr.on("data", (b) => (bridgeLog += b.toString()));

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(`${BASE}/healthz`)).ok) break;
  } catch {
    /* wait */
  }
  await sleep(200);
}

const login = await fetch(`${BASE}/api/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ passphrase: PASS }),
});
const setCookie = login.headers.get("set-cookie") ?? "";
const [cookieName, cookieValue] = setCookie.split(";")[0].split("=");

// ---------------------------------------------------------------- session
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: `${cookieName}=${cookieValue}` } });
const seen = [];
ws.on("message", (b) => seen.push(JSON.parse(b.toString())));
await new Promise((r) => ws.on("open", r));
ws.send(JSON.stringify({ type: "create", cwd: ROOT, name: "ask-ui" }));
let sessionId = null;
for (let i = 0; i < 300 && !sessionId; i++) {
  const hit = seen.find((m) => m.type === "session" && m.state?.id);
  if (hit) sessionId = hit.state.id;
  else await sleep(200);
}
check("session created", Boolean(sessionId), String(sessionId));
log("session", sessionId);

const toolResult = (name, from = 0) => {
  const items = seen
    .slice(from)
    .filter((m) => m.type === "item.replace" && m.item?.kind === "tool" && String(m.item.name).startsWith(name))
    .map((m) => m.item);
  return items.at(-1)?.result ?? "";
};

/** Wait until the child finished the turn that started at event index `start`. */
async function waitTurnEnd(start, label) {
  for (let i = 0; i < 900; i++) {
    const s = seen.slice(start).filter((m) => m.type === "pi.status" && m.sessionId === sessionId);
    if (s.some((m) => m.running === true) && s.at(-1)?.running === false) return;
    await sleep(300);
  }
  throw new Error(`turn timeout: ${label}`);
}

// ---------------------------------------------------------------- browser
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
await ctx.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
const page = await ctx.newPage();
page.on("pageerror", (e) => log("pageerror:", e.message));
await page.goto(`${BASE}/#/s/${sessionId}`);
await page.waitForSelector(".app", { timeout: 20000 });
log("app open");

const shot = async (name) => {
  await page.screenshot({ path: path.join(OUT, `ask-${name}.png`), fullPage: false });
  log("shot", `ask-${name}.png`);
};

try {
  // -- turn 1: single question, answered from the inline panel ------------
  const start1 = seen.length;
  ws.send(
    JSON.stringify({
      type: "prompt",
      sessionId,
      text: "只调用 ask_user_question 工具一次，问我「选左边还是右边？」，选项只要「左边」和「右边」。不要做任何别的事。",
    }),
  );
  await page.waitForSelector(".ask-slot .ask-opts", { timeout: ASK_WAIT });
  check("the inline panel opens by itself when a question arrives", true);
  const progress = seen.filter((m) => m.type === "pi.status" && m.running === true).length > 0;
  check("the turn is waiting on us", progress, "");
  // D189: 宽屏上题目进「需要你」右栏，composer 只留输入框，右栏自己加宽到能读的尺寸。
  check("the panel sits in the 需要你 column", await page.locator(".queue .ask-slot .ask-opts").isVisible());
  check("the composer has no panel of its own", (await page.locator(".composer .ask-slot").count()) === 0);
  const askW = await page.evaluate(() => document.querySelector(".main").style.getPropertyValue("--queue-w"));
  check("the column widened for the answer", parseInt(askW, 10) >= 340, askW);
  // 窗口一缩，宽度按布局宽重算（D189），不留在 1280 时的 384。
  await page.setViewportSize({ width: 1100, height: 900 });
  await sleep(300);
  const narrow = await page.evaluate(() => document.querySelector(".main").style.getPropertyValue("--queue-w"));
  check("the width follows the window", parseInt(narrow, 10) === 340, narrow);
  // 用户自己把栏拖到 600：来题时只加宽、不压窄。
  const ours = await page.evaluate(() => document.querySelector(".main").style.getPropertyValue("--queue-w"));
  await page.evaluate(() => document.querySelector(".main").style.setProperty("--queue-w", "600px"));
  await page.setViewportSize({ width: 1200, height: 900 });
  await sleep(300);
  const dragged = await page.evaluate(() => document.querySelector(".main").style.getPropertyValue("--queue-w"));
  check("a column the user dragged wide is not narrowed", parseInt(dragged, 10) === 600, dragged);
  await page.evaluate((v) => document.querySelector(".main").style.setProperty("--queue-w", v), ours);
  await page.setViewportSize({ width: 1280, height: 900 });
  await sleep(300);
  await shot("panel-single");

  // Reload: the pending ask must come back from the snapshot, not from live events.
  await page.reload();
  await page.waitForSelector(".app", { timeout: 20000 });
  const replayed = await page
    .waitForSelector(".ask-slot .ask-opts", { timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  check("a reload replays the pending question", replayed);
  await shot("panel-replayed");

  await page.locator(".ask-opt", { hasText: "右边" }).click();
  await page.waitForSelector(".ask-slot", { state: "detached", timeout: 20000 });
  check("answering puts the panel away", true);
  await waitTurnEnd(start1, "question");
  const r1 = toolResult("ask_user_question", start1);
  check("the model got the chosen option", /="右边"/.test(r1), r1.slice(0, 100));

  // -- turn 2: questionnaire, two tabs, explicit submit -------------------
  const start2 = seen.length;
  ws.send(
    JSON.stringify({
      type: "prompt",
      sessionId,
      text: "只调用 ask_user_question 工具一次，一次问我两个问题：1) 主题，选项「商务」「休闲」；2) 语气，选项「正式」「轻松」。不要做任何别的事。",
    }),
  );
  await page.waitForSelector(".ask-slot .ask-opts", { timeout: ASK_WAIT });
  const tabs = await page.locator(".ask-tab").count();
  check("both questions show up as tabs", tabs === 2, String(tabs));
  await page.locator(".ask-opt", { hasText: "商务" }).click();
  await page.locator(".ask-opt", { hasText: "轻松" }).click();
  await shot("panel-multi");
  const submit = page.locator(".ask-foot .btn.primary");
  check(
    "submit becomes available once every question is answered",
    (await submit.innerText()).includes("提交"),
    await submit.innerText(),
  );
  await submit.click();
  await page.waitForSelector(".ask-slot", { state: "detached", timeout: 20000 });
  await waitTurnEnd(start2, "questionnaire");
  const r2 = toolResult("ask_user_question", start2);
  check(
    "both answers reached the model",
    /="商务"/.test(r2) && /="轻松"/.test(r2),
    r2.replace(/\n/g, " | ").slice(0, 140),
  );

  // -- turn 3: cancel ------------------------------------------------------
  const start3 = seen.length;
  ws.send(
    JSON.stringify({
      type: "prompt",
      sessionId,
      text: "只调用 ask_user_question 工具一次，问我「继续吗？」，选项「继续」「停止」。不要做任何别的事。",
    }),
  );
  await page.waitForSelector(".ask-slot .ask-opts", { timeout: ASK_WAIT });
  await page.locator(".ask-head .btn.danger-text", { hasText: "取消提问" }).click();
  await page.waitForSelector(".ask-slot", { state: "detached", timeout: 20000 });
  check("取消提问 puts the panel away", true);
  await waitTurnEnd(start3, "cancel");
  const r3 = toolResult("ask_user_question", start3);
  check("cancelling tells the model", /cancel|declined/i.test(r3), r3.slice(0, 100));

  // -- turn 4: 收起右栏后问题自己把它打开，自己写答案，答完还回收起 ----------
  //  是栏里的内容；隐藏的是它外面那一节 （收起右栏 = 那一节 hidden）。
  const queueHidden = () => page.evaluate(() => document.querySelector(".main .queue")?.parentElement?.hidden ?? false);
  // 上一轮答完后栏已经自己收回了；只在开着的时候点一下，避免把「收起」点成「展开」。
  if (!(await queueHidden())) {
    await page.locator('[data-act="queue"]').click();
    await page.waitForTimeout(300);
  }
  check("the column starts this turn collapsed", await queueHidden(), "");
  const start4 = seen.length;
  ws.send(
    JSON.stringify({
      type: "prompt",
      sessionId,
      text: "只调用 ask_user_question 工具一次，问我「继续吗？」，选项「继续」「停止」。不要做任何别的事。",
    }),
  );
  await page.waitForSelector(".queue .ask-slot .ask-opts", { timeout: ASK_WAIT });
  check("a question re-opens the collapsed column by itself", !(await queueHidden()), "");
  const autoW = await page.evaluate(
    () => parseFloat(document.querySelector(".main")?.style.getPropertyValue("--queue-w") ?? "") || 0,
  );
  check("and re-opens it at a readable width", autoW >= 340, `${autoW}px`);
  const free = page.locator(".composer-input textarea");
  await free.fill("随便写点");
  await free.press("Enter");
  await page.waitForSelector(".ask-slot", { state: "detached", timeout: 20000 });
  check("typing in the composer answers the question", true);
  await sleep(400);
  check("answering puts the column back the way it was", await queueHidden(), "");
  await waitTurnEnd(start4, "free text");
  const r4 = toolResult("ask_user_question", start4);
  check("free text reaches the model as User wrote", /="随便写点"/.test(r4), r4.slice(0, 100));

  // -- phone layout --------------------------------------------------------
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: "zh-CN",
  });
  await phone.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
  const p = await phone.newPage();
  await p.goto(`${BASE}/#/s/${sessionId}`);
  await p.waitForSelector(".app", { timeout: 20000 });
  const start5 = seen.length;
  ws.send(
    JSON.stringify({
      type: "prompt",
      sessionId,
      text: "只调用 ask_user_question 工具一次，问我「选左边还是右边？」，选项只要「左边」和「右边」。不要做任何别的事。",
    }),
  );
  await p.waitForSelector(".composer .ask-slot .ask-opts", { timeout: ASK_WAIT });
  check(
    "on a phone the panel is above the composer, not in a column",
    (await p.locator(".queue .ask-slot").count()) === 0,
  );
  await p.screenshot({ path: path.join(OUT, "ask-phone.png") });
  log("shot ask-phone.png");
  await p.locator(".ask-opt", { hasText: "左边" }).click();
  await p.waitForSelector(".ask-slot", { state: "detached", timeout: 20000 });
  await waitTurnEnd(start5, "phone");
  check("works on a 390px phone viewport", true);

  // -- turn 6: 中断 releases a pending question ------------------------
  const start6 = seen.length;
  ws.send(
    JSON.stringify({
      type: "prompt",
      sessionId,
      text: "只调用 ask_user_question 工具一次，问我「继续吗？」，选项「继续」「停止」。不要做任何别的事。",
    }),
  );
  await page.waitForSelector(".ask-slot .ask-opts", { timeout: ASK_WAIT });
  // 收起右栏 = 题目回落到 composer（D189 的窄屏/收起形态）。
  await page.locator('[data-act="queue"]').click();
  await page.waitForSelector(".composer .ask-slot .ask-opts", { timeout: 5000 });
  check("collapsing the column moves the panel to the composer", true);
  // D190: 上滑读历史 → 收成一行；往下滚回底部 → 展开；手动收起的不会被抢回来。
  await page.mouse.move(640, 320);
  await page.mouse.wheel(0, -400);
  await page.waitForSelector(".composer .ask-strip", { timeout: 3000 });
  const stripped = (await page.locator(".composer .ask-slot").count()) === 0;
  check("scrolling up folds the panel into one line", stripped);
  // D190 决定 5：收起不动草稿。这里验输入框里已经打了一半的字。
  const draft = page.locator(".composer-input textarea");
  await draft.fill("草稿还在");
  await shot("folded");
  // 上滑那一下把重新跟流的闸门压到 300ms 后（`holdFollow`），人的手不会停在这儿；这里等一下再往下滚。
  await sleep(350);
  await page.mouse.wheel(0, 4000);
  await page.waitForSelector(".composer .ask-slot .ask-head", { timeout: 3000 });
  check("scrolling back to the bottom unfolds it", (await page.locator(".composer .ask-strip").count()) === 0);
  check(
    "and the half-typed draft survived the fold",
    (await draft.inputValue()) === "草稿还在",
    await draft.inputValue(),
  );
  await draft.fill("");
  await page.locator(".composer .ask-head .btn.ghost", { hasText: "收起" }).click();
  const manualStrip = await page.locator(".composer .ask-strip").isVisible();
  await sleep(350);
  await page.mouse.wheel(0, 4000);
  await sleep(400);
  check(
    "a manual fold stays folded at the bottom",
    manualStrip && (await page.locator(".composer .ask-strip").isVisible()),
  );
  await page.locator(".composer .ask-strip .btn.primary", { hasText: "回答" }).click();
  check("回答 unfolds it again", await page.locator(".composer .ask-head").isVisible());
  await page.locator('[data-act="interrupt"]').click();
  await page.waitForSelector(".ask-slot", { state: "detached", timeout: 30000 }).catch(() => {});
  await sleep(800);
  check(
    "interrupting the run clears the panel",
    !(await page
      .locator(".ask-slot")
      .isVisible()
      .catch(() => false)),
  );
  await sleep(1500);
  const removed = seen.slice(start6).filter((m) => m.type === "ask.remove");
  check(
    "the pending ask was cancelled, not left hanging",
    removed.some((m) => m.status === "cancelled"),
    JSON.stringify(removed.map((m) => m.status)),
  );
  // 中断只结束这一轮，pi 子进程留在会话里继续待命（`owned` 仍为 true 是正常的），
  // 所以要验证的是「这一轮停了」，不是「进程没了」。
  const stopped = () => {
    const st = seen.slice(start6).filter((m) => m.type === "pi.status" && m.sessionId === sessionId);
    return st.some((m) => m.running === true) && st.at(-1)?.running === false;
  };
  for (let i = 0; i < 20 && !stopped(); i++) await sleep(500);
  check("the run really stopped", stopped(), "");
} catch (err) {
  check(`unexpected: ${err?.message ?? String(err)}`, false);
  await shot("failure").catch(() => {});
  console.log(bridgeLog.slice(-1500));
} finally {
  ws.close();
  await browser.close();
  bridge.kill();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}
