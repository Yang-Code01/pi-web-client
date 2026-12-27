/**
 * 内网通 MCP 端点（`bridge/src/peer-mcp.ts`，D639）+ 真实隔离双 `peer` 实例端到端测试。
 *
 * 覆盖：
 * - 登记进全局 `mcp.json`：服务名 `peer`、`/mcp/peer?t=`、`exposure: "deferred"`、**默认开启**（无 enabled:false）；
 *   保留用户已关的开关；撞名不覆盖；未显式给 PI_AGENT_DIR 的隔离状态目录跳过登记；
 * - 回环 + token 鉴权；initialize / tools/list / tools/call 全套；23 颗工具（11 颗标 readOnlyHint）；
 * - 连真实双 `peer` 进程验证：精确 ID 护栏（拒昵称）、建群与 `via: "pi"` sys 灰条透传、
 *   发文字/文件/编辑/撤回、凭据硬拒发、只读更新组拒写、`peer_search`（编辑命中/撤回排除/缺失文件 exists:false）、
 *   非好友直发与「自己」自聊。
 *
 * Run: node --experimental-strip-types --test bridge/tests/peer-mcp-unit.mjs
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PEER_ENTRY = path.resolve(here, "..", "..", "peer", "dist", "index.js");
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-peer-mcp-"));
const stateRoot = path.join(ROOT, "web-state");
const agentRoot = path.join(ROOT, "agent");
const workDir = path.join(ROOT, "work");
fs.mkdirSync(stateRoot, { recursive: true });
fs.mkdirSync(agentRoot, { recursive: true });
fs.mkdirSync(workDir, { recursive: true });
process.env.PI_WEB_STATE = stateRoot;
process.env.PI_AGENT_DIR = agentRoot;

const MCP = await import("../src/peer-mcp.ts");
const { PEER_MCP_TOOLS } = await import("../src/peer-mcp-tools.ts");

const mcpJson = path.join(agentRoot, "mcp.json");
const readMcp = () => JSON.parse(fs.readFileSync(mcpJson, "utf8"));

test("registerPeerMcp：默认开启、deferred、保留用户开关、撞名不覆盖", () => {
  fs.writeFileSync(mcpJson, JSON.stringify({ mcpServers: { other: { url: "http://127.0.0.1:1/x" } } }, null, 2));
  assert.equal(MCP.registerPeerMcp(7864), true);
  const cfg = readMcp();
  assert.equal(cfg.mcpServers.other.url, "http://127.0.0.1:1/x");
  assert.ok(cfg.mcpServers.peer.url.startsWith("http://127.0.0.1:7864/mcp/peer?t="));
  assert.equal(cfg.mcpServers.peer.exposure, "deferred");
  assert.notEqual(cfg.mcpServers.peer.enabled, false);

  cfg.mcpServers.peer.enabled = false;
  fs.writeFileSync(mcpJson, JSON.stringify(cfg, null, 2));
  assert.equal(MCP.registerPeerMcp(7865), true);
  assert.equal(readMcp().mcpServers.peer.enabled, false);

  cfg.mcpServers.peer = { url: "http://elsewhere/mcp" };
  fs.writeFileSync(mcpJson, JSON.stringify(cfg, null, 2));
  assert.equal(MCP.registerPeerMcp(7864), false);
  assert.equal(readMcp().mcpServers.peer.url, "http://elsewhere/mcp");

  delete cfg.mcpServers.peer;
  fs.writeFileSync(mcpJson, JSON.stringify(cfg, null, 2));
  assert.equal(MCP.registerPeerMcp(7864), true);
});

test("registerPeerMcp：隔离 PI_WEB_STATE 且未指定 PI_AGENT_DIR 时跳过登记", () => {
  const saved = process.env.PI_AGENT_DIR;
  delete process.env.PI_AGENT_DIR;
  try {
    assert.equal(MCP.registerPeerMcp(7864), false);
  } finally {
    process.env.PI_AGENT_DIR = saved;
  }
});

const procs = [];
function startPeer(name, port, announce, nickname) {
  const child = spawn(process.execPath, [PEER_ENTRY], {
    env: {
      ...process.env,
      PI_PEER_STATE: path.join(ROOT, name),
      PI_PEER_PORT: String(port),
      PI_PEER_ANNOUNCE_PORT: String(announce),
      PI_PEER_NICKNAME: nickname,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  procs.push(child);
  return child;
}

async function waitPeer(port) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(1200) });
      if (r.ok) return await r.json();
    } catch {
      /* retrying */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`peer ${port} 启动超时`);
}

