/**
 * SSH MCP 端点（`bridge/src/ssh-mcp.ts`）+ 审批分类（`bridge/ext/approval-gate.ts` 的 sshGateDecision）。
 *
 * 钉住：
 * - 登记进 pi 全局 mcp.json：服务名 ssh、url 带 /mcp/ssh?t=、exposure deferred、首次默认 enabled:false；
 *   再次登记保留用户开关（enabled:true 不被改回 false）；名字被别人的条目占着就不动文件；
 * - 只认本机回环 + token；initialize / tools/list / tools/call 全套；工具集包含列服务器、动作、执行命令、
 *   读写文件、上传、下载；回包不含密码；
 * - 审批三档：readonly 只放行只读工具；strict 对非只读一律 ask；ask 模式安全命令 allow、危险命令 ask、
 *   写远程文件 ask；auto 全放行。
 *
 * Run: node --experimental-strip-types --test bridge/tests/ssh-mcp-unit.mjs
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ssh-mcp-state-"));
const agentRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ssh-mcp-agent-"));
process.env.PI_WEB_STATE = stateRoot;
process.env.PI_AGENT_DIR = agentRoot;

const MCP = await import("../src/ssh-mcp.ts");
const GATE = await import("../ext/approval-gate.ts");

const mcpJson = path.join(agentRoot, "mcp.json");
const readMcp = () => JSON.parse(fs.readFileSync(mcpJson, "utf8"));

test("registerSshMcp：首次登记默认 enabled:false，保留别的 MCP，写 deferred 与 description", () => {
  fs.writeFileSync(
    mcpJson,
    JSON.stringify({ mcpServers: { other: { url: "http://127.0.0.1:1/mcp/other" } } }, null, 2),
  );
  assert.equal(MCP.registerSshMcp(7864), true);
  const cfg = readMcp();
  assert.equal(cfg.mcpServers.other.url, "http://127.0.0.1:1/mcp/other");
  const e = cfg.mcpServers.ssh;
  assert.ok(e.url.startsWith("http://127.0.0.1:7864/mcp/ssh?t="));
  assert.equal(e.exposure, "deferred");
  assert.equal(e.enabled, false);
  assert.match(e.description, /SSH/);
});

test("registerSshMcp：用户打开 enabled 后再次登记不被改回默认关", () => {
  const cfg = readMcp();
  cfg.mcpServers.ssh.enabled = true;
  fs.writeFileSync(mcpJson, JSON.stringify(cfg, null, 2));
  assert.equal(MCP.registerSshMcp(7865), true);
  const after = readMcp();
  assert.equal(after.mcpServers.ssh.enabled, true);
  assert.ok(after.mcpServers.ssh.url.includes(":7865/mcp/ssh"));
});

test("registerSshMcp：ssh 名字被别的端点占了就不动文件", () => {
  const cfg = readMcp();
  cfg.mcpServers.ssh = { url: "http://elsewhere/mcp" };
  fs.writeFileSync(mcpJson, JSON.stringify(cfg, null, 2));
  assert.equal(MCP.registerSshMcp(7864), false);
  assert.equal(readMcp().mcpServers.ssh.url, "http://elsewhere/mcp");
  // 去掉占位条目，给后面的 serve 测试留一个正常的 ssh 条目
  delete cfg.mcpServers.ssh;
  fs.writeFileSync(mcpJson, JSON.stringify(cfg, null, 2));
  assert.equal(MCP.registerSshMcp(7864), true);
});

function fakeRunner() {
  const calls = [];
  const files = new Map();
  const runner = {
    async exec(server, _creds, cmd) {
      calls.push({ kind: "exec", server: server.id, cmd });
      if (cmd.includes("stat -c '%s|%Y'"))
        return { output: cmd.includes("conflict") ? "3|999" : "5|1234", exitCode: 0 };
      if (cmd.startsWith("base64 -w0")) return { output: Buffer.from("Hello").toString("base64"), exitCode: 0 };
      return { output: "cmd-output", exitCode: 0 };
    },
    async scp(direction, server, _creds, local, remote) {
      calls.push({ kind: "scp", direction, server: server.id, local, remote });
      if (direction === "upload") files.set(remote, fs.readFileSync(local));
      else fs.writeFileSync(local, Buffer.from("hello-bytes"));
    },
  };
  return { runner, calls, files };
}

let fake = fakeRunner();
const ctx = { runner: fake.runner };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (await MCP.serveSshMcp(req, res, url, loopback, ctx)) return;
  res.writeHead(404);
  res.end();
});
let loopback = true;
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const urlObj = new URL(MCP.sshMcpUrl(port));
const token = urlObj.searchParams.get("t");
const mcpUrl = `http://127.0.0.1:${port}/mcp/ssh?t=${token}`;
after(() => {
  server.close();
  fs.rmSync(stateRoot, { recursive: true, force: true });
  fs.rmSync(agentRoot, { recursive: true, force: true });
});

async function rpc(method, params, body) {
  const msg = body ?? { jsonrpc: "2.0", id: 1, method, params };
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify(msg),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* ignore */
  }
  return { status: res.status, json, text };
}

