/**
 * 桥的「运行中」和 pi 对不上时，第二条消息必须照常排进去（不只是一句英文报错）。
 *
 * 现场：人正在看一轮跑着，随手又发了一句，页面上只冒出
 *   `Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.`
 * 消息既没发出去、也没排进队。成因是桥靠 pi 的 `agent_start` 才知道自己「跑着」（`state.running`），
 * 而这一句可能在换脑接管、接手别的进程起的一轮、或者 `agent_start` 落在两次连接之间时丢掉：
 * 桥于是裸发下一句，pi 回 `success:false`，`RpcChild.request` **reject** —— 早先的兜底只认
 * `{ disposition: "handled", error }`，永远轮不到，错误就原样变成了页面上的红字。
 *
 * 用一个「跑起来但不发 agent_start」的桩 pi（`FAKE_PI_HIDE_START=1`）把这个窗口钉住，然后从外面看：
 *   1. 第一句照常交给 pi（`disposition: "started"`），但桥的 `running` 一直是假的；
 *   2. 第二句发出去时，桩 pi 先按真 pi 的样子拒收（`success:false` + 那句英文），桥必须改按插话重发；
 *   3. 桩 pi 收到的第二句带 `streamingBehavior: "steer"`，队列表里有它；
 *   4. 页面上既没有那句英文，也没有把气泡标成失败；
 *   5. 桥把自己的 `running` 纠正过来（之后的消息才会照常带插话标记）。
 *
 * Run: npm --prefix bridge run build && node bridge/tests/prompt-desync.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { freePort } from "../../tools/free-port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = path.join(REPO, ".scratch", "prompt-desync");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const PI_LOG = path.join(ROOT, "fake-pi.jsonl");
const PORT = Number(process.env.PI_WEB_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });
fs.mkdirSync(path.join(AGENT, "sessions"), { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failed = 0;
const check = (cond, msg) => {
  if (cond) log("  ok  ", msg);
  else {
    failed += 1;
    console.error("  FAIL", msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      /* bridge not up yet */
    }
    await sleep(50);
  }
  throw new Error(`timeout waiting for ${what}`);
};

// 从 pi 里面跑这套测试时，环境里带着真实那份壳的 `PI_HOST_LINK` / 回环口：桥会去接管壳而不是监听
// 自己的端口，`/healthz` 永远等不到。测试要的是一份独立的桥。
const bridgeEnv = { ...process.env };
for (const key of ["PI_HOST_LINK", "PI_HOST_PID", "PI_WEB_LOOPBACK", "PI_WEB_LOOPBACK_TOKEN", "PI_WEB_SETTINGS_FILE"]) {
  delete bridgeEnv[key];
}