let loopback = true;
const PORT_A = 28965;
const PORT_B = 28966;
const ANN = 28967;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (await MCP.servePeerMcp(req, res, url, loopback, { peerPort: PORT_A })) return;
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const mcpPort = server.address().port;
const mcpUrl = MCP.peerMcpUrl(mcpPort);

after(async () => {
  server.close();
  await Promise.all(
    procs.map(
      (p) =>
        new Promise((resolve) => {
          if (p.exitCode !== null || p.killed) return resolve();
          const timer = setTimeout(() => {
            try {
              p.kill("SIGKILL");
            } catch {
              /* already gone */
            }
            resolve();
          }, 2000);
          p.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
          try {
            p.kill();
          } catch {
            clearTimeout(timer);
            resolve();
          }
        }),
    ),
  );
  fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function rpc(method, params, url = mcpUrl) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: res.status, body: await res.json() };
}

async function callTool(name, args = {}) {
  const { body } = await rpc("tools/call", { name, arguments: args });
  return body.result;
}

test("鉴权与 tools/list：拒绝非回环与错误 token，精确暴露 23 颗工具（11 颗只读）", async () => {
  loopback = false;
  assert.equal((await rpc("tools/list", {})).status, 403);
  loopback = true;
  assert.equal((await rpc("tools/list", {}, mcpUrl.replace(/t=[^&]+/, "t=bad"))).status, 403);

  const init = await rpc("initialize", {});
  assert.equal(init.status, 200);
  assert.equal(init.body.result.serverInfo.name, "pi-web-client-peer");

  const list = await rpc("tools/list", {});
  const tools = list.body.result.tools;
  assert.equal(tools.length, 23);
  assert.equal(PEER_MCP_TOOLS.length, 23);
  assert.equal(tools.filter((t) => t.annotations?.readOnlyHint === true).length, 11);
});

