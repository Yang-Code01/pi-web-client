/**
 * #45 第 1 片：同机双实例 e2e。
 *
 * 三份 peer：
 *   A 与 B 共用组播端口 → 必须互相看见（组播 + HTTP hello 回复）
 *   C 单独一个组播端口（模拟「交换机不放行」）→ A 看不见 C，手动填地址后两边都要看见对方
 *
 * 用法：node bridge/tests/peer-e2e.mjs   （先 npm run build:peer，或者 npm run build）
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.resolve(here, "..", "..", "peer", "dist", "index.js");
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "peer-e2e-"));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (!fs.existsSync(ENTRY)) {
  console.error(`没找到 ${ENTRY}：先跑 npm run build:peer`);
  process.exit(1);
}

const procs = [];
// 收着所有 peer 的 stdout：末尾那条「在线人数不再刷日志」（D313）要靠它断言。
const peerStdout = [];
function start(name, port, announce, nickname) {
  const state = path.join(ROOT, name);
  const child = spawn(process.execPath, [ENTRY], {
    env: {
      ...process.env,
      PI_PEER_STATE: state,
      PI_PEER_PORT: String(port),
      PI_PEER_ANNOUNCE_PORT: String(announce),
      PI_PEER_NICKNAME: nickname,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (b) => {
    peerStdout.push(String(b));
    if (process.env.PEER_E2E_VERBOSE) process.stdout.write(`[${name}] ${b}`);
  });
  child.stderr.on("data", (b) => process.stdout.write(`[${name}!] ${b}`));
  procs.push(child);
  return child;
}

const stopAll = () => {
  for (const p of procs) {
    try {
      p.kill();
    } catch {
      /* 已经退了 */
    }
  }
};
process.on("exit", stopAll);

const status = async (port) => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(1500) });
    return await res.json();
  } catch {
    return null;
  }
};

async function until(label, pred, ms = 15000) {
  const deadline = Date.now() + ms;
  let last = null;
  while (Date.now() < deadline) {
    last = await pred();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`超时：${label}${last === false ? "" : `（最后拿到 ${JSON.stringify(last)?.slice(0, 200)}）`}`);
}

const seenBy = (port, nodeId) => async () => {
  const s = await status(port);
  return Boolean(s?.online?.some((p) => p.nodeId === nodeId));
};

