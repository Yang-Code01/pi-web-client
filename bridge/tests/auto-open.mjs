/**
 * 待答自动呼出（#1117 T1）真桥 + fake-pi 端到端测试（跨平台，不弹真实浏览器）。
 *
 * 用 PI_WEB_AUTO_OPEN_TEST_LOG 把 openPage / focusWindow 重定向成 JSONL 记录，
 * 用 PI_WEB_AUTO_OPEN_TEST_CONTROL 控制置前延迟与返回值。
 *
 *   npm run test:auto-open
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { freePort } from "../../tools/free-port.mjs";

const DIST = path.join(REPO, "bridge", "dist", "index.js");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const PORT = Number(process.env.AUTO_OPEN_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(REPO, ".scratch", "auto-open-e2e");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const PI_LOG = path.join(ROOT, "fake-pi.jsonl");
const AO_LOG = path.join(ROOT, "auto-open-actions.jsonl");
const AO_CTRL = path.join(ROOT, "auto-open-control.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* retry */
    }
    await sleep(80);
  }
  throw new Error(`timeout waiting for ${what}`);
}

const jsonLines = (file) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return null;
          }
        })
        .filter(Boolean)
    : [];
const actions = () => jsonLines(AO_LOG);
const writeCtrl = (obj) => fs.writeFileSync(AO_CTRL, JSON.stringify(obj));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PI_")));

function bridgeEnv(extra = {}) {
  return {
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
    PI_WEB_AUTO_OPEN_TEST_LOG: AO_LOG,
    PI_WEB_AUTO_OPEN_TEST_CONTROL: AO_CTRL,
    ...extra,
  };
}

let bridge = null;
let bridgeLog = "";

async function startBridge(extraEnv = {}) {
  bridgeLog = "";
  bridge = spawn(process.execPath, [DIST], { cwd: REPO, env: bridgeEnv(extraEnv), stdio: ["ignore", "pipe", "pipe"] });
  bridge.stdout.on("data", (b) => (bridgeLog += b.toString()));
  bridge.stderr.on("data", (b) => (bridgeLog += b.toString()));
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
}

async function stopBridge() {
  if (!bridge) return;
  const dead = new Promise((resolve) => bridge.once("exit", resolve));
  bridge.kill();
  await Promise.race([dead, sleep(8000)]);
  bridge = null;
  await sleep(300);
}

async function openClient({ tunnel = false } = {}) {
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(tunnel ? { "cf-connecting-ip": "203.0.113.9" } : {}),
    },
    body: JSON.stringify({ passphrase: fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim() }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, {
    headers: { cookie, ...(tunnel ? { "cf-connecting-ip": "203.0.113.9" } : {}) },
  });
  const seen = [];
  ws.on("message", (buf) => seen.push(JSON.parse(buf.toString())));
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  await until(() => seen.some((m) => m.type === "hello"), 10000, "ws hello");
  const send = (obj) => ws.send(JSON.stringify(obj));
  const waitFor = (pred, ms = 15000, label = "frame") => until(() => seen.find(pred), ms, label);
  return { ws, seen, send, waitFor };
}

async function createSession(c, name) {
  const mark = c.seen.length;
  c.send({ type: "create", cwd: ROOT, name });
  const frame = await until(
    () => c.seen.slice(mark).find((m) => m.type === "session" && m.state?.name === name),
    15000,
    `create session ${name}`,
  );
  return frame.sessionId ?? frame.state?.id;
}

if (!fs.existsSync(DIST)) {
  console.error(`缺少 ${DIST}，先跑 npm run build:bridge`);
  process.exit(1);
}

