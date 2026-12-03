/**
 * 内网通「发给离线的人」的 e2e（#882 / D521）。
 *
 * 只走回环 HTTP：两份真 peer 进程、真组播发现、真补投队列。判据窗口用 `PI_PEER_*` 环境变量压到
 * 亚秒级（默认值不变），否则「对方离线」要等 30 秒、过期要等 7 天，跑不进回归。
 *
 * 用法：node bridge/tests/peer-offline-e2e.mjs   （先 npm run build:peer）
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { freePort } from "../../tools/free-port.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = process.env.PEER_DIST || path.resolve(here, "..", "..", "peer", "dist");
const ENTRY = path.join(DIST, "index.js");
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "peer-offline-"));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what, extra = "") => {
  if (ok) log(`ok   ${what}`);
  else {
    failed += 1;
    log(`FAIL ${what} ${extra}`);
  }
};

if (!fs.existsSync(ENTRY)) {
  console.error(`没找到 ${ENTRY}：先跑 npm run build:peer`);
  process.exit(2);
}

/** 离线判据与 IP 宽限都压到 0.8 秒：判据不缩短的话，光等「离线」就要 30 秒。 */
const TIGHT = { PI_PEER_OFFLINE_MS: "800", PI_PEER_IP_TTL_MS: "800" };

const ANN = await freePort();
const procs = [];
function start(name, port, extraEnv = {}) {
  const child = spawn(process.execPath, [ENTRY], {
    env: {
      ...process.env,
      PI_PEER_STATE: path.join(ROOT, name),
      PI_PEER_PORT: String(port),
      PI_PEER_ANNOUNCE_PORT: String(ANN),
      PI_PEER_NICKNAME: name,
      ...TIGHT,
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (b) => process.env.PEER_E2E_VERBOSE && process.stdout.write(`[${name}] ${b}`));
  child.stderr.on("data", (b) => process.stdout.write(`[${name}!] ${b}`));
  procs.push(child);
  return child;
}
const stopAll = () =>
  procs.forEach((p) => {
    try {
      p.kill();
    } catch {
      /* 已经退了 */
    }
  });
process.on("exit", stopAll);

const get = async (port, p) => (await fetch(`http://127.0.0.1:${port}${p}`)).json();
const post = async (port, p, body) =>
  (
    await fetch(`http://127.0.0.1:${port}${p}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  ).json();
async function waitFor(fn, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  return null;
}

const PA = await freePort();
const PB = await freePort();
let aId = "";
let bId = "";

try {
  start("A", PA);
  let b = start("B", PB);
  aId = await waitFor(async () => (await get(PA, "/status")).nodeId);
  bId = await waitFor(async () => (await get(PB, "/status")).nodeId);
  const seen = await waitFor(async () => (await get(PA, "/status")).online.some((p) => p.nodeId === bId), 10_000);
  check(Boolean(seen), "A 先看见 B（拿到 nodeId 与地址）");

  // ---------------------------------------------------------------- 1. 离线也能入队 + 上线补投
  b.kill();
  // 等 A 把 B 从在线表和 seen 里都忘掉：这是现在的硬失败点（5 分钟 IP 宽限内碰巧能发）。
  const gone = await waitFor(async () => !(await get(PA, "/status")).online.some((p) => p.nodeId === bId), 15_000);
  check(Boolean(gone), "B 下线后 A 的在线表里没有他");
  await sleep(1200);

  const sent = await post(PA, "/send", { peer: bId, text: "你离线时发的" });
  check(sent.ok === true, "对方离线（且已过 IP 宽限）时也能入队", JSON.stringify(sent));

  const mine = await waitFor(async () =>
    (await get(PA, `/messages?peer=${bId}`)).entries.find((e) => e.id === sent.id),
  );
  check(mine?.state === "sending", "发送方气泡停在「待发送」", `state=${mine?.state}`);

  // 他回来了（同端口、同 nodeId）：补投应当自己发生，不需要任何人再点一次。
  b = start("B", PB);
  const arrived = await waitFor(
    async () => (await get(PB, `/messages?peer=${aId}`)).entries.some((e) => e.text === "你离线时发的"),
    20_000,
  );
  check(Boolean(arrived), "B 上线后补投到了");
  const delivered = await waitFor(async () => {
    const e = (await get(PA, `/messages?peer=${bId}`)).entries.find((x) => x.id === sent.id);
    return e?.state === "delivered" ? e.state : null;
  }, 15_000);
  check(delivered === "delivered", "A 侧变成已送达", `state=${delivered}`);
} finally {
  stopAll();
}

log(failed ? `${failed} 项失败` : "全部通过");
process.exit(failed ? 1 : 0);
