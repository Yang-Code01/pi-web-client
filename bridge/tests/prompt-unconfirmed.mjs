/**
 * 启动泵里「帧发出去了、却没等到 pi 回执」那一条：不能按「pi 没收下」报（那句会让人点重试 → 发两条），
 * 也不能让后面的消息抢到它前面去。
 *
 * 现场是评审意见挑出来的自相矛盾：`sendPrompt` 等满 `PROMPT_ACK_MS` 没回执时说的话是「可能已经排进去了，
 * 别急着重发」，而 `pumpBootQueue` 的 catch 把所有非进程死亡都当成「pi 明确拒收」——`failBoot(..., "refused")`
 * 说的是「pi 没收下。点「重试」会重新发一次。」，气泡也跟着标红成可重试。两条路正好反着说。
 *
 * 这里用桩 pi 的 `HOLD`（收下这一句、压 1500ms 才回回执，再开一轮）+ 把回执窗口压到 300ms 把它钉住：
 *   1. 启动窗口里连发两句（都进桥自己的 `bootQueue`）；
 *   2. 第一条压回执压过了窗口 → 桥认作「命运未卜」；
 *   3. 页面上是一句「没等到 pi 确认」，没有「pi 没收下 / 点重试会重新发」；
 *   4. 第一条的气泡没被标成失败，也没有被桥补发第二次（否则就是两条）；
 *   5. 第二条没在那一刻抢跑；等 pi 真开了一轮（`agent_start`）之后才按插话补齐。
 *   6. D 段：`running` 已经为真时（`STAY` 把那一轮撑到 800ms）同样没等到回执 —— 泵停下之后，
 *      后面那条不许被 `finally` 当场再送出去（旧代码就是在本例里抢到「命运未卜」那条前面）。
 *   7. E 段：命运未卜那条得被撤回 / pi 退出 / 读回磁盘三处认得出 —— 气泡挂「没等到确认」而不是
 *      装作已送达，pi 一死它转成「没发出去」，文本还在（旧代码里它从 `bootQueue` 掉出去，只剩一行 warn）。
 *
 * Run: npm --prefix bridge run build && node bridge/tests/prompt-unconfirmed.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { freePort } from "../../tools/free-port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = path.join(REPO, ".scratch", "prompt-unconfirmed");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const PI_LOG = path.join(ROOT, "fake-pi.jsonl");
const PORT = Number(process.env.PI_WEB_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
/** 回执窗口：桩 pi 的 HOLD 要压 1500ms，这里压得更短，那条就一定是「没回执」。 */
const ACK_MS = 300;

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
    // 桩 pi 冷启要 800ms 才答 `get_state`：这两句正好落在启动窗口里，进桥自己的队列。
    FAKE_PI_BOOT_MS: "800",
    PI_WEB_PROMPT_ACK_MS: String(ACK_MS),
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

