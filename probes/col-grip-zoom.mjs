/**
 * Probe: 左右栏分隔条（`.col-grip`）在界面字号缩放下的拖动。
 *
 * 背景（D605）：`#app` 上有 `zoom: var(--ui-scale)`（默认 1.25），`clientX` / `getBoundingClientRect()`
 * 是视觉 px，而 `--sessions-w` / `--queue-w` 是布局 px。分隔条拖拽曾直接拿视觉位移写 CSS 变量：
 *   - 字号 125% 下拖 100px 实际跑 125px，起手还会跳一截（不跟手）；
 *   - 宽度已经存到上限（如 `pi.queueW=600`）的用户无论如何拖都像钉死一样（个别用户「无法拖动右栏」）。
 *
 * 这个探针量**视觉**位移（1:1 跟手），覆盖 100% / 125% / 150% 三档字号、左右两条分隔条、
 * 双击复位、以及 `pi.queueW=600` 的「存到上限」场景。修前 125% / 150% 与存满场景全红。
 *
 * Run: node probes/col-grip-zoom.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";

const { chromium } = await loadPlaywright();
const PORT = Number(process.env.PI_WEB_PORT ?? (await freePort()));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "pi-col-grip-"));
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};

fs.mkdirSync(SESSIONS, { recursive: true });
for (let i = 0; i < 3; i++) {
  const id = `zz-colgrip-${i}`;
  const dir = path.join(SESSIONS, `--${id}--`);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date(Date.now() - (i + 1) * 3600_000).toISOString();
  fs.writeFileSync(
    path.join(dir, `${id}.jsonl`),
    [
      { type: "session", version: 3, id, timestamp: at, cwd: REPO },
      {
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: at,
        message: { role: "user", content: [{ type: "text", text: `会话 ${i}` }] },
      },
      { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name: `甲${i}` },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n",
  );
}

const env = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_STATE: STATE,
  PI_WEB_ROOT: path.join(REPO, "web", "dist"),
  PI_WEB_TUNNEL: "0",
  PI_WEB_NO_EXT: "1",
  PI_WEB_WHATS_NEW: "0",
  PI_AGENT_DIR: AGENT,
  PI_BIN: path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs"),
  PI_PEER: "0",
  PI_HOST_DISABLE: "1",
};
for (const k of [
  "PI_HOST_LINK",
  "PI_HOST_PID",
  "PI_WEB_LOOPBACK",
  "PI_WEB_LOOPBACK_TOKEN",
  "PI_PEER_PORT",
  "PI_SESSION_FILE",
  "PI_SESSION_ID",
  "PI_BUILD_ID",
])
  delete env[k];
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
let bridgeLog = "";
bridge.stdout.on("data", (b) => (bridgeLog += b));
bridge.stderr.on("data", (b) => (bridgeLog += b));

async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      // 桥还没起来 / 页面还没就绪，继续轮询
    }
    await sleep(150);
  }
  console.error(bridgeLog.slice(-2000));
  throw new Error(`timeout waiting for ${label}`);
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
  const setCookie = login.headers.getSetCookie?.() ?? [login.headers.get("set-cookie") ?? ""];
  const cookie = (setCookie[0] ?? "").split(";")[0];

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 3, 10000, "3 cards");

  const setPrefs = async (prefs) => {
    await page.evaluate((p) => localStorage.setItem("pi.prefs", JSON.stringify(p)), prefs);
    await page.reload({ waitUntil: "networkidle" });
    await until(async () => (await page.locator(".session-card").count()) >= 3, 10000, "3 cards after reload");
    await sleep(150);
  };

  const metrics = () =>
    page.evaluate(() => {
      const r = (sel) => {
        const b = document.querySelector(sel)?.getBoundingClientRect();
        return b ? { l: b.left, r: b.right, w: b.width } : null;
      };
      const main = document.querySelector(".main");
      const gl = document.querySelector(".col-grip.grip-l");
      const gr = document.querySelector(".col-grip.grip-r");
      const center = (b) => (b ? b.left + b.width / 2 : NaN);
      const tracks = getComputedStyle(main)
        .gridTemplateColumns.trim()
        .split(/\s+/)
        .map((v) => Math.round(parseFloat(v)));
      return {
        zoom: Number.parseFloat(getComputedStyle(document.getElementById("app")).zoom) || 1,
        compact: document.documentElement.dataset.compact === "true",
        sessionsW: r(".pane[data-region='sessions']")?.w ?? 0,
        queueW: r(".pane[data-region='queue']")?.w ?? 0,
        gripL: center(gl?.getBoundingClientRect()),
        gripR: center(gr?.getBoundingClientRect()),
        hitR:
          document.elementFromPoint(
            center(gr?.getBoundingClientRect()),
            gr ? gr.getBoundingClientRect().top + 40 : 0,
          ) === gr,
        sessionsVar: parseInt(main?.style.getPropertyValue("--sessions-w") ?? "", 10),
        queueVar: parseInt(main?.style.getPropertyValue("--queue-w") ?? "", 10),
        sessionsTrack: tracks.length === 3 ? tracks[0] : NaN,
        queueTrack: tracks.length === 3 ? tracks[2] : NaN,
      };
    });

  const drag = async (sel, dx) => {
    const b = await page.locator(sel).boundingBox();
    const x = b.x + b.width / 2;
    const y = b.y + 80;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await sleep(40);
    await page.mouse.move(x + dx, y, { steps: 10 });
    await sleep(40);
    await page.mouse.up();
    await sleep(120);
  };

  // ---- ① 100% / 125% / 150%：左右两条分隔条都视觉 1:1 跟手；双击复位。
  for (const scale of [1, 1.25, 1.5]) {
    await page.evaluate(() => {
      localStorage.removeItem("pi.sessionsW");
      localStorage.removeItem("pi.queueW");
    });
    await setPrefs({ scale });
    const m0 = await metrics();
    check(
      `${scale} 字号：桌面三栏、两条分隔条可见`,
      !m0.compact && Number.isFinite(m0.gripL) && Number.isFinite(m0.gripR),
      JSON.stringify({ compact: m0.compact, gripL: m0.gripL, gripR: m0.gripR }),
    );
    check(`${scale} 字号：右分隔条命中区可命中`, m0.hitR);

    await drag(".col-grip.grip-l", 100);
    const mL = await metrics();
    check(
      `${scale} 字号：左分隔条拖 +100px 视觉位移也是 +100px`,
      Math.abs(mL.gripL - m0.gripL - 100) <= 4,
      `Δ=${(mL.gripL - m0.gripL).toFixed(1)}`,
    );
    const savedL = Number(await page.evaluate(() => localStorage.getItem("pi.sessionsW")));
    check(
      `${scale} 字号：pi.sessionsW 落盘的是布局 px 且等于当前列宽`,
      Number.isFinite(savedL) &&
        Math.abs(savedL - mL.sessionsVar) <= 1 &&
        Math.abs(savedL - mL.sessionsTrack) <= 1 &&
        Math.abs(savedL - (m0.sessionsTrack + 100 / m0.zoom)) <= 4,
      `saved=${savedL} var=${mL.sessionsVar} track=${mL.sessionsTrack} before=${m0.sessionsTrack} zoom=${mL.zoom}`,
    );

    await page.locator(".col-grip.grip-l").dblclick();
    await sleep(120);
    const mResetL = await metrics();
    check(
      `${scale} 字号：双击左分隔条复位`,
      Math.abs(mResetL.gripL - m0.gripL) <= 3,
      `${m0.gripL.toFixed(1)} → ${mResetL.gripL.toFixed(1)}`,
    );
    check(
      `${scale} 字号：双击清掉 pi.sessionsW`,
      (await page.evaluate(() => localStorage.getItem("pi.sessionsW"))) === null,
    );

    await drag(".col-grip.grip-r", -100);
    const mR = await metrics();
    check(
      `${scale} 字号：右分隔条拖 -100px 视觉位移也是 -100px`,
      Math.abs(mR.gripR - m0.gripR + 100) <= 4,
      `Δ=${(mR.gripR - m0.gripR).toFixed(1)}`,
    );
    const savedR = Number(await page.evaluate(() => localStorage.getItem("pi.queueW")));
    check(
      `${scale} 字号：pi.queueW 落盘的是布局 px 且等于当前列宽`,
      Number.isFinite(savedR) &&
        Math.abs(savedR - mR.queueVar) <= 1 &&
        Math.abs(savedR - mR.queueTrack) <= 1 &&
        Math.abs(savedR - (m0.queueTrack + 100 / m0.zoom)) <= 4,
      `saved=${savedR} var=${mR.queueVar} track=${mR.queueTrack} before=${m0.queueTrack} zoom=${mR.zoom}`,
    );

    await page.locator(".col-grip.grip-r").dblclick();
    await sleep(120);
    const mResetR = await metrics();
    check(
      `${scale} 字号：双击右分隔条复位`,
      Math.abs(mResetR.gripR - m0.gripR) <= 3,
      `${m0.gripR.toFixed(1)} → ${mResetR.gripR.toFixed(1)}`,
    );
    check(`${scale} 字号：双击清掉 pi.queueW`, (await page.evaluate(() => localStorage.getItem("pi.queueW"))) === null);
  }

  // ---- ② 宽度已经存到上限（pi.queueW=600，125% 字号）：拖动不再钉死，立即跟手。
  await page.evaluate(() => {
    localStorage.removeItem("pi.sessionsW");
    localStorage.setItem("pi.queueW", "600");
  });
  await setPrefs({ scale: 1.25 });
  const mMax = await metrics();
  check(
    "存满上限：右分隔条可命中、宽度是 600 布局 px",
    mMax.hitR && mMax.queueVar === 600,
    `var=${mMax.queueVar} hit=${mMax.hitR}`,
  );
  await drag(".col-grip.grip-r", 80);
  const mShrink = await metrics();
  check(
    "存满上限：向右拖 80px，右栏立刻收窄 80px",
    Math.abs(mMax.queueW - mShrink.queueW - 80) <= 5 && Math.abs(mShrink.queueVar - (600 - 80 / 1.25)) <= 2,
    `queueVisual ${mMax.queueW.toFixed(1)} → ${mShrink.queueW.toFixed(1)} var=${mShrink.queueVar}`,
  );
  await drag(".col-grip.grip-r", -80);
  const mGrow = await metrics();
  check(
    "存满上限：再向左拖 80px，回到上限 600 且视觉回来 80px",
    mGrow.queueVar === 600 && Math.abs(mGrow.queueW - mMax.queueW) <= 5,
    `queueVisual ${mShrink.queueW.toFixed(1)} → ${mGrow.queueW.toFixed(1)} var=${mGrow.queueVar}`,
  );
  await drag(".col-grip.grip-r", -80);
  const mClamp = await metrics();
  check(
    "存满上限：已在上限时继续向左拖只会夹在 600，不跳",
    mClamp.queueVar === 600 && Math.abs(mClamp.queueW - mMax.queueW) <= 2,
    `var=${mClamp.queueVar}`,
  );
} finally {
  try {
    await browser?.close();
  } catch {
    // 浏览器没起来 / 已关闭
  }
  bridge.kill();
  await sleep(300);
  fs.rmSync(ROOT, { recursive: true, force: true });
}
console.log(bad ? `FAILED ${bad}` : "ALL OK");
if (bad) process.exitCode = 1;
