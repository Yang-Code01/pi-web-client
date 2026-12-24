/**
 * 截屏问（随手问的截屏链路，#1111）主缝端到端：真桥 + 桩 pi + 替身助手（+ 可选真 Chromium UI）。
 *
 * 跨平台可跑（CI Ubuntu 也跑）：替身助手是 Node 脚本，桥用 `PI_WEB_SCRATCH_SHOT_PLATFORM=win32` 声明平台；
 * 真实系统热键、真实托盘与桌面遮罩不碰（`PI_WEB_SCRATCH_SHOT_OPEN=0`），也不碰真实 ~/.pi/agent。
 * UI 段拆在 `bridge/tests/scratch-shot-ui.mjs`：有 Playwright（且 `web/dist` 已构建）才跑，没有则打印 SKIP 通过。
 *
 *   npm run build:bridge && node bridge/tests/scratch-shot.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { freePort } from "../../tools/free-port.mjs";
import { runScratchShotUi } from "./scratch-shot-ui.mjs";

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

const DEFAULT_HOTKEY = "Ctrl+Shift+U";
const DEFAULT_PROMPT = "识别截图内容，然后向用户提问下一步指定。";
const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const writeControl = (obj) => fs.writeFileSync(CONTROL_FILE, JSON.stringify(obj));
const clearControl = () => fs.rmSync(CONTROL_FILE, { force: true });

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
/** 把 `until` 的超时收敛成 `check(false, name)`，一段失败不吞掉后面的段落。 */
async function expectUntil(fn, ms, what, name) {
  try {
    const v = await until(fn, ms, what);
    check(Boolean(v), name ?? what);
    return v;
  } catch (err) {
    check(false, name ?? what, String(err?.message ?? err));
    return null;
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
const piHasPrompt = (fromIdx, text, mime = "image/png", behavior) =>
  piLines()
    .slice(fromIdx)
    .find(
      (l) =>
        l.t === "prompt" &&
        l.text === text &&
        l.images?.includes(mime) &&
        (behavior === undefined || l.behavior === behavior),
    );

function bridgeEnv({ host = "0.0.0.0" } = {}) {
  return {
    ...cleanEnv(),
    PI_WEB_STATE: STATE,
    PI_WEB_PORT: String(PORT),
    PI_WEB_HOST: host,
    PI_WEB_TUNNEL: "0",
    PI_WEB_WHATS_NEW: "0",
    PI_PEER: "0",
    PI_WEB_ROOT: path.join(REPO, "web", "dist"),
    PI_AGENT_DIR: AGENT,
    PI_BIN: FAKE_PI,
    FAKE_PI_LOG: PI_LOG,
    PI_WEB_SCRATCH_SHOT_HELPER: FAKE_HELPER,
    PI_WEB_SCRATCH_SHOT_OPEN: "0",
    PI_WEB_SCRATCH_SHOT_PLATFORM: "win32",
    FAKE_SHOT_LOG: HELPER_LOG,
    FAKE_SHOT_FAIL_FILE: FAIL_FILE,
    FAKE_SHOT_CONTROL: CONTROL_FILE,
  };
}

let bridge = null;
let bridgeLog = "";
let cookie = "";
let ws = null;
let seen = [];

function spawnBridgeProcess(env) {
  bridgeLog = "";
  bridge = spawn(process.execPath, [DIST], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
  bridge.stdout.on("data", (b) => (bridgeLog += b.toString()));
  bridge.stderr.on("data", (b) => (bridgeLog += b.toString()));
}

async function loginCookie() {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass || "scratch-shot-pass" }),
  });
  return (login.headers.get("set-cookie") ?? "").split(";")[0];
}

async function openMainWs() {
  seen = [];
  ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } });
  ws.on("message", (buf) => seen.push(JSON.parse(buf.toString())));
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", (e) => reject(new Error(`ws: ${e.message}`)));
  });
  await waitNew((m) => m.type === "hello", 0, "hello");
}