async function callTool(name, args) {
  const r = await rpc("tools/call", { name, arguments: args });
  assert.equal(r.status, 200);
  const result = r.json.result;
  return { result, text: result?.content?.[0]?.text ?? "" };
}

test("端点鉴权：非回环 403、token 不对 403、GET 405、DELETE 204", async () => {
  loopback = false;
  try {
    const r1 = await rpc("initialize");
    assert.equal(r1.status, 403);
  } finally {
    loopback = true;
  }
  const bad = await fetch(`http://127.0.0.1:${port}/mcp/ssh?t=wrong`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(bad.status, 403);
  const get = await fetch(mcpUrl);
  assert.equal(get.status, 405);
  const del = await fetch(mcpUrl, { method: "DELETE" });
  assert.equal(del.status, 204);
});

test("initialize / tools/list：工具集齐全", async () => {
  const init = await rpc("initialize");
  assert.equal(init.json.result.protocolVersion, "2025-06-18");
  const list = await rpc("tools/list");
  const names = list.json.result.tools.map((t) => t.name);
  for (const n of [
    "ssh_servers",
    "ssh_action",
    "ssh_exec",
    "ssh_read_file",
    "ssh_write_file",
    "ssh_upload",
    "ssh_download",
  ]) {
    assert.ok(names.includes(n), n);
  }
});

test("tools/call ssh_servers / ssh_exec / ssh_action / ssh_read_file / ssh_write_file / ssh_upload / ssh_download", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;
  const servers = await callTool("ssh_servers", {});
  assert.deepEqual(
    JSON.parse(servers.text).servers.map((s) => s.id),
    ["ai-33", "ai-73", "ai-192"],
  );
  assert.equal(servers.text.includes("password"), false);

  const exec = await callTool("ssh_exec", { serverId: "ai-33", command: "df -h" });
  assert.equal(exec.result.isError, undefined);
  assert.ok(exec.text.includes("cmd-output"));
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd === "df -h" && c.server === "ai-33"));

  const action = await callTool("ssh_action", { serverId: "ai-33", actionId: "disk" });
  assert.ok(action.text.includes("df -h"));
  const badAction = await callTool("ssh_action", { serverId: "ai-33", actionId: "nope" });
  assert.equal(badAction.result.isError, true);

  const read = await callTool("ssh_read_file", { serverId: "ai-33", path: "/root/a.txt" });
  assert.equal(JSON.parse(read.text).content, "Hello");
  const badRead = await callTool("ssh_read_file", { serverId: "ai-33", path: "/root/big" });
  assert.equal(badRead.result.isError, undefined);

  const conflict = await callTool("ssh_write_file", {
    serverId: "ai-33",
    path: "/root/conflict.txt",
    content: "x",
    baseMtime: 111,
  });
  assert.equal(JSON.parse(conflict.text).code, "conflict");
  const write = await callTool("ssh_write_file", {
    serverId: "ai-33",
    path: "/root/a.txt",
    content: "new",
    baseMtime: 1234,
  });
  assert.equal(JSON.parse(write.text).ok, true);
  assert.equal(Buffer.from(fake.files.get("/root/a.txt")).toString(), "new");

  const up = await callTool("ssh_upload", {
    serverId: "ai-33",
    path: "/root/up.bin",
    contentBase64: Buffer.from("hi").toString("base64"),
  });
  assert.equal(JSON.parse(up.text).ok, true);
  assert.equal(Buffer.from(fake.files.get("/root/up.bin")).toString(), "hi");

  const down = await callTool("ssh_download", { serverId: "ai-33", path: "/root/anything.bin" });
  assert.equal(Buffer.from(JSON.parse(down.text).contentBase64, "base64").toString(), "hello-bytes");
});

