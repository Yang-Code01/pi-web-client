/**
 * D481: the 「中断」 button has to do something *even when pi does not answer*.
 *
 *  A. A run nobody can settle (`SILENT forever` — the stub pi never answers, never settles) → after
 *     `abortEscalateMs` the bridge stops waiting and ends the process: a `abort_forced` notice, the
 *     session back to not running, and the pi process really gone. **This is the bug the test
 *     locks down**: before D481 `Session.abort()` fired `abort` at a frozen pi and then hoped —
 *     the page said 「跑着呢」 forever and the button looked dead.
 *  B. A run that settles when it is told (`SILENT soft`) → no forced kill, and the process is kept.
 *     ("the escalation must not become the way every abort ends")
 *  C. A tool in flight (`TOOLHANG`) → pi answers the abort by ending the tool; nothing is killed.
 *     ("eight seconds of a slow tool is not a dead process" — the escalation is about *no answer*)
 *
 * Observed from outside only: WS messages, plus the stub pi's own log
 * (bridge/tests/fixtures/fake-pi.mjs) for "the abort reached pi" and "the process really exited".
 *
 * `npm --prefix bridge run build && node bridge/tests/abort-escalate.mjs` (~15 s).
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { freePort } from "../../tools/free-port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = path.join(REPO, ".scratch", "abort-escalate");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
/** D481's eight seconds, squeezed. */
const ESCALATE_MS = 1200;
/** The idle watchdog (#81 / D120) must stay out of the way: only the abort escalation may end a run here. */
const IDLE_MS = 600_000;
/** Threshold plus a tick and the kill itself. */
const PAST_ESCALATE = ESCALATE_MS + 2500;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failed = false;
const check = (cond, msg) => {
  if (cond) log("  ok  ", msg);
  else {
    failed = true;
    console.error("  FAIL", msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if (await fn()) return;
    } catch {}
    await sleep(100);
  }
  throw new Error(`timeout: ${label}`);
}