let failed = null;
try {
  const A = start("a", 17965, 17967, "甲");
  const B = start("b", 17966, 17967, "乙");
  const C = start("c", 17968, 17969, "丙");

  const sa = await until("A 起来", async () => (await status(17965))?.nodeId);
  const sb = await until("B 起来", async () => (await status(17966))?.nodeId);
  const sc = await until("C 起来", async () => (await status(17968))?.nodeId);
  log(`nodeId a=${sa.slice(0, 8)} b=${sb.slice(0, 8)} c=${sc.slice(0, 8)}`);

  // C 的组播端口不同 ⇒ 在 A/B 眼里它根本不存在（模拟交换机不放行）。
  await new Promise((r) => setTimeout(r, 1500));
  const before = await status(17965);
  if (before.online.some((p) => p.nodeId === sc)) throw new Error("C 不该出现在 A 的在线列表里");

  await until("A 看到 B（组播）", seenBy(17965, sb));
  await until("B 看到 A（组播）", seenBy(17966, sa));
  log("ok 组播互见");

  // 组播自动发现到的人（不是手动地址加进来的）也必须进通讯录。
  const auto = await until(
    "组播发现的人合并进通讯录",
    async () => {
      const [contacts, live] = await Promise.all([
        (await fetch("http://127.0.0.1:17965/contacts")).json(),
        status(17965),
      ]);
      const c = contacts.contacts?.find((x) => x.nodeId === sb);
      const p = live?.online?.find((x) => x.nodeId === sb);
      return c &&
        p &&
        c.quick === false &&
        c.friend === false &&
        c.incoming === false &&
        c.outgoing === false &&
        c.online === true &&
        c.livePort === p.port
        ? c
        : false;
    },
    8000,
  );
  void auto;
  log("ok 组播自动发现的人也出现在通讯录里");

  // 合并出来的「附近的人」没有被写进关系记录，但收藏应当从在线表取身份、当场建备注。
  const autoFav = await fetch("http://127.0.0.1:17965/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sb, action: "favorite", on: true }),
  });
  const autoFavBody = await autoFav.json();
  if (!autoFav.ok || !autoFavBody.contact?.favorite) {
    throw new Error(`在线表合并的人应能收藏，实际 ${autoFav.status} ${JSON.stringify(autoFavBody)}`);
  }
  // 收藏是本地偏好，不该发给对端、更不该变成好友。
  const bAfterAutoFav = await (await fetch("http://127.0.0.1:17966/contacts")).json();
  if (bAfterAutoFav.contacts?.find((x) => x.nodeId === sa)?.friend) throw new Error("收藏把对端变成了好友");
  log("ok 在线表合并的人可收藏，且不会变成好友");

  const add = await fetch("http://127.0.0.1:17965/peer/add", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ addr: "127.0.0.1:17968" }),
  });
  if (!add.ok) throw new Error(`/peer/add 回 ${add.status}：${await add.text()}`);
  await until("手动地址后 A 看到 C", seenBy(17965, sc), 8000);
  await until("手动地址后 C 也看到 A", seenBy(17968, sa), 8000);
  log("ok 手动地址兜底");

  // #381：C 只是被 A 发现、没有任何关系记录，通讯录仍要把它合并出来，且不写任何关系。
  const merged = await until(
    "在线陌生人合并进通讯录",
    async () => {
      const [contacts, live] = await Promise.all([
        (await fetch("http://127.0.0.1:17965/contacts")).json(),
        status(17965),
      ]);
      const c = contacts.contacts?.find((x) => x.nodeId === sc);
      const p = live?.online?.find((x) => x.nodeId === sc);
      if (!c || !p) return false;
      return [
        c.quick === false,
        c.friend === false,
        c.favorite === false,
        c.incoming === false,
        c.outgoing === false,
        c.ignored === false,
        c.online === true,
        c.nickname === p.nickname,
        c.hostname === p.hostname,
        c.addr === p.addr,
        c.livePort === p.port,
      ].every(Boolean)
        ? c
        : false;
    },
    8000,
  );
  void merged;
  log("ok 在线陌生人进通讯录且关系字段全假");

  // ---- #382：一键快捷添加。quick 与好友正交：双方立刻可聊，但不产生待接受申请、不放开文件。 ----
  const quickRes = await fetch("http://127.0.0.1:17965/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, action: "quick" }),
  });
  if (!quickRes.ok) throw new Error(`快捷添加应 200，实际 ${quickRes.status} ${await quickRes.text()}`);
  const quickBoth = await until(
    "两边都记成 quick（不是好友、也没有待处理）",
    async () => {
      const [a, c] = await Promise.all([
        (await fetch("http://127.0.0.1:17965/contacts")).json(),
        (await fetch("http://127.0.0.1:17968/contacts")).json(),
      ]);
      const onA = a.contacts?.filter((x) => x.nodeId === sc) ?? [];
      const onC = c.contacts?.filter((x) => x.nodeId === sa) ?? [];
      const ok = (row) =>
        row?.quick === true && row.friend === false && row.incoming === false && row.outgoing === false;
      return onA.length === 1 && onC.length === 1 && ok(onA[0]) && ok(onC[0]) ? { onA, onC } : false;
    },
    8000,
  );
  void quickBoth;
  log("ok 快捷添加双方立刻是 quick，且没有待接受申请");

  // 接收侧只写 quick，绝不回 friend-accept：等一会儿两侧都不会变成好友 / 待处理，也不写历史。
  await new Promise((r) => setTimeout(r, 900));
  const [aAfterQuick, cAfterQuick] = await Promise.all([
    (await fetch("http://127.0.0.1:17965/contacts")).json(),
    (await fetch("http://127.0.0.1:17968/contacts")).json(),
  ]);
  const cOnA = aAfterQuick.contacts?.find((x) => x.nodeId === sc);
  const aOnC = cAfterQuick.contacts?.find((x) => x.nodeId === sa);
  const cHistory = await (await fetch(`http://127.0.0.1:17968/messages?peer=${sa}`)).json();
  if (
    !cOnA?.quick ||
    !aOnC?.quick ||
    cOnA?.friend ||
    cOnA?.incoming ||
    cOnA?.outgoing ||
    aOnC?.friend ||
    aOnC?.incoming ||
    aOnC?.outgoing ||
    (cHistory.entries ?? []).length > 0
  ) {
    throw new Error(
      `接收 friend-quick 不该回 friend-accept / 产生待处理 / 写历史：A=${JSON.stringify(cOnA)} C=${JSON.stringify(aOnC)} 历史=${JSON.stringify(cHistory.entries)}`,
    );
  }
  log("ok 接收 friend-quick 不回 friend-accept、不写待处理、不写对话历史");

  const quickFav = await fetch("http://127.0.0.1:17965/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, action: "favorite", on: true }),
  });
  const quickFavBody = await quickFav.json();
  if (!quickFav.ok || !quickFavBody.contact?.favorite || quickFavBody.contact?.friend) {
    throw new Error(`快捷联系人应能收藏且仍非好友，实际 ${quickFav.status} ${JSON.stringify(quickFavBody)}`);
  }
  log("ok 快捷联系人可以照常收藏（story 23）");

  const quickAgain = await fetch("http://127.0.0.1:17965/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, action: "quick" }),
  });
  if (!quickAgain.ok) throw new Error(`重复快捷添加应 200，实际 ${quickAgain.status} ${await quickAgain.text()}`);
  await new Promise((r) => setTimeout(r, 900));
  const dedupQuick = await (await fetch("http://127.0.0.1:17965/contacts")).json();
  if ((dedupQuick.contacts ?? []).filter((x) => x.nodeId === sc).length !== 1)
    throw new Error("重复快捷添加写出了两行关系");
  log("ok 重复快捷添加不产生重复关系");

  const quickText = await fetch("http://127.0.0.1:17965/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, text: "快捷联系人也能聊" }),
  });
  if (!quickText.ok) throw new Error(`quick 发文字应成功，实际 ${quickText.status} ${await quickText.text()}`);
  await until(
    "C 收到 quick 文字",
    async () => {
      const body = await (await fetch(`http://127.0.0.1:17968/messages?peer=${sa}`)).json();
      return body.entries?.some((e) => e.kind === "text" && e.text === "快捷联系人也能聊") ? body : false;
    },
    8000,
  );
  // D299 之后 receipt 不再单独出现，而是折叠成消息上的 state（页面只画一条消息）。
  await until(
    "A 那条 quick 文字折叠成 delivered",
    async () => {
      const body = await (await fetch(`http://127.0.0.1:17965/messages?peer=${sc}`)).json();
      return body.entries?.some((e) => e.text === "快捷联系人也能聊" && e.state === "delivered") ? body : false;
    },
    8000,
  );
  log("ok quick 文字送到对端且折叠成 delivered");

  // #507：记录包走同一条 inbox / outbox；零张图的包也要能收到并入历史。
  const notePayload = {
    title: "复现步骤",
    body: "<p>点一下<b>提交</b></p>",
    kind: "bug",
    status: "pending",
    shots: [],
  };
  const noteSend = await fetch("http://127.0.0.1:17965/note", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, note: notePayload }),
  });
  if (!noteSend.ok) throw new Error(`发记录包应成功，实际 ${noteSend.status} ${await noteSend.text()}`);
  await until(
    "C 收到记录包",
    async () => {
      const body = await (await fetch(`http://127.0.0.1:17968/messages?peer=${sa}`)).json();
      return body.entries?.some((e) => e.kind === "note" && e.note?.title === "复现步骤") ? body : false;
    },
    8000,
  );
  const tooBigNote = await fetch("http://127.0.0.1:17965/note", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, note: { ...notePayload, body: "x".repeat(200_001) } }),
  });
  const tooBigBody = await tooBigNote.json();
  if (tooBigNote.status !== 400 || !/正文太长/.test(tooBigBody.error ?? "")) {
    throw new Error(`超长正文应 400，实际 ${tooBigNote.status} ${JSON.stringify(tooBigBody)}`);
  }
  const badShot = await fetch("http://127.0.0.1:17968/peer/inbox", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      proto: 1,
      kind: "note",
      control: {
        id: "00000000-0000-4000-8000-00000000n0t3",
        at: Date.now(),
        from: { nodeId: sa, port: 17965 },
        to: { kind: "node", id: sc },
        note: { ...notePayload, shots: [{ name: "a.png", size: 1, sha256: "nope" }] },
      },
    }),
  });
  const badShotBody = await badShot.json();
  if (badShot.status !== 400 || badShotBody.retryable !== false) {
    throw new Error(`坏截图清单应 400 不可重试，实际 ${badShot.status} ${JSON.stringify(badShotBody)}`);
  }
  log("ok 记录包收发与载荷校验（#507）");

  // D300：quick（也不是好友）照样能传文件 —— 关系不再是一道文件权限。
  const quickProbe = path.join(ROOT, "quick-probe.bin");
  fs.writeFileSync(quickProbe, Buffer.from("quick"));
  const quickFile = await fetch("http://127.0.0.1:17965/files/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, path: quickProbe }),
  });
  if (!quickFile.ok) throw new Error(`quick 发文件应放行，实际 ${quickFile.status} ${await quickFile.text()}`);
  // 收件端开着「暂停收文件」时仍然要拒：那才是真闸门。
  await fetch("http://127.0.0.1:17968/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pauseFiles: true }),
  });
  const pausedBegin = await fetch("http://127.0.0.1:17968/peer/file/begin", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      from: { nodeId: sa, nickname: "甲", hostname: os.hostname(), port: 17965 },
      messageId: "00000000-0000-4000-8000-0000000000ff",
      name: "quick.bin",
      size: 5,
      sha256: "0".repeat(64),
    }),
  });
  const pausedBody = await pausedBegin.json();
  if (pausedBegin.status !== 503 || pausedBody.retryable !== true) {
    throw new Error(`暂停收文件时应 503 且可重试，实际 ${pausedBegin.status} ${JSON.stringify(pausedBody)}`);
  }
  await fetch("http://127.0.0.1:17968/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pauseFiles: false }),
  });
  log("ok quick 也能传文件（D300）；真闸门是「暂停收文件」");

  const offlineQuick = await fetch("http://127.0.0.1:17965/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: "not-online", action: "quick" }),
  });
  const offlineQuickBody = await offlineQuick.json();
  if (offlineQuick.status !== 400 || offlineQuickBody.error !== "对方已离线，等他上线再试") {
    throw new Error(`离线快捷添加应 400 明确拒绝，实际 ${offlineQuick.status} ${JSON.stringify(offlineQuickBody)}`);
  }
  log("ok 离线快捷添加被接口拒绝，不进补投");

  // 混合版本：旧版收到不认识的 kind 回 400 + retryable:false，新版 Outbox 直接丢、不无限补投。
  const oldKind = await fetch("http://127.0.0.1:17968/peer/inbox", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ proto: 1, kind: "friend-quick-from-old", control: { from: { nodeId: sa, port: 17965 } } }),
  });
  const oldKindBody = await oldKind.json();
  if (oldKind.status !== 400 || oldKindBody.error !== "unknown kind" || oldKindBody.retryable !== false) {
    throw new Error(`未知控制消息应 400 且不可重试，实际 ${oldKind.status} ${JSON.stringify(oldKindBody)}`);
  }
  log("ok 旧版未知控制消息 400 不可重试（只丢不补投）");

  // ---- #383：移除在线的人 → 忽略名单独立落盘，通讯录不再合并，但状态 / 找人不变 ----
  const removed = await fetch("http://127.0.0.1:17965/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, action: "remove" }),
  });
  if (!removed.ok) throw new Error(`移除应 200，实际 ${removed.status} ${await removed.text()}`);
  const gone = await until(
    "移除后通讯录不再合并 C",
    async () => {
      const [contacts, live, ignoredList, found] = await Promise.all([
        (await fetch("http://127.0.0.1:17965/contacts")).json(),
        status(17965),
        (await fetch("http://127.0.0.1:17965/ignored")).json(),
        (await fetch("http://127.0.0.1:17965/tools/find?q=" + encodeURIComponent("丙"))).json(),
      ]);
      const inContacts = contacts.contacts?.some((x) => x.nodeId === sc);
      const inOnline = live?.online?.some((x) => x.nodeId === sc);
      const inIgnored = ignoredList.nodeIds?.includes(sc);
      const inFind = found.peers?.some((x) => x.nodeId === sc && x.friend === false);
      return !inContacts && inOnline && inIgnored && inFind ? { contacts, live, ignoredList, found } : false;
    },
    8000,
  );
  void gone;
  log("ok 移除有关系的人：关系被清、通讯录不再合并，状态 / 找人仍能看到");

  // 忽略名单只挡「由在线表合并出来的无关系行」：重新建立关系后，关系行照样列出来。
  const backQuick = await fetch("http://127.0.0.1:17965/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, action: "quick" }),
  });
  if (!backQuick.ok)
    throw new Error(`忽略名单里重新快捷添加应 200，实际 ${backQuick.status} ${await backQuick.text()}`);
  const kept = await until(
    "已有 quick 关系不被忽略名单吞掉",
    async () => {
      const body = await (await fetch("http://127.0.0.1:17965/contacts")).json();
      const row = body.contacts?.find((x) => x.nodeId === sc);
      return row?.quick === true && row?.ignored === true && row?.friend === false ? row : false;
    },
    8000,
  );
  void kept;
  log("ok 忽略名单只过滤无关系合并行，不吞已有关系");

  const cleared = await fetch("http://127.0.0.1:17965/ignored/clear", { method: "POST" });
  const clearedBody = await cleared.json();
  if (!cleared.ok || typeof clearedBody.cleared !== "number" || clearedBody.cleared < 1) {
    throw new Error(`清空忽略名单应 200 并回报清掉的人数，实际 ${cleared.status} ${JSON.stringify(clearedBody)}`);
  }
  const restored = await until(
    "清空忽略名单后恢复",
    async () => {
      const [contacts, ignoredList] = await Promise.all([
        (await fetch("http://127.0.0.1:17965/contacts")).json(),
        (await fetch("http://127.0.0.1:17965/ignored")).json(),
      ]);
      const row = contacts.contacts?.find((x) => x.nodeId === sc);
      return row && row.ignored === false && ignoredList.nodeIds?.length === 0 ? row : false;
    },
    8000,
  );
  void restored;
  log("ok 清空忽略名单后恢复，已有关系行不再标忽略");

  // 忽略名单跨重启：单独一份 X（独立端口 / 独立 state），另起一份同组播端口的 Y 作真正在线的人。
  const ghost = "00000000-0000-4000-8000-00000000ffff";
  const X = start("x", 17972, 17971, "戊");
  const Y = start("y", 17973, 17971, "己");
  const sx = await until("X 起来", async () => (await status(17972))?.nodeId);
  const sy = await until("Y 起来", async () => (await status(17973))?.nodeId);
  await until("X 看到 Y（同组播）", seenBy(17972, sy), 15000);
  await until("Y 看到 X（同组播）", seenBy(17973, sx), 15000);
  const ghostRemove = await fetch("http://127.0.0.1:17972/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: ghost, action: "remove" }),
  });
  if (!ghostRemove.ok) throw new Error(`X 写忽略名单应 200，实际 ${ghostRemove.status}`);
  // 真正由在线表合并出来的 Y：点「移除」后不能再被合并回来。
  const yRemove = await fetch("http://127.0.0.1:17972/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sy, action: "remove" }),
  });
  if (!yRemove.ok) throw new Error(`移除在线的 Y 应 200，实际 ${yRemove.status}`);
  X.kill();
  await until("X 退出", async () => (await status(17972)) === null, 8000);
  await new Promise((r) => setTimeout(r, 300));
  const X2 = start("x", 17972, 17971, "戊");
  const sx2 = await until("X 重启", async () => (await status(17972))?.nodeId);
  if (sx2 !== sx) throw new Error(`重启后 nodeId 变了：${sx} → ${sx2}`);
  const persisted = await (await fetch("http://127.0.0.1:17972/ignored")).json();
  if (!persisted.nodeIds?.includes(ghost) || !persisted.nodeIds?.includes(sy)) {
    throw new Error(`忽略名单没跨重启保留：${JSON.stringify(persisted)}`);
  }
  // Y 还活着、X 重启后又重新发现了他：仍不能被合并回通讯录，但状态在线表与找人结果照旧。
  await until("X 重启后重新看到 Y", seenBy(17972, sy), 15000);
  const stayed = await until(
    "真正在线的人重启后仍不回来",
    async () => {
      const [contacts, live, ignoredList, found] = await Promise.all([
        (await fetch("http://127.0.0.1:17972/contacts")).json(),
        status(17972),
        (await fetch("http://127.0.0.1:17972/ignored")).json(),
        (await fetch("http://127.0.0.1:17972/tools/find?q=" + encodeURIComponent("己"))).json(),
      ]);
      const inContacts = contacts.contacts?.some((x) => x.nodeId === sy);
      const inOnline = live?.online?.some((x) => x.nodeId === sy);
      const inIgnored = ignoredList.nodeIds?.includes(sy);
      const inFind = found.peers?.some((x) => x.nodeId === sy && x.friend === false);
      return !inContacts && inOnline && inIgnored && inFind ? { contacts, live, ignoredList, found } : false;
    },
    8000,
  );
  void stayed;
  log("ok 真在线的人移除后，刷新与重启都不再进通讯录（仍在在线表 / 找人结果里）");
  Y.kill();
  X2.kill();
  log("ok 忽略名单独立落盘，跨重启保留");

  // ---- 隐身（D99）：隐身的 peer 一条 announce 都不许发，也不许透露身份。 ----
  // 嗅探器在 D 起来之后才绑：启动时那一包已经过去了，这里只看 /peer/refresh 触发的那一包
  // （定时器和 /peer/refresh 走的是同一个 announce()）。
  const dgram = await import("node:dgram");
  const dstate = path.join(ROOT, "d");
  fs.mkdirSync(dstate, { recursive: true });
  fs.writeFileSync(path.join(dstate, "config.json"), JSON.stringify({ hidden: true }));
  const D = start("d", 17970, 17967, "丁");
  const sd = await until("D 起来", async () => (await status(17970))?.nodeId);

  const heard = [];
  const sniffer = dgram.createSocket({ type: "udp4", reuseAddr: true });
  sniffer.on("message", (buf) => {
    try {
      const packet = JSON.parse(buf.toString());
      if (packet?.nodeId) heard.push(packet);
    } catch {
      /* 不是我们的包 */
    }
  });
  await new Promise((resolve, reject) => {
    sniffer.once("error", reject);
    sniffer.bind(17967, () => {
      try {
        sniffer.addMembership("239.255.42.99");
      } catch {
        /* 只有一块网卡时也可能报错，单播仍可测 */
      }
      resolve();
    });
  });
  const flush = () => heard.splice(0, heard.length);
  const waitFor = async (pred, ms = 2500) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const hit = heard.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  };
  await new Promise((r) => setTimeout(r, 300));

  // 对照组：可见的 A 必须能被嗅到，否则后面的「0 条」什么都不证明。
  flush();
  await fetch("http://127.0.0.1:17965/peer/refresh", { method: "POST" });
  if (!(await waitFor((p) => p.nodeId === sa))) throw new Error("对照组失败：嗅不到可见 peer 的 announce");

  flush();
  await fetch("http://127.0.0.1:17970/peer/refresh", { method: "POST" });
  await new Promise((r) => setTimeout(r, 1200));
  const leaked = heard.filter((p) => p.nodeId === sd);
  sniffer.close();
  if (leaked.length)
    throw new Error(`隐身还发了 ${leaked.length} 条 announce：${JSON.stringify(leaked[0]).slice(0, 160)}`);
  log("ok 隐身不发 announce");

  const invisible = await (
    await fetch("http://127.0.0.1:17970/peer/hello", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ proto: 1, nodeId: "probe-invisible", nickname: "探针" }),
    })
  ).json();
  if (invisible.hidden !== true) throw new Error(`隐身不该交身份，实际 ${JSON.stringify(invisible)}`);
  log("ok 隐身不回 hello 身份");

  // 手动地址也不能泄露身份：隐身时 addManual 只记地址，不发 hello（含单播 UDP）。
  // 单播发往对方的 HTTP 端口（UDP 上没有 peer 监听），这里自己绑一个来收。
  const unicast = [];
  const tap = dgram.createSocket({ type: "udp4", reuseAddr: true });
  tap.on("message", (buf) => {
    try {
      const packet = JSON.parse(buf.toString());
      if (packet?.nodeId) unicast.push(packet);
    } catch {
      /* 不是我们的包 */
    }
  });
  await new Promise((resolve, reject) => {
    tap.once("error", reject);
    tap.bind(17968, resolve);
  });
  const added = await fetch("http://127.0.0.1:17970/peer/add", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ addr: "127.0.0.1:17968" }),
  });
  if (!added.ok) throw new Error(`隐身时 /peer/add 回 ${added.status}：${await added.text()}`);
  await new Promise((r) => setTimeout(r, 600));
  tap.close();
  if (unicast.length)
    throw new Error(`隐身加手动地址还发了 ${unicast.length} 条单播：${JSON.stringify(unicast[0]).slice(0, 160)}`);
  log("ok 隐身加手动地址不发单播");
  D.kill();

  // ---- 第 2 片：1:1 文字 ----
  const send = await fetch("http://127.0.0.1:17965/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sb, text: "你好，乙" }),
  });
  if (!send.ok) throw new Error(`/send 回 ${send.status}：${await send.text()}`);

  const inB = await until(
    "B 收到文字",
    async () => {
      const res = await fetch(`http://127.0.0.1:17966/messages?peer=${sa}`);
      const body = await res.json();
      return body.entries?.some((e) => e.kind === "text" && e.text === "你好，乙") ? body : false;
    },
    8000,
  );
  log("ok 文字送到对端");

  const entry = inB.entries.find((e) => e.kind === "text" && e.text === "你好，乙");
  const dupRes = await fetch("http://127.0.0.1:17966/peer/inbox", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ proto: 1, kind: "text", message: entry }),
  });
  const dupBody = await dupRes.json();
  if (!dupRes.ok || !dupBody.dup) throw new Error(`重复投递应回 dup，实际 ${dupRes.status} ${JSON.stringify(dupBody)}`);
  const again = await (await fetch(`http://127.0.0.1:17966/messages?peer=${sa}`)).json();
  if (again.entries.filter((e) => e.text === "你好，乙").length !== 1) throw new Error("重复投递写了两行");
  log("ok 同一条消息只存一次（dedupe）");

  const receipt = await until(
    "A 那条消息折叠成 delivered",
    async () => {
      const res = await fetch(`http://127.0.0.1:17965/messages?peer=${sb}`);
      const body = await res.json();
      return body.entries?.some((e) => e.text === "你好，乙" && e.state === "delivered") ? body : false;
    },
    8000,
  );
  void receipt;
  log("ok 送达状态由 receipt 折叠到消息上（不再单独出现在消息流里）");

  const tooLong = await fetch("http://127.0.0.1:17965/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sb, text: "字".repeat(12_000) }),
  });
  if (tooLong.status !== 400) throw new Error(`超长文字应 400，实际 ${tooLong.status}`);
  log("ok 超 32 KB 拒收");

  const spoof = await fetch("http://127.0.0.1:17966/peer/inbox", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      proto: 1,
      kind: "text",
      message: {
        id: "spoof-1",
        at: Date.now(),
        from: { nodeId: "who-am-i", nickname: "冒充者", port: 1 },
        to: { kind: "node", id: sb },
        kind: "text",
        text: "我是甲",
      },
    }),
  });
  const spoofBody = await spoof.json();
  if (spoof.status !== 409 || spoofBody.retryable !== true) {
    throw new Error(`来源不明的 from 应 409 且可重试，实际 ${spoof.status} ${JSON.stringify(spoofBody)}`);
  }
  log("ok 不认识的 from 拿不到写入（409 可重试）");

  // 第 3 片：好友。A 发请求 → B 通讯录出现「待接受」→ B 接受 → 两边都变成好友。
  const ask = await fetch("http://127.0.0.1:17965/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sb, action: "request" }),
  });
  if (!ask.ok) throw new Error(`发好友请求失败：${ask.status} ${await ask.text()}`);
  const incoming = await until(
    "B 收到好友请求",
    async () => {
      const body = await (await fetch("http://127.0.0.1:17966/contacts")).json();
      const hit = body.contacts?.find((c) => c.nodeId === sa);
      return hit?.incoming && !hit.friend ? body : false;
    },
    8000,
  );
  void incoming;
  log("ok 好友请求到达对端（待接受）");

  const accept = await fetch("http://127.0.0.1:17966/friend", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sa, action: "accept" }),
  });
  if (!accept.ok) throw new Error(`接受好友失败：${accept.status} ${await accept.text()}`);
  const bothFriends = await until(
    "两边都成为好友",
    async () => {
      const [a, b] = await Promise.all([
        (await fetch("http://127.0.0.1:17965/contacts")).json(),
        (await fetch("http://127.0.0.1:17966/contacts")).json(),
      ]);
      const fa = a.contacts?.find((c) => c.nodeId === sb);
      const fb = b.contacts?.find((c) => c.nodeId === sa);
      return fa?.friend && fb?.friend && !fa.outgoing && !fb.incoming ? { fa, fb } : false;
    },
    8000,
  );
  void bothFriends;
  log("ok 接受后两边都是好友（outgoing / incoming 都清掉）");

  const fav = await (
    await fetch("http://127.0.0.1:17965/friend", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ peer: sb, action: "favorite", on: true }),
    })
  ).json();
  if (!fav.contact?.favorite) throw new Error("收藏没生效");
  // 收藏是单向偏好，不该传到对端。
  const bSide = await (await fetch("http://127.0.0.1:17966/contacts")).json();
  if (bSide.contacts?.find((c) => c.nodeId === sa)?.favorite) throw new Error("收藏被同步到了对端");
  log("ok 收藏只在本机生效");

  // ---- 第 5 片：pi 的三个工具（找 / 看历史 / 代发文字） ----
  const found = await (await fetch("http://127.0.0.1:17965/tools/find?q=" + encodeURIComponent("乙"))).json();
  const hit = (found.peers || []).find((p) => p.nodeId === sb);
  if (!hit) throw new Error(`/tools/find 没找到乙：${JSON.stringify(found)}`);
  if (!hit.friend || !hit.online) throw new Error(`/tools/find 应报在线且已好友：${JSON.stringify(hit)}`);
  log("ok /tools/find 能按昵称找到人（带在线/好友）");

  const viaSend = await fetch("http://127.0.0.1:17965/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sb, text: "这条是 agent 代发的", via: "pi" }),
  });
  if (!viaSend.ok) throw new Error(`/send(via=pi) 回 ${viaSend.status}：${await viaSend.text()}`);
  const viaEntry = await until(
    "B 收到 agent 代发的消息",
    async () => {
      const body = await (await fetch(`http://127.0.0.1:17966/messages?peer=${sa}&limit=20`)).json();
      return (body.entries || []).find((e) => e.text === "这条是 agent 代发的" && e.via === "pi");
    },
    8000,
  );
  void viaEntry;
  log("ok agent 代发的消息带 via=pi（对端徽章）");

  // ---- D299（P1~P4）：会话元数据 / 未读水位 / 序号 / 撤回 / 输入中 ----
  const jsonHeaders = { "content-type": "application/json" };
  const threadsOf = async (port) => (await (await fetch(`http://127.0.0.1:${port}/threads`)).json()).threads ?? [];
  const msgsOf = async (port, peer) =>
    (await (await fetch(`http://127.0.0.1:${port}/messages?peer=${peer}&limit=200`)).json()).entries ?? [];

  // 未读：B 从来没打过水位 ⇒ A 发几条就算几条。
  for (const text of ["未读一", "未读二"]) {
    const r = await fetch("http://127.0.0.1:17965/send", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ peer: sb, text }),
    });
    if (!r.ok) throw new Error(`发「${text}」失败：${r.status} ${await r.text()}`);
  }
  const unreadThread = await until(
    "B 的未读 >= 2",
    async () => {
      // 两条都落盘了才往下走：只看 unread >= 2 不够，前面 agent 代发那条也算未读，
      // 「未读二」还在路上时就打水位，它之后到达又把未读顶回 1。
      const got = await msgsOf(17966, sa);
      if (!got.some((e) => e.kind === "text" && e.text === "未读二")) return false;
      const t = (await threadsOf(17966)).find((x) => x.nodeId === sa);
      return t && t.unread >= 2 ? t : false;
    },
    8000,
  );
  log(`ok 未读按对方发来的条数算（${unreadThread.unread}）`);

  // 序号：同一会话里单调递增（同毫秒时它是排序的第二键）。
  const bMsgs = await msgsOf(17966, sa);
  const seqs = bMsgs.filter((e) => e.kind === "text" && typeof e.seq === "number").map((e) => e.seq);
  if (seqs.length < 2) throw new Error(`消息没带 seq：${JSON.stringify(bMsgs.slice(-2))}`);
  if (seqs.some((v, i) => i > 0 && v <= seqs[i - 1])) throw new Error(`seq 没有单调递增：${seqs.join(",")}`);
  log("ok 消息带会话内单调的 seq");

  // 打水位（{at, id} 双键）⇒ 未读归零。
  const lastFromA = [...bMsgs].reverse().find((e) => e.kind === "text" && e.from.nodeId !== sb);
  const readRes = await fetch("http://127.0.0.1:17966/threads/read", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sa, at: lastFromA.at, id: lastFromA.id }),
  });
  if (!readRes.ok) throw new Error(`打水位失败：${readRes.status} ${await readRes.text()}`);
  await until(
    "打水位后未读归零",
    async () => {
      const t = (await threadsOf(17966)).find((x) => x.nodeId === sa);
      return t && t.unread === 0 ? t : false;
    },
    8000,
  );
  // 再来一条：只多这一条。
  await fetch("http://127.0.0.1:17965/send", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, text: "水位之后" }),
  });
  await until(
    "水位之后新来的那条算 1 条未读",
    async () => {
      const t = (await threadsOf(17966)).find((x) => x.nodeId === sa);
      return t && t.unread === 1 ? t : false;
    },
    8000,
  );
  log("ok 已读水位是 {at,id} 双键，打过之后只算新来的");

  // 置顶 / 静音 / 草稿：只改本机那份 threads.json，且立刻反映到 /threads。
  const patchRes = await fetch("http://127.0.0.1:17966/threads/patch", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sa, pinned: true, muted: true, draft: "还没写完" }),
  });
  if (!patchRes.ok) throw new Error(`改会话元数据失败：${patchRes.status} ${await patchRes.text()}`);
  const patched = (await threadsOf(17966)).find((x) => x.nodeId === sa);
  if (!patched?.pinned || !patched?.muted || patched?.draft !== "还没写完") {
    throw new Error(`置顶/静音/草稿没生效：${JSON.stringify(patched)}`);
  }
  // 置顶的排在最前。
  if ((await threadsOf(17966))[0]?.nodeId !== sa) throw new Error("置顶的会话没有排到最前");
  log("ok 置顶 / 静音 / 草稿只在本机生效，置顶排最前");

  // 输入中：3 秒窗口，不落盘。
  await fetch("http://127.0.0.1:17965/typing", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb }),
  });
  const typingOn = await until(
    "对端看到「正在输入」",
    async () => {
      const t = (await threadsOf(17966)).find((x) => x.nodeId === sa);
      return t?.typing === true ? t : false;
    },
    6000,
  );
  void typingOn;
  await until(
    "停手 3 秒后「正在输入」自己消失",
    async () => {
      const t = (await threadsOf(17966)).find((x) => x.nodeId === sa);
      return t?.typing === false ? t : false;
    },
    8000,
  );
  log("ok 输入中 3 秒窗口（心跳不落盘）");

  // 撤回：原消息不删，两边都折叠成「已撤回」；再撤一次要拒。
  const recallTarget = (await msgsOf(17965, sb)).filter((e) => e.kind === "text" && e.text === "水位之后").at(-1);
  const recallRes = await fetch("http://127.0.0.1:17965/recall", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, id: recallTarget.id }),
  });
  if (!recallRes.ok) throw new Error(`撤回失败：${recallRes.status} ${await recallRes.text()}`);
  const recalledMine = await until(
    "自己这边看到已撤回",
    async () => (await msgsOf(17965, sb)).find((e) => e.id === recallTarget.id && e.recalled === true),
    8000,
  );
  void recalledMine;
  const recalledTheirs = await until(
    "对端那条也被折叠成已撤回",
    async () => (await msgsOf(17966, sa)).find((e) => e.id === recallTarget.id && e.recalled === true),
    8000,
  );
  // 原文还在历史文件里（append-only），只是不再显示。
  if (!recalledTheirs.text) throw new Error("撤回把原文从历史里删掉了");
  const recallAgain = await fetch("http://127.0.0.1:17965/recall", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, id: recallTarget.id }),
  });
  if (recallAgain.status !== 400) throw new Error(`重复撤回应 400，实际 ${recallAgain.status}`);
  log("ok 撤回是追加一条记录、原文留在文件里，重复撤回被拒");

  // 超时：往历史里塞一条 5 分钟前的消息，撤回必须被拒。
  const oldId = "old-" + Date.now();
  fs.appendFileSync(
    path.join(ROOT, "a", "history", `${sb}.jsonl`),
    JSON.stringify({
      id: oldId,
      at: Date.now() - 5 * 60_000,
      from: { nodeId: sa, nickname: "甲" },
      to: { kind: "node", id: sb },
      kind: "text",
      text: "很久以前",
    }) + "\n",
  );
  const late = await fetch("http://127.0.0.1:17965/recall", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, id: oldId }),
  });
  const lateBody = await late.json();
  if (late.status !== 400 || !String(lateBody.error ?? "").includes("超过撤回时间")) {
    throw new Error(`超过 2 分钟应拒绝撤回，实际 ${late.status} ${JSON.stringify(lateBody)}`);
  }
  log("ok 超过 2 分钟的撤回被拒（400 + 文案）");

  // ---- D499：编辑一条已发消息（两边同步、原文留在 JSONL、不是自己的不能改） ----
  const editSend = await fetch("http://127.0.0.1:17965/send", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, text: "编辑前" }),
  });
  if (!editSend.ok) throw new Error(`发「编辑前」失败：${editSend.status} ${await editSend.text()}`);
  const editSentBody = await editSend.json();
  if (!editSentBody.id) throw new Error(`/send 没回 id：${JSON.stringify(editSentBody)}`);
  const editTargetId = editSentBody.id;
  await until(
    "B 收到「编辑前」",
    async () => (await msgsOf(17966, sa)).find((e) => e.id === editTargetId && e.text === "编辑前"),
    8000,
  );
  const editRes = await fetch("http://127.0.0.1:17965/edit", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, id: editTargetId, edit: { text: "编辑后" } }),
  });
  const editBody = await editRes.json();
  if (!editRes.ok) throw new Error(`编辑失败：${editRes.status} ${JSON.stringify(editBody)}`);
  if (editBody.local !== false) throw new Error(`对方在线且支持时不该是 local：${JSON.stringify(editBody)}`);
  await until(
    "自己这边看到新正文与「已编辑」",
    async () => {
      const row = (await msgsOf(17965, sb)).find((e) => e.id === editTargetId);
      return row?.text === "编辑后" && row?.edited === true ? row : null;
    },
    8000,
  );
  const editedTheirs = await until(
    "对端看到的也是新正文",
    async () => (await msgsOf(17966, sa)).find((e) => e.id === editTargetId && e.text === "编辑后"),
    8000,
  );
  if (editedTheirs.edited !== true) throw new Error("对端那条没挂「已编辑」");
  // append-only：原文还在 A 的历史文件里。
  const aHistory = fs.readFileSync(path.join(ROOT, "a", "history", `${sb}.jsonl`), "utf8");
  if (!aHistory.includes("编辑前")) throw new Error("编辑把原文从历史里抹掉了");
  // A 这边塞一条「B 发来的」消息（这条用例里消息只往一个方向走，没有现成的）。
  const foreignId = "foreign-" + Date.now();
  fs.appendFileSync(
    path.join(ROOT, "a", "history", `${sb}.jsonl`),
    JSON.stringify({
      id: foreignId,
      at: Date.now(),
      from: { nodeId: sb, nickname: "乙" },
      to: { kind: "node", id: sa },
      kind: "text",
      text: "别人发的",
    }) + String.fromCharCode(10),
  );
  const editForeign = await fetch("http://127.0.0.1:17965/edit", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, id: foreignId, edit: { text: "改别人的" } }),
  });
  if (editForeign.status !== 400) throw new Error(`编辑别人的消息应 400，实际 ${editForeign.status}`);
  const editRecalled = await fetch("http://127.0.0.1:17965/edit", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, id: recallTarget.id, edit: { text: "改撤回的" } }),
  });
  if (editRecalled.status !== 400) throw new Error(`编辑撤回了的消息应 400，实际 ${editRecalled.status}`);
  const editEmpty = await fetch("http://127.0.0.1:17965/edit", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, id: editTargetId, edit: { text: "   " } }),
  });
  if (editEmpty.status !== 400) throw new Error(`改成空消息应 400，实际 ${editEmpty.status}`);
  log("ok 编辑两边同步、原文留在历史里，改别人的 / 撤回的 / 改成空都被拒");

  // 重发：同一个 id 再投一次，历史里还是一条，对端也只有一份。
  const retryTarget = (await msgsOf(17965, sb)).find((e) => e.kind === "text" && e.text === "未读一");
  const retryRes = await fetch("http://127.0.0.1:17965/send/retry", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, id: retryTarget.id }),
  });
  if (!retryRes.ok) throw new Error(`重发失败：${retryRes.status} ${await retryRes.text()}`);
  await new Promise((r) => setTimeout(r, 800));
  const mineAfterRetry = (await msgsOf(17965, sb)).filter((e) => e.id === retryTarget.id);
  if (mineAfterRetry.length !== 1) throw new Error(`重发后本机变成 ${mineAfterRetry.length} 条`);
  const theirsAfterRetry = (await msgsOf(17966, sa)).filter((e) => e.id === retryTarget.id);
  if (theirsAfterRetry.length !== 1) throw new Error(`重发后对端变成 ${theirsAfterRetry.length} 条`);
  if (theirsAfterRetry[0].state) throw new Error("对端不该看到我自己这边的发送状态");
  log("ok 重发复用原 id：两边都还是一条");

  // 状态派生：把 peer 的 outbox 停掉不容易做，这里只验「送达之后 state=delivered」。
  const delivered = (await msgsOf(17965, sb)).find((e) => e.id === retryTarget.id);
  if (delivered?.state !== "delivered")
    throw new Error(`送达后 state 应为 delivered，实际 ${JSON.stringify(delivered?.state)}`);
  log("ok 送达状态由 receipt 折叠出来（state=delivered）");

  // P4：状态字段进 announce，/status 也带一份。
  const stA = await status(17965);
  if (stA.status !== "online" && stA.status !== "away")
    throw new Error(`/status 没有本机状态：${JSON.stringify(stA.status)}`);
  const onlineB = stA.online.find((p) => p.nodeId === sb);
  if (onlineB && typeof onlineB.status !== "string") throw new Error("在线表里没有对端状态");
  const presence = await (
    await fetch("http://127.0.0.1:17965/presence", { method: "POST", headers: jsonHeaders, body: "{}" })
  ).json();
  if (presence.status !== "online") throw new Error(`页面心跳之后应为 online，实际 ${JSON.stringify(presence)}`);
  log("ok 本机状态（online/away）进 /status 与在线表");

  // ---- D303：改自己的名字 / 改对方的备注名 ----
  const renameMe = await fetch("http://127.0.0.1:17965/config", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ nickname: "甲改" }),
  });
  if (!renameMe.ok) throw new Error(`改自己的名字失败：${renameMe.status} ${await renameMe.text()}`);
  const renamedMe = await renameMe.json();
  if (renamedMe.nickname !== "甲改") throw new Error(`/config 没回新名字：${JSON.stringify(renamedMe.nickname)}`);
  await until(
    "对端的在线表里看到新名字",
    async () => {
      const s = await status(17966);
      return s?.online?.find((p) => p.nodeId === sa)?.nickname === "甲改" ? s : false;
    },
    12000,
  );
  log("ok 改自己的名字：立刻广播，对端在线表跟着变");

  // 空名字要拒。
  const emptyName = await fetch("http://127.0.0.1:17965/config", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ nickname: "   " }),
  });
  if (emptyName.status !== 400) throw new Error(`空名字应 400，实际 ${emptyName.status}`);
  log("ok 空名字被拒（400）");

  // 备注名：只在本机，且不会被对方的 announce 冲掉。
  const renamer = await fetch("http://127.0.0.1:17966/friend", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sa, action: "rename", name: "老甲" }),
  });
  if (!renamer.ok) throw new Error(`改备注名失败：${renamer.status} ${await renamer.text()}`);
  const remark = async () =>
    (await (await fetch("http://127.0.0.1:17966/contacts")).json()).contacts?.find((c) => c.nodeId === sa)?.nickname;
  if ((await remark()) !== "老甲") throw new Error(`备注名没生效：${await remark()}`);
  // 等 A 再 announce 一两轮：备注名不能被对方的昵称盖掉。
  await new Promise((r) => setTimeout(r, 2500));
  if ((await remark()) !== "老甲") throw new Error(`备注名被对方的 announce 覆盖了：${await remark()}`);
  // 对方那边看不到这条备注（它只在本机）。
  const onA = (await (await fetch("http://127.0.0.1:17965/contacts")).json()).contacts?.find((c) => c.nodeId === sb);
  if (onA?.nickname === "老甲") throw new Error("备注名被同步到了对方");
  log("ok 备注名只在本机生效，且不被对方的改名覆盖");

  // ---- 第 4 片：文件。先造一个 3 MB 的二进制文件（跨 3 个分块），发过去逐字节比对。 ----
  const { createHash } = await import("node:crypto");
  const payload = Buffer.alloc(3 * 1024 * 1024 + 137);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + 7) % 256;
  const srcFile = path.join(ROOT, "报告 e2e.bin");
  fs.writeFileSync(srcFile, payload);
  const wantHash = createHash("sha256").update(payload).digest("hex");

  // D300：文件不再要好友。C 跟 A 没有任何关系记录（只有在线发现），照样能收发。
  const toStranger = await fetch("http://127.0.0.1:17965/files/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sc, path: srcFile }),
  });
  if (!toStranger.ok) throw new Error(`非好友发文件应放行，实际 ${toStranger.status} ${await toStranger.text()}`);
  const strangerCard = await until(
    "C 收到非好友发来的文件卡片",
    async () => {
      const body = await (await fetch(`http://127.0.0.1:17968/messages?peer=${sa}`)).json();
      return body.entries?.find((e) => e.kind === "file" && e.file?.name === "报告 e2e.bin") ?? false;
    },
    30000,
  );
  if (strangerCard.file.sha256 !== wantHash) throw new Error("非好友收文件的哈希不对");
  log("ok 非好友也能收发文件（D300：好友只决定列不列在好友里）");

  // D305：图片带宽高（页面先占位，图下来不顶得乱跳），GIF 的 mime 要认出来。
  const pngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNkYPhfz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC",
    "base64",
  );
  const pngPath = path.join(ROOT, "小图.png");
  fs.writeFileSync(pngPath, pngBytes);
  const sendPng = await fetch("http://127.0.0.1:17965/files/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sb, path: pngPath }),
  });
  if (!sendPng.ok) throw new Error(`发图失败：${sendPng.status} ${await sendPng.text()}`);
  const [minePic, theirPic] = await until(
    "两边都记下图片的宽高",
    async () => {
      const [a, b] = await Promise.all([
        (await fetch(`http://127.0.0.1:17965/messages?peer=${sb}`)).json(),
        (await fetch(`http://127.0.0.1:17966/messages?peer=${sa}`)).json(),
      ]);
      const pick = (body) => (body.entries ?? []).find((e) => e.kind === "file" && e.file?.name === "小图.png");
      const x = pick(a);
      const y = pick(b);
      return x?.file?.w === 10 && y?.file?.w === 10 ? [x, y] : null;
    },
    20000,
  );
  if (minePic.file.mime !== "image/png" || theirPic.file.h !== 10) {
    throw new Error(`图片元数据不对：${JSON.stringify(minePic.file)} / ${JSON.stringify(theirPic.file)}`);
  }
  log("ok 图片消息带宽高与 image/png（页面据此直接画图、预留位置）");

  const sendFile = await fetch("http://127.0.0.1:17965/files/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sb, path: srcFile }),
  });
  if (!sendFile.ok) throw new Error(`发文件失败：${sendFile.status} ${await sendFile.text()}`);

  const gotFile = await until(
    "B 收到文件卡片",
    async () => {
      const body = await (await fetch(`http://127.0.0.1:17966/messages?peer=${sa}`)).json();
      // 前面还发过一张小图，所以按名字找，别拿「第一条 file」当那份 3 MB 的 payload。
      return body.entries?.find((e) => e.kind === "file" && e.file?.name === "报告 e2e.bin") ?? false;
    },
    30000,
  );
  if (gotFile.file.size !== payload.length) throw new Error(`大小不对：${gotFile.file.size} vs ${payload.length}`);
  if (gotFile.file.sha256 !== wantHash) throw new Error("文件卡片里的哈希不对");
  log(`ok 文件送到对端（${Math.round(gotFile.file.size / 1024)} KB，哈希一致）`);

  // 页面靠 `thread ?? peerId` 认「这条该画在哪个会话」；1:1 没有 thread，靠 peerId 就是对方 nodeId。
  const sentTr = (await (await fetch("http://127.0.0.1:17965/transfers")).json()).transfers?.find(
    (t) => t.id === gotFile.id,
  );
  if (!sentTr || sentTr.thread !== undefined) throw new Error(`1:1 的传输不该带 thread：${JSON.stringify(sentTr)}`);
  if (sentTr.peerId !== sb) throw new Error(`1:1 的传输 peerId 应是对方 nodeId：${JSON.stringify(sentTr)}`);
  log("ok 传输记录带对了会话身份（1:1 靠 peerId）");

  const stored = await (await fetch(`http://127.0.0.1:17966/files?id=${gotFile.id}`)).arrayBuffer();
  const gotHash = createHash("sha256").update(Buffer.from(stored)).digest("hex");
  if (gotHash !== wantHash) throw new Error("落盘内容与源文件不一致");
  log("ok 落盘内容逐字节一致");

  const again2 = await (await fetch(`http://127.0.0.1:17966/messages?peer=${sa}`)).json();
  if (again2.entries.filter((e) => e.kind === "file" && e.file?.name === "报告 e2e.bin").length !== 1) {
    throw new Error("文件重发写了多张卡片");
  }
  log("ok 同一文件只留一张卡片");

  // 0 字节文件：空的 .log / .txt 也要能发（以前 begin 用 size <= 0 直接 400）。
  const emptyPath = path.join(ROOT, "空文件.txt");
  fs.writeFileSync(emptyPath, "");
  const sendEmpty = await fetch("http://127.0.0.1:17965/files/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ peer: sb, path: emptyPath }),
  });
  if (!sendEmpty.ok) throw new Error(`发 0 字节文件失败：${sendEmpty.status} ${await sendEmpty.text()}`);
  const emptyCard = await until(
    "B 收到 0 字节文件",
    async () => {
      const body = await (await fetch(`http://127.0.0.1:17966/messages?peer=${sa}`)).json();
      return body.entries?.find((e) => e.kind === "file" && e.file?.name === "空文件.txt") ?? false;
    },
    10000,
  );
  if (emptyCard.file.size !== 0) throw new Error(`0 字节文件大小不对：${emptyCard.file.size}`);
  const emptyBytes = await (await fetch(`http://127.0.0.1:17966/files?id=${emptyCard.id}`)).arrayBuffer();
  if (emptyBytes.byteLength !== 0) throw new Error(`落盘的 0 字节文件不是空的：${emptyBytes.byteLength}`);
  log("ok 0 字节文件也能发（大小与落盘都一致）");

  // token 是发的凭据：随便编一个必须被拒。
  for (const [p, body] of [
    ["/peer/file/chunk?token=made-up&offset=0", Buffer.from("x")],
    ["/peer/file/end?token=made-up", undefined],
  ]) {
    const bad = await fetch(`http://127.0.0.1:17966${p}`, { method: "POST", body });
    if (bad.status !== 410) throw new Error(`${p} 应 410，实际 ${bad.status}`);
  }
  log("ok 没有 token 写不进盘（410）");

  // 离线超时：B 关掉后 30 秒内必须从 A 的列表里消失（这里只验「关了就不是 online 了」，
  // 30 秒本身等不起，所以直接杀掉再看一轮 —— 真实超时逻辑由 prune 的 OFFLINE_MS 保证）。
  B.kill();
  await until(
    "B 退出",
    async () => {
      const s = await status(17966);
      return s === null;
    },
    8000,
  );
  log("ok 进程能干净退出");

  // D325：对方关机了、但还挂在在线表上（端口已经连不上）—— 这正是用户报的那次现场：
  // 绿点还在、发出去的永远「发送中」。消息必须留在队列里可补投，同时把
  // 「试了几次 / 为什么没送到」交给页面，否则页面只能一直画「发送中…」。
  const aStill = await status(17965);
  if (!aStill?.online?.some((p) => p.nodeId === sb))
    throw new Error("B 刚断，A 的在线表里还该留着它（用户遇到的正是这种情形）");
  const stallText = `连不上的一条 ${Date.now()}`;
  const stallSend = await fetch("http://127.0.0.1:17965/send", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, text: stallText }),
  });
  if (!stallSend.ok) throw new Error(`/send 回 ${stallSend.status}：${await stallSend.text()}`);
  const stallId = (await stallSend.json()).id;
  const stalledView = await until(
    "连不上时视图带上 tries / sendError",
    async () => {
      const e = (await msgsOf(17965, sb)).find((x) => x.id === stallId);
      return e && e.state === "sending" && (e.tries ?? 0) >= 2 && e.sendError ? e : false;
    },
    20000,
  );
  if (!/ECONNREFUSED|abort|timeout/i.test(String(stalledView.sendError))) {
    throw new Error(`sendError 该是连不上的原话，实际 ${JSON.stringify(stalledView.sendError)}`);
  }
  log(`ok 连不上时 state 仍是 sending，但带着 tries=${stalledView.tries} 与原因`);

  // 「立即重试」＝ nudge：还在队列里就只把下一次尝试提前，不再入队一条（add 按 id 去重，什么都不会发生）。
  const nudged = await fetch("http://127.0.0.1:17965/send/retry", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ peer: sb, id: stallId }),
  });
  if (!nudged.ok) throw new Error(`立即重试回 ${nudged.status}：${await nudged.text()}`);
  const afterNudge = await until(
    "立即重试之后同一条的 tries 继续涨、条数不变",
    async () => {
      const mine = (await msgsOf(17965, sb)).filter((x) => x.id === stallId);
      return mine.length === 1 && (mine[0].tries ?? 0) > (stalledView.tries ?? 0) ? mine[0] : false;
    },
    10000,
  );
  if (afterNudge.state !== "sending")
    throw new Error(`对端还是连不上，state 该继续是 sending，实际 ${afterNudge.state}`);
  log("ok 立即重试只提前下一次尝试，不多出一条");

  // 端口被占：再起一份抢 17968，必须退出码 2（bridge 靠它判断「另一份在跑」，不会无限重启）。
  const dup = spawn(process.execPath, [ENTRY], {
    env: {
      ...process.env,
      PI_PEER_STATE: path.join(ROOT, "dup"),
      PI_PEER_PORT: "17968",
      PI_PEER_ANNOUNCE_PORT: "17970",
    }, // port-guard: allow —— 就是要抢 B 的端口，验「另一份在跑」退出码 2
    stdio: ["ignore", "pipe", "pipe"],
  });
  const code = await new Promise((resolve) => dup.on("exit", resolve));
  if (code !== 2) throw new Error(`端口被占时退出码应为 2，实际 ${code}`);
  log("ok 端口被占时退出码 2");

  // D313：在线名单的变化不再写日志。prune 每 5 秒本来就会刷一行，上面这些等待足够抓到它；
  // 断言的模式要窄（「在线 N 台」），「对方不在线」与隐身横幅那些含「在线」的正常行不算。
  const onlineLines = peerStdout
    .join("")
    .split(/\r?\n/)
    .filter((line) => /在线 \d+ 台/.test(line));
  if (onlineLines.length) throw new Error(`peer 仍在打印在线人数：${onlineLines[0]}`);
  log("ok 不再打印「在线 N 台」");

  void A;
  void C;
} catch (err) {
  failed = err;
  console.error(`失败：${err?.message ?? err}`);
} finally {
  stopAll();
  await new Promise((r) => setTimeout(r, 300));
  try {
    fs.rmSync(ROOT, { recursive: true, force: true });
  } catch {
    /* Windows 上子进程可能还攥着日志文件，留着也无妨 */
  }
  if (failed) process.exit(1);
  log("peer-e2e 全过");
  process.exit(0);
}
