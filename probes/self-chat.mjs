/**
 * 内网通「自己」（D-H 自己）：会话 id 就是本机 nodeId，**只在本机落历史，一条也不投网络**。
 *
 * 为什么不能走网络：discovery 会丢掉自己的包，所以我既不在在线表里，也不会被收件方的
 * `verifySource` 认出来 —— 自投会 409「还没学到你」，然后被 outbox 无限重投。这条探针起一份
 * **真 peer**（临时 `PI_PEER_STATE` + 空闲端口 + 一个没人监听的多播组），只走它的回环 HTTP：
 *
 *   1. `/contacts` 第一条就是「自己」：nodeId = `/status` 的 nodeId，好友、永远在线；
 *   2. `/threads` 有「自己」的会话行；一条消息都没发过时也在（http 里合成的常驻行）；
 *   3. `POST /send` 给自己 → 历史里一条 from 我 / to 我；会话行变成那句话，未读仍是 0；
 *   4. `/files/send` 给自己 → 复制进 `out/`，**原文件删掉后 `/files` 还能取到同样的字节**；
 *   5. `/send/mixed` 给自己 → 附件同样复制 + 混合消息一条（对方能力声明那道门不拦自己）；
 *   6. `/note` 给自己 → 记录包一条；
 *   7. `/tools/find` 里没有自己（给 agent 的那条口子不加人）；
 *   8. 重启 peer（同一份 state）→ 会话行与历史都在，**条数一模一样**（没有自投重试把消息投重）。
 *
 * Run: npm --prefix peer run build && node probes/self-chat.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import dgram from "node:dgram";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";

const ENTRY = path.join(REPO, "peer/dist/index.js");
if (!fs.existsSync(ENTRY)) {
  console.error("peer/dist/index.js 不存在：先 npm --prefix peer run build");
  process.exit(2);
}

const ROOT = path.join(REPO, ".scratch/self-chat-probe");
const STATE = path.join(ROOT, "state");
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(STATE, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let step = 0;
const ok = (title, detail = "") => log(`  ${++step}. ✅ ${title}${detail ? ` —— ${detail}` : ""}`);

/** 空闲端口：先真绑一次再放掉（Windows 上只看 listen 会撞别人）。 */
const freeTcp = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

const freeUdp = () =>
  new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    sock.once("error", () => resolve(null));
    sock.bind(0, "127.0.0.1", () => {
      const { port } = sock.address();
      sock.close(() => resolve(port));
    });
  });

const PORT = await freeTcp();
const ANNOUNCE = (await freeUdp()) ?? 0;

/** 探针的「另一台机器」：一个谁也不会监听的多播组，免得真显示在别人的「附近的人」里。 */
const GROUP = "239.255.199.98";

// 隐身 + 固定昵称：不写这一步的话，昵称跟在跑的那份 peer 抢默认值，重启后名字会变（第 8 步要的是同一份）。
fs.writeFileSync(path.join(STATE, "config.json"), JSON.stringify({ hidden: true, nickname: "自聊探针" }, null, 2));

const BASE = `http://127.0.0.1:${PORT}`;
let child = null;
const errors = [];

