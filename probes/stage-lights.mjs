/**
 * Probe: 台前调度对话窗的三颗窗口灯（#1050）：按系统摆放 + 归档 / 调宽 / 整页全屏。
 *
 * 起一份 fixture 桥（临时 agent 目录 + 临时状态目录，不碰 ~/.pi/agent），3 个会话全标 owned，
 * 平台用 addInitScript 模拟 navigator（macOS / Windows）。断言只看用户可见的外部行为：
 *   ① macOS：灯在标题栏左侧、从左到右红黄绿；Windows：灯在右侧、从左到右绿黄红、红贴最右。
 *   ② 三颗是真实 <button>，title / aria-label 正确，Tab 可达；空态红灯禁用、黄绿可用。
 *   ③ 红灯：当前会话进 manage.json 的 archived，html[data-stage="on"] 保持，落邻居 / 空态。
 *   ④ 黄灯：调宽开关 —— 拖柄出现 / 收起、拖动变宽保持居中、clamp 520px 与所在列宽、
 *      宽度写 localStorage `pi.stageChatW` 并在刷新 / 切会话后保留、拖柄切会话 / 刷新后默认收起、
 *      右栏展开按剩余列宽 clamp 且收起后恢复记住值、普通布局与窄栏无残留。
 *   ⑤ 绿灯：整页全屏（documentElement）、激活态与文案切换、再点 / 浏览器退出（fullscreenchange）同步、
 *      切会话与归档当前会话不退全屏、空态可用；fullscreenEnabled=false 与 requestFullscreen 拒绝
 *      时出轻提示、不进全屏、不改布局。
 *
 * Run: node probes/stage-lights.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const PORT = Number(process.env.PI_WEB_PORT ?? 7879);
const ROOT = path.join(REPO, ".scratch/stage-lights");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const BASE = `http://127.0.0.1:${PORT}`;
const CWD = REPO;

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(SESSIONS, { recursive: true });
// 预置 ★ 行：红灯归档当前会话后的落点走现有 switchAfterArchive 的「右邻」，邻友得在 ★ 行里。
fs.writeFileSync(
  path.join(STATE, "manage.json"),
  JSON.stringify({ pin: ["zz-lights-1", "zz-lights-2"], order: [], archived: [] }),
);

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 三个会话，甲最新（当前打开）；红灯归档用。 */
const names = ["甲", "乙", "丙"];
const files = {};
for (const [i, name] of names.entries()) {
  const id = `zz-lights-${i}`;
  const dir = path.join(SESSIONS, `--${id}--`);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date(Date.now() - (i + 1) * 3600_000).toISOString();
  const rows = [
    { type: "session", version: 3, id, timestamp: at, cwd: CWD },
    {
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: at,
      message: { role: "user", content: [{ type: "text", text: `${name}的工作` }] },
    },
    { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name },
  ];
  files[name] = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(files[name], rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  fs.utimesSync(files[name], new Date(), new Date(at));
}

const manage = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(STATE, "manage.json"), "utf8"));
  } catch {
    return { pin: [], order: [], archived: [] };
  }
};

const env = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_AGENT_DIR: AGENT,
  PI_PEER_PORT: process.env.PI_PEER_PORT || "17879",
};
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;
delete env.PI_BUILD_ID;
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));

async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      void 0; // retry until timeout
    }
    await sleep(100);
  }
  console.error(bridgeOut.join("").slice(-2000));
  throw new Error(`timeout waiting for ${label}`);
}