const FIRST = "HOLD 第一条（收下了，回执压 1.5 秒）";
const SECOND = "第二条（排在它后面）";
// 评审第 1 条：运行态已经翻真、泵还是没等到回执时，剩下的不许从它前头插队。
// `STAY` 把第一轮撑到 800ms，回执窗口（300ms）就在这一轮中间过去 —— 那一刻 `running` 是真的。
const STAY_TWO = "STAY 第四条（这一轮要撑过回执窗口）";
const HELD_TWO = "HOLD 第五条（回执压在窗口外）";
const LAST_TWO = "第六条（必须等真信号）";
// E 段：裸发（`running` 为假）时命运未卜的那条，pi 随后就死 —— 它不能从记录里消失。
const HELD_THREE = "HOLD 第七条（这条会话的 pi 一会儿就杀）";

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

  // ---------------------------------------------------------------- 启动窗口里连发两句
  log("A. 建会话，趁 pi 还没启动完连发两句（都进桥自己的队列）");
  send({ type: "create", cwd: REPO });
  const created = await waitFor((m) => m.type === "session", 20000, "session 帧");
  const sid = created.sessionId ?? created.state?.id;
  send({ type: "prompt", sessionId: sid, text: FIRST, clientId: "local:1" });
  send({ type: "prompt", sessionId: sid, text: SECOND, clientId: "local:2" });
  await waitFor(
    (m) => m.type === "session.state" && m.session?.id === sid && m.session?.starting === false,
    20000,
    "starting=false",
  );
  check(true, "pi 启动完成，启动泵开始交这两条");

  // ---------------------------------------------------------------- 第一条没等到回执
  log("B. 第一条压在窗口里没回执：页面上必须是一句「没等到确认」，不是「pi 没收下」");
  const notice = await waitFor(
    (m) => m.type === "notice" && m.sessionId === sid && /没等到 pi 确认|没收下/.test(String(m.text)),
    15000,
    "启动泵的 notice",
  ).catch(() => null);
  check(Boolean(notice), "pi 没回执时给了一句人话");
  check(/没等到 pi 确认/.test(String(notice?.text)), `说的是「没等到确认」（实际：${notice?.text}）`);
  check(!/没收下/.test(String(notice?.text)), "没有说成「pi 没收下」");
  check(!/重试」会重新发一次/.test(String(notice?.text)), "没有让人点重试重发（那会发两条）");
  check(notice?.level === "warn", `提示是 warn 级（实际：${notice?.level}）`);

  // ---------------------------------------------------------------- 第一条不许被补发、不许标红
  const first = records().filter((r) => r.text === FIRST);
  check(
    first.filter((r) => r.t === "prompt").length === 1,
    `桥没把第一条补发第二次（桩 pi 收到 ${first.filter((r) => r.t === "prompt").length} 次）`,
  );
  const bubble = seen.find((m) => m.type === "item.add" && m.item?.text === FIRST)?.item;
  check(Boolean(bubble?.id), "第一条的气泡落地了");
  check(
    !seen.some((m) => m.type === "item.replace" && m.id === bubble?.id && m.item?.pending === "failed"),
    "第一条的气泡没被标成发送失败（它是「命运未卜」，不是「没发出去」）",
  );

  // ---------------------------------------------------------------- 后面那条不许抢跑
  log("C. 第二条不许抢到这条前面去：等这一轮真的开始了才交");
  await sleep(400);
  check(
    !records().some((r) => r.t === "prompt" && r.text === SECOND),
    "回执窗口刚过时，第二条还压在桥上（没有抢跑）",
  );
  const delivered = await until(() => records().some((r) => r.t === "prompt" && r.text === SECOND), 8000, "第二条交付").then(
    () => true,
    () => false,
  );
  check(delivered, "pi 真开了一轮之后，第二条补上了");
  const second = records().find((r) => r.t === "prompt" && r.text === SECOND);
  check(second?.behavior === "steer", `补上时按插话走（behavior=${JSON.stringify(second?.behavior ?? null)}）`);

  // ---------------------------------------------------------------- 运行态为真时也得停下
  log("D. 一轮正在跑时没等到回执：后面那条不能趁 `running` 为真从它前头插队");
  const markD = seen.length;
  send({ type: "create", cwd: REPO });
  const created2 = await waitFor(
    (m) => m.type === "session" && seen.indexOf(m) >= markD && (m.sessionId ?? m.state?.id) !== sid,
    20000,
    "第二个会话帧",
  );
  const sid2 = created2.sessionId ?? created2.state?.id;
  for (const [i, text] of [STAY_TWO, HELD_TWO, LAST_TWO].entries()) {
    send({ type: "prompt", sessionId: sid2, text, clientId: `local:d${i}` });
  }
  await waitFor(
    (m) => m.type === "session.state" && m.session?.id === sid2 && m.session?.starting === false,
    20000,
    "第二个会话 starting=false",
  );
  const notice2 = await waitFor(
    (m) => m.type === "notice" && m.sessionId === sid2 && /没等到 pi 确认/.test(String(m.text)),
    15000,
    "第二个会话的「没等到确认」",
  ).catch(() => null);
  check(Boolean(notice2), "运行态为真时没回执，同样只说「没等到确认」");
  // 这一刻 `running` 还是真的（STAY 那一轮要 800ms 才收尾）：旧代码会在这里被 `finally`
  // 重新拉起泵，最后一条当场发出去 —— 等于插到了「命运未卜」那条前面。
  await sleep(250);
  check(
    !records().some((r) => r.t === "prompt" && r.text === LAST_TWO),
    "那条还没落停时，最后一条没有抢跑（它等 `agent_settled` 那道真信号）",
  );
  const lastDelivered = await until(
    () => records().some((r) => r.t === "prompt" && r.text === LAST_TWO),
    15000,
    "最后一条交付",
  ).then(
    () => true,
    () => false,
  );
  check(lastDelivered, "真信号到了之后，最后一条还是交出去了");
  check(
    records().filter((r) => r.t === "prompt" && r.text === LAST_TWO).length === 1,
    "最后一条只交了一次",
  );

  log("E. 命运未卜那条不能凭空消失：pi 这时退出，它得转成「没发出去 + 可重试」");
  const markE = seen.length;
  send({ type: "create", cwd: REPO });
  const created3 = await waitFor(
    (m) =>
      m.type === "session" &&
      seen.indexOf(m) >= markE &&
      ![sid, sid2].includes(m.sessionId ?? m.state?.id),
    20000,
    "第三个会话帧",
  );
  const sid3 = created3.sessionId ?? created3.state?.id;
  send({ type: "prompt", sessionId: sid3, text: HELD_THREE, clientId: "local:e0" });
  await waitFor(
    (m) => m.type === "session.state" && m.session?.id === sid3 && m.session?.starting === false,
    20000,
    "第三个会话 starting=false",
  );
  const notice3 = await waitFor(
    (m) => m.type === "notice" && m.sessionId === sid3 && /没等到 pi 确认/.test(String(m.text)),
    15000,
    "第三个会话的「没等到确认」",
  ).catch(() => null);
  check(Boolean(notice3), "裸发（没有插话标记）没等到回执，也一样只说「没等到确认」");
  const heldId = seen.filter((m) => m.type === "item.add" && m.item?.text === HELD_THREE).pop()?.item?.id;
  check(Boolean(heldId), "这条的气泡已经落地");
  check(
    seen.some((m) => m.type === "item.replace" && m.id === heldId && m.item?.pending === "unconfirmed"),
    "气泡挂着「没等到确认」，不再装作已经送达",
  );
  const pid3 = records().filter((r) => r.t === "prompt" && r.text === HELD_THREE).pop()?.pid;
  check(Number.isFinite(pid3), "拿到了这个会话的 pi pid");
  try {
    process.kill(pid3);
  } catch {
    /* 已经没了 */
  }
  const deathBubble = await waitFor(
    (m) => m.type === "item.replace" && m.id === heldId && m.item?.pending === "failed",
    15000,
    "命运未卜那条被标成没发出去",
  ).catch(() => null);
  check(
    deathBubble?.item?.text === HELD_THREE,
    "pi 退出后这条转成「没发出去」、文本还在（旧代码里它既不在 bootQueue 也不在 bootFailed，只剩一行 warn）",
  );

  // ---------------------------------------------------------------- 收尾
  send({ type: "abort", sessionId: sid });
  send({ type: "abort", sessionId: sid2 });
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
