/**
 * 截屏问（随手问的截屏链路，#1111）端到端：真桥 + 桩 pi + 替身助手 + 真 Chromium。
 *
 * 只看外部行为：WS 帧、HTTP 回环口、桩 pi 收到的 prompt、替身助手日志、页面可见文字。
 * 不碰真实 ~/.pi/agent、不触发真实系统热键、不打开真实浏览器（PI_WEB_SCRATCH_SHOT_OPEN=0）。
 *
 *   npm run build && node bridge/tests/scratch-shot.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { freePort } from "../../tools/free-port.mjs";
import { loadPlaywright } from "../../tools/playwright.mjs";

const DIST = path.join(REPO, "bridge", "dist", "index.js");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const FAKE_HELPER = path.join(REPO, "bridge", "tests", "fixtures", "fake-shot-helper.mjs");
const PORT = Number(process.env.SCRATCH_SHOT_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(REPO, ".scratch", "scratch-shot");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const PI_LOG = path.join(ROOT, "fake-pi.jsonl");
const HELPER_LOG = path.join(ROOT, "fake-helper.jsonl");
const FAIL_FILE = path.join(ROOT, "helper.fail");
const CONTROL_FILE = path.join(ROOT, "helper.control");
const PASS = "scratch-shot-pass";

const DEFAULT_HOTKEY = "Ctrl+Shift+U";
const DEFAULT_PROMPT = "识别截图内容，然后向用户提问下一步指定。";
const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 测试桥不继承当前桥给 pi 的 PI_*（PI_HOST_LINK / loopback token / 模型等）—— 否则会连到真壳上。 */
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
  let lastError = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      lastError = err;
    }
    await sleep(50);
  }
  throw new Error(`timeout waiting for ${what}${lastError ? ` (${lastError.message ?? lastError})` : ""}`);
}

function jsonLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}
const piLines = () => jsonLines(PI_LOG);
const helperLines = () => jsonLines(HELPER_LOG);
const helperStarts = () => helperLines().filter((l) => l.t === "start");

let bridge = null;
let bridgeLog = "";
let cookie = "";
let ws = null;
let seen = [];
let pwBrowser = null;

async function startBridge() {
  bridgeLog = "";
  bridge = spawn(process.execPath, [DIST], {
    cwd: REPO,
    env: {
      ...cleanEnv(),
      PI_WEB_STATE: STATE,
      PI_WEB_PORT: String(PORT),
      PI_WEB_HOST: "127.0.0.1",
      PI_WEB_TUNNEL: "0",
      PI_WEB_WHATS_NEW: "0",
      PI_PEER: "0",
      PI_WEB_ROOT: path.join(REPO, "web", "dist"),
      PI_AGENT_DIR: AGENT,
      PI_BIN: FAKE_PI,
      FAKE_PI_LOG: PI_LOG,
      PI_WEB_SCRATCH_SHOT_HELPER: FAKE_HELPER,
      PI_WEB_SCRATCH_SHOT_OPEN: "0",
      FAKE_SHOT_LOG: HELPER_LOG,
      FAKE_SHOT_FAIL_FILE: FAIL_FILE,
      FAKE_SHOT_CONTROL: CONTROL_FILE,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  bridge.stdout.on("data", (b) => (bridgeLog += b.toString()));
  bridge.stderr.on("data", (b) => (bridgeLog += b.toString()));
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass || PASS }),
  });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  seen = [];
  ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } });
  ws.on("message", (buf) => seen.push(JSON.parse(buf.toString())));
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", (e) => reject(new Error(`ws: ${e.message}`)));
  });
  await waitNew((m) => m.type === "hello", 0, "hello");
}

async function stopBridge() {
  try {
    ws?.close();
  } catch {
    /* already gone */
  }
  ws = null;
  if (!bridge) return;
  const dead = new Promise((resolve) => bridge.once("exit", resolve));
  bridge.kill();
  await Promise.race([dead, sleep(8000)]);
  bridge = null;
  await sleep(200);
}

