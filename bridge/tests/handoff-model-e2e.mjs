/**
 * 自动交接 / 手动交接保持原会话模型与思考档位的端到端回归测试。
 *
 * 跑在真实编译后的桥（`bridge/dist/index.js`）+ 假 pi（`fixtures/fake-pi.mjs`）上，验三条主路径：
 *   1. 普通会话（无启动参数）中途切模型与思考档位 → 上下文到阈值触发「自动交接」→
 *      接棒会话的 pi argv 明确带 `--provider` / `--model` / `--thinking`，get_state 落地后状态一致；
 *      `launch/<newId>.json` 不钉死 model/thinking，之后 `/reload` 按 `--session` 续接不带 `--model` 覆盖；
 *   2. 带启动参数（含旧 `model` / `thinking` + `tools` / `offline`）创建的会话中途切过模型 → 自动交接 →
 *      接棒会话保留非模型启动参数，用当前模型（而非旧 launch.model）启动，且无重复 `--model`；
 *   3. 会话内由 pi 自己切了模型（没经过网页 setModel）→ 手动交接前 `refreshState()` 同步到最新模型再建新会话。
 *
 * 先 `npm run build:bridge`，再：
 *   node bridge/tests/handoff-model-e2e.mjs
 */
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { freePort } from "../../tools/free-port.mjs";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-handoff-model-"));
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const PI_LOG = path.join(ROOT, "fake-pi.jsonl");
const DIST = path.join(REPO, "bridge", "dist", "index.js");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = "handoff-model-pass";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  ok   " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) throw new Error(`handoff-model-e2e failed: ${name}${detail ? ` — ${detail}` : ""}`);
};

const readPiLog = () =>
  fs.existsSync(PI_LOG)
    ? fs
        .readFileSync(PI_LOG, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];

const argVal = (argv, flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

const countFlag = (argv, flag) => argv.filter((a) => a === flag).length;

const until = async (fn, ms, label) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const v = fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error(`timeout waiting for: ${label}`);
};

fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(AGENT, { recursive: true });
const WEB_STUB = path.join(ROOT, "web");
fs.mkdirSync(WEB_STUB, { recursive: true });

const env = {
  ...process.env,
  PI_WEB_STATE: STATE,
  PI_WEB_WHATS_NEW: "0",
  PI_AGENT_DIR: AGENT,
  PI_WEB_PORT: String(PORT),
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_TUNNEL: "0",
  PI_WEB_ROOT: WEB_STUB,
  PI_BIN: FAKE_PI,
  FAKE_PI_LOG: PI_LOG,
  FAKE_PI_SESSION: "1",
  FAKE_PI_COMMANDS: JSON.stringify([{ name: "skill:handoff", description: "交接", source: "user" }]),
  FAKE_PI_WRITE_HANDOFF: "1",
};
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;

execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { env, stdio: ["ignore", "pipe", "pipe"] });
let bridgeLog = "";
bridge.stdout.on("data", (c) => (bridgeLog += c.toString()));
bridge.stderr.on("data", (c) => (bridgeLog += c.toString()));

