/**
 * Probe: 台前调度左栏切会话的动效性能（D593）。
 *
 * 起一份 fixture 桥（临时 agent 目录，不碰 ~/.pi/agent），5 个会话全标成 owned 让「正在工作」有 5 张卡，
 * 进台前调度后连点缩略卡切会话，断言：
 *   1. 卡片不再 transition width / height / padding / box-shadow / transform（这些每帧重排 / 重绘）；
 *   2. 切换时尺寸 / 位置变化走 WAAPI 的 translate + scale（合成线程），而且没有重放入场动画；
 *   3. 切换后动画窗口里（CPU 4x 降速）的重排 ≤ 5 次 —— 旧实现每帧都在重排整条（9–13 次）。
 * 顺带打印动画窗口里的最长帧间隔，便于和旧构建对比（STAGE_SWITCH_BASE=<旧检出> 指向别的构建）。
 *
 * Run: node probes/stage-switch.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const PORT = Number(process.env.PI_WEB_PORT ?? 7878);
const CODE = process.env.STAGE_SWITCH_BASE || REPO;
/** 指向别的构建时只量不判：拿旧构建跑出对照数字。 */
const STRICT = !process.env.STAGE_SWITCH_BASE;
const ROOT = path.join(REPO, ".scratch/stage-switch");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const BASE = `http://127.0.0.1:${PORT}`;
const CWD = REPO;

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(SESSIONS, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const assert = (cond, msg) => {
  if (!cond && !STRICT && !msg.startsWith("timeout")) {
    console.warn("(对照构建，不判)", msg.slice(0, 160));
    return;
  }
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
    throw new Error(msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 五个会话，甲最新。 */
const names = ["甲", "乙", "丙", "丁", "戊"];
for (const [i, name] of names.entries()) {
  const id = `zz-stage-sw-${i}`;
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
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  fs.utimesSync(file, new Date(), new Date(at));
}

const env = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_AGENT_DIR: AGENT,
  PI_PEER_PORT: process.env.PI_PEER_PORT || "17865",
};
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;
delete env.PI_BUILD_ID;
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], { cwd: CODE, env, stdio: ["ignore", "pipe", "pipe"] });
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
  assert(false, `timeout waiting for ${label}`);
}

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
  const context = await browser.newContext({ viewport: { width: 1180, height: 860 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  await context.addInitScript(() => localStorage.setItem("pi.stage", "1"));
  await context.addInitScript(() => {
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
              if (!s || typeof s !== "object" || typeof s.id !== "string" || !s.id.startsWith("zz-stage-sw-")) return;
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
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".stage-thumb").count()) === 5, 10000, "5 stage thumbs");
  assert((await page.getAttribute("html", "data-stage")) === "on", "stage mode on");
  await sleep(600); // 入场动画放完

  // 1. 不许再过渡会逐帧重排 / 重绘的属性。
  const props = await page.$eval(".stage-thumb", (e) => getComputedStyle(e).transitionProperty);
  for (const bad of [
    "width",
    "height",
    "padding",
    "box-shadow",
    "transform",
    "background-color",
    "border-color",
    "all",
  ]) {
    assert(!props.split(/,\s*/).includes(bad), `stage-thumb must not transition ${bad} (got ${props})`);
  }
  log("transition-property:", props);

  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const metric = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  };

  const ids = names.map((_, i) => `zz-stage-sw-${i}`);
  let worstLayouts = 0;
  let worstStyles = 0;
  let worstGap = 0;
  for (const id of [ids[2], ids[4], ids[0], ids[3], ids[1]]) {
    await page.evaluate((id) => {
      window.__gaps = [];
      let last = performance.now();
      const tick = (t) => {
        window.__gaps.push(t - last);
        last = t;
        if (window.__gaps.length < 40) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      document.querySelector(`.stage-thumb[data-id="${id}"] .stage-thumb-main`).click();
    }, id);
    // 同一个任务里点完：此刻应已起好 FLIP 动画，且没有重放入场动画。
    const anim = await page.evaluate(() =>
      [...document.querySelectorAll(".stage-thumb")].flatMap((e) =>
        e.getAnimations().map((a) => ({
          kind: a.constructor.name,
          name: a.animationName ?? a.transitionProperty ?? "",
          props: a.effect?.getKeyframes?.().flatMap((k) => Object.keys(k)) ?? [],
        })),
      ),
    );
    assert(!anim.some((a) => a.kind === "CSSAnimation"), `entry animation replayed on switch: ${JSON.stringify(anim)}`);
    const flips = anim.filter((a) => a.kind === "Animation");
    assert(flips.length > 0, `switch should start FLIP animations (got ${JSON.stringify(anim)})`);
    assert(
      flips.every((a) => a.props.includes("translate") && a.props.includes("scale") && !a.props.includes("width")),
      `FLIP only animates translate/scale (got ${JSON.stringify(flips)})`,
    );
    await until(
      () => page.$eval(`.stage-thumb[data-id="${id}"]`, (e) => e.classList.contains("active")),
      3000,
      "active",
    );
    const m0 = await metric();
    await sleep(450);
    const m1 = await metric();
    const layouts = m1.LayoutCount - m0.LayoutCount;
    const layoutMs = (m1.LayoutDuration - m0.LayoutDuration) * 1000;
    const styleMs = (m1.RecalcStyleDuration - m0.RecalcStyleDuration) * 1000;
    const styles = m1.RecalcStyleCount - m0.RecalcStyleCount;
    const gap = Math.max(...(await page.evaluate(() => window.__gaps.slice(1))));
    worstLayouts = Math.max(worstLayouts, layouts);
    worstStyles = Math.max(worstStyles, styles);
    worstGap = Math.max(worstGap, gap);
    log(
      `switch → ${id}: flips=${flips.length} layouts(450ms)=${layouts} layout=${layoutMs.toFixed(1)}ms styles=${styles} style=${styleMs.toFixed(1)}ms maxFrameGap=${gap.toFixed(1)}ms`,
    );
  }
  log(`worst: layouts=${worstLayouts} styles=${worstStyles} frameGap=${worstGap.toFixed(1)}ms`);
  // 450ms ≈ 27 帧：旧实现每帧都重排整条（9–13 次）；现在只剩切会话本身的 3 次左右。
  // 样式重算次数只打印不判：合成线程上的过渡 / 对话气泡的入场动画也会让 Chrome 每帧在主线程记一次轻量更新。
  assert(worstLayouts <= 5, `animation window should not relayout every frame (got ${worstLayouts})`);

  console.log("ALL OK");
} catch (err) {
  console.error(String(err?.message ?? err));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  bridge.kill();
}
