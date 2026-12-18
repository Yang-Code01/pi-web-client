/**
 * Probe: 内置终端的剪贴板与「正在输出」状态（真 bridge + 真 shell）。
 *
 * 用户报告「内置 Terminal 不能黏贴内容」：xterm 在 Windows/Linux 上把 Ctrl+V 当 C0 控制字符（^V = \x16）
 * 发给 pty 并 preventDefault，浏览器因此不会触发 paste。这里用真键盘事件量：
 *
 *   1. Ctrl+V 把剪贴板文字粘进终端（以 term.input 帧为准），随后 Enter 真的被 shell 执行；
 *   2. Ctrl+Shift+V 照旧能粘；
 *   3. 合成 paste（多行 + 中文）能到 shell；
 *   4. 终端有输出时，头部那一行自己亮成「正在输出」（不需要先点头部）；
 *   5. 拖选文字后 Ctrl+C 复制到剪贴板且不发 ^C；没有选区时 Ctrl+C 仍发中断（\x03）。
 *
 * 每段用各自的新终端，免得上一段半截的命令 / 慢半拍的回显污染下一段（这台机器上 PowerShell 的
 * 输入响应偶尔要好几秒）。关键断言都等「出现」而不是固定 sleep（剩下的几个 sleep 只是让刚发出的
 * 输入 / 剪贴板写入落地）。
 *
 * Run: npm run build && node probes/term-clipboard.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(REPO, "web/dist");
const ROOT = path.join(REPO, ".scratch/term-clipboard");
const STATE = path.join(ROOT, "state");
const WORK = path.join(ROOT, "work");
const PORT = Number(process.env.PI_WEB_PORT ?? 7921);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};
async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(120);
  }
  return false;
}

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
const spawnEnv = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_ROOT: DIST,
  PI_WEB_NO_EXT: "1",
};
delete spawnEnv.PI_HOST_LINK;
delete spawnEnv.PI_HOST_PID;
const child = spawn(process.execPath, [path.join(REPO, "bridge/dist/index.js")], {
  cwd: REPO,
  stdio: ["ignore", "pipe", "pipe"],
  env: spawnEnv,
});
const bridgeLog = [];
child.stdout.on("data", (b) => bridgeLog.push(String(b)));
child.stderr.on("data", (b) => bridgeLog.push(String(b)));
const stop = () => {
  try {
    child.kill();
  } catch {
    /* already gone */
  }
};
process.on("exit", stop);
let up = false;
for (let i = 0; i < 100; i += 1) {
  try {
    if ((await fetch(`${BASE}/healthz`)).ok) {
      up = true;
      break;
    }
  } catch {
    /* not up yet */
  }
  await sleep(200);
}
if (!up) {
  console.log(bridgeLog.join("").slice(-2000));
  throw new Error("the probe's bridge never came up");
}
const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
const login = await fetch(`${BASE}/api/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ passphrase: pass }),
});
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
ok(Boolean(cookie), "logged in");

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  locale: "zh-CN",
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
page.on("pageerror", (e) => log("pageerror:", e.message));
await page.addInitScript(() => {
  window.__wsSent = [];
  const orig = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    try {
      const p = typeof data === "string" ? JSON.parse(data) : null;
      if (p && p.type === "term.input") window.__wsSent.push(p.data);
    } catch {
      /* not json */
    }
    return orig.call(this, data);
  };
});
await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForSelector('.session-card, .new-session, input[type="password"]', { timeout: 20000 });
if (await page.locator('input[type="password"]').count()) {
  await page.fill('input[type="password"]', pass);
  await page.click('button:has-text("进入")');
}
await page.waitForSelector(".session-card, .new-session", { timeout: 20000 });

// A session in a fixture dir so the shell starts somewhere harmless, then open the terminal dock.
await page.evaluate(async (cwd) => {
  const ws = new WebSocket(`${location.origin.replace("http", "ws")}/ws`);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.send(JSON.stringify({ type: "create", cwd, name: "终端剪贴板" }));
  await new Promise((r) => {
    ws.addEventListener("message", (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.type === "session" || m.type === "session.state") r();
      } catch {
        /* not ours */
      }
    });
    setTimeout(r, 8000);
  });
  ws.close();
}, WORK);
await sleep(1000);
await page.locator('[data-act="terminal"]').click();
await page.waitForSelector(".term-body:not([hidden]) .xterm", { timeout: 20000 });
await sleep(600);

const screenText = () =>
  page.evaluate(() => document.querySelector(".term-body:not([hidden]) .xterm-rows")?.innerText ?? "");
const sent = () => page.evaluate(() => window.__wsSent.slice());
const clearSent = () => page.evaluate(() => (window.__wsSent = []));

// protocol socket: opens a fresh terminal for whatever section needs one.
const { WebSocket } = await import(pathToFileURL(path.join(REPO, "bridge/node_modules/ws/wrapper.mjs")).href);
const sock = new WebSocket(`${BASE.replace("http", "ws")}/ws`, { headers: { cookie } });
const sockFrames = [];
sock.on("message", (raw) => {
  try {
    sockFrames.push(JSON.parse(String(raw)));
  } catch {
    /* not json */
  }
});
await new Promise((r) => sock.on("open", r));
await sleep(300);

/** Open a new terminal tab from the bridge and wait until its prompt is on screen. */
async function freshTerm() {
  const before = await page.locator(".term-body").count();
  sock.send(JSON.stringify({ type: "term.open", cwd: WORK, cols: 100, rows: 30 }));
  const opened = await waitFor(async () => (await page.locator(".term-body").count()) > before, 45000);
  if (!opened) {
    log("term.open failed:", JSON.stringify(sockFrames.filter((f) => f.type === "term.error").slice(-2)));
    return null;
  }
  await page.waitForSelector(".term-body:not([hidden]) .xterm", { timeout: 20000 });
  const id = await page.locator(".term-body:not([hidden])").getAttribute("data-id");
  await waitFor(async () => (await screenText()).trim().length > 0, 30000);
  const focused = await waitFor(
    async () => (await page.evaluate(() => document.activeElement?.className ?? "")) === "xterm-helper-textarea",
    3000,
  );
  if (!focused) {
    const box = await page.locator(".term-body:not([hidden])").boundingBox();
    await page.mouse.click(box.x + 40, box.y + 30);
    await sleep(200);
  }
  return { id };
}

const firstBody = page.locator(".term-body:not([hidden])");
const firstPrompt = await waitFor(async () => (await screenText()).trim().length > 0, 30000);
ok(Boolean(await firstBody.getAttribute("data-id")) && firstPrompt, "terminal opened and its shell prompt is up");

// Focus the first terminal by clicking its body (activeElement becomes xterm's helper textarea).
const box = await firstBody.boundingBox();
await page.mouse.click(box.x + 40, box.y + 30);
await sleep(250);
const active = await page.evaluate(() => document.activeElement?.className ?? "");
ok(active === "xterm-helper-textarea", `click focuses the xterm textarea (${active})`);

// ---- 1) Ctrl+V -----------------------------------------------------------------------------------
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const pasteKey = `${MOD}+V`;
const copyKey = `${MOD}+C`;
const shiftPasteKey = `${MOD}+Shift+V`;
const m1 = `PASTE_${Date.now().toString(36)}`;
await page.evaluate(async (t) => navigator.clipboard.writeText(`echo ${t}`), m1);
await clearSent();
await page.keyboard.press(pasteKey);
const pasted = await waitFor(async () => (await sent()).join("").includes(`echo ${m1}`), 3000);
log("Ctrl+V sent:", JSON.stringify(await sent()));
ok(pasted, `${pasteKey} pastes clipboard text into the terminal`);

// Let the shell run it, so we know the text really reached the pty (not just a client-side frame).
await page.keyboard.press("Enter");
const ran = await waitFor(async () => (await screenText()).split(m1).length >= 3, 30000);
log("screen tail:", JSON.stringify((await screenText()).slice(-160)));
ok(ran, "pasted command ran in the shell (echoed + output)");

// ---- 2) Ctrl+Shift+V still pastes ---------------------------------------------------------------
const m2 = `echo SHIFT_${Date.now().toString(36)}`;
await page.evaluate(async (t) => navigator.clipboard.writeText(t), m2);
await clearSent();
await page.keyboard.press(shiftPasteKey);
const shiftPasted = await waitFor(async () => (await sent()).join("").includes(m2), 3000);
log(`${shiftPasteKey} sent:`, JSON.stringify(await sent()));
ok(shiftPasted, `${shiftPasteKey} still pastes`);
// Clear the half-typed line instead of running it (Ctrl+C = ^C in the terminal on every platform).
await page.keyboard.press("Control+C");
await sleep(250);

// ---- 3) synthetic paste (multi-line + CJK) — fresh tab so it can't disturb section 4/5 ----------
const t3 = await freshTerm();
if (!t3) {
  ok(false, "fresh terminal for the synthetic-paste section");
} else {
  await clearSent();
  await page.evaluate(() => {
    const el = document.querySelector(".term-body:not([hidden]) textarea.xterm-helper-textarea");
    const dt = new DataTransfer();
    dt.setData("text/plain", "第一行\nsecond line");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(500);
  const multi = await sent();
  log("synthetic paste sent:", JSON.stringify(multi));
  ok(
    multi.join("").includes("第一行") && multi.join("").includes("second line"),
    "synthetic paste sends multi-line CJK text",
  );
}

// ---- 4) head row lights up as 正在输出 when output arrives (no head interaction) ----------------
const t4 = await freshTerm();
if (!t4) {
  ok(false, "fresh terminal for the 正在输出 section");
} else {
  const runSel = `.term-blk[data-id="${t4.id}"].term-blk-run`;
  await waitFor(async () => (await page.locator(runSel).count()) === 0, 5000);
  await sleep(1700); // let lastDataAt age out of the 1.5s 「正在输出」 window
  await page.keyboard.type(`echo TICK_${Date.now().toString(36)}`);
  await page.keyboard.press("Enter");
  const sawRun = await waitFor(async () => (await page.locator(runSel).count()) === 1, 30000);
  log("head row class:", await page.locator(`.term-blk[data-id="${t4.id}"]`).getAttribute("class"));
  ok(sawRun, "head row lights up as 正在输出 when output arrives (without touching the head)");
  ok(
    await waitFor(async () => (await page.locator(runSel).count()) === 0, 10000),
    "head row returns to 空闲 after output stops",
  );

  // ---- 5) selection + Ctrl+C copies; Ctrl+C without selection still sends ^C ---------------------
  const pick = `PICK_${Date.now().toString(36)}`;
  await page.keyboard.type(`echo ${pick}`);
  await page.keyboard.press("Enter");
  const gotPick = await waitFor(async () => (await screenText()).includes(pick), 30000);
  if (!gotPick) log("screen after PICK:", JSON.stringify(await screenText()));
  await sleep(300);
  const geom = await page.evaluate((needle) => {
    const sc = document.querySelector(".term-body:not([hidden]) .xterm-screen");
    const rows = [...document.querySelectorAll(".term-body:not([hidden]) .xterm-rows > div")];
    const hit = rows.findIndex((d) => d.textContent.includes(needle));
    const r = sc.getBoundingClientRect();
    return { hit, n: rows.length, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
  }, pick);
  ok(geom.hit >= 0, `found the ${pick} row on screen (${JSON.stringify(geom)})`);
  if (geom.hit >= 0) {
    const rowH = geom.rect.h / geom.n;
    const y = geom.rect.y + (geom.hit + 0.5) * rowH;
    await page.mouse.move(geom.rect.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(geom.rect.x + geom.rect.w - 8, y, { steps: 10 });
    await page.mouse.up();
    await sleep(250);
    const selCount = await page.evaluate(() => {
      const layer = document.querySelector(".term-body:not([hidden]) .xterm-selection");
      return layer ? layer.children.length : 0;
    });
    log("selection rects in DOM:", selCount);
    await page.evaluate(async () => navigator.clipboard.writeText("UNCHANGED"));
    await clearSent();
    await page.keyboard.press(copyKey);
    await sleep(400);
    const clip = await page.evaluate(async () => navigator.clipboard.readText());
    const cSent = await sent();
    log("after Ctrl+C with selection: clipboard=", JSON.stringify(clip.slice(0, 120)), "sent=", JSON.stringify(cSent));
    ok(clip.includes(pick), "Ctrl+C with a selection copies it to the clipboard");
    ok(!cSent.includes("\u0003"), "Ctrl+C with a selection does not send ^C");

    // Clear the selection by clicking a blank spot inside the screen (not the dock's resize grip),
    // then Ctrl+C must interrupt.
    await page.mouse.click(geom.rect.x + geom.rect.w - 40, geom.rect.y + 8);
    await sleep(250);
    const cleared = await page.evaluate(() => {
      const layer = document.querySelector(".term-body:not([hidden]) .xterm-selection");
      return {
        sel: layer ? layer.children.length : 0,
        active: document.activeElement?.className ?? "",
      };
    });
    log("after clicking blank area:", JSON.stringify(cleared));
    await clearSent();
    await page.keyboard.press(copyKey);
    await sleep(400);
    const noSel = await sent();
    log("after Ctrl+C without selection: sent=", JSON.stringify(noSel));
    ok(noSel.join("").includes("\u0003"), "Ctrl+C without a selection still sends ^C");
  }
}
sock.close();

if (bad) log(`${bad} FAILURE(S)`);
else log("all passed");
log("bridge log tail:", bridgeLog.join("").slice(-400));
await browser.close();
stop();
process.exit(bad ? 1 : 0);
