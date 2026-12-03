/**
 * 内网通「发给离线的人」的 e2e（#882 / D521）。
 *
 * 只走回环 HTTP：两份真 peer 进程、真组播发现、真补投队列。判据窗口用 `PI_PEER_*` 环境变量压到
 * 亚秒级（默认值不变），否则「对方离线」要等 30 秒、过期要等 7 天，跑不进回归。
 *
 * 用法：node bridge/tests/peer-offline-e2e.mjs   （先 npm run build:peer）
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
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

/**
 * 只给**发送方**压窗口：离线判据与 IP 宽限 0.8 秒（不压的话光等「离线」就要 30 秒），
 * 外加把每收件人上限压到 8 条好测「队满」。
 *
 * 接收方**不能**压：对端也要靠这 5 分钟记住发送方的地址，压到 0.8 秒会让
 * `verifySource()` 每次都回 409「还没学到你」，补投永远成功不了（这个坑实测踩过）。
 */
const TIGHT = { PI_PEER_OFFLINE_MS: "800", PI_PEER_IP_TTL_MS: "800", PI_PEER_MAX_PER_PEER: "8" };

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
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.on("exit", (code) => {
    if (code !== 0 && code !== null) log(`${name} 退出了：code=${code}`);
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
/** 等端口上的 peer 真的没了：立刻换一个新进程上同一端口会 EADDRINUSE（peer 以 2 退出）。 */
async function waitGone(port, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const alive = await fetch(`http://127.0.0.1:${port}/status`)
      .then(() => true)
      .catch(() => false);
    if (!alive) return true;
    await sleep(100);
  }
  return false;
}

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
  start("A", PA, TIGHT);
  let b = start("B", PB);
  aId = await waitFor(async () => (await get(PA, "/status")).nodeId);
  bId = await waitFor(async () => (await get(PB, "/status")).nodeId);
  const seen = await waitFor(async () => (await get(PA, "/status")).online.some((p) => p.nodeId === bId), 10_000);
  check(Boolean(seen), "A 先看见 B（拿到 nodeId 与地址）");

  // ---------------------------------------------------------------- 1. 离线也能入队 + 上线补投
  b.kill();
  await waitGone(PB);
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

  // ---------------------------------------------------------------- 2. 队满：拒收，且不留一条「什么态都不是」的气泡
  const PC = await freePort();
  let c = start("C", PC);
  const cId = await waitFor(async () => (await get(PC, "/status")).nodeId);
  await waitFor(async () => (await get(PA, "/status")).online.some((p) => p.nodeId === cId), 10_000);
  c.kill();
  await waitGone(PC);
  await waitFor(async () => !(await get(PA, "/status")).online.some((p) => p.nodeId === cId), 15_000);
  const filled = [];
  for (let i = 0; i < 8; i += 1) filled.push(await post(PA, "/send", { peer: cId, text: `塞满他说 ${i}` }));
  check(
    filled.every((r) => r.ok === true),
    "队满之前每一条都能排",
    JSON.stringify(filled.filter((r) => !r.ok)),
  );
  const overflow = await post(PA, "/send", { peer: cId, text: "这条该被拒" });
  check(/上限/.test(String(overflow.error ?? "")), "第 9 条被拒收并说清原因", JSON.stringify(overflow));
  const stuck = await waitFor(
    async () => (await get(PA, `/messages?peer=${cId}`)).entries.find((e) => e.text === "这条该被拒"),
    1500,
  );
  check(!stuck, "被拒的那条不在历史里留一条发不出去的气泡", `实际 ${stuck?.id ?? ""}`);

  // ------------------------------------------- 3. 撤回删队列 / 编辑改队列（对方上线后只看得到最终版本）
  const PD = await freePort();
  let d = start("D", PD);
  const dId = await waitFor(async () => (await get(PD, "/status")).nodeId);
  await waitFor(async () => (await get(PA, "/status")).online.some((p) => p.nodeId === dId), 10_000);
  d.kill();
  await waitGone(PD);
  await waitFor(async () => !(await get(PA, "/status")).online.some((p) => p.nodeId === dId), 15_000);

  const doomed = await post(PA, "/send", { peer: dId, text: "这条要撤回" });
  const kept = await post(PA, "/send", { peer: dId, text: "这条留着" });
  const edited = await post(PA, "/send", { peer: dId, text: "旧标题" });
  const recall = await post(PA, "/recall", { peer: dId, id: doomed.id });
  check(recall.ok === true, "排队中的消息能撤回（不受 5 分钟窗口影响）", JSON.stringify(recall));
  const edit = await post(PA, "/edit", { peer: dId, id: edited.id, edit: { text: "改过的标题" } });
  check(edit.ok === true && edit.local === false, "排队中的消息编辑算「会同步出去」", JSON.stringify(edit));

  d = start("D", PD);
  const arrivedKept = await waitFor(
    async () => (await get(PD, `/messages?peer=${aId}`)).entries.some((e) => e.text === "这条留着"),
    20_000,
  );
  check(Boolean(arrivedKept), "没撤回的那条照常补到");
  const dEntries = await waitFor(async () => {
    const list = (await get(PD, `/messages?peer=${aId}`)).entries;
    return list.some((e) => e.text === "改过的标题") ? list : null;
  }, 20_000);
  check(Boolean(dEntries), "编辑过的那条也补到了");
  check(!(dEntries ?? []).some((e) => e.text === "这条要撤回"), "撤回的那条从来没到过对方手里");
  check(
    !(dEntries ?? []).some((e) => e.text === "旧标题"),
    "编辑过的只到最终版本（旧文本没漏出去）",
    JSON.stringify((dEntries ?? []).filter((e) => e.kind === "text").map((e) => e.text)),
  );
  const recalledOnA = await waitFor(async () =>
    (await get(PA, `/messages?peer=${dId}`)).entries.find((e) => e.id === doomed.id),
  );
  check(recalledOnA?.recalled === true, "发送方本机留一条「你撤回了一条消息」", JSON.stringify(recalledOnA?.recalled));
  const keptDelivered = await waitFor(async () => {
    const e = (await get(PA, `/messages?peer=${dId}`)).entries.find((x) => x.id === kept.id);
    return e?.state === "delivered" ? e.state : null;
  }, 10_000);
  check(keptDelivered === "delivered", "留着的那条在发送侧变成已送达", `state=${keptDelivered}`);

  // ---------------------------------------------------------------- 4. 迟到的消息：未读按到达时刻算
  const PE = await freePort();
  let e = start("E", PE);
  const eId = await waitFor(async () => (await get(PE, "/status")).nodeId);
  await waitFor(async () => (await get(PA, "/status")).online.some((p) => p.nodeId === eId), 10_000);
  e.kill();
  await waitGone(PE);
  await waitFor(async () => !(await get(PA, "/status")).online.some((p) => p.nodeId === eId), 15_000);
  const late = await post(PA, "/send", { peer: eId, text: "他到得比它写得晚得多" });
  // 把 E 的已读水位直接写进它的 threads.json（先于启动，不靠 HTTP 也不抢先）：
  // 水位在这条消息「以后」，如果还按 at 算它永远算已读 —— 这就是要修的那个 bug。
  fs.writeFileSync(
    path.join(ROOT, "E", "threads.json"),
    JSON.stringify({ [aId]: { readAt: late.at + 1, readId: "水位-在这条之后" } }),
  );
  e = start("E", PE);
  const row = await waitFor(async () => {
    const list = (await get(PE, "/threads")).threads ?? [];
    const hit = list.find((t) => t.nodeId === aId && t.last?.id === late.id);
    return hit ?? null;
  }, 20_000);
  check(Boolean(row), "迟到的消息也进了会话");
  check(row?.unread === 1, "未读按到达时刻算（不是 0）", `unread=${row?.unread}`);
  check(row?.last?.at === late.at, "气泡上还是他的发送时刻", `at=${row?.last?.at} 期望 ${late.at}`);

  // ---------------------------------------------------------------- 5. 普通文件也能排队
  const PF = await freePort();
  let f = start("F", PF);
  const fId = await waitFor(async () => (await get(PF, "/status")).nodeId);
  await waitFor(async () => (await get(PA, "/status")).online.some((p) => p.nodeId === fId), 10_000);
  f.kill();
  await waitGone(PF);
  await waitFor(async () => !(await get(PA, "/status")).online.some((p) => p.nodeId === fId), 15_000);
  const filePath = path.join(ROOT, "离线排队.bin");
  fs.writeFileSync(filePath, Buffer.alloc(64 * 1024, 7));
  const sentFile = await post(PA, "/files/send", { peer: fId, path: filePath, name: "离线排队.bin" });
  check(sentFile.ok === true, "对方离线时文件也能排队", JSON.stringify(sentFile));
  const waiting = await waitFor(
    async () => (await get(PA, "/transfers")).transfers.find((t) => t.id === sentFile.id && t.waiting === true),
    5000,
  );
  check(Boolean(waiting), "排队期间传输页能看出「在等他上线」", JSON.stringify(waiting));
  f = start("F", PF);
  const fileAtF = await waitFor(
    async () => (await get(PF, `/messages?peer=${aId}`)).entries.find((e) => e.id === sentFile.id),
    40_000,
  );
  check(
    fileAtF?.kind === "file" && fileAtF?.file?.size === 64 * 1024,
    "上线后文件自动传到（双方各一张卡片）",
    JSON.stringify(fileAtF?.file),
  );
  const ownCard = await waitFor(
    async () => (await get(PA, `/messages?peer=${fId}`)).entries.find((e) => e.id === sentFile.id),
    15_000,
  );
  check(Boolean(ownCard), "发送方也落了文件卡片");

  // ---------------------------------------------------------------- 6. 带附件的混合消息也能排队
  const PG = await freePort();
  let g = start("G", PG);
  const gId = await waitFor(async () => (await get(PG, "/status")).nodeId);
  await waitFor(async () => (await get(PA, "/status")).online.some((p) => p.nodeId === gId), 10_000);
  g.kill();
  await waitGone(PG);
  await waitFor(async () => !(await get(PA, "/status")).online.some((p) => p.nodeId === gId), 15_000);
  const mixedSent = await post(PA, "/send/mixed", {
    peer: gId,
    parts: [
      { kind: "text", text: "混合消息的正文" },
      { kind: "file", path: filePath, name: "离线排队.bin" },
    ],
  });
  check(mixedSent.ok === true, "对方离线时混合消息也能排队", JSON.stringify(mixedSent));
  g = start("G", PG);
  const mixedAtG = await waitFor(async () => {
    const list = (await get(PG, `/messages?peer=${aId}`)).entries;
    return list.find((e) => e.id === mixedSent.id && e.kind === "mixed") ?? null;
  }, 40_000);
  check(Boolean(mixedAtG), "上线后混合消息自动补到");
  check(
    (mixedAtG?.parts ?? []).some((p) => p.kind === "text" && p.text === "混合消息的正文") &&
      (mixedAtG?.parts ?? []).some((p) => p.kind === "file"),
    "附件与正文都在（不是缺图的一体卡）",
    JSON.stringify(mixedAtG?.parts),
  );

  // ------------------------------------------- 7. 记录包：截图先传、正文后投，按 entryId 认领
  const PH = await freePort();
  let h = start("H", PH);
  const hId = await waitFor(async () => (await get(PH, "/status")).nodeId);
  await waitFor(async () => (await get(PA, "/status")).online.some((p) => p.nodeId === hId), 10_000);
  h.kill();
  await waitGone(PH);
  await waitFor(async () => !(await get(PA, "/status")).online.some((p) => p.nodeId === hId), 15_000);
  const shotPath = path.join(ROOT, "截图-1.png");
  const shotBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  fs.writeFileSync(shotPath, shotBytes);
  const shot = await post(PA, "/files/send", { peer: hId, path: shotPath, name: "截图-1.png" });
  check(shot.ok === true, "截图也能先排队", JSON.stringify(shot));
  const noteSent = await post(PA, "/note", {
    peer: hId,
    note: {
      title: "离线时写的记录",
      body: "<p>带一张截图</p>",
      kind: "bug",
      status: "pending",
      shots: [
        {
          name: "截图-1.png",
          size: shotBytes.length,
          sha256: createHash("sha256").update(shotBytes).digest("hex"),
          entryId: shot.id,
        },
      ],
    },
  });
  check(noteSent.ok === true, "记录包也能排队", JSON.stringify(noteSent));
  h = start("H", PH);
  const atH = await waitFor(async () => {
    const list = (await get(PH, `/messages?peer=${aId}`)).entries;
    return list.some((e) => e.id === noteSent.id) ? list : null;
  }, 40_000);
  check(Boolean(atH), "上线后记录包自动补到");
  const noteIdx = (atH ?? []).findIndex((e) => e.id === noteSent.id);
  const shotIdx = (atH ?? []).findIndex((e) => e.id === shot.id);
  check(shotIdx >= 0 && shotIdx < noteIdx, "截图先到、记录包后到（图不会缺）", `shot@${shotIdx} note@${noteIdx}`);
  const noteAtH = (atH ?? [])[noteIdx];
  check(
    noteAtH?.note?.shots?.[0]?.entryId === shot.id,
    "记录包的截图清单里带着文件条目 id（桥上靠它认领）",
    JSON.stringify(noteAtH?.note?.shots?.[0]),
  );
} finally {
  stopAll();
}

log(failed ? `${failed} 项失败` : "全部通过");
process.exit(failed ? 1 : 0);