let socket;
try {
  let healthy = false;
  for (let i = 0; i < 100 && !healthy; i++) {
    try {
      healthy = (await fetch(`${BASE}/healthz`)).ok;
    } catch {
      /* starting */
    }
    if (!healthy) await sleep(150);
  }
  check("bridge started", healthy);

  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  const [cookieName, cookieValue] = (login.headers.get("set-cookie") ?? "").split(";")[0].split("=");
  socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: `${cookieName}=${cookieValue}` } });
  const frames = [];
  socket.on("message", (c) => frames.push(JSON.parse(c.toString())));
  await new Promise((res, rej) => {
    socket.once("open", res);
    socket.once("error", rej);
  });

  const send = (obj) => socket.send(JSON.stringify(obj));

  const createSession = async (name, options) => {
    const mark = frames.length;
    send({ type: "create", cwd: REPO, name, ...(options ? { options } : {}) });
    const created = await until(
      () => frames.slice(mark).find((f) => f.type === "session" && f.state?.name === name),
      10_000,
      `create ${name}`,
    );
    const id = created.state.id;
    await until(
      () =>
        frames
          .slice(mark)
          .some((f) => f.type === "session.state" && f.session?.id === id && f.session.starting === false),
      10_000,
      `boot ${name}`,
    );
    return id;
  };

  const launchesFor = (sid) =>
    readPiLog().filter((e) => e.t === "argv" && e.argv.some((a) => a === sid || a.includes(sid)));

  const latestBootedState = (sid, afterIdx = 0) =>
    [...frames.slice(afterIdx)]
      .reverse()
      .find((f) => f.type === "session.state" && f.session?.id === sid && f.session.starting === false)?.session;

  // =========================================================================
  // 1. 普通会话中途切模型与思考档位 → 自动交接保持原模型 → reload 不再传 --model
  // =========================================================================
  const s1 = await createSession("auto-handoff-plain");
  const markSwitch1 = frames.length;
  send({ type: "setModel", sessionId: s1, provider: "wb2_mac", modelId: "cn:deepseek-v4.1-flash", level: "high" });
  await until(
    () =>
      frames
        .slice(markSwitch1)
        .some(
          (f) =>
            f.type === "session.state" &&
            f.session?.id === s1 &&
            f.session.provider === "wb2_mac" &&
            f.session.model === "cn:deepseek-v4.1-flash" &&
            f.session.thinkingLevel === "high",
        ),
    10_000,
    "s1 model switched",
  );
  check("s1 switched to wb2_mac / cn:deepseek-v4.1-flash (high)", true);

  // 开启自动交接（45%），用 FILL_CONTEXT 100000（50%）触发自动交接
  const markPolicy1 = frames.length;
  send({
    type: "context.policy.set",
    sessionId: s1,
    patch: { autoHandoffEnabled: true, autoHandoffPercent: 45 },
  });
  await until(
    () =>
      frames
        .slice(markPolicy1)
        .some((f) => f.type === "context.policy" && f.sessionId === s1 && f.policy?.policy?.handoffOn === true),
    10_000,
    "s1 auto-handoff armed",
  );

  const markAuto1 = frames.length;
  send({ type: "prompt", sessionId: s1, text: "FILL_CONTEXT 100000" });
  const done1 = await until(
    () => frames.slice(markAuto1).find((f) => f.type === "handoff.state" && f.sessionId === s1 && f.phase === "done"),
    25_000,
    "s1 auto-handoff done",
  );
  check(
    "s1 auto-handoff fired automatically (manual=false)",
    done1.manual === false && Boolean(done1.newId),
    JSON.stringify(done1),
  );
  const n1 = String(done1.newId);

  const n1Launch = await until(() => launchesFor(n1)[0], 10_000, "n1 first argv");
  check(
    "n1 spawned with --provider wb2_mac --model cn:deepseek-v4.1-flash --thinking high",
    argVal(n1Launch.argv, "--provider") === "wb2_mac" &&
      argVal(n1Launch.argv, "--model") === "cn:deepseek-v4.1-flash" &&
      argVal(n1Launch.argv, "--thinking") === "high",
    JSON.stringify(n1Launch.argv),
  );

  const n1State = await until(() => latestBootedState(n1, markAuto1), 10_000, "n1 booted state");
  check(
    "n1 booted session.state reports inherited provider/model/thinkingLevel",
    n1State.provider === "wb2_mac" && n1State.model === "cn:deepseek-v4.1-flash" && n1State.thinkingLevel === "high",
    JSON.stringify({ provider: n1State.provider, model: n1State.model, thinkingLevel: n1State.thinkingLevel }),
  );

  const n1LaunchFile = path.join(STATE, "launch", `${n1}.json`);
  check("n1 did not pin model/thinking into launch.json", !fs.existsSync(n1LaunchFile), n1LaunchFile);

  // 等 n1 接棒首轮跑完再 /reload：续接已有会话文件时不应再传 --model / --provider / --thinking
  await until(
    () => readPiLog().some((e) => e.t === "prompt" && e.pid === n1Launch.pid && /来自自动交接/.test(e.text)),
    10_000,
    "n1 received handoff prompt",
  );
  await until(
    () =>
      [...frames]
        .reverse()
        .find(
          (f) =>
            f.type === "session.state" &&
            f.session?.id === n1 &&
            f.session.running === false &&
            f.session.done === true,
        ),
    10_000,
    "n1 first turn settled",
  );
  const markReload = frames.length;
  send({ type: "reload", sessionId: n1 });
  await until(
    () => frames.slice(markReload).some((f) => f.type === "notice" && f.sessionId === n1 && /已重新加载/.test(f.text)),
    10_000,
    "n1 reloaded",
  );
  const n1Resumed = await until(() => launchesFor(n1)[1], 10_000, "n1 second argv");
  check(
    "n1 resume (--session) omits --provider/--model/--thinking so later switches persist",
    n1Resumed.argv.includes("--session") &&
      !n1Resumed.argv.includes("--provider") &&
      !n1Resumed.argv.includes("--model") &&
      !n1Resumed.argv.includes("--thinking"),
    JSON.stringify(n1Resumed.argv),
  );

  // =========================================================================
  // 2. 创建时带旧 launch.model + 其它启动参数，中途切模型 → 自动交接用新模型且保留其它启动参数
  // =========================================================================
  const s2 = await createSession("auto-handoff-launch", {
    model: "stub/fake-model",
    thinking: "low",
    tools: "read,grep",
    offline: true,
  });
  const markSwitch2 = frames.length;
  send({
    type: "setModel",
    sessionId: s2,
    provider: "openrouter",
    modelId: "anthropic/claude-3.5-sonnet",
    level: "off",
  });
  await until(
    () =>
      frames
        .slice(markSwitch2)
        .some(
          (f) =>
            f.type === "session.state" &&
            f.session?.id === s2 &&
            f.session.provider === "openrouter" &&
            f.session.model === "anthropic/claude-3.5-sonnet" &&
            f.session.thinkingLevel === "off",
        ),
    10_000,
    "s2 switched to openrouter",
  );
  const markPolicy2 = frames.length;
  send({
    type: "context.policy.set",
    sessionId: s2,
    patch: { autoHandoffEnabled: true, autoHandoffPercent: 45 },
  });
  await until(
    () =>
      frames
        .slice(markPolicy2)
        .some((f) => f.type === "context.policy" && f.sessionId === s2 && f.policy?.policy?.handoffOn === true),
    10_000,
    "s2 auto-handoff armed",
  );

  const markAuto2 = frames.length;
  send({ type: "prompt", sessionId: s2, text: "FILL_CONTEXT 100000" });
  const done2 = await until(
    () => frames.slice(markAuto2).find((f) => f.type === "handoff.state" && f.sessionId === s2 && f.phase === "done"),
    25_000,
    "s2 auto-handoff done",
  );
  const n2 = String(done2.newId);
  const n2Launch = await until(() => launchesFor(n2)[0], 10_000, "n2 first argv");
  check(
    "n2 preserves non-model launch flags and uses switched model without duplicate --model",
    argVal(n2Launch.argv, "--tools") === "read,grep" &&
      n2Launch.argv.includes("--offline") &&
      countFlag(n2Launch.argv, "--model") === 1 &&
      countFlag(n2Launch.argv, "--thinking") === 1 &&
      argVal(n2Launch.argv, "--provider") === "openrouter" &&
      argVal(n2Launch.argv, "--model") === "anthropic/claude-3.5-sonnet" &&
      argVal(n2Launch.argv, "--thinking") === "off",
    JSON.stringify(n2Launch.argv),
  );
  const n2LaunchDisk = JSON.parse(fs.readFileSync(path.join(STATE, "launch", `${n2}.json`), "utf8"));
  assert.deepEqual(n2LaunchDisk, { tools: "read,grep", offline: true });
  check("n2 launch.json keeps only non-model launch options", true, JSON.stringify(n2LaunchDisk));

  // =========================================================================
  // 3. pi 会话内自己切模型（未走 setModel 帧）→ 交接前 refreshState() 拉到最新模型
  // =========================================================================
  const s3 = await createSession("manual-handoff-internal-switch");
  const markTurn3 = frames.length;
  send({ type: "prompt", sessionId: s3, text: "INTERNAL_MODEL github-copilot gemini-4-neon medium" });
  await until(
    () =>
      frames
        .slice(markTurn3)
        .some(
          (f) =>
            f.type === "session.state" &&
            f.session?.id === s3 &&
            f.session.running === false &&
            f.session.done === true,
        ),
    10_000,
    "s3 internal switch turn settled",
  );
  const markHand3 = frames.length;
  send({ type: "handoff.start", sessionId: s3 });
  const done3 = await until(
    () => frames.slice(markHand3).find((f) => f.type === "handoff.state" && f.sessionId === s3 && f.phase === "done"),
    25_000,
    "s3 manual handoff done",
  );
  const n3 = String(done3.newId);
  const n3Launch = await until(() => launchesFor(n3)[0], 10_000, "n3 first argv");
  check(
    "n3 inherits model changed inside pi (refreshState before forking)",
    argVal(n3Launch.argv, "--provider") === "github-copilot" &&
      argVal(n3Launch.argv, "--model") === "gemini-4-neon" &&
      argVal(n3Launch.argv, "--thinking") === "medium",
    JSON.stringify(n3Launch.argv),
  );

  console.log("All handoff model inheritance E2E checks passed.");
} catch (err) {
  if (bridgeLog) console.error("=== bridgeLog ===\n" + bridgeLog.slice(-3000));
  throw err;
} finally {
  if (socket?.readyState === WebSocket.OPEN) socket.close();
  bridge.kill();
  await sleep(150);
  fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
