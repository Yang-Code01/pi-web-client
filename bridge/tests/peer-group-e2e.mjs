/**
 * 内网通「Teams 化」一组：备注同步到会话、固定消息、基础群聊（建群 / 发消息 / 改名 / 拉人 / 文件 / 退群）。
 *
 * 三份 peer 共用一个组播端口，互相看得见。
 * 用法：node bridge/tests/peer-group-e2e.mjs   （先 npm run build:peer）
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.resolve(here, "..", "..", "peer", "dist", "index.js");
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "peer-group-"));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (!fs.existsSync(ENTRY)) {
  console.error(`没找到 ${ENTRY}：先跑 npm run build:peer`);
  process.exit(1);
}

const procs = [];
function start(name, port, announce, nickname) {
  const child = spawn(process.execPath, [ENTRY], {
    env: {
      ...process.env,
      PI_PEER_STATE: path.join(ROOT, name),
      PI_PEER_PORT: String(port),
      PI_PEER_ANNOUNCE_PORT: String(announce),
      PI_PEER_NICKNAME: nickname,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (b) => {
    if (process.env.PEER_E2E_VERBOSE) process.stdout.write(`[${name}] ${b}`);
  });
  child.stderr.on("data", (b) => process.stdout.write(`[${name}!] ${b}`));
  procs.push(child);
  return child;
}
process.on("exit", () => {
  for (const p of procs) {
    try {
      p.kill();
    } catch {
      /* 已经退了 */
    }
  }
});

const get = async (port, p) =>
  (await fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(3000) })).json();