async function startBridge(opts = {}) {
  spawnBridgeProcess(bridgeEnv(opts));
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  cookie = await loginCookie();
  await openMainWs();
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

/** 切关再切开来强制重拉常驻助手（让启动时才读的替身控制项生效）。 */
async function restartResident() {
  let mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: false } });
  await waitStatus((m) => m.config?.enabled === false && m.status?.state === "off", mark, "重拉前关闭", 15000);
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: true } });
  await waitStatus((m) => m.config?.enabled === true && m.status?.state === "running", mark, "重拉后 running", 15000);
}

const uiCtx = {
  check,
  log,
  sleep,
  until,
  expectUntil,
  writeControl,
  clearControl,
  restartResident,
  fetchSnapshot,
  waitSnapshot,
  helperStarts,
  helperToken,
  piLines,
  piHasPrompt,
  waitScratchIdle,
  postCapture,
  send: (obj) => send(obj),
  waitNew: (pred, since, what, ms) => waitNew(pred, since, what, ms),
  seenLength: () => seen.length,
  BASE,
  CONTROL_FILE,
  FAIL_FILE,
  cookie: () => cookie,
  resetConfig: async () => {
    await stopBridge();
    fs.rmSync(path.join(STATE, "scratch-shot.json"), { force: true });
    clearControl();
    await startBridge({ host: "127.0.0.1" });
  },
};

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.join(AGENT, "sessions"), { recursive: true });
if (!fs.existsSync(DIST)) {
  console.error(`缺少 ${DIST}，先跑 npm run build:bridge（或 npm run test:scratch-shot）`);
  process.exit(1);
}