test("approval-gate：mcp__ssh__* 三种模式与危险命令判定", () => {
  // readonly：只读工具放行，其余拦
  assert.equal(GATE.sshGateDecision("readonly", "mcp__ssh__ssh_servers", {}), "allow");
  assert.equal(GATE.sshGateDecision("readonly", "mcp__ssh__ssh_read_file", { serverId: "ai-33", path: "/a" }), "allow");
  assert.equal(GATE.sshGateDecision("readonly", "mcp__ssh__ssh_download", { serverId: "ai-33", path: "/a" }), "allow");
  assert.equal(GATE.sshGateDecision("readonly", "mcp__ssh__ssh_exec", { serverId: "ai-33", command: "ls" }), "block");
  assert.equal(
    GATE.sshGateDecision("readonly", "mcp__ssh__ssh_write_file", { serverId: "ai-33", path: "/a", content: "x" }),
    "block",
  );

  // strict：非只读一律要审批
  assert.equal(GATE.sshGateDecision("strict", "mcp__ssh__ssh_servers", {}), "allow");
  assert.equal(GATE.sshGateDecision("strict", "mcp__ssh__ssh_exec", { serverId: "ai-33", command: "ls" }), "ask");
  assert.equal(GATE.sshGateDecision("strict", "mcp__ssh__ssh_action", { serverId: "ai-33", actionId: "disk" }), "ask");

  // ask（默认）：安全命令放行，危险命令 / 写远程文件要审批
  assert.equal(
    GATE.sshGateDecision("ask", "mcp__ssh__ssh_exec", { serverId: "ai-33", command: "ls -la /root" }),
    "allow",
  );
  assert.equal(
    GATE.sshGateDecision("ask", "mcp__ssh__ssh_exec", { serverId: "ai-33", command: "rm -rf /root/x" }),
    "ask",
  );
  assert.equal(
    GATE.sshGateDecision("ask", "mcp__ssh__ssh_exec", { serverId: "ai-33", command: "sudo systemctl restart nginx" }),
    "ask",
  );
  assert.equal(GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", actionId: "disk" }), "allow");
  assert.equal(
    GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", command: "rm -rf /tmp/x" }),
    "ask",
  );
  assert.equal(
    GATE.sshGateDecision("ask", "mcp__ssh__ssh_write_file", { serverId: "ai-33", path: "/a", content: "x" }),
    "ask",
  );
  assert.equal(
    GATE.sshGateDecision("ask", "mcp__ssh__ssh_upload", { serverId: "ai-33", path: "/a", contentBase64: "" }),
    "ask",
  );
  assert.equal(GATE.sshGateDecision("ask", "mcp__ssh__ssh_read_file", { serverId: "ai-33", path: "/a" }), "allow");

  // auto：全部放行
  assert.equal(GATE.sshGateDecision("auto", "mcp__ssh__ssh_exec", { serverId: "ai-33", command: "rm -rf /" }), "allow");
});