test("双 peer 端到端：护栏、via 透传、凭据硬拒发、只读更新组拒写、跨对话搜索", async () => {
  assert.ok(fs.existsSync(PEER_ENTRY), "先跑 npm run build:peer");
  startPeer("a", PORT_A, ANN, "甲");
  startPeer("b", PORT_B, ANN, "乙");
  const sa = await waitPeer(PORT_A);
  const sb = await waitPeer(PORT_B);

  // 确保互见
  await callTool("peer_discover_add", { addr: `127.0.0.1:${PORT_B}` });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const cur = await waitPeer(PORT_A);
    if (cur.online?.some((p) => p.nodeId === sb.nodeId)) break;
    await new Promise((r) => setTimeout(r, 200));
  }

  // 1. 精确 ID 护栏：拒昵称
  const nickSend = await callTool("peer_send", { peer: "乙", text: "你好" });
  assert.equal(nickSend.isError, true);

  // 2. 非好友直发（D300）+ 对端收到 via: "pi"
  const sent = await callTool("peer_send", { peer: sb.nodeId, text: "今年预算 终版" });
  assert.notEqual(sent.isError, true);
  assert.match(sent.content[0].text, /AI 代发/);
  const sentId = JSON.parse(sent.content[0].text.split("\n\n")[1]).id;

  // 3. 凭据硬拒发
  const envFile = path.join(workDir, ".env.local");
  fs.writeFileSync(envFile, "SECRET=1");
  const denied = await callTool("peer_send_file", { peer: sb.nodeId, path: envFile });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /凭据硬拒发/);

  // 4. 编辑消息 + 跨对话搜索只命中新词
  const edited = await callTool("peer_message_action", {
    action: "edit",
    peer: sb.nodeId,
    id: sentId,
    text: "Q4 预算 正式版",
  });
  assert.notEqual(edited.isError, true);
  const oldSearch = await callTool("peer_search", { q: "预算 终版" });
  assert.equal(JSON.parse(oldSearch.content[0].text.split("\n\n")[1]).total, 0);
  const newSearch = await callTool("peer_search", { q: "预算 正式" });
  assert.equal(JSON.parse(newSearch.content[0].text.split("\n\n")[1]).total, 1);

  // 5. 「自己」发文件并移走盘上文件，peer_search 明确返回 exists:false
  const report = path.join(workDir, "需求清单.txt");
  fs.writeFileSync(report, "demo");
  const selfSend = await callTool("peer_send_file", { peer: sa.nodeId, path: report });
  assert.notEqual(selfSend.isError, true);
  const selfFileId = JSON.parse(selfSend.content[0].text.split("\n\n")[1]).id;
  // self-files 复制进了 state/out，移走那份副本检验 exists:false
  const copyMeta = await callTool("peer_files", { id: selfFileId });
  const copyPath = JSON.parse(copyMeta.content[0].text.split("\n\n")[1]).path;
  fs.rmSync(copyPath, { force: true });
  const miss = await callTool("peer_search", { q: "需求清单" });
  const missHit = JSON.parse(miss.content[0].text.split("\n\n")[1]).hits[0];
  assert.equal(missHit.file.exists, false);

  // 6. 建群并确认 sys 灰条带 via: "pi"
  const grpRes = await callTool("peer_group_manage", { action: "create", name: "测试群", members: [sb.nodeId] });
  assert.notEqual(grpRes.isError, true);
  const gid = JSON.parse(grpRes.content[0].text.split("\n\n")[1]).group.id;
  const grpMsgs = await callTool("peer_messages", { peer: gid });
  const sysEntry = JSON.parse(grpMsgs.content[0].text.split("\n\n")[1]).entries.find((e) => e.kind === "sys");
  assert.equal(sysEntry.via, "pi");

  // 7. 只读更新组拒绝写入
  const updRes = await fetch(`http://127.0.0.1:${PORT_A}/groups`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "create", name: "公告组", members: [], announceOnly: true }),
  });
  const updId = (await updRes.json()).group.id;
  const updWrite = await callTool("peer_send", { peer: updId, text: "不应写入" });
  assert.equal(updWrite.isError, true);
  assert.match(updWrite.content[0].text, /只读更新组/);

  // 8. peer_friend rename / favorite 字段契约（name / on）及缺少 favorite 报错
  const badFav = await callTool("peer_friend", { action: "favorite", peer: sb.nodeId });
  assert.equal(badFav.isError, true);
  const fav = await callTool("peer_friend", { action: "favorite", peer: sb.nodeId, favorite: true });
  assert.notEqual(fav.isError, true);
  assert.equal(JSON.parse(fav.content[0].text.split("\n\n")[1]).contact.favorite, true);
  const ren = await callTool("peer_friend", { action: "rename", peer: sb.nodeId, nickname: "乙-备注" });
  assert.notEqual(ren.isError, true);
  assert.equal(JSON.parse(ren.content[0].text.split("\n\n")[1]).contact.nickname, "乙-备注");

  // 9. 相对路径凭据也必须硬拒发
  const relCred = await callTool("peer_send_file", { peer: sb.nodeId, path: ".env" });
  assert.equal(relCred.isError, true);
  assert.match(relCred.content[0].text, /凭据硬拒发/);

  // 10. 撤回消息独立记录 recalledVia: "pi"，且搜索不再露原文
  const rec = await callTool("peer_message_action", { action: "recall", peer: sb.nodeId, id: sentId });
  assert.notEqual(rec.isError, true);
  const afterRecMsgs = JSON.parse(
    (await callTool("peer_messages", { peer: sb.nodeId })).content[0].text.split("\n\n")[1],
  ).entries;
  const recalledEntry = afterRecMsgs.find((e) => e.id === sentId);
  assert.equal(recalledEntry.recalled, true);
  assert.equal(recalledEntry.recalledVia, "pi");
  assert.equal(
    JSON.parse((await callTool("peer_search", { q: "预算 正式" })).content[0].text.split("\n\n")[1]).total,
    0,
  );

  // 11. 删除不存在的表情与未知 thread_state action 必须报错
  const badSticker = await callTool("peer_sticker_manage", { action: "remove", id: "missing-id" });
  assert.equal(badSticker.isError, true);
  const badThreadAct = await callTool("peer_thread_state", { action: "bogus", peer: sb.nodeId });
  assert.equal(badThreadAct.isError, true);

  // 12. 离线发文件不误报 outbox 补投
  const offFile = await callTool("peer_send_file", { peer: "node-offline-9999", path: report });
  assert.notEqual(offFile.isError, true);
  assert.match(offFile.content[0].text, /不走 outbox/);
  assert.doesNotMatch(offFile.content[0].text, /已排队至 outbox/);
});