async function startBridge(port) {
  const state = path.join(ROOT, "state");
  const agent = path.join(ROOT, "agent");
  const piLog = path.join(ROOT, "fake-pi.jsonl");
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(path.join(agent, "sessions"), { recursive: true });

  const out = [];
  const child = spawn(process.execPath, ["bridge/dist/index.js"], {
    cwd: REPO,
    env: {
      ...process.env,
      // 这个测试从 agent 会话里跑的时候，环境里挂着壳塞进来的 `PI_HOST_LINK`：桥会去当「脑」
      // 连壳的管道而不是自己监听端口，于是 /healthz 永远不来。测试要的是一台独立的桥。
      PI_HOST_LINK: "",
      PI_WEB_PORT: String(port),
      PI_WEB_STATE: state,
      PI_WEB_TUNNEL: "0",
      PI_AGENT_DIR: agent,
      PI_BIN: FAKE_PI,
      FAKE_PI_LOG: piLog,
      PI_WEB_IDLE_MS: String(IDLE_MS),
      PI_WEB_ABORT_ESCALATE_MS: String(ESCALATE_MS),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (b) => out.push(b.toString()));
  child.stderr.on("data", (b) => out.push(b.toString()));

  const base = `http://127.0.0.1:${port}`;
  await until(() => fs.existsSync(path.join(state, "passphrase.txt")), 20000, "passphrase");
  await until(async () => (await fetch(`${base}/healthz`)).ok, 20000, "bridge up");
  const pass = fs.readFileSync(path.join(state, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  const records = () =>
    fs.existsSync(piLog)
      ? fs
          .readFileSync(piLog, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];

  return { port, out, cookie, records, stop: () => child.kill() };
}

async function client(bridge) {
  const seen = [];
  const waits = new Set();
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}/ws`, { headers: { cookie: bridge.cookie } });
  ws.on("message", (buf) => {
    const msg = JSON.parse(buf.toString());
    msg._at = Date.now();
    seen.push(msg);
    if (msg.type === "notice") log("    notice:", String(msg.sessionId ?? "").slice(0, 8), msg.code ?? "", msg.text);
    for (const w of [...waits]) {
      if (w.pred(msg)) {
        waits.delete(w);
        clearTimeout(w.timer);
        w.resolve(msg);
      }
    }
  });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", (err) => reject(new Error(`ws: ${err?.message ?? err}`)));
  });
  const page = {
    seen,
    send: (msg) => ws.send(JSON.stringify(msg)),
    close: () => ws.close(),
    notices: (sid) => seen.filter((m) => m.type === "notice" && m.sessionId === sid),
    waitFor: (pred, ms, label) => {
      const hit = seen.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const entry = { pred, resolve };
        entry.timer = setTimeout(() => {
          waits.delete(entry);
          reject(new Error(`timeout: ${label}`));
        }, ms);
        waits.add(entry);
      });
    },
  };
  await page.waitFor((m) => m.type === "hello", 5000, "hello");
  return page;
}

const lastLaunch = (records, sid) => [...records].reverse().find((e) => e.t === "argv" && e.argv.includes(sid)) ?? null;
const exited = (records, pid) => records.some((e) => e.t === "exit" && e.pid === pid);
const abortedPid = (records, pid) => records.some((e) => e.t === "abort" && e.pid === pid);

async function startRun(bridge, page, name, text) {
  const mark = page.seen.length;
  page.send({ type: "create", cwd: REPO, name });
  const created = await page.waitFor(
    (m) => m.type === "session" && m.sessionId && page.seen.indexOf(m) >= mark,
    20000,
    `create ${name}`,
  );
  const sid = created.sessionId;
  page.send({ type: "prompt", sessionId: sid, text });
  await page.waitFor((m) => m.type === "pi.status" && m.sessionId === sid && m.running === true, 20000, `running ${text}`);
  await until(() => Boolean(lastLaunch(bridge.records(), sid)), 10000, "pi launch");
  return { sid, pid: lastLaunch(bridge.records(), sid).pid };
}

// ------------------------------------------------- A. pi never answers: the process is ended
async function frozenPiIsStoppedAnyway(bridge, page) {
  log("A. 点了中断，pi 不理 → 通知 + 运行态收回 + 进程真的没了");
  const { sid, pid } = await startRun(bridge, page, "frozen", "SILENT forever");
  const sentAt = Date.now();

  page.send({ type: "abort", sessionId: sid });
  await until(() => abortedPid(bridge.records(), pid), 5000, "stub saw the abort");
  check(abortedPid(bridge.records(), pid), "the abort really reached pi");
  check(!exited(bridge.records(), pid), "the process is still there while pi might just be slow");

  const forced = await page.waitFor(
    (m) => m.type === "notice" && m.sessionId === sid && m.code === "abort_forced",
    PAST_ESCALATE,
    "abort_forced notice",
  );
  const waited = forced._at - sentAt;
  check(waited >= ESCALATE_MS - 250, `it waited for pi first (${waited} ms after the click)`);
  check(Number(forced.params?.p1) >= 1, `the notice carries its number (${JSON.stringify(forced.params)})`);

  await page.waitFor(
    (m) => (m.type === "session.state" && m.session?.id === sid && m.session.running === false) || (m.type === "pi.status" && m.sessionId === sid && m.running === false),
    5000,
    "not running any more",
  );
  check(true, "the session is no longer running — the page stops saying 「跑着呢」");

  await until(() => exited(bridge.records(), pid), 10000, "process exit");
  check(exited(bridge.records(), pid), "the pi process really went away");
  check(
    !page.notices(sid).some((n) => /意外退出/.test(String(n.text))),
    "the end is reported as the escalation's, not as a crash",
  );
}

// ------------------------------------------------- B. pi answers: nothing is killed
async function aSlowSettleIsKept(bridge, page) {
  log("B. 中断生效、pi 自己收尾 → 不强杀，进程留着");
  const { sid, pid } = await startRun(bridge, page, "soft", "SILENT soft");
  page.send({ type: "abort", sessionId: sid });
  await page.waitFor((m) => m.type === "pi.status" && m.sessionId === sid && m.running === false, 10000, "settled");

  await sleep(PAST_ESCALATE);
  check(
    !page.notices(sid).some((n) => n.code === "abort_forced"),
    "no forced stop: pi answered, so the escalation never fired",
  );
  check(!exited(bridge.records(), pid), "and the process was kept");
}

// ------------------------------------------------- C. a slow tool is not a dead process
async function toolInFlightIsNotKilled(bridge, page) {
  log("C. 工具在途、pi 只是慢 → 不强杀");
  const { sid, pid } = await startRun(bridge, page, "tool", "TOOLHANG forever");
  await page.waitFor(
    (m) => m.type === "item.add" && m.sessionId === sid && m.item?.kind === "tool" && m.item.status === "running",
    10000,
    "tool card running",
  );
  page.send({ type: "abort", sessionId: sid });
  // The stub ends the tool on abort, which is what a real pi does: the run settles, nothing is killed.
  await page.waitFor((m) => m.type === "pi.status" && m.sessionId === sid && m.running === false, 10000, "settled after the abort");
  await sleep(PAST_ESCALATE);
  check(
    !page.notices(sid).some((n) => n.code === "abort_forced"),
    "a tool that ends on abort is never escalated",
  );
  check(!exited(bridge.records(), pid), "and the process is still there");
}

const PORT = await freePort();
const bridge = await startBridge(PORT);
try {
  const page = await client(bridge);
  await frozenPiIsStoppedAnyway(bridge, page);
  await aSlowSettleIsKept(bridge, page);
  await toolInFlightIsNotKilled(bridge, page);
} catch (err) {
  failed = true;
  console.error("ERROR", err.message);
  console.error(bridge.out.join("").slice(-4000));
} finally {
  bridge.stop();
}
log(failed ? "FAILED" : "PASS");
process.exit(failed ? 1 : 0);