async function post(port, p, body, expect = 200) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status !== expect) throw new Error(`${p} 应 ${expect}，实际 ${res.status} ${JSON.stringify(data)}`);
  return data;
}
async function postRaw(port, p, bytes, contentType = "application/octet-stream") {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method: "POST",
    headers: { "content-type": contentType },
    body: bytes,
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${p} 应 2xx，实际 ${res.status} ${JSON.stringify(data)}`);
  return data;
}
const status = async (port) => {
  try {
    return await get(port, "/status");
  } catch {
    return null;
  }
};
async function until(label, pred, ms = 15000) {
  const deadline = Date.now() + ms;
  let last = null;
  while (Date.now() < deadline) {
    last = await pred().catch(() => null);
    if (last) return last;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`超时：${label}${last ? `（最后 ${JSON.stringify(last).slice(0, 200)}）` : ""}`);
}
const msgs = async (port, peer) =>
  (await get(port, `/messages?peer=${encodeURIComponent(peer)}&limit=200`)).entries ?? [];
const thread = async (port, id) => (await get(port, "/threads")).threads?.find((t) => t.nodeId === id);

const PA = 17981;
const PB = 17982;
const PC = 17983;
const ANN = 17984;

let failed = null;
try {
  start("a", PA, ANN, "甲");
  start("b", PB, ANN, "乙");
  let procC = start("c", PC, ANN, "丙");
  const a = await until("A 起来", async () => (await status(PA))?.nodeId);
  const b = await until("B 起来", async () => (await status(PB))?.nodeId);
  const c = await until("C 起来", async () => (await status(PC))?.nodeId);
  for (const [port, others] of [
    [PA, [b, c]],
    [PB, [a, c]],
    [PC, [a, b]],
  ]) {
    await until(`互见 ${port}`, async () => {
      const s = await status(port);
      return others.every((id) => s?.online?.some((p) => p.nodeId === id));
    });
  }
  log("ok 三台互见");
  const discovered = (await status(PA)).online?.find((peer) => peer.nodeId === b);
  if (!discovered?.capabilities?.includes("mixed-message-v1"))
    throw new Error("新版本 peer 发现信息必须声明 mixed-message-v1 能力");
  log("ok 新版本能力出现在发现列表");
  await post(PA, "/peer/hello", { proto: 1, nodeId: b, nickname: "乙", hostname: "b", port: PB, capabilities: [] });
  const legacyDenied = await post(
    PA,
    "/send/mixed",
    {
      peer: b,
      parts: [
        { kind: "text", text: "保留" },
        { kind: "file", path: "/missing/must-not-upload" },
      ],
    },
    400,
  );
  if (!String(legacyDenied.error).includes("升级"))
    throw new Error(`旧版 1:1 混合消息应先提示升级且不能开始附件传输，实际 ${JSON.stringify(legacyDenied)}`);
  await post(PA, "/peer/hello", {
    proto: 1,
    nodeId: b,
    nickname: "乙",
    hostname: "b",
    port: PB,
    capabilities: ["mixed-message-v1"],
  });
  log("ok 1:1 旧版能力预检先于附件传输");

  // ---- 备注：会话列表里的名字跟着通讯录备注走，不再被对方自报的昵称盖掉。 ----
  await post(PA, "/send", { peer: b, text: "你好乙" });
  await post(PA, "/friend", { peer: b, action: "rename", name: "小乙" });
  await until("A 的会话行显示备注", async () => (await thread(PA, b))?.nickname === "小乙");
  log("ok 备注同步到会话列表");

  // ---- 固定消息（1:1）：A 固定，B 那边也看到 pinned；取消后两边都没了。 ----
  const first = (await msgs(PA, b)).find((e) => e.kind === "text");
  await until("B 收到第一条", async () => (await msgs(PB, a)).some((e) => e.id === first.id));
  await post(PA, "/pin", { peer: b, id: first.id, on: true });
  if (!(await msgs(PA, b)).find((e) => e.id === first.id)?.pinned) throw new Error("A 本机没固定上");
  await until("B 也看到固定", async () => (await msgs(PB, a)).find((e) => e.id === first.id)?.pinned);
  await post(PB, "/pin", { peer: a, id: first.id, on: false });
  await until("A 看到取消固定", async () => !(await msgs(PA, b)).find((e) => e.id === first.id)?.pinned);
  log("ok 固定 / 取消固定双向同步");

  // ---- 建群：B、C 都收到名单与灰条。 ----
  const created = await post(PA, "/groups", { action: "create", name: "项目组", members: [b, c] });
  const gid = created.group.id;
  if (!gid.startsWith("grp-")) throw new Error(`群 id 不对：${gid}`);
  for (const port of [PB, PC]) {
    await until(`${port} 收到群`, async () => {
      const t = await thread(port, gid);
      return t?.nickname === "项目组" && t.group?.members?.length === 3 ? t : false;
    });
  }
  const sysB = (await msgs(PB, gid)).find((e) => e.kind === "sys");
  if (sysB?.sys?.op !== "create") throw new Error(`B 应有「创建」灰条：${JSON.stringify(sysB)}`);
  log("ok 建群：成员都收到名单");

  // ---- 群消息：A 发、B C 收；B 回、A C 收；落在群会话里而不是 1:1。 ----
  const sent = await post(PA, "/send", { peer: gid, text: "大家好" });
  for (const port of [PB, PC]) {
    await until(`${port} 收到群消息`, async () =>
      (await msgs(port, gid)).some((e) => e.id === sent.id && e.to?.kind === "group"),
    );
  }
  await until(
    "A 的群消息变成已送达",
    async () => (await msgs(PA, gid)).find((e) => e.id === sent.id)?.state === "delivered",
  );
  const reply = await post(PB, "/send", {
    peer: gid,
    text: "收到",
    replyTo: { id: sent.id, from: "甲", excerpt: "大家好" },
  });
  for (const port of [PA, PC]) {
    await until(`${port} 收到 B 的群回复`, async () =>
      (await msgs(port, gid)).some((e) => e.id === reply.id && e.from.nodeId === b),
    );
  }
  if ((await msgs(PC, b)).some((e) => e.id === reply.id)) throw new Error("群消息不该落到 1:1 会话");
  log("ok 群消息三方互通");

  // ---- 群里的回应 / 固定 / 撤回都落在群会话。 ----
  await post(PC, "/react", { peer: gid, id: sent.id, emoji: "👍", on: true });
  await until("A 看到 C 的回应", async () =>
    (await msgs(PA, gid)).find((e) => e.id === sent.id)?.reactions?.[0]?.who?.includes(c),
  );
  await post(PC, "/pin", { peer: gid, id: reply.id, on: true });
  await until("A、B 看到群固定", async () => {
    const [x, y] = await Promise.all([msgs(PA, gid), msgs(PB, gid)]);
    return x.find((e) => e.id === reply.id)?.pinned && y.find((e) => e.id === reply.id)?.pinned;
  });
  const oops = await post(PB, "/send", { peer: gid, text: "发错了" });
  await until("C 收到要撤回的那条", async () => (await msgs(PC, gid)).some((e) => e.id === oops.id));
  await post(PB, "/recall", { peer: gid, id: oops.id });
  await until("A、C 看到撤回", async () => {
    const [x, y] = await Promise.all([msgs(PA, gid), msgs(PC, gid)]);
    return x.find((e) => e.id === oops.id)?.recalled && y.find((e) => e.id === oops.id)?.recalled;
  });
  log("ok 群里回应 / 固定 / 撤回");

  // ---- 群文件：A 发一张图，B C 都在群会话里收到。 ----
  const png = path.join(ROOT, "dot.png");
  fs.writeFileSync(
    png,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );

  // ---- 单附件失败仍创建同一条 mixed Entry；恢复对端后可按 fileId 单独重试。 ----
  await post(PA, "/peer/hello", {
    proto: 1,
    nodeId: b,
    nickname: "乙",
    hostname: "b",
    port: 1,
    capabilities: ["mixed-message-v1"],
  });
  const partial = await post(PA, "/send/mixed", {
    peer: b,
    parts: [
      { kind: "text", text: "保留这条消息" },
      { kind: "file", path: png, name: "retry.png" },
    ],
  });
  const failedFileId = await until("本地混合消息保留附件引用", async () => {
    const entry = (await msgs(PA, b)).find((candidate) => candidate.id === partial.id && candidate.kind === "mixed");
    return entry?.parts?.find((part) => part.kind === "file")?.fileId ?? false;
  });
  await until("单附件传输标记失败", async () => {
    const transfers = (await get(PA, "/transfers"))?.transfers ?? [];
    return transfers.find((transfer) => transfer.id === failedFileId)?.status === "failed";
  });
  await post(PA, "/peer/hello", {
    proto: 1,
    nodeId: b,
    nickname: "乙",
    hostname: "b",
    port: PB,
    capabilities: ["mixed-message-v1"],
  });
  await post(PA, "/files/retry-mixed", { peer: b, id: failedFileId });
  await until(
    "单附件重试后对端取到字节",
    async () => (await get(PB, `/files/meta?id=${encodeURIComponent(failedFileId)}`)).ok,
  );
  await until("部分失败消息投递给对端", async () =>
    (await msgs(PB, a)).some((entry) => entry.id === partial.id && entry.kind === "mixed"),
  );
  await until("部分失败消息仍只有一条", async () => {
    const entries = await msgs(PA, b);
    return entries.filter((entry) => entry.id === partial.id && entry.kind === "mixed").length === 1;
  });
  log("ok 单附件失败后保留消息并按附件单独重试");

  const file = await post(PA, "/files/send", { peer: gid, path: png, name: "dot.png" });
  for (const port of [PB, PC]) {
    await until(`${port} 收到群文件`, async () =>
      (await msgs(port, gid)).some((e) => e.id === file.id && e.kind === "file"),
    );
  }
  await until("A 自己的群文件卡片", async () =>
    (await msgs(PA, gid)).some((e) => e.id === file.id && e.kind === "file"),
  );
  // 页面靠 `Transfer.thread` 把「正在传」挂到群会话上：群文件两个方向 peerId 含义不同
  // （发出去是群 id，收进来是发件人），只有这个字段两边都对得上。
  const sentTr = (await get(PA, "/transfers"))?.transfers?.find((t) => t.id === file.id);
  if (sentTr?.thread !== gid) throw new Error(`A 的群文件传输应带 thread=${gid}，实际 ${JSON.stringify(sentTr)}`);
  const gotTr = (await get(PB, "/transfers"))?.transfers?.find((t) => t.id === file.id);
  if (gotTr?.thread !== gid || gotTr?.peerId === gid)
    throw new Error(`B 收到的群文件应带 thread=${gid}、peerId 是发件人，实际 ${JSON.stringify(gotTr)}`);
  log("ok 群文件");

  // ---- HTTP seam：10 GB 聚合上限按元数据验证，不创建或传输巨型文件。 ----
  const overLimit = await post(
    PA,
    "/send/mixed",
    {
      peer: gid,
      parts: [
        {
          kind: "file",
          fileId: "synthetic-large-a",
          file: { name: "a.bin", size: 6 * 1024 ** 3, mime: "application/octet-stream" },
        },
        {
          kind: "file",
          fileId: "synthetic-large-b",
          file: { name: "b.bin", size: 5 * 1024 ** 3, mime: "application/octet-stream" },
        },
      ],
    },
    400,
  );
  if (!String(overLimit?.error ?? "").includes("10 GB"))
    throw new Error(`超限应由 HTTP API 拒绝：${JSON.stringify(overLimit)}`);
  log("ok HTTP 混合附件聚合上限（仅元数据）");

  // ---- 混合消息：文字片段作为单条消息投递并保序。 ----
  const textMixed = await post(PA, "/send/mixed", {
    peer: gid,
    parts: [
      { kind: "text", text: "前文" },
      { kind: "text", text: "后文" },
    ],
  });
  for (const port of [PA, PB, PC]) {
    await until(`${port} 收到文字混合消息`, async () => {
      const entry = (await msgs(port, gid)).find((e) => e.id === textMixed.id);
      return entry?.kind === "mixed" && entry.parts?.length === 2 ? entry : false;
    });
  }
  log("ok 文字片段合并为单条消息");
  const replyMixed = await post(PA, "/send/mixed", {
    peer: gid,
    parts: [
      { kind: "text", text: "回复混合消息" },
      { kind: "text", text: "并保留引用" },
    ],
    replyTo: { id: textMixed.id, from: "甲", excerpt: "前文" },
  });
  await until("混合消息回复引用投递", async () =>
    (await msgs(PB, gid)).some(
      (entry) => entry.id === replyMixed.id && entry.kind === "mixed" && entry.replyTo?.id === textMixed.id,
    ),
  );
  log("ok 混合消息作为一条可回复消息");
  await until("C 收到可操作的混合消息", async () => (await msgs(PC, gid)).some((entry) => entry.id === replyMixed.id));
  await post(PC, "/react", { peer: gid, id: replyMixed.id, emoji: "👍", on: true });
  await until("混合消息回应同步", async () =>
    (await msgs(PA, gid)).find((entry) => entry.id === replyMixed.id)?.reactions?.[0]?.who?.includes(c),
  );
  await post(PC, "/pin", { peer: gid, id: replyMixed.id, on: true });
  await until(
    "混合消息固定同步",
    async () => (await msgs(PB, gid)).find((entry) => entry.id === replyMixed.id)?.pinned,
  );
  const recalledMixed = await post(PA, "/send/mixed", {
    peer: gid,
    parts: [
      { kind: "text", text: "等待撤回" },
      { kind: "text", text: "的混合消息" },
    ],
  });
  await until("接收端收到待撤回混合消息", async () =>
    (await msgs(PC, gid)).some((entry) => entry.id === recalledMixed.id),
  );
  await post(PA, "/recall", { peer: gid, id: recalledMixed.id });
  await until(
    "混合消息撤回同步",
    async () => (await msgs(PC, gid)).find((entry) => entry.id === recalledMixed.id)?.recalled,
  );
  log("ok 混合消息的回应 / 固定 / 撤回作用于整条消息");

  // ---- 混版群：旧版成员收到旧格式文本与升级提示，不收到新 mixed kind。 ----
  await post(PA, "/peer/hello", { proto: 1, nodeId: c, nickname: "丙", hostname: "c", port: PC, capabilities: [] });
  const legacyGroup = await post(PA, "/send/mixed", {
    peer: gid,
    parts: [
      { kind: "text", text: "旧版前文" },
      { kind: "text", text: "旧版后文" },
    ],
  });
  await until("旧版群成员收到拆分文本", async () => {
    const entries = await msgs(PC, gid);
    return entries.some(
      (entry) =>
        entry.kind === "text" &&
        entry.text?.includes("旧版前文") &&
        entry.text?.includes("旧版后文") &&
        entry.text?.includes("升级"),
    );
  });
  if ((await msgs(PC, gid)).some((entry) => entry.id === legacyGroup.id && entry.kind === "mixed"))
    throw new Error("旧版群成员不应收到 mixed kind");
  await post(PA, "/peer/hello", {
    proto: 1,
    nodeId: c,
    nickname: "丙",
    hostname: "c",
    port: PC,
    capabilities: ["mixed-message-v1"],
  });
  log("ok 群旧版能力降级成文本并提示升级");

  // ---- 群离线成员上线后，原混合消息及附件都应补齐。 ----
  procC.kill();
  await until("C 停机", async () => (await status(PC)) === null, 8000);
  const offlineMixed = await post(PA, "/send/mixed", {
    peer: gid,
    parts: [
      { kind: "text", text: "离线正文" },
      { kind: "file", path: png, name: "offline.png" },
    ],
  });
  procC = start("c", PC, ANN, "丙");
  await until("C 重启", async () => (await status(PC))?.nodeId === c, 10000);
  await until("离线成员补齐混合消息", async () =>
    (await msgs(PC, gid)).some((entry) => entry.id === offlineMixed.id && entry.kind === "mixed"),
  );
  const offlineEntry = (await msgs(PC, gid)).find((entry) => entry.id === offlineMixed.id);
  const offlineFileId = offlineEntry?.parts?.find((part) => part.kind === "file")?.fileId;
  await until(
    "离线成员补齐附件字节",
    async () => (await get(PC, `/files/meta?id=${encodeURIComponent(offlineFileId ?? "")}`)).ok,
  );
  log("ok 群离线成员收到混合消息与附件");

  // ---- 混合消息：多段文字和图片保序，整个群里只出现一条消息。 ----
  const mixed = await post(PA, "/send/mixed", {
    peer: gid,
    parts: [
      { kind: "text", text: "前文" },
      { kind: "file", path: png, name: "dot.png" },
      { kind: "text", text: "后文" },
    ],
  });
  for (const port of [PA, PB, PC]) {
    await until(`${port} 收到单条混合消息`, async () => {
      const entries = await msgs(port, gid);
      const entry = entries.find((e) => e.id === mixed.id);
      return entry?.kind === "mixed" && entry.parts?.length === 3 ? entry : false;
    });
  }
  const mixedParts = (await msgs(PB, gid)).find((e) => e.id === mixed.id)?.parts;
  if (mixedParts?.[0]?.text !== "前文" || mixedParts?.[1]?.kind !== "file" || mixedParts?.[2]?.text !== "后文") {
    throw new Error(`混合消息内容顺序不正确：${JSON.stringify(mixedParts)}`);
  }
  if ((await msgs(PB, gid)).filter((e) => e.id === mixed.id).length !== 1) throw new Error("混合内容必须只占一条消息");
  log("ok 单条混合消息保序");

  // ---- 原始字节上传只传附件，不单独落文件消息；后续混合消息引用其文件 id。 ----
  const uploadedPart = await postRaw(
    PA,
    `/files/upload?peer=${encodeURIComponent(gid)}&name=clip.png&mixed=true`,
    fs.readFileSync(png),
  );
  if (uploadedPart?.kind !== "file" || !uploadedPart.fileId)
    throw new Error(`混合附件上传应返回 file part：${JSON.stringify(uploadedPart)}`);
  const localBlob = await fetch(`http://127.0.0.1:${PA}/files?id=${encodeURIComponent(uploadedPart.fileId)}`);
  if (!localBlob.ok) throw new Error(`剪贴板附件应保留在发送端，预览实际 HTTP ${localBlob.status}`);
  const uploadedMixed = await post(PA, "/send/mixed", {
    peer: gid,
    parts: [{ kind: "text", text: "剪贴板图片" }, uploadedPart],
  });
  for (const port of [PA, PB, PC]) {
    await until(`${port} 收到上传图片混合消息`, async () => {
      const entries = await msgs(port, gid);
      const entry = entries.find((e) => e.id === uploadedMixed.id);
      return entry?.kind === "mixed" && entry.parts?.length === 2 ? entry : false;
    });
  }
  if ((await msgs(PB, gid)).some((e) => e.kind === "file" && e.id === uploadedPart.fileId))
    throw new Error("混合上传不应生成独立文件消息");
  log("ok 混合附件原始字节上传");

  // ---- 改名 + 退群。 ----
  await post(PB, "/groups", { action: "rename", id: gid, name: "新项目组" });
  for (const port of [PA, PC])
    await until(`${port} 看到改名`, async () => (await thread(port, gid))?.nickname === "新项目组");
  await post(PC, "/groups", { action: "leave", id: gid });
  if (!(await thread(PC, gid))?.group?.left) throw new Error("C 退群后本机应标 left");
  await post(PC, "/send", { peer: gid, text: "还能发吗" }, 400);
  for (const port of [PA, PB]) {
    await until(`${port} 看到 C 退群`, async () => (await thread(port, gid))?.group?.members?.length === 2);
  }
  const afterLeave = await post(PA, "/send", { peer: gid, text: "C 走了" });
  await until("B 收到退群后的消息", async () => (await msgs(PB, gid)).some((e) => e.id === afterLeave.id));
  await new Promise((r) => setTimeout(r, 800));
  if ((await msgs(PC, gid)).some((e) => e.id === afterLeave.id)) throw new Error("退群的人不该再收到群消息");
  // 拉回来：C 重新在名单里，能收能发。
  await post(PA, "/groups", { action: "invite", id: gid, members: [c] });
  await until("C 被拉回", async () => (await thread(PC, gid))?.group?.left === false);
  const back = await post(PC, "/send", { peer: gid, text: "我回来了" });
  await until("A 收到 C 回群后的消息", async () => (await msgs(PA, gid)).some((e) => e.id === back.id));
  log("ok 改名 / 退群 / 重新拉人");

  // 记录包在群里不支持：明确报错而不是悄悄发成 1:1。
  await post(
    PA,
    "/note",
    { peer: gid, note: { title: "t", body: "<p>x</p>", kind: "idea", status: "pending", shots: [] } },
    400,
  );
  log("ok 群里拒绝记录包");

  // ---- 重要 / 紧急 + 话题回复：字段跟着消息走；紧急让免打扰的会话也带 urgent。 ----
  await post(PB, "/threads/patch", { peer: gid, muted: true });
  const loud = await post(PA, "/send", { peer: gid, text: "今天上线", priority: "urgent" });
  await until("B 收到紧急消息", async () => (await msgs(PB, gid)).find((e) => e.id === loud.id)?.priority === "urgent");
  await until("B 的会话行带 urgent", async () => (await thread(PB, gid))?.urgent === true);
  const topicReply = await post(PB, "/send", { peer: gid, text: "几点？", topic: loud.id });
  await until(
    "A 收到话题回复",
    async () => (await msgs(PA, gid)).find((e) => e.id === topicReply.id)?.topic === loud.id,
  );
  await post(PA, "/send", { peer: gid, text: "x", topic: "no-such-topic-0000" }, 400);
  const at = await post(PC, "/send", { peer: gid, text: "@乙 看一下" });
  await until("B 的会话行带 mention", async () => (await thread(PB, gid))?.mention === true && at.id);
  log("ok 紧急 / 话题 / @ 标记");

  // ---- 已读回执：B、C 读到 A 的消息，A 的气泡上 readBy 有他们；1:1 同理。 ----
  const readMe = await post(PA, "/send", { peer: gid, text: "谁看了？" });
  await until("B 收到", async () => (await msgs(PB, gid)).some((e) => e.id === readMe.id));
  await post(PB, "/threads/read", { peer: gid, at: readMe.at, id: readMe.id });
  await until("A 看到 B 已读", async () => (await msgs(PA, gid)).find((e) => e.id === readMe.id)?.readBy?.includes(b));
  if ((await msgs(PA, gid)).find((e) => e.id === readMe.id)?.readBy?.includes(c)) throw new Error("C 还没读");
  await until("C 收到", async () => (await msgs(PC, gid)).some((e) => e.id === readMe.id));
  await post(PC, "/threads/read", { peer: gid, at: readMe.at, id: readMe.id });
  await until(
    "A 看到 B、C 都已读",
    async () => (await msgs(PA, gid)).find((e) => e.id === readMe.id)?.readBy?.length === 2,
  );
  // 旧水位不会把新的盖回去：更早的消息也算已读。
  if (!(await msgs(PA, gid)).find((e) => e.id === afterLeave.id)?.readBy?.includes(b))
    throw new Error("更早的消息也应算 B 已读");
  const dm = await post(PA, "/send", { peer: c, text: "私聊已读吗" });
  await until("C 收到私聊", async () => (await msgs(PC, a)).some((e) => e.id === dm.id));
  await post(PC, "/threads/read", { peer: a, at: dm.at, id: dm.id });
  await until("A 看到私聊已读", async () => (await msgs(PA, c)).find((e) => e.id === dm.id)?.readBy?.includes(c));
  log("ok 已读回执");
} catch (err) {
  failed = err;
}

if (failed) {
  console.error("FAIL", failed?.stack ?? failed);
  process.exit(1);
}
log("全部通过");
process.exit(0);