/** 标记 fixture 会话 owned（必要的话 locked），让「正在工作」条有卡。 */
const WS_PATCH = () => {
  const Native = window.WebSocket;
  class Patched extends Native {
    set onmessage(fn) {
      if (typeof fn !== "function") {
        super.onmessage = fn;
        return;
      }
      super.onmessage = (ev) => {
        let data = ev.data;
        try {
          const msg = JSON.parse(data);
          let changed = false;
          const fixture = (s) => {
            if (!s || typeof s !== "object" || typeof s.id !== "string" || !s.id.startsWith("zz-lights-")) return;
            if (!s.owned) {
              s.owned = true;
              changed = true;
            }
          };
          if (Array.isArray(msg.sessions)) msg.sessions.forEach(fixture);
          if (msg.state && typeof msg.state === "object") fixture(msg.state);
          if (Array.isArray(msg.states)) msg.states.forEach(fixture);
          if (changed) data = JSON.stringify(msg);
        } catch {
          void 0; // non-JSON frame: pass through
        }
        fn.call(this, new MessageEvent("message", { data }));
      };
    }
    get onmessage() {
      return super.onmessage;
    }
  }
  window.WebSocket = Patched;
};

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
  const context = await browser.newContext({ viewport: { width: 2000, height: 1000 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  await context.addInitScript(() => localStorage.setItem("pi.stage", "1"));
  await context.addInitScript(WS_PATCH);
  // macOS 桌面（默认壳：无触摸点）。
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "userAgentData", {
      get: () => ({ platform: "macOS" }),
      configurable: true,
    });
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel", configurable: true });
    Object.defineProperty(navigator, "maxTouchPoints", { get: () => 0, configurable: true });
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(`${BASE}/#/s/zz-lights-0`, { waitUntil: "networkidle" });
  await page.waitForSelector(".stage-thumb", { timeout: 10000 });
  await sleep(600);
  await until(async () => (await page.locator(".stage-thumb").count()) === 3, 8000, "3 stage thumbs");
  await until(
    async () => (await page.$eval(".stage-chat-name", (e) => e.textContent)) === "甲",
    10000,
    "甲 is current",
  );
  check("① 台前调度已开", (await page.getAttribute("html", "data-stage")) === "on");
  await sleep(600); // 入场动画放完

  const paneW = () => page.$eval(".chat-pane", (e) => e.offsetWidth); // 布局 px：#app 的 zoom 不掺和

  const lightsBox = async () => {
    const lb = await page.locator(".stage-lights").boundingBox();
    const hb = await page.locator(".stage-chat-head").boundingBox();
    return { lb, hb };
  };

  // ---- ① macOS：灯在标题栏左侧，从左到右红黄绿。
  {
    const { lb, hb } = await lightsBox();
    check("① 灯在标题栏左侧", lb.x < hb.x + hb.width / 2, JSON.stringify({ lb, hb }));
    const order = await page.$$eval(".stage-lights button", (els) =>
      els.map((e) => getComputedStyle(e).backgroundColor),
    );
    const uniq = (a) => [...new Set(a)].length === 3;
    check("① 三颗灯三种色、共 3 颗", order.length === 3 && uniq(order), order.join(" | "));
    // 红 = --mac-traffic-close 的实底；首颗在左时它应是红。
    const rgb = await page.$eval(".stage-lights button:first-child", (e) => getComputedStyle(e).backgroundColor);
    const isClose = await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.style.background = "var(--mac-traffic-close)";
      document.body.append(probe);
      const v = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return v;
    });
    check("① 左起第一颗是红灯（--mac-traffic-close）", rgb === isClose, `${rgb} vs ${isClose}`);
    check("① 平台标记 data-stage-lights=left", (await page.getAttribute("html", "data-stage-lights")) === "left");
    const box = await page.locator(".stage-lights button:first-child").boundingBox();
    check("① 灯是按钮形态可点", box && box.width > 4 && box.height > 4, JSON.stringify(box));
  }

  // ---- ② button / title / aria-label / Tab 可达；当前会话下三颗都可用。
  {
    const metas = await page.$$eval(".stage-lights button", (els) =>
      els.map((e) => ({
        tag: e.tagName,
        title: e.getAttribute("title"),
        aria: e.getAttribute("aria-label"),
        dis: e.disabled,
      })),
    );
    check(
      "② 三颗都是 <button>",
      metas.every((m) => m.tag === "BUTTON"),
      JSON.stringify(metas),
    );
    check(
      "② 都带 title 与 aria-label",
      metas.every((m) => m.title && m.aria),
      JSON.stringify(metas),
    );
    check(
      "② 有会话时红灯可用",
      metas.every((m) => !m.dis),
      JSON.stringify(metas),
    );
    const first = page.locator(".stage-lights button").first();
    await first.focus();
    await page.keyboard.press("Tab");
    const focus2 = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
    await page.keyboard.press("Tab");
    const focus3 = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
    check("② Tab 在三颗灯间可达", focus2 === "调宽对话窗" && focus3 === "全屏", `${focus2} → ${focus3}`);
  }

  // ---- ⑤a 绿灯：整页全屏、激活态与文案、浏览器退出（fullscreenchange）同步。
  {
    const green = page.locator(".stage-lights button").nth(2);
    const title0 = (await green.getAttribute("title")) ?? "";
    await green.click();
    await page.waitForFunction(() => document.fullscreenElement === document.documentElement, null, { timeout: 5000 });
    check("⑤a 点击进入整页全屏", await page.evaluate(() => document.fullscreenElement === document.documentElement));
    const title1 = (await green.getAttribute("title")) ?? "";
    check("⑤a 全屏中 title 变为退出全屏", title1 !== title0 && title1.includes("退出"), `${title0} → ${title1}`);
    // 浏览器自身退出（Esc 在真浏览器里是浏览器 UI 层行为，headless 不触发）：用 exitFullscreen() 走同一条 fullscreenchange 路径。
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction(() => document.fullscreenElement === null, null, { timeout: 5000 });
    await sleep(200); // fullscreenchange 的同步要落完
    const title2 = (await green.getAttribute("title")) ?? "";
    check("⑤a 浏览器退出后 title 经 fullscreenchange 复位", title2 === title0, `${title1} → ${title2}`);
    // 再点绿灯退出：这回点完要真的退出来。
    await green.click();
    await page.waitForFunction(() => document.fullscreenElement === document.documentElement, null, { timeout: 5000 });
    await green.click();
    await page.waitForFunction(() => document.fullscreenElement === null, null, { timeout: 5000 });
    check("⑤a 再点绿灯退出全屏", (await page.evaluate(() => document.fullscreenElement)) === null);
  }

  // ---- ④a 黄灯：拖柄显隐 + 拖动变宽 + 居中 + clamp + localStorage。
  {
    const yellow = page.locator(".stage-lights button").nth(1);
    await yellow.click();
    await page.waitForSelector(".stage-chat-grip", { timeout: 3000 });
    check("④a 点黄灯出现拖柄", (await page.locator(".stage-chat-grip").count()) === 1);
    const gbAlign = await page.locator(".stage-chat-grip").boundingBox();
    const paneBox = await page.locator(".chat-pane").boundingBox();
    check(
      "④a 拖柄贴在对话窗右缘",
      Boolean(gbAlign && paneBox) && Math.abs(gbAlign.x + gbAlign.width - (paneBox.x + paneBox.width)) <= 3,
      JSON.stringify({ grip: gbAlign, pane: paneBox }),
    );
    await page.screenshot({ path: path.join(ROOT, "1-grip.png") });

    const w0 = await paneW();
    const center0 = await page.$eval(
      ".chat-pane",
      (e) => e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2,
    );
    const before = await page.evaluate(() => localStorage.getItem("pi.stageChatW"));
    // 向右拖 80px：窗应变宽。
    const grip = page.locator(".stage-chat-grip");
    const gb = await grip.boundingBox();
    await page.mouse.move(gb.x + gb.width / 2, gb.y + 200);
    await page.mouse.down();
    await sleep(120); // 让 pointerdown / setPointerCapture 落稳
    await page.mouse.move(gb.x + gb.width / 2 + 80, gb.y + 200, { steps: 8 });
    await sleep(120);
    await page.mouse.up();
    await sleep(200);
    const w1 = await paneW();
    const center1 = await page.$eval(
      ".chat-pane",
      (e) => e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2,
    );
    check("④a 拖柄拖动变宽", w1 > w0 + 40, `${w0} → ${w1}`);
    check("④a 窗保持居中（中心位移 ≤ 6px）", Math.abs(center1 - center0) <= 6, `centerDelta=${center1 - center0}`);
    const after = await page.evaluate(() => localStorage.getItem("pi.stageChatW"));
    check("④a 宽度写进 localStorage pi.stageChatW", after !== before && Number(after) > 940, `${before} → ${after}`);
    const stored = Number(after);

    // 刷新：宽度保留、拖柄默认收起。
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".stage-thumb", { timeout: 10000 });
    await sleep(400);
    check("④b 刷新后拖柄默认收起", (await page.locator(".stage-chat-grip").count()) === 0);
    const wReload = await paneW();
    check("④b 刷新后宽度保留", Math.abs(wReload - stored) <= 8, `stored=${stored} got=${wReload}`);
    // 再次点黄灯：拖柄出现，宽度还是记住的；再点收起。
    await page.locator(".stage-lights button").nth(1).click();
    await page.waitForSelector(".stage-chat-grip", { timeout: 3000 });
    const wReopen = await paneW();
    check("④c 重开拖柄宽度仍是记住值", Math.abs(wReopen - stored) <= 8, `${wReopen} vs ${stored}`);
    await page.locator(".stage-lights button").nth(1).click();
    await sleep(150);
    check("④c 再点黄灯收起拖柄", (await page.locator(".stage-chat-grip").count()) === 0);
    const wAfterHide = await paneW();
    check("④c 收起拖柄后宽度回到记住值", Math.abs(wAfterHide - stored) <= 8, `${wAfterHide} vs ${stored}`);

    // clamp 下限 520px：把记住值清掉再猛拖。
    await page.evaluate(() => {
      localStorage.setItem("pi.stageChatW", "940");
      document.documentElement.style.removeProperty("--stage-chat-w"); // var 也回到默认 940
    });
    await page.locator(".stage-lights button").nth(1).click();
    await page.waitForSelector(".stage-chat-grip", { timeout: 3000 });
    const gb2 = await page.locator(".stage-chat-grip").boundingBox();
    await page.mouse.move(gb2.x + gb2.width / 2, gb2.y + 200);
    await page.mouse.down();
    await page.mouse.move(30, gb2.y + 200, { steps: 10 });
    await page.mouse.up();
    await sleep(200);
    const minW = await paneW();
    check("④d 拖过下限 clamp 到 520px", Math.abs(minW - 520) <= 2, `width=${minW}`);
    // 清回干净状态：拖柄收起、记住值回到 940（CSS 变量也一起回默认，后续右栏测试才看得到收窄）。
    await page.evaluate(() => {
      localStorage.setItem("pi.stageChatW", "940");
      document.documentElement.style.removeProperty("--stage-chat-w");
    });
    await page.locator(".stage-lights button").nth(1).click();
    await sleep(150);
  }

  // ---- ④e 右栏展开：按剩余列宽 clamp，收起恢复记住值。
  {
    await page.setViewportSize({ width: 1600, height: 900 });
    await sleep(300);
    await page.locator(".stage-lights button").nth(1).click();
    await page.waitForSelector(".stage-chat-grip", { timeout: 3000 });
    const wBefore = await paneW();
    // 展开右栏（页签条第一颗「需要你」）。
    await page.locator(".stage-rail-tab").first().click();
    await until(async () => (await page.getAttribute("html", "data-stage-right")) === "open", 5000, "right pane open");
    await sleep(300);
    const wOpen = await paneW();
    check("④e 右栏展开时对话窗收窄", wOpen < wBefore - 40, `${wBefore} → ${wOpen}`);
    const stored = Number(await page.evaluate(() => localStorage.getItem("pi.stageChatW")));
    check("④e 记住值未被覆盖（仍 940）", stored === 940, `stored=${stored}`);
    await page.locator(".stage-rail-tab.on").first().click();
    await until(async () => (await page.getAttribute("html", "data-stage-right")) === "off", 5000, "right pane closed");
    await sleep(300);
    const wClosed = await paneW();
    check("④e 右栏收起恢复记住的宽度", Math.abs(wClosed - stored) <= 8, `${wClosed} vs ${stored}`);
    await page.locator(".stage-lights button").nth(1).click();
    await sleep(150);
    check("④e 收起拖柄", (await page.locator(".stage-chat-grip").count()) === 0);
  }

  // ---- ④f 窄栏与普通布局无残留。
  {
    await page.setViewportSize({ width: 800, height: 860 });
    await until(async () => (await page.getAttribute("html", "data-compact")) === "true", 5000, "compact on");
    await sleep(300);
    check(
      "④f 窄栏无灯与拖柄",
      !(await page.locator(".stage-lights").isVisible()) &&
        !(await page.locator(".stage-chat-grip").isVisible()) &&
        (await page.locator(".stage-chat-grip").count()) === 0,
    );
    await page.setViewportSize({ width: 1600, height: 900 });
    await until(async () => (await page.getAttribute("html", "data-compact")) === "false", 5000, "compact off");
    await until(async () => (await page.locator(".stage-thumb").count()) === 3, 5000, "stage back");
  }

  // ---- ④g 退出台前调度回普通布局：无窗口灯 / 拖柄残留，再进台前调度正常。
  {
    await page.locator(".stage-toggle").click();
    await until(async () => (await page.getAttribute("html", "data-stage")) === "off", 5000, "stage off");
    check(
      "④g 普通布局无窗口灯与拖柄",
      !(await page.locator(".stage-lights").isVisible()) &&
        (await page.locator(".stage-chat-grip").count()) === 0 &&
        (await page.getAttribute("html", "data-stage-lights")) === null &&
        (await page.getAttribute("html", "data-stage-grip")) === null,
    );
    await page.locator(".stage-toggle").click();
    await until(async () => (await page.getAttribute("html", "data-stage")) === "on", 5000, "stage on again");
    await until(async () => (await page.locator(".stage-thumb").count()) === 3, 5000, "stage thumbs back");
  }

  // ---- ③ 红灯：归档当前会话，落邻居，台前调度保持。
  {
    const red = page.locator(".stage-lights button").first();
    await red.click();
    await until(() => manage().archived.includes("zz-lights-0"), 5000, "red archive persisted");
    check("③ 红灯归档当前会话进 manage.json", manage().archived.includes("zz-lights-0"));
    check("③ 台前调度保持", (await page.getAttribute("html", "data-stage")) === "on");
    await until(
      async () =>
        (await page.$eval(".stage-chat-name", (e) => e.textContent)) === "乙" ||
        (await page.locator(".stage-empty").count()) === 1,
      5000,
      "landed on neighbor",
    );
    const landed = await page.$eval(".stage-chat-name", (e) => e.textContent);
    check("③ 落到邻居（乙）", landed === "乙", `landed=${landed}`);
  }

  // ---- ⑤b 全屏中切会话 / 归档当前会话不退全屏；绿灯空态可用；红灯空态禁用。
  {
    const green = page.locator(".stage-lights button").nth(2);
    await green.click();
    await page.waitForFunction(() => document.fullscreenElement === document.documentElement, null, { timeout: 5000 });
    await page.locator('.stage-thumb[data-id="zz-lights-2"] .stage-thumb-main').click();
    await until(
      async () => (await page.$eval(".stage-chat-name", (e) => e.textContent)) === "丙",
      5000,
      "switched to 丙",
    );
    check("⑤b 切会话不退全屏", await page.evaluate(() => document.fullscreenElement === document.documentElement));
    await page.locator(".stage-lights button").first().click();
    await until(() => manage().archived.includes("zz-lights-2"), 5000, "archive 丙 persisted");
    check(
      "⑤b 归档当前会话不退全屏",
      await page.evaluate(() => document.fullscreenElement === document.documentElement),
    );
    // 退全屏，走到空态：只剩乙（当前）。归档乙 → 空态。
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction(() => document.fullscreenElement === null, null, { timeout: 5000 });
    await page.locator(".stage-lights button").first().click();
    await until(async () => (await page.locator(".stage-empty").count()) === 1, 5000, "empty state");
    const metas = await page.$$eval(".stage-lights button", (els) =>
      els.map((e) => ({ dis: e.disabled, title: e.getAttribute("title") })),
    );
    check("⑤c 空态红灯禁用", metas[0].dis === true, JSON.stringify(metas[0]));
    check("⑤c 空态黄灯绿灯可用", metas[1].dis === false && metas[2].dis === false, JSON.stringify(metas));
    // 空态绿灯仍可全屏。
    await page.locator(".stage-lights button").nth(2).click();
    await page.waitForFunction(() => document.fullscreenElement === document.documentElement, null, { timeout: 5000 });
    check(
      "⑤c 空态绿灯可用（进全屏）",
      await page.evaluate(() => document.fullscreenElement === document.documentElement),
    );
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction(() => document.fullscreenElement === null, null, { timeout: 5000 });
  }

  // ---- ⑤d 拒绝全屏：提示出现、不进全屏、不改布局。
  {
    const deny = await browser.newContext({ viewport: { width: 2000, height: 1000 }, locale: "zh-CN" });
    await deny.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
    await deny.addInitScript(() => localStorage.setItem("pi.stage", "1"));
    await deny.addInitScript(WS_PATCH);
    await deny.addInitScript(() => {
      Object.defineProperty(navigator, "userAgentData", { get: () => ({ platform: "macOS" }), configurable: true });
      Element.prototype.requestFullscreen = () => Promise.reject(new TypeError("denied"));
    });
    const dpage = await deny.newPage();
    await dpage.goto(`${BASE}/#/s/zz-lights-1`, { waitUntil: "networkidle" });
    await until(
      async () => (await dpage.$eval(".stage-chat-name", (e) => e.textContent)) === "乙",
      10000,
      "deny page current 乙",
    );
    await sleep(400);
    await dpage.locator(".stage-lights button").nth(2).click();
    await sleep(500);
    const toast = await dpage.locator(".fail-toast").count();
    check("⑤d requestFullscreen 拒绝时出轻提示", toast >= 1, `toast=${toast}`);
    check("⑤d 没进全屏", (await dpage.evaluate(() => document.fullscreenElement)) === null);
    const paneW = await dpage.$eval(".chat-pane", (e) => e.offsetWidth);
    check("⑤d 不降级改布局（对话窗仍在 940 宽）", Math.abs(paneW - 940) <= 30, `width=${paneW}`);
    await deny.close();
  }

  // ---- ⑤e fullscreenEnabled=false：不出全屏、给轻提示、不改布局。
  {
    const nofs = await browser.newContext({ viewport: { width: 2000, height: 1000 }, locale: "zh-CN" });
    await nofs.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
    await nofs.addInitScript(() => localStorage.setItem("pi.stage", "1"));
    await nofs.addInitScript(WS_PATCH);
    await nofs.addInitScript(() => {
      Object.defineProperty(navigator, "userAgentData", { get: () => ({ platform: "macOS" }), configurable: true });
      Object.defineProperty(Document.prototype, "fullscreenEnabled", { get: () => false, configurable: true });
    });
    const nfpage = await nofs.newPage();
    await nfpage.goto(`${BASE}/#/s/zz-lights-1`, { waitUntil: "networkidle" });
    await until(
      async () => (await nfpage.$eval(".stage-chat-name", (e) => e.textContent)) === "乙",
      10000,
      "nofs page current 乙",
    );
    await sleep(400);
    await nfpage.locator(".stage-lights button").nth(2).click();
    await sleep(500);
    const toast = await nfpage.locator(".fail-toast").count();
    check("⑤e fullscreenEnabled=false 时出轻提示", toast >= 1, `toast=${toast}`);
    check("⑤e 没进全屏", (await nfpage.evaluate(() => document.fullscreenElement)) === null);
    const width = await nfpage.$eval(".chat-pane", (e) => e.offsetWidth);
    check("⑤e 不降级改布局（对话窗仍在 940 宽）", Math.abs(width - 940) <= 30, `width=${width}`);
    await nofs.close();
  }

  // ---- ①b Windows：灯在右侧、绿黄红、红贴最右。
  {
    const winCtx = await browser.newContext({ viewport: { width: 2000, height: 1000 }, locale: "zh-CN" });
    await winCtx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
    await winCtx.addInitScript(() => localStorage.setItem("pi.stage", "1"));
    await winCtx.addInitScript(WS_PATCH);
    await winCtx.addInitScript(() => {
      Object.defineProperty(navigator, "userAgentData", { get: () => ({ platform: "Windows" }), configurable: true });
    });
    const wpage = await winCtx.newPage();
    await wpage.goto(`${BASE}/#/s/zz-lights-1`, { waitUntil: "networkidle" });
    await until(
      async () => (await wpage.$eval(".stage-chat-name", (e) => e.textContent)) === "乙",
      10000,
      "win page current 乙",
    );
    await sleep(500);
    await until(() => !manage().archived.includes("zz-lights-1"), 5000, "乙 revived before win test");
    check("①b 平台标记 data-stage-lights=right", (await wpage.getAttribute("html", "data-stage-lights")) === "right");
    const lb = await wpage.locator(".stage-lights").boundingBox();
    const hb = await wpage.locator(".stage-chat-head").boundingBox();
    check("①b 灯在标题栏右侧", lb.x + lb.width > hb.x + hb.width / 2, JSON.stringify({ lb, hb }));
    const firstRgb = await wpage.$eval(".stage-lights button:first-child", (e) => getComputedStyle(e).backgroundColor);
    const closeRgb = await wpage.evaluate(() => {
      const probe = document.createElement("i");
      probe.style.background = "var(--mac-traffic-close)";
      document.body.append(probe);
      const v = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return v;
    });
    check("①b 左起第一颗是绿灯（红已镜像到右）", firstRgb !== closeRgb, `${firstRgb} vs ${closeRgb}`);
    const lastRgb = await wpage.$eval(".stage-lights button:last-child", (e) => getComputedStyle(e).backgroundColor);
    check("①b 红贴最右", lastRgb === closeRgb, `${lastRgb} vs ${closeRgb}`);
    // 红灯功能在镜像位（最右）照样归档。
    await wpage.locator(".stage-lights button:last-child").click();
    await until(() => manage().archived.includes("zz-lights-1"), 5000, "win red archive");
    check("①b 镜像位红灯照样归档当前会话", (await wpage.getAttribute("html", "data-stage")) === "on");
    await winCtx.close();
  }

  console.log(bad ? `\n${bad} 项失败` : "\n全过");
  if (bad) process.exitCode = 1;
} catch (err) {
  console.error(String(err?.message ?? err));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  bridge.kill();
}