function start() {
  const proc = spawn(process.execPath, [ENTRY], {
    env: {
      ...process.env,
      PI_PEER_STATE: STATE,
      PI_PEER_PORT: String(PORT),
      PI_PEER_BIND: "127.0.0.1",
      PI_PEER_NICKNAME: "自聊探针",
      PI_PEER_GROUP: GROUP,
      ...(ANNOUNCE ? { PI_PEER_ANNOUNCE_PORT: String(ANNOUNCE) } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (chunk) => {
    const text = chunk.toString();
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      if (/还没学到你|不在线|outbox|ECONN|EADDR/.test(line)) errors.push(line.trim());
    }
  };
  proc.stdout.on("data", keep);
  proc.stderr.on("data", keep);
  child = proc;
}

async function api(method, url, body) {
  const res = await fetch(`${BASE}${url}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  if (!res.ok) throw new Error(`${method} ${url} → HTTP ${res.status} ${text.slice(0, 200)}`);
  return parsed;
}

async function waitUp(ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const status = await api("GET", "/status");
      if (status.ok) return status;
    } catch {
      /* 还没起来 */
    }
    await sleep(150);
  }
  throw new Error(`peer 没在 ${ms}ms 内起来（端口 ${PORT}）`);
}

function stop() {
  if (!child) return Promise.resolve();
  const proc = child;
  child = null;
  return new Promise((resolve) => {
    proc.once("exit", resolve);
    proc.kill();
    setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* 已经没了 */
      }
      resolve();
    }, 3000);
  });
}

const inbox = path.join(ROOT, "src-files");
fs.mkdirSync(inbox, { recursive: true });

try {
  start();
  const status = await waitUp();
  const me = status.nodeId;
  assert.equal(status.nickname, "自聊探针", "昵称要来自自己那份 config.json");
  log(`peer 起来了：${me} @ ${PORT}`);

  // 1. 通讯录第一条：自己
  const contacts = await api("GET", "/contacts");
  const self = contacts.contacts[0];
  assert.ok(self, "/contacts 里要有自己");
  assert.equal(self.nodeId, me, "「自己」的 nodeId 就是本机 nodeId");
  assert.equal(self.friend, true);
  assert.equal(self.online, true, "自己永远在线");
  assert.equal(self.hostname, status.hostname);
  const dup = contacts.contacts.filter((c) => c.nodeId === me);
  assert.equal(dup.length, 1, "自己只能出现一次（不许再混进好友列表）");
  ok("/contacts 第一条是自己，且只出现一次", `nickname=${self.nickname} hostname=${self.hostname}`);

  // 2. 会话列表：一条消息都没有时也有这一行
  let threads = (await api("GET", "/threads")).threads;
  let selfThread = threads.find((t) => t.nodeId === me);
  assert.ok(selfThread, "/threads 里要有「自己」那行（空会话也要常驻）");
  assert.equal(selfThread.last, null, "还没发过东西时 last 是空的");
  assert.equal(selfThread.unread, 0);
  assert.equal(threads[0].nodeId, me, "自己排第一（页面顶部分组）");
  ok("/threads 合成了一行空的「自己」会话，且排在最前");

  // 3. 发文字给自己
  const sent = await api("POST", "/send", { peer: me, text: "第一条：存一下" });
  assert.equal(sent.ok, true);
  let entries = (await api("GET", `/messages?peer=${me}`)).entries;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, "text");
  assert.equal(entries[0].text, "第一条：存一下");
  assert.equal(entries[0].from.nodeId, me);
  assert.deepEqual(entries[0].to, { kind: "node", id: me });
  threads = (await api("GET", "/threads")).threads;
  selfThread = threads.find((t) => t.nodeId === me);
  assert.equal(selfThread.last?.text, "第一条：存一下", "会话行跟着更新");
  assert.equal(selfThread.count, 1);
  assert.equal(selfThread.unread, 0, "自己发的不算未读");
  assert.equal(selfThread.lastMine, true);
  ok("POST /send 给自己：历史一条 from/to 都是我，会话行更新，未读 0");

  // 4. 发文件给自己：复制进 out/，原文件删了还能取
  const src = path.join(inbox, "给自己.txt");
  fs.writeFileSync(src, "self file bytes\n");
  const up = await api("POST", "/files/send", { peer: me, path: src, name: "给自己.txt" });
  assert.equal(up.ok, true);
  const meta = await api("GET", `/files/meta?id=${up.id}`);
  assert.ok(!path.resolve(meta.path).startsWith(path.resolve(inbox)), "存的是副本，不是原路径");
  assert.ok(
    path.resolve(meta.path).startsWith(path.resolve(path.join(STATE, "out"))),
    `副本要落在 out/ 里（实际 ${meta.path}）`,
  );
  entries = (await api("GET", `/messages?peer=${me}`)).entries;
  const card = entries.find((e) => e.kind === "file");
  assert.ok(card, "历史里要有那张文件卡片");
  assert.equal(card.file?.name, "给自己.txt");
  fs.rmSync(src);
  const bytes = Buffer.from(await (await fetch(`${BASE}/files?id=${up.id}`)).arrayBuffer());
  assert.equal(bytes.toString(), "self file bytes\n", "原文件删掉后副本仍然能下载");
  ok("发文件给自己：复制进 out/，原文件删掉后仍可下载");

  // 5. 混合消息给自己：附件同样复制（能力声明那道门不拦自己）
  const img = path.join(inbox, "给自己.png");
  // 1x1 的透明 PNG
  fs.writeFileSync(
    img,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const mixed = await api("POST", "/send/mixed", {
    peer: me,
    parts: [
      { kind: "text", text: "配一张图" },
      { kind: "file", path: img, name: "给自己.png" },
    ],
  });
  assert.equal(mixed.ok, true);
  entries = (await api("GET", `/messages?peer=${me}`)).entries;
  const mixedEntry = entries.find((e) => e.id === mixed.id);
  assert.ok(mixedEntry, "历史里要有这条混合消息");
  assert.equal(mixedEntry.kind, "mixed");
  const part = (mixedEntry.parts ?? []).find((p) => p.kind === "file");
  assert.ok(part, "混合消息里要有附件片段");
  const partMeta = await api("GET", `/files/meta?id=${part.fileId}`);
  assert.ok(path.resolve(partMeta.path).startsWith(path.resolve(path.join(STATE, "out"))), "混合附件也要圈在 out/ 里");
  ok("混合消息给自己：附件复制进 out/，历史一条 mixed");

  // 6. 记录包给自己
  const note = await api("POST", "/note", {
    peer: me,
    note: { title: "今天的活", body: "写完自聊", kind: "chore", status: "pending", shots: [] },
  });
  assert.equal(note.ok, true);
  entries = (await api("GET", `/messages?peer=${me}`)).entries;
  assert.equal(entries.find((e) => e.id === note.id)?.kind, "note");
  ok("记录包给自己：一条 note 落在历史里");

  // 7. 给 agent 的「找人」里没有自己
  const found = await api("GET", "/tools/find?q=");
  assert.ok(!(found.peers ?? []).some((p) => p.nodeId === me), "/tools/find 不该把自己列出来（agent 那条口子不加人）");
  ok("/tools/find 里没有自己");

  const before = entries.length;

  // 8. 重启：会话行与历史都在，条数不变（没有自投重试）
  await stop();
  await sleep(300);
  start();
  await waitUp();
  threads = (await api("GET", "/threads")).threads;
  selfThread = threads.find((t) => t.nodeId === me);
  assert.ok(selfThread, "重启后「自己」那行还在");
  assert.equal(selfThread.count, 2, "文字 1 + 混合 1（文件卡片与记录包不算 count）");
  entries = (await api("GET", `/messages?peer=${me}`)).entries;
  assert.equal(entries.length, before, "重启后历史条数一模一样（没有重复投递）");
  ok("重启同一份 state：会话行与历史都在，条数不变", `${before} 条`);

  assert.deepEqual(errors, [], "日志里不该出现自投 / outbox 相关的报错");
  log("\n全部通过 ✅");
} catch (err) {
  console.error(`\n❌ 失败：${err.message}`);
  if (errors.length) console.error("peer 日志里的可疑行：\n" + errors.join("\n"));
  process.exitCode = 1;
} finally {
  await stop();
}