const bridge = spawn(process.execPath, ["bridge/dist/index.js"], {
  cwd: REPO,
  env: {
    ...bridgeEnv,
    PI_WEB_PORT: String(PORT),
    PI_WEB_STATE: STATE,
    PI_WEB_TUNNEL: "0",
    PI_AGENT_DIR: AGENT,
    PI_BIN: path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs"),
    FAKE_PI_LOG: PI_LOG,
    // 这一轮开始了，但不发 agent_start：桥的 running 停在假，正是现场那个窗口。
    FAKE_PI_HIDE_START: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));

/** 桩 pi 写下的每一行：prompt / prompt-rejected / turn …… 是「交没交出去」的证据。 */
const records = () =>
  fs.existsSync(PI_LOG)
    ? fs
        .readFileSync(PI_LOG, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

const FIRST = "SLOW 第一句（一直跑着不回）";
const SECOND = "第二句（运行中随手发的）";

try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  const seen = [];
  const waits = new Set();
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } });
  ws.on("message", (buf) => {
    const msg = JSON.parse(buf.toString());
    msg._at = Date.now();
    seen.push(msg);
    for (const w of [...waits]) {
      if (w.pred(msg)) {
        waits.delete(w);
        clearTimeout(w.timer);
        w.resolve(msg);
      }
    }
  });
  await new Promise((r, j) => {
    ws.once("open", r);
    ws.once("error", (e) => j(new Error(`ws: ${e.message}`)));
  });
  const waitFor = (pred, ms, label) => {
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
  };
  const send = (msg) => ws.send(JSON.stringify(msg));

  // ---------------------------------------------------------------- 建会话，跑起来
  log("A. 建会话，发第一句（桩 pi 照常跑，但不告诉桥「开始了」）");
  const mark = seen.length;
  send({ type: "create", cwd: REPO });
  const created = await waitFor((m) => m.type === "session" && seen.indexOf(m) >= mark, 20000, "session 帧");
  const sid = created.sessionId ?? created.state?.id;
  await waitFor(
    (m) => m.type === "session.state" && m.session?.id === sid && m.session?.starting === false,
    20000,
    "starting=false",
  );

  send({ type: "prompt", sessionId: sid, text: FIRST, clientId: "local:1" });
  await until(() => records().some((r) => r.t === "prompt" && r.text === FIRST), 10000, "pi 收到第一句");
  await until(() => records().some((r) => r.t === "run-start" && r.text === FIRST), 10000, "第一句开了一轮");
  // 桩 pi 已经跑起来了；给它几帧，让桥有机会（如果它会的话）广播 running。
  await sleep(600);
  check(
    !seen.some((m) => m.type === "session.state" && m.session?.id === sid && m.session?.running === true),
    "桥确实不知道这一轮已经开始了（running 一直是假的 —— 这就是现场那个窗口）",
  );

  // ---------------------------------------------------------------- 运行中裸发第二句
  log("B. 这时候再发第二句：pi 会拒收，桥必须改按插话重发");
  const mark2 = seen.length;
  send({ type: "prompt", sessionId: sid, text: SECOND, clientId: "local:2" });
  // 两种结局二选一：第二句进了队列表（修好了），或者页面上挂着那句英文（这就是要修的那个 bug）。
  const settled = await waitFor(
    (m) =>
      seen.indexOf(m) >= mark2 &&
      ((m.type === "queue" && m.sessionId === sid && (m.steering ?? []).includes(SECOND)) ||
        (m.type === "notice" && /already processing/i.test(String(m.text)))),
    15000,
    "第二句的去向",
  ).catch(() => null);
  let outcome = "15 秒内什么都没发生";
  if (settled?.type === "queue") outcome = "已排队";
  else if (settled) outcome = `页面报错「${settled.text}」`;
  check(settled?.type === "queue", `第二句照常排进队列表（实际：${outcome}）`);

  const second = records().find((r) => r.t === "prompt" && r.text === SECOND);
  check(
    Boolean(second),
    `桩 pi 收到了第二句（重发成功，没把它丢掉）；实际记录：${JSON.stringify(records().filter((r) => r.text === SECOND))}`,
  );
  check(second?.behavior === "steer", `重发时带上了插话标记（behavior=${JSON.stringify(second?.behavior ?? null)}）`);
  const secondRecs = records().filter((r) => r.text === SECOND);
  check(
    secondRecs.at(-1)?.t === "prompt",
    `第一次被拒、重发后是交付（记录顺序：${JSON.stringify(secondRecs.map((r) => r.t))}）`,
  );

  // 注意：桥兜底那条 notice 是不带 sessionId 的（整页居中一行），所以这里不看 sessionId。
  const notices = seen.filter((m) => m.type === "notice" && seen.indexOf(m) >= mark2);
  check(
    !notices.some((m) => /already processing/i.test(String(m.text))),
    `页面上没有那句英文报错（实际 notice：${JSON.stringify(notices.map((m) => m.text))}）`,
  );
  const added = seen.find((m) => m.type === "item.add" && m.item?.text === SECOND);
  check(Boolean(added?.item?.id), "第二句的气泡落地了");
  check(
    !seen.some((m) => m.type === "item.replace" && m.id === added?.item?.id && m.item?.pending === "failed"),
    "气泡没有被标成发送失败",
  );

  log("C. 桥把自己的 running 纠正过来（后面的消息才会照常带插话标记）");
  const corrected = await until(
    () => seen.some((m) => m.type === "session.state" && m.session?.id === sid && m.session?.running === true),
    5000,
    "running=true",
  ).then(
    () => true,
    () => false,
  );
  check(corrected, "桥现在知道这一轮在跑（running=true）");

  // ---------------------------------------------------------------- 收尾
  send({ type: "abort", sessionId: sid });
  await until(() => records().some((r) => r.t === "abort"), 5000, "abort 到达 pi").catch(() => {});
  ws.close();
} catch (err) {
  failed += 1;
  console.error("ERROR", err?.message ?? err);
  console.error(bridgeOut.join("").slice(-1500));
} finally {
  bridge.kill();
}
log(failed ? `FAILED (${failed})` : "PASS");
process.exit(failed ? 1 : 0);