try {
  log("A. 默认关闭 + 回环口三道闸");
  await startBridge();
  const s0 = await fetchSnapshot();
  check(s0.config?.enabled === false, "默认关闭");
  check(s0.config?.hotkey === DEFAULT_HOTKEY, "默认热键 Ctrl+Shift+U");
  check(s0.config?.prompt === DEFAULT_PROMPT, "默认提示词照搬 screenshot-ask");
  check(s0.platformSupported === true, "受支持平台标记为 true");
  check(s0.status?.state === "off", "状态：off");
  check(Array.isArray(s0.pending) && s0.pending.length === 0, "待发区为空");
  check(helperStarts().length === 0, "关闭时不拉起桌面助手");

  const tunnel = await postCapture("x", { tunnel: true });
  check(tunnel.status === 403 && tunnel.body?.reason === "tunnel", "隧道头的截屏请求 → 403 tunnel");
  const bogus = await postCapture("not-a-token");
  check(bogus.status === 403 && bogus.body?.reason === "bad-token", "错 token → 403 bad-token");
  const noToken = await postCapture("");
  check(noToken.status === 403 && noToken.body?.reason === "bad-token", "无 token → 403 bad-token");

  // 非回环 peer：桥监听 0.0.0.0 时经本机局域网 IP 访问，socket.remoteAddress 是非回环地址。
  const lanIp = Object.values(os.networkInterfaces())
    .flat()
    .find((n) => n && n.family === "IPv4" && !n.internal)?.address;
  if (lanIp) {
    const res = await fetch(`http://${lanIp}:${PORT}/api/scratch-shot/capture`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pwc-shot-token": "wrong-token" },
      body: JSON.stringify({ image: { data: TINY_PNG, mimeType: "image/png" } }),
    });
    const body = await res.json().catch(() => ({}));
    check(res.status === 403 && body.reason === "non-loopback", `非回环来源 ${lanIp} → 403 non-loopback`, body.reason);
  } else {
    log("  --   本机没有非 internal IPv4，跳过真实 socket 的 non-loopback 实测（coordinator 单测已覆盖）");
  }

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
  const multiKeyMark = seen.length;
  send({ type: "scratch.shot.set", patch: { hotkey: "Ctrl+U+V" } });
  const multiKey = await waitNew((m) => m.type === "scratch.shot.error", multiKeyMark, "多主键报错");
  check(multiKey.field === "hotkey" && multiKey.code === "single-key", "多主键被拒：hotkey / single-key");
  const punctMark = seen.length;
  send({ type: "scratch.shot.set", patch: { hotkey: "Ctrl+," } });
  const punctFrame = await waitNew(
    (m) => m.type === "scratch.shot" && m.config?.hotkey === "Ctrl+,",
    punctMark,
    "标点热键快照",
  );
  check(Boolean(punctFrame), "标点热键 Ctrl+, 合法并保存");
  send({ type: "scratch.shot.set", patch: { hotkey: DEFAULT_HOTKEY } });
  await waitStatus(
    (m) => m.status?.state === "running" && m.config?.hotkey === DEFAULT_HOTKEY,
    punctMark,
    "恢复默认热键",
  );

  const badPromptMark = seen.length;
  send({ type: "scratch.shot.set", patch: { prompt: "   " } });
  const badPrompt = await waitNew((m) => m.type === "scratch.shot.error", badPromptMark, "空提示词报错");
  check(badPrompt.field === "prompt" && badPrompt.code === "empty", "空提示词被拒：prompt / empty");
  const sAfterBad = await fetchSnapshot();
  check(sAfterBad.config.hotkey === DEFAULT_HOTKEY && sAfterBad.config.prompt === DEFAULT_PROMPT, "非法改动不落进配置");

  // 关开关后：回环口带正确 token 也回 409 disabled（token 不泄漏给「已关闭」之后）
  const tokenWhenOn = helperToken();
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: false } });
  await waitStatus((m) => m.config?.enabled === false && m.status?.state === "off", mark, "关闭快照", 10000);
  const disabledCap = await postCapture(tokenWhenOn);
  check(disabledCap.status === 409 && disabledCap.body?.reason === "disabled", "关开关后截屏 HTTP 回 409 disabled");
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: true } });
  await waitStatus((m) => m.config?.enabled === true && m.status?.state === "running", mark, "重新开启 running", 10000);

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
  await expectUntil(
    () => piLines().find((l) => l.t === "prompt" && l.text === DEFAULT_PROMPT && l.images?.includes("image/png")),
    30000,
    "桩 pi 收到默认提示词 + 图片",
    "桩 pi 收到「默认提示词 + 图片」",
  );
  const cap2 = await postCapture(helperToken());
  check(cap2.status === 200, "第二次截屏也被接受");

  // 有页面连着时助手回调 /focus-miss 不应再开 ?scratch=1：原标签已经收到推送帧打开了随手问
  const missLogMark = bridgeLog.length;
  const missWithPage = await fetch(`${BASE}/api/scratch-shot/focus-miss`, {
    method: "POST",
    headers: { "x-pwc-shot-token": helperToken() },
  });
  check(missWithPage.status === 200, "有页面连着时 POST /focus-miss 仍回 200");
  await sleep(300);
  check(!bridgeLog.slice(missLogMark).includes("?scratch=1"), "有页面连着时 focus-miss 不再开 ?scratch=1 新 tab");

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
  await expectUntil(
    () => piHasPrompt(piMark, "看看这个报错是什么原因。"),
    20000,
    "桩 pi 收到新提示词",
    "新提示词只影响之后的截图",
  );

  const hotMark = seen.length;
  const startsBeforeHotkey = helperStarts().length;
  send({ type: "scratch.shot.set", patch: { hotkey: "Shift+Ctrl+S" } });
  const hotFrame = await waitNew(
    (m) => m.type === "scratch.shot" && m.config?.hotkey === "Ctrl+Shift+S",
    hotMark,
    "热键保存后的快照",
  );
  check(Boolean(hotFrame), "热键规范化并保存为 Ctrl+Shift+S");
  await expectUntil(() => helperStarts().length > startsBeforeHotkey, 10000, "新热键拉起新助手", "改热键后重启了助手");
  check(helperStarts().at(-1)?.hotkey === "Ctrl+Shift+S", "助手拿到新的首选热键");
  const rerun = await waitStatus(
    (m) => m.status?.state === "running" && m.status?.actualHotkey === "Ctrl+Shift+S",
    hotMark,
    "新热键生效状态",
  );
  check(Boolean(rerun), "实际生效热键变成 Ctrl+Shift+S");

  log("E. 撞键回退：首选保留，实际生效显示回退键；全部候选被占进入 error");
  writeControl({ occupied: "Ctrl+Shift+S" });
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

  writeControl({ occupiedAll: true });
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: false } });
  await waitStatus((m) => m.status?.state === "off", mark, "全占测试前关闭");
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: true } });
  const allOccSnap =
    (await expectUntil(
      () => fetchSnapshot().then((s) => (s.status?.state === "error" ? s : null)),
      15000,
      "全候选被占 error",
      "所有候选热键都被占时状态进入 error",
    )) || (await fetchSnapshot());
  check(
    allOccSnap.status?.state === "error" && String(allOccSnap.status?.error ?? "").includes("占用"),
    `error 状态带「候选键被占用」原因（${allOccSnap.status?.error}）`,
  );
  clearControl();
  await restartResident();

  log("F. 忙时排队：轮完自动发");
  send({ type: "prompt", sessionId: sid, text: "STAY 先跑一会儿" });
  await expectUntil(
    () => piLines().find((l) => l.t === "run-start" && String(l.text).startsWith("STAY")),
    20000,
    "STAY 轮开始",
    "STAY 忙轮已开始",
  );
  const piBeforeBusy = piLines().length;
  const busyCap = await postCapture(helperToken());
  check(busyCap.status === 200, "忙时截屏被接受");
  const queued = await expectUntil(
    () => piHasPrompt(piBeforeBusy, "看看这个报错是什么原因。", "image/png", "followUp"),
    15000,
    "忙时以 followUp 排队",
    "忙时以 followUp 交给 pi 排队",
  );
  check(queued?.behavior === "followUp", "忙时 behavior 字段确为 followUp");
  await expectUntil(
    () =>
      piLines()
        .slice(piBeforeBusy)
        .some((l) => l.t === "turn" && l.text === "看看这个报错是什么原因。"),
    20000,
    "轮完自动运行排队的那条",
    "当前轮结束后自动发出排队的截图问",
  );
  await waitScratchIdle(sid, "STAY 回合收尾");
  await sleep(200);

  log("G. 暂停时待发，开始后自动发（含 JPEG mimeType 透传）");
  mark = seen.length;
  send({ type: "scratch.pause" });
  await waitNew(
    (m) => m.type === "session.state" && m.session?.id === sid && m.session?.paused === true,
    mark,
    "暂停广播",
  );
  // 切到 JPEG 截一张再切回 PNG，验证待发区保留真实 mimeType
  writeControl({ sendJpeg: true });
  const pausedMark = seen.length;
  const jcap = await postCapture(helperToken(), { image: { data: "/9j/4AAQSkZJRg==", mimeType: "image/jpeg" } });
  check(jcap.status === 200, "JPEG 截屏被接受");
  const pausedAsk = await waitNew(
    (m) => m.type === "scratch.shot.ask" && m.sessionId === sid && m.paused === true,
    pausedMark,
    "暂停状态的截屏问推送",
  );
  check(Boolean(pausedAsk), "推送帧标着 paused=true");
  const pendingJpeg = await fetchSnapshot();
  check(pendingJpeg.pending?.[0]?.images?.[0]?.mimeType === "image/jpeg", "待发区保留 image/jpeg mimeType");
  clearControl();

  const piBeforePausedCap = piLines().length;
  const pcap = await postCapture(helperToken());
  check(pcap.status === 200, "暂停时截屏也被接受");
  await until(async () => (await fetchSnapshot()).pending?.length === 2, 10000, "待发区攒到 2 条");
  const pendingSnap = await fetchSnapshot();
  check(pendingSnap.pending?.[1]?.text === "看看这个报错是什么原因。", "待发区带着默认提示词");
  check(pendingSnap.pending?.[1]?.images?.[0]?.mimeType === "image/png", "待发区第二条带着 PNG 图片");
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
  await expectUntil(
    () => piHasPrompt(piBeforePausedCap, "看看这个报错是什么原因。", "image/jpeg"),
    30000,
    "恢复后 JPEG 待发发出",
    "点开始后 JPEG 待发截图自动发出",
  );
  await expectUntil(
    () => piHasPrompt(piBeforePausedCap, "看看这个报错是什么原因。", "image/png"),
    30000,
    "恢复后 PNG 待发发出",
    "点开始后 PNG 待发截图也自动发出",
  );
  const flushedSnap = await fetchSnapshot();
  check(flushedSnap.pending?.length === 0, "发出后待发区清空");
  await waitScratchIdle(sid, "恢复后那轮收尾");
  await sleep(200);

  log("H. 清空随手问一并清掉待发截图");
  send({ type: "scratch.pause" });
  await until(async () => Boolean((await fetchSnapshot()).status), 10000, "清空前可读快照");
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

  log("I. 试一下：优先走常驻命名管道；回退一次性 -CaptureNow；失败事件与重试");
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { prompt: "试一下这条链路" } });
  await waitNew(
    (m) => m.type === "scratch.shot" && m.config?.prompt === "试一下这条链路",
    mark,
    "试一下前的提示词快照",
  );

  // I1. 常驻助手开了管道 → 试一下经管道触发，不另起 capture-now 进程
  writeControl({ pipeTrigger: true, sendJpeg: true });
  await restartResident();
  await until(() => helperLines().some((l) => l.t === "pipe-listening"), 10000, "替身管道开始监听");
  const pipeMark = helperLines().length;
  const startsBeforePipe = helperStarts().length;
  const piBeforePipe = piLines().length;
  send({ type: "scratch.shot.test" });
  await expectUntil(
    () =>
      helperLines()
        .slice(pipeMark)
        .some((l) => l.t === "pipe-trigger" || l.t === "post"),
    15000,
    "常驻管道收到触发",
    "试一下经常驻命名管道触发",
  );
  await expectUntil(
    () => piHasPrompt(piBeforePipe, "试一下这条链路", "image/jpeg"),
    20000,
    "管道触发的 JPEG 截图进随手问",
    "常驻助手上传的 JPEG（image/jpeg）进到随手问",
  );
  check(
    !helperStarts()
      .slice(startsBeforePipe)
      .some((s) => s.mode === "capture-now"),
    "管道触发没有再拉起一次性 -CaptureNow 进程",
  );

  // I2. 截屏/上传失败事件：PWC_SHOT_EVENT 经桥转给本机页面
  writeControl({ pipeTrigger: true, captureFailMessage: "上传被拒绝（HTTP 403）：桥拒绝了截图" });
  mark = seen.length;
  const failBeforeCount = helperLines().filter((l) => l.t === "capture-fail-injected").length;
  send({ type: "scratch.shot.test" });
  const capErr = await expectUntil(
    async () => {
      const hit = seen.slice(mark).find((m) => m.type === "scratch.shot.error" && m.field === "capture");
      if (hit) return hit;
      void failBeforeCount;
      return null;
    },
    15000,
    "截屏失败事件推到本机页面",
    "截屏失败推给本机页面 scratch.shot.error(field=capture)",
  );
  check(String(capErr?.code ?? "").includes("HTTP 403"), `失败原因带 HTTP 403（${capErr?.code}）`);
  clearControl();
  await restartResident();

  // I3. 不支持管道（替身不开 pipeTrigger）→ 回退一次性 -CaptureNow
  const testMark = helperStarts().length;
  const piBeforeTry = piLines().length;
  send({ type: "scratch.shot.test" });
  await expectUntil(
    () =>
      helperStarts()
        .slice(testMark)
        .some((s) => s.mode === "capture-now"),
    15000,
    "试一下拉起一次性助手",
    "管道不可用时回退拉起一次性截屏助手",
  );
  await expectUntil(
    () => piHasPrompt(piBeforeTry, "试一下这条链路", "image/png"),
    20000,
    "试一下的截图进了随手问",
    "试一下的截图走完整条链路",
  );

  // I4. 框选途中关开关：一次性 -CaptureNow 延迟上传期间关开关 → 子进程被杀、图不进 pi、已上传回 409
  writeControl({ captureDelayMs: 1200 });
  const piBeforeCancel = piLines().length;
  send({ type: "scratch.shot.test" });
  await until(
    () => helperStarts().some((s) => s.mode === "capture-now" && s.at > Date.now() - 4000),
    10000,
    "框选途中的一次性子进程已起",
  );
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: false } });
  await waitStatus((m) => m.config?.enabled === false && m.status?.state === "off", mark, "框选途中关闭", 10000);
  await sleep(1600);
  check(!piHasPrompt(piBeforeCancel, "试一下这条链路"), "框选途中关开关后截图不进随手问");
  clearControl();
  mark = seen.length;
  send({ type: "scratch.shot.set", patch: { enabled: true } });
  await waitStatus((m) => m.config?.enabled === true && m.status?.state === "running", mark, "恢复开关 running", 10000);

  // I5. 常驻启动失败与点试一下重试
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
  await expectUntil(
    () =>
      helperStarts()
        .slice(retryMark)
        .some((s) => s.mode === "resident") &&
      helperStarts()
        .slice(retryMark)
        .some((s) => s.mode === "capture-now"),
    20000,
    "试一下重试：重新拉起常驻助手 + 一次性截屏",
    "失败后点试一下会重拉常驻并触发截屏",
  );
  await expectUntil(
    () => piHasPrompt(piBeforeRetry, "试一下这条链路", "image/png"),
    20000,
    "重试后的截图进了随手问",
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

  log("K. 没有页面连着：照样发进随手问，并走 ?scratch=1 深链（OPEN=0 不真开浏览器）");
  const startsBeforeNoPage = helperStarts().length;
  await stopBridge();
  spawnBridgeProcess(bridgeEnv({ host: "127.0.0.1" }));
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up (no page)");
  await until(
    () => {
      const fresh = helperStarts().slice(startsBeforeNoPage);
      return fresh.length > 0 && helperLines().some((l) => l.t === "ready" && fresh.some((f) => f.pid === l.pid));
    },
    20000,
    "无页面时新助手就绪",
  );
  await sleep(200);
  const tokenNoPage = helperToken();
  const piBeforeNoPage = piLines().length;
  const noPageCap = await postCapture(tokenNoPage);
  check(noPageCap.status === 200 && noPageCap.body?.ok === true, "无页面时截屏仍被接受", JSON.stringify(noPageCap));
  check(noPageCap.body?.focus === false, "无页面时 focus=false（不尝试聚焦浏览器窗口）");
  await expectUntil(
    () => piHasPrompt(piBeforeNoPage, "试一下这条链路", "image/png"),
    30000,
    "无页面时截图仍发进随手问",
    "没有页面连着也照样把图发进随手问",
  );
  await expectUntil(
    () => bridgeLog.includes(`http://127.0.0.1:${PORT}/?scratch=1`),
    8000,
    "桥日志记下完整 ?scratch=1 深链 URL",
    `深链 URL 是 http://127.0.0.1:${PORT}/?scratch=1`,
  );
  // `/focus-miss` 端点同样走深链
  bridgeLog = "";
  const fm = await fetch(`${BASE}/api/scratch-shot/focus-miss`, {
    method: "POST",
    headers: { "x-pwc-shot-token": tokenNoPage },
  });
  check(fm.status === 200, "POST /api/scratch-shot/focus-miss 带 token 回 200");
  await expectUntil(
    () => bridgeLog.includes(`http://127.0.0.1:${PORT}/?scratch=1`),
    5000,
    "focus-miss 触发深链",
    "focus-miss 也触发 ?scratch=1 深链",
  );

  log("L. 页面：方案 A 设置小 dialog、录制器、试一下、待发带与 ?scratch=1 深链");
  await runScratchShotUi(uiCtx);
} catch (err) {
  failed += 1;
  console.error("FAIL:", err?.stack ?? err);
  if (bridgeLog) console.error("--- bridge log tail ---\n" + bridgeLog.slice(-2500));
} finally {
  clearControl();
  await stopBridge().catch(() => {});
}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
process.exit(failed ? 1 : 0);