const send = (obj) => ws.send(JSON.stringify(obj));
async function waitNew(pred, since, what, ms = 20000) {
  await until(() => seen.some((m, i) => i >= since && pred(m)), ms, what);
  return seen.find((m, i) => i >= since && pred(m));
}
async function fetchSnapshot() {
  const mark = seen.length;
  send({ type: "scratch.shot.get" });
  return waitNew((m) => m.type === "scratch.shot", mark, "scratch.shot 快照", 5000);
}
async function waitSnapshot(pred, what, ms = 20000) {
  return until(
    async () => {
      const snap = await fetchSnapshot();
      return pred(snap) ? snap : null;
    },
    ms,
    what,
  );
}
async function waitStatus(pred, since, what, ms = 20000) {
  return waitNew((m) => m.type === "scratch.shot" && pred(m), since, what, ms);
}
async function postCapture(token, { tunnel = false, image = { data: TINY_PNG, mimeType: "image/png" } } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers["x-pwc-shot-token"] = token;
  if (tunnel) headers["cf-connecting-ip"] = "203.0.113.9";
  const res = await fetch(`${BASE}/api/scratch-shot/capture`, {
    method: "POST",
    headers,
    body: JSON.stringify({ image }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}
const helperToken = () => helperStarts().at(-1)?.token ?? "";
async function waitPiPrompt(pred, what, ms = 30000) {
  return until(() => piLines().find((l) => l.t === "prompt" && pred(l)), ms, what);
}
async function waitScratchIdle(sid, what = "随手问回到空闲") {
  await until(
    async () => {
      const mark = seen.length;
      send({ type: "scratch.open" });
      const snap = await waitNew((m) => m.type === "scratch" && m.sessionId === sid, mark, "scratch 空闲快照", 5000);
      return snap.state?.running === false && snap.state?.starting !== true;
    },
    15000,
    what,
  );
}

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.join(AGENT, "sessions"), { recursive: true });
if (process.platform !== "win32") {
  console.error("截屏问端到端只在本机 Windows 跑（替身助手模拟 Windows 助手）。");
  process.exit(1);
}

try {
  log("A. 默认关闭 + 回环口三道闸");
  await startBridge();
  const s0 = await fetchSnapshot();
  check(s0.config?.enabled === false, "默认关闭");
  check(s0.config?.hotkey === DEFAULT_HOTKEY, "默认热键 Ctrl+Shift+U");
  check(s0.config?.prompt === DEFAULT_PROMPT, "默认提示词照搬 screenshot-ask");
  check(s0.platformSupported === true, "Windows 上标为受支持");
  check(s0.status?.state === "off", "状态：off");
  check(Array.isArray(s0.pending) && s0.pending.length === 0, "待发区为空");
  check(helperStarts().length === 0, "关闭时不拉起桌面助手");

  const tunnel = await postCapture("x", { tunnel: true });
  check(tunnel.status === 403 && tunnel.body?.reason === "tunnel", "隧道头的截屏请求 → 403 tunnel");
  const bogus = await postCapture("not-a-token");
  check(bogus.status === 403 && bogus.body?.reason === "bad-token", "错 token → 403 bad-token");
  const noToken = await postCapture("");
  check(noToken.status === 403 && noToken.body?.reason === "bad-token", "无 token → 403 bad-token");

  log("B. 开启：助手拉起、状态回传、配置校验");
  let mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: true } });
  const running = await waitStatus((m) => m.status?.state === "running", mark, "助手就绪后的 running 快照");
  check(running.status.actualHotkey === DEFAULT_HOTKEY, `回传实际生效热键 ${running.status.actualHotkey}`);
  let starts = helperStarts();
  check(starts.length === 1, "拉起了一个助手进程");
  check(starts[0]?.mode === "resident", "以常驻模式启动");
  check(starts[0]?.hotkey === DEFAULT_HOTKEY, "助手拿到首选热键");
  check(
    Array.isArray(starts[0]?.fallbacks) && starts[0].fallbacks.join(",") === "Ctrl+Alt+U,Ctrl+Shift+Y",
    `助手拿到回退链 ${JSON.stringify(starts[0]?.fallbacks)}`,
  );
  check(starts[0]?.port === String(PORT), "助手拿到桥端口");
  check(Boolean(starts[0]?.token), "助手拿到一次性 token");

  const badKeyMark = seen.length;
  send({ type: "scratch.shot.set", patch: { hotkey: "U" } });
  const badKey = await waitNew((m) => m.type === "scratch.shot.error", badKeyMark, "非法热键报错");
  check(badKey.field === "hotkey" && badKey.code === "modifier", "缺修饰键被拒：hotkey / modifier");
  const badPromptMark = seen.length;
  send({ type: "scratch.shot.set", patch: { prompt: "   " } });
  const badPrompt = await waitNew((m) => m.type === "scratch.shot.error", badPromptMark, "空提示词报错");
  check(badPrompt.field === "prompt" && badPrompt.code === "empty", "空提示词被拒：prompt / empty");
  const sAfterBad = await fetchSnapshot();
  check(sAfterBad.config.hotkey === DEFAULT_HOTKEY && sAfterBad.config.prompt === DEFAULT_PROMPT, "非法改动不落进配置");

  log("C. 截图自动发送进随手问");
  mark = seen.length;
  send({ type: "scratch.open" });
  const scratchOpen = await waitNew((m) => m.type === "scratch", mark, "随手问快照");
  const sid = scratchOpen.sessionId;
  check(Boolean(sid), `随手问会话已建立（${sid}）`);

  mark = seen.length;
  const cap1 = await postCapture(helperToken());
  check(cap1.status === 200 && cap1.body?.ok === true, "回环 + 正确 token 的截屏被接受");
  check(cap1.body?.focus === true, "有页面连着时回话里 focus=true");
  const ask1 = await waitNew((m) => m.type === "scratch.shot.ask" && m.sessionId === sid, mark, "截屏问推送帧");
  check(ask1.paused === false, "推送帧标着未暂停");
  const p1 = await waitPiPrompt(
    (p) => p.text === DEFAULT_PROMPT && p.images?.includes("image/png"),
    "桩 pi 收到默认提示词 + 图片",
  );
  check(Boolean(p1), "桩 pi 收到「默认提示词 + 图片」");
  const cap2 = await postCapture(helperToken());
  check(cap2.status === 200, "第二次截屏也被接受");

  log("D. 改提示词 / 改热键：即时生效");
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { prompt: "看看这个报错是什么原因。" } });
  const promptFrame = await waitNew(
    (m) => m.type === "scratch.shot" && m.config?.prompt === "看看这个报错是什么原因。",
    mark,
    "提示词保存后的快照",
  );
  check(Boolean(promptFrame), "提示词保存并广播");
  const piMark = piLines().length;
  const cap3 = await postCapture(helperToken());
  check(cap3.status === 200, "新提示词截屏被接受");
  await until(
    () =>
      piLines()
        .slice(piMark)
        .some((l) => l.t === "prompt" && l.text === "看看这个报错是什么原因。" && l.images?.includes("image/png")),
    20000,
    "桩 pi 收到新提示词",
  );
  check(true, "新提示词只影响之后的截图");

  const hotMark = seen.length;
  const startsBeforeHotkey = helperStarts().length;
  send({ type: "scratch.shot.set", patch: { hotkey: "Shift+Ctrl+S" } });
  const hotFrame = await waitNew(
    (m) => m.type === "scratch.shot" && m.config?.hotkey === "Ctrl+Shift+S",
    hotMark,
    "热键保存后的快照",
  );
  check(Boolean(hotFrame), "热键规范化并保存为 Ctrl+Shift+S");
  await until(() => helperStarts().length > startsBeforeHotkey, 10000, "新热键拉起新助手");
  check(helperStarts().at(-1)?.hotkey === "Ctrl+Shift+S", "助手拿到新的首选热键");
  const rerun = await waitStatus(
    (m) => m.status?.state === "running" && m.status?.actualHotkey === "Ctrl+Shift+S",
    hotMark,
    "新热键生效状态",
  );
  check(Boolean(rerun), "实际生效热键变成 Ctrl+Shift+S");

  log("E. 撞键回退：首选保留，实际生效显示回退键");
  fs.writeFileSync(CONTROL_FILE, JSON.stringify({ occupied: "Ctrl+Shift+S" }));
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: false } });
  await waitStatus((m) => m.config?.enabled === false && m.status?.state === "off", mark, "关闭后的快照");
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: true } });
  const fallback = await waitStatus(
    (m) => m.config?.enabled === true && m.status?.state === "running" && m.status?.actualHotkey === "Ctrl+Alt+U",
    mark,
    "回退后的运行快照",
  );
  check(Boolean(fallback), "首选被占 → 实际生效 Ctrl+Alt+U");
  check(fallback.config.hotkey === "Ctrl+Shift+S", "用户首选热键没有被覆盖");
  fs.rmSync(CONTROL_FILE, { force: true });

  log("F. 忙时排队：轮完自动发");
  const stayMark = piLines().length;
  send({ type: "prompt", sessionId: sid, text: "STAY 先跑一会儿" });
  await until(
    () =>
      piLines()
        .slice(stayMark)
        .some((l) => l.t === "run-start" && String(l.text).startsWith("STAY")),
    20000,
    "STAY 轮开始",
  );
  const busyToken = helperToken();
  const piBeforeBusy = piLines().length;
  const busyCap = await postCapture(busyToken);
  check(busyCap.status === 200, "忙时截屏被接受");
  const queued = await until(
    () =>
      piLines()
        .slice(piBeforeBusy)
        .find((l) => l.t === "prompt" && l.text === "看看这个报错是什么原因。" && l.behavior === "followUp"),
    15000,
    "忙时以 followUp 排队",
  );
  check(queued?.behavior === "followUp", "忙时以 followUp 交给 pi 排队");
  await until(
    () =>
      piLines()
        .slice(piBeforeBusy)
        .some((l) => l.t === "turn" && l.text === "看看这个报错是什么原因。"),
    20000,
    "轮完自动运行排队的那条",
  );
  check(true, "当前轮结束后自动发出排队的截图问");
  await waitScratchIdle(sid, "STAY 回合收尾");
  await sleep(200);

  log("G. 暂停时待发，开始后自动发");
  mark = seen.length;
  send({ type: "scratch.pause" });
  await waitNew(
    (m) => m.type === "session.state" && m.session?.id === sid && m.session?.paused === true,
    mark,
    "暂停广播",
  );
  const piBeforePausedCap = piLines().length;
  const pausedMark = seen.length;
  const pcap = await postCapture(helperToken());
  check(pcap.status === 200, "暂停时截屏也被接受");
  const pausedAsk = await waitNew(
    (m) => m.type === "scratch.shot.ask" && m.sessionId === sid && m.paused === true,
    pausedMark,
    "暂停状态的截屏问推送",
  );
  check(Boolean(pausedAsk), "推送帧标着 paused=true");
  const pendingSnap = await fetchSnapshot();
  check(pendingSnap.pending?.length === 1, "快照的待发区里挂着 1 条");
  check(pendingSnap.pending?.[0]?.text === "看看这个报错是什么原因。", "待发区带着默认提示词");
  check(pendingSnap.pending?.[0]?.images?.[0]?.mimeType === "image/png", "待发区带着图片");
  await sleep(300);
  check(
    !piLines()
      .slice(piBeforePausedCap)
      .some((l) => l.t === "prompt" && l.text === "看看这个报错是什么原因。"),
    "暂停期间没有把待发截图发给 pi",
  );

  mark = seen.length;
  send({ type: "scratch.resume" });
  await waitNew(
    (m) => m.type === "scratch" && m.sessionId === sid && m.state?.paused === false,
    mark,
    "恢复后的随手问快照",
  );
  await until(
    () =>
      piLines()
        .slice(piBeforePausedCap)
        .some((l) => l.t === "prompt" && l.text === "看看这个报错是什么原因。" && l.images?.includes("image/png")),
    30000,
    "恢复后自动发出待发截图",
  );
  check(true, "点开始后待发截图自动发出");
  const flushedSnap = await fetchSnapshot();
  check(flushedSnap.pending?.length === 0, "发出后待发区清空");
  await waitScratchIdle(sid, "恢复后那轮收尾");
  await sleep(200);

  log("H. 清空随手问一并清掉待发截图");
  send({ type: "scratch.pause" });
  await until(
    async () => {
      const snap = await fetchSnapshot();
      return snap.status && snap.pending?.length === 0;
    },
    10000,
    "清空前可读快照",
  );
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { prompt: "清空前不该发出的句子" } });
  await waitNew((m) => m.type === "scratch.shot" && m.config?.prompt === "清空前不该发出的句子", mark, "新提示词快照");
  await postCapture(helperToken());
  await until(
    async () => {
      const snap = await fetchSnapshot();
      return snap.pending?.length === 1 && snap.pending?.[0]?.text === "清空前不该发出的句子";
    },
    10000,
    "待发区挂上待清空的那条",
  );
  mark = seen.length;
  send({ type: "scratch.clear" });
  await waitNew((m) => m.type === "scratch", mark, "清空后的随手问快照");
  const pendingAfterClear = await fetchSnapshot();
  check(pendingAfterClear.pending?.length === 0, "清空随手问后待发区也清空");
  const piBeforeResume = piLines().length;
  const resumeMark = seen.length;
  send({ type: "scratch.resume" });
  await waitNew((m) => m.type === "scratch" && m.state?.paused === false, resumeMark, "清空后恢复", 30000);
  await sleep(500);
  check(
    !piLines()
      .slice(piBeforeResume)
      .some((l) => l.t === "prompt" && l.text === "清空前不该发出的句子"),
    "已清掉的待发截图不会被补发",
  );

  log("I. 试一下按钮：真实走一遍助手 → 上传 → 随手问；失败后可重试");
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { prompt: "试一下这条链路" } });
  await waitNew(
    (m) => m.type === "scratch.shot" && m.config?.prompt === "试一下这条链路",
    mark,
    "试一下前的提示词快照",
  );
  const testMark = helperStarts().length;
  const piBeforeTry = piLines().length;
  send({ type: "scratch.shot.test" });
  await until(
    () =>
      helperStarts()
        .slice(testMark)
        .some((s) => s.mode === "capture-now"),
    15000,
    "试一下拉起一次性助手",
  );
  check(true, "试一下触发了一次性截屏助手");
  await until(
    () =>
      piLines()
        .slice(piBeforeTry)
        .some((l) => l.t === "prompt" && l.text === "试一下这条链路" && l.images?.includes("image/png")),
    20000,
    "试一下的截图进了随手问",
  );
  check(true, "试一下的截图走完整条链路");

  fs.writeFileSync(FAIL_FILE, "fail");
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: false } });
  await waitStatus((m) => m.config?.enabled === false, mark, "关闭快照");
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: true } });
  const failedState = await waitStatus((m) => m.status?.state === "error", mark, "助手启动失败状态");
  check(Boolean(failedState.status?.error?.includes("启动失败")), `状态行带失败原因：${failedState.status?.error}`);
  fs.rmSync(FAIL_FILE, { force: true });
  const retryMark = helperStarts().length;
  const piBeforeRetry = piLines().length;
  send({ type: "scratch.shot.test" });
  await until(
    () =>
      helperStarts()
        .slice(retryMark)
        .some((s) => s.mode === "resident") &&
      helperStarts()
        .slice(retryMark)
        .some((s) => s.mode === "capture-now"),
    20000,
    "试一下重试：重新拉起常驻助手 + 一次性截屏",
  );
  await until(
    () =>
      piLines()
        .slice(piBeforeRetry)
        .some((l) => l.t === "prompt" && l.text === "试一下这条链路" && l.images?.includes("image/png")),
    20000,
    "重试后的截图进了随手问",
  );
  const recovered = await waitSnapshot((s) => s.status?.state === "running", "重试后恢复运行", 10000).catch(() => null);
  check(Boolean(recovered), "重试成功后状态回到 running");

  log("J. 状态目录持久化：桥重启后仍开着并自动拉起助手");
  const startsBeforeRestart = helperStarts().length;
  await stopBridge();
  await startBridge();
  const sRestart = await fetchSnapshot();
  check(sRestart.config.enabled === true, "重启后仍保持开启");
  check(sRestart.config.hotkey === "Ctrl+Shift+S", "重启后仍是用户保存的热键");
  check(sRestart.config.prompt === "试一下这条链路", "重启后仍是改过的提示词");
  const restartedRunning = await waitSnapshot((s) => s.status?.state === "running", "重启后助手自动就绪", 20000).catch(
    () => null,
  );
  check(Boolean(restartedRunning), "重启后助手自动就绪");
  check(helperStarts().length > startsBeforeRestart, "桥启动时自动拉起助手");
  check(helperStarts().at(-1)?.hotkey === "Ctrl+Shift+S", "重启后助手仍拿保存的热键");

  log("K. 没有页面连着：照样发进随手问，并走深链打开默认浏览器");
  await stopBridge(); // 关掉唯一页面连接
  // 为了继续验证，起桥但不要 WS：用 HTTP 登录拿 cookie 不需要页面连着
  bridgeLog = "";
  bridge = spawn(process.execPath, [DIST], {
    cwd: REPO,
    env: {
      ...cleanEnv(),
      PI_WEB_STATE: STATE,
      PI_WEB_PORT: String(PORT),
      PI_WEB_HOST: "127.0.0.1",
      PI_WEB_TUNNEL: "0",
      PI_WEB_WHATS_NEW: "0",
      PI_PEER: "0",
      PI_WEB_ROOT: path.join(REPO, "web", "dist"),
      PI_AGENT_DIR: AGENT,
      PI_BIN: FAKE_PI,
      FAKE_PI_LOG: PI_LOG,
      PI_WEB_SCRATCH_SHOT_HELPER: FAKE_HELPER,
      PI_WEB_SCRATCH_SHOT_OPEN: "0",
      FAKE_SHOT_LOG: HELPER_LOG,
      FAKE_SHOT_FAIL_FILE: FAIL_FILE,
      FAKE_SHOT_CONTROL: CONTROL_FILE,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  bridge.stdout.on("data", (b) => (bridgeLog += b.toString()));
  bridge.stderr.on("data", (b) => (bridgeLog += b.toString()));
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up (no page)");
  await until(() => helperStarts().length > 0 && helperLines().some((l) => l.t === "ready"), 20000, "无页面时助手就绪");
  const tokenNoPage = helperToken();
  const piBeforeNoPage = piLines().length;
  const noPageCap = await postCapture(tokenNoPage);
  check(noPageCap.status === 200 && noPageCap.body?.ok === true, "无页面时截屏仍被接受");
  check(noPageCap.body?.focus === false, "无页面时 focus=false（不尝试聚焦浏览器窗口）");
  await until(
    () =>
      piLines()
        .slice(piBeforeNoPage)
        .some((l) => l.t === "prompt" && l.text === "试一下这条链路" && l.images?.includes("image/png")),
    30000,
    "无页面时截图仍发进随手问",
  );
  check(true, "没有页面连着也照样把图发进随手问");
  await until(() => /scratch=1|scratch-shot/i.test(bridgeLog), 5000, "桥日志记下深链动作").catch(() => {});
  check(/scratch=1/.test(bridgeLog), "桥走了 ?scratch=1 深链（日志里可见）");

  log("L. 页面：方案 A 设置小 dialog、录制器、试一下、待发带与 ?scratch=1 深链");
  await stopBridge();
  fs.rmSync(path.join(STATE, "scratch-shot.json"), { force: true });
  await startBridge();
  const { chromium } = await loadPlaywright();
  pwBrowser = await chromium.launch();
  const ctx = await pwBrowser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
  const [ckName, ckValue] = cookie.split("=");
  await ctx.addCookies([{ name: ckName ?? "", value: ckValue ?? "", domain: "127.0.0.1", path: "/" }]);
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".topbar", { timeout: 20000 });
  await page.locator('[data-act="scratch"]').click();
  await page.waitForSelector(".scratch-sheet", { state: "visible", timeout: 20000 });
  const shotBtn = page.locator(".scratch-shot-btn");
  check(await shotBtn.isVisible(), "随手问顶栏出现「截屏」小按钮");
  await shotBtn.click();
  await page.waitForSelector(".scratch-shot-pop", { state: "visible", timeout: 10000 });
  const pillText = async () => (await page.locator(".ss-pill-text").textContent()) ?? "";
  await until(async () => (await pillText()) === "已关闭", 10000, "默认关闭状态行");
  check(true, "小 dialog 默认显示已关闭");
  const switchOn = () => page.locator(".ss-switch").evaluate((node) => node.classList.contains("on"));
  check(!(await switchOn()), "开关默认关闭");
  check(await page.locator(".ss-prompt-input").isDisabled(), "关闭时提示词输入禁用");
  check(await page.locator(".ss-try").isDisabled(), "关闭时试一下禁用");

  const startsUi = helperStarts().length;
  await page.locator(".ss-switch").click();
  await until(async () => (await pillText()) === "运行中", 10000, "开启后的运行中状态");
  check(helperStarts().length > startsUi, "页面开开关后桥拉起助手");
  check(await page.locator(".ss-prompt-input").isEnabled(), "开启后提示词可编辑");

  await page.locator(".ss-rec-btn").click();
  await page.keyboard.press("a");
  await until(
    async () => ((await page.locator(".ss-val .ss-hint.danger").textContent()) ?? "").includes("至少一个修饰键"),
    5000,
    "无修饰键被拒",
  );
  check(true, "录制器拒绝缺修饰键");
  const startsBeforeRec = helperStarts().length;
  await page.keyboard.press("Control+Shift+S");
  await until(
    () => helperStarts().length > startsBeforeRec && helperStarts().at(-1)?.hotkey === "Ctrl+Shift+S",
    10000,
    "录新热键后助手重启",
  );
  await until(async () => (await pillText()) === "运行中", 10000, "新热键生效状态");
  check((await page.locator(".scratch-shot-pop").innerText()).includes("Ctrl"), "界面显示新的热键键帽");

  fs.writeFileSync(CONTROL_FILE, JSON.stringify({ occupied: "Ctrl+Shift+S" }));
  await page.locator(".ss-switch").click();
  await until(async () => (await pillText()) === "已关闭", 10000, "关闭状态");
  await page.locator(".ss-switch").click();
  await until(async () => (await pillText()) === "运行中 · 已回退", 10000, "撞键回退状态");
  check((await page.locator(".ss-notice").innerText()).includes("Ctrl+Alt+U"), "撞键回退提示写明实际生效键");
  fs.rmSync(CONTROL_FILE, { force: true });

  const promptInput = page.locator(".ss-prompt-input");
  await promptInput.fill("UI 改的提示词");
  await waitSnapshot((s) => s.config?.prompt === "UI 改的提示词", "页面改提示词保存到桥", 10000);
  check(true, "提示词改动保存到桥");

  const tryStarts = helperStarts().length;
  const piBeforeUiTry = piLines().length;
  await page.locator(".ss-try").click();
  await until(
    () =>
      helperStarts()
        .slice(tryStarts)
        .some((s) => s.mode === "capture-now"),
    10000,
    "试一下触发一次性助手",
  );
  await until(
    () =>
      piLines()
        .slice(piBeforeUiTry)
        .some((l) => l.t === "prompt" && l.text === "UI 改的提示词" && l.images?.includes("image/png")),
    20000,
    "试一下从页面走完整条链路",
  );
  check(true, "试一下按钮走真实截图链路");

  fs.writeFileSync(FAIL_FILE, "fail");
  await page.locator(".ss-switch").click();
  await until(async () => (await pillText()) === "已关闭", 10000, "失败前关闭");
  await page.locator(".ss-switch").click();
  await until(async () => (await pillText()) === "启动失败", 10000, "助手失败状态行");
  check((await page.locator(".ss-notice.danger").innerText()).includes("启动失败"), "助手失败原因显示在提示条");
  fs.rmSync(FAIL_FILE, { force: true });
  const retryUiStarts = helperStarts().length;
  const piBeforeUiRetry = piLines().length;
  await page.locator(".ss-try").click();
  await until(
    () =>
      helperStarts()
        .slice(retryUiStarts)
        .some((s) => s.mode === "capture-now"),
    20000,
    "页面试一下重试",
  );
  await until(
    () =>
      piLines()
        .slice(piBeforeUiRetry)
        .some((l) => l.t === "prompt" && l.text === "UI 改的提示词" && l.images?.includes("image/png")),
    20000,
    "重试后页面收到截图问",
  );
  await until(async () => (await pillText()) === "运行中", 10000, "重试恢复运行中");
  check(true, "失败后点试一下会重试并恢复运行");

  const uiScratchMark = seen.length;
  send({ type: "scratch.open" });
  const uiScratch = await waitNew((m) => m.type === "scratch", uiScratchMark, "UI 测试的随手问快照", 20000);
  const sidUi = uiScratch.sessionId;
  await waitScratchIdle(sidUi, "页面回合空闲");
  await page.locator(".scratch-pause").click();
  await until(async () => (await page.locator(".scratch-state").textContent()) === "已暂停", 10000, "页面暂停随手问");
  const piBeforeUiPaused = piLines().length;
  const pausedCap = await postCapture(helperToken());
  check(pausedCap.status === 200, "暂停时从页面截屏被接受");
  await page.waitForSelector(".scratch-shot-pending", { state: "visible", timeout: 10000 });
  const pendingText = (await page.locator(".scratch-shot-pending").innerText()).replace(/\s+/g, " ");
  check(pendingText.includes("1 张截图待发"), `待发带说明待发数量（${pendingText}）`);
  check((await page.locator(".ss-pending-thumb").count()) === 1, "待发带显示缩略图");
  await page.locator(".scratch-pause").click();
  await page.waitForSelector(".scratch-shot-pending", { state: "hidden", timeout: 15000 });
  await until(
    () =>
      piLines()
        .slice(piBeforeUiPaused)
        .some((l) => l.t === "prompt" && l.text === "UI 改的提示词" && l.images?.includes("image/png")),
    20000,
    "点开始后待发截图发出",
  );
  check(true, "页面点开始后待发截图自动发出且待发带隐藏");

  await waitScratchIdle(sidUi, "UI 排队测试前空闲");
  const uiStayMark = piLines().length;
  send({ type: "prompt", sessionId: sidUi, text: "STAY UI 忙时" });
  await until(
    () =>
      piLines()
        .slice(uiStayMark)
        .some((l) => l.t === "run-start" && String(l.text).startsWith("STAY")),
    20000,
    "UI 测试的 STAY 轮开始",
  );
  const queuedCap = await postCapture(helperToken());
  check(queuedCap.status === 200, "忙时从页面截屏被接受");
  await page.waitForSelector(".scratch-shot-queued", { state: "visible", timeout: 10000 });
  const queuedText = ((await page.locator(".scratch-shot-queued").innerText()) ?? "").replace(/\s+/g, " ");
  check(queuedText.includes("已排队"), `排队提示写明已排队（${queuedText}）`);
  await until(
    () =>
      piLines()
        .slice(uiStayMark)
        .some((l) => l.t === "prompt" && l.text === "UI 改的提示词" && l.images?.includes("image/png")),
    30000,
    "排队截图在 STAY 轮结束后发出",
  );
  check(true, "忙时页面显示排队提示，轮完自动发出");
  await waitScratchIdle(sidUi, "UI 排队回合收尾");

  await page.goto(`${BASE}/?scratch=1`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".scratch-sheet", { state: "visible", timeout: 20000 });
  check(!page.url().includes("scratch="), "?scratch=1 应用后被从地址栏抹掉");
  check(true, "深链 ?scratch=1 直接打开随手问抽屉");
  check(pageErrors.length === 0, "页面无未捕获异常", pageErrors.slice(0, 2).join(" | "));
  await ctx.close();
} catch (err) {
  failed += 1;
  console.error("FAIL:", err?.stack ?? err);
  if (bridgeLog) console.error("--- bridge log tail ---\n" + bridgeLog.slice(-2500));
} finally {
  await pwBrowser?.close().catch(() => {});
  await stopBridge().catch(() => {});
}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
process.exit(failed ? 1 : 0);