try {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(STATE, { recursive: true });
  fs.mkdirSync(AGENT, { recursive: true });
  writeCtrl({ focusResult: true, focusDelayMs: 0 });

  console.log("1. 默认关闭、快照与配置读写、隧道只读隔离");
  await startBridge();
  const c1 = await openClient();
  c1.send({ type: "auto.open.get" });
  const st0 = await c1.waitFor((m) => m.type === "auto.open.state", 5000, "auto.open.state");
  check(
    st0.enabled === false && st0.effectiveEnabled === false && st0.effectiveExplain === true,
    "默认关闭自动呼出、解释提示默认开启",
  );

  const t1 = await openClient({ tunnel: true });
  t1.send({ type: "auto.open.get" });
  await t1.waitFor((m) => m.type === "auto.open.state", 5000, "tunnel snapshot");
  t1.send({ type: "auto.open.set", enabled: true });
  await t1.waitFor((m) => m.type === "notice" && String(m.text).includes("本机"), 5000, "tunnel write refused notice");
  const markStill = c1.seen.length;
  c1.send({ type: "auto.open.get" });
  const stStill = await until(
    () => c1.seen.slice(markStill).find((m) => m.type === "auto.open.state"),
    5000,
    "still disabled",
  );
  check(stStill.enabled === false, "公网隧道写配置被拒，enabled 保持 false");

  c1.send({ type: "auto.open.set", enabled: true });
  await c1.waitFor(
    (m) => m.type === "auto.open.state" && m.enabled === true && m.effectiveEnabled === true,
    5000,
    "enabled true before trigger tests",
  );
  c1.send({ type: "auto.open.set", action: "mute-today" });
  const stMute = await c1.waitFor((m) => m.type === "auto.open.state" && m.mutedDay === m.today, 5000, "muted today");
  check(stMute.effectiveEnabled === false && stMute.effectiveExplain === true, "今日临时关闭只关 A 层、B 层解释仍开");
  const markResume = c1.seen.length;
  c1.send({ type: "auto.open.set", action: "resume-today" });
  await until(
    () => c1.seen.slice(markResume).find((m) => m.type === "auto.open.state" && m.mutedDay === null),
    5000,
    "resume today",
  );

  console.log("2. 本机页面正被看着（presence active）时不呼出");
  c1.send({ type: "presence", active: true });
  await sleep(120);
  const sidA = await createSession(c1, "在场测试会话");
  const markA = actions().length;
  c1.send({ type: "prompt", sessionId: sidA, text: "ASKTAB_BADGE_ONE" });
  const askA = await c1.waitFor((m) => m.type === "ask.add", 15000, "ask.add on sA");
  await sleep(300);
  check(actions().length === markA, "本机 presence active=true 时不拉窗也不开深链");
  c1.send({ type: "answer", sessionId: sidA, askId: (askA.ask ?? askA).id, cancelled: true });
  await sleep(200);

  console.log("3. 人切走后审批触发置前成功 → 给本机客户端发 auto.open.show");
  c1.send({ type: "presence", active: false });
  await sleep(120);
  const sidB = await createSession(c1, "审批测试会话");
  const markB = actions().length;
  c1.send({ type: "prompt", sessionId: sidB, text: "SILENT ask" });
  const showFrame = await c1.waitFor(
    (m) => m.type === "auto.open.show" && m.sessionId === sidB,
    15000,
    "auto.open.show",
  );
  check(
    showFrame.kind === "approval" && typeof showFrame.itemId === "string",
    "approval.add 触发置前成功并收到 auto.open.show",
  );
  check(
    actions()
      .slice(markB)
      .some((r) => r.t === "focus") &&
      !actions()
        .slice(markB)
        .some((r) => r.t === "open"),
    "置前成功不开新深链标签",
  );

  console.log("4. 置前途中提问被取消 → 置前回调复查后取消呼出，不拉窗也不开深链");
  writeCtrl({ focusResult: true, focusDelayMs: 1300 });
  const sidC = await createSession(c1, "竞态测试会话");
  const markC = actions().length;
  c1.send({ type: "prompt", sessionId: sidC, text: "ASKTAB_BADGE_RACE" });
  const askC = await c1.waitFor((m) => m.type === "ask.add" && m.sessionId === sidC, 15000, "ask.add on sC");
  await until(
    () =>
      actions()
        .slice(markC)
        .some((r) => r.t === "focus"),
    5000,
    "focus started for sC",
  );
  c1.send({ type: "answer", sessionId: sidC, askId: (askC.ask ?? askC).id, cancelled: true });
  await sleep(1800);
  const afterC = actions().slice(markC);
  check(
    afterC.filter((r) => r.t === "focus").length === 1 && afterC.filter((r) => r.t === "open").length === 0,
    "置前途中取消待答：只跑一次置前且放弃呼出",
  );

  console.log("5. 置前失败回退深链 & 无本机页面连着时直接深链");
  writeCtrl({ focusResult: false, focusDelayMs: 0 });
  const sidD = await createSession(c1, "回退测试会话");
  const markD = actions().length;
  c1.send({ type: "prompt", sessionId: sidD, text: "ASKTAB_BADGE_FALLBACK" });
  await until(
    () =>
      actions()
        .slice(markD)
        .some((r) => r.t === "open"),
    10000,
    "fallback openPage url",
  );
  const openD = actions()
    .slice(markD)
    .find((r) => r.t === "open");
  check(
    openD.url.includes("?autoOpen=") && openD.url.includes(`#/s/${sidD}`),
    "置前失败回退 openPage 深链 URL 格式正确",
    openD.url,
  );

  // 先取消 sidD 上挂着的 ask（fake-pi 的 select 没应答前会话一直 running，直接再 prompt 会排进 steer），
  // 等 ask.remove 后再关掉本机 c1。
  const sidDAsks = c1.seen.filter((m) => m.type === "ask.add" && m.sessionId === sidD);
  for (const f of sidDAsks) {
    const aid = (f.ask ?? f).id;
    c1.send({ type: "answer", sessionId: sidD, askId: aid, cancelled: true });
  }
  await until(() => c1.seen.some((m) => m.type === "ask.remove" && m.sessionId === sidD), 5000, "sidD ask removed");
  await sleep(400);
  // 无本机页面连着的真实路径：关掉本机 c1（仅留隧道 t1 连着），由过了 stepup 的隧道客户端发 prompt 触发提问，
  // 此时 localClients() 为空，应直接走 openPage 深链，不发起 focusWindow。
  c1.ws.close();
  await sleep(400);
  t1.send({ type: "stepup", passphrase: fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim() });
  await t1.waitFor((m) => m.type === "stepup-ok", 5000, "tunnel stepup ok");
  writeCtrl({ focusResult: true, focusDelayMs: 0 });
  const markDirect = actions().length;
  t1.send({ type: "prompt", sessionId: sidD, text: "ASKTAB_BADGE_DIRECT_DEEPLINK" });
  await until(
    () =>
      actions()
        .slice(markDirect)
        .some((r) => r.t === "open"),
    15000,
    "direct deeplink without local client",
  );
  const afterDirect = actions().slice(markDirect);
  check(
    afterDirect.some((r) => r.t === "open") && !afterDirect.some((r) => r.t === "focus"),
    "无本机页面连着（仅隧道连接）时直接 openPage 深链、不走置前",
  );

  // 隧道 presence active=true 不算本机有人看：重连本机 c1b（未报 active），隧道仍 active，照常在本机呼出
  const c1b = await openClient();
  t1.send({ type: "presence", active: true });
  writeCtrl({ focusResult: true, focusDelayMs: 0 });
  const sidE = await createSession(c1b, "隧道不算本机在场");
  const markE = actions().length;
  c1b.send({ type: "prompt", sessionId: sidE, text: "ASKTAB_BADGE_TUNNEL" });
  await until(
    () =>
      actions()
        .slice(markE)
        .some((r) => r.t === "focus" && r.sessionId === sidE),
    10000,
    "focus despite tunnel present",
  );
  check(
    actions()
      .slice(markE)
      .some((r) => r.t === "focus" && r.sessionId === sidE),
    "只有隧道页面 presence active=true 不会阻止本机自动呼出",
  );

  console.log("6. 配置持久化重启保留 + PI_WEB_AUTO_OPEN=0 强制禁用");
  c1b.send({ type: "auto.open.set", action: "explain-never" });
  await c1b.waitFor((m) => m.type === "auto.open.state" && m.explainNever === true, 5000, "explainNever persisted");
  c1b.send({ type: "auto.open.set", enabled: false });
  await c1b.waitFor((m) => m.type === "auto.open.state" && m.enabled === false, 5000, "enabled false persisted");
  c1b.ws.close();
  t1.ws.close();
  await stopBridge();

  await startBridge();
  const c2 = await openClient();
  c2.send({ type: "auto.open.get" });
  const stRestart = await c2.waitFor((m) => m.type === "auto.open.state", 5000, "restart snapshot");
  check(
    stRestart.enabled === false && stRestart.explainNever === true,
    "重启后 enabled=false 与 explainNever=true 均保留",
  );
  // 先把 enabled 恢复为 true 落盘，确保下一步测的是 PI_WEB_AUTO_OPEN=0 本身而非持久化的 false
  c2.send({ type: "auto.open.set", enabled: true });
  await c2.waitFor(
    (m) => m.type === "auto.open.state" && m.enabled === true,
    5000,
    "restore enabled=true before forced test",
  );
  c2.ws.close();
  await stopBridge();

  await startBridge({ PI_WEB_AUTO_OPEN: "0" });
  const c3 = await openClient();
  c3.send({ type: "auto.open.get" });
  const stForced = await c3.waitFor((m) => m.type === "auto.open.state", 5000, "forced snapshot");
  check(
    stForced.enabled === true && stForced.effectiveEnabled === false,
    "持久 enabled=true 时 PI_WEB_AUTO_OPEN=0 强制 effectiveEnabled=false",
  );
  c3.ws.close();
  await stopBridge();
} catch (err) {
  failed += 1;
  console.error("FATAL", err, "\nbridge tail:\n", bridgeLog.slice(-2000));
} finally {
  await stopBridge();
  fs.rmSync(ROOT, { recursive: true, force: true });
}

console.log(failed === 0 ? "\nALL AUTO-OPEN E2E CHECKS PASSED" : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
