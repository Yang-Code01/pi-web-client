/**
 * SSH MCP 端点（`bridge/src/ssh-mcp.ts`）+ 审批分类（`bridge/ext/approval-gate.ts` 的 sshGateDecision）。
 *
 * 钉住：
 * - 登记进 pi 全局 mcp.json：服务名 ssh、url 带 /mcp/ssh?t=、exposure deferred、首次默认 enabled:false；
 *   再次登记保留用户开关（enabled:true 不被改回 false）；名字被别人的条目占着就不动文件；
 * - 只认本机回环 + token；initialize / tools/list / tools/call 全套；21 个工具（服务器与自定义命令增删改、
 *   动作、任意命令、仪表盘、监视、操作记录、目录/盘符、读写传下、建目录改名删权限）；回包不含密码；
 * - 文件操作非零退出码报错；上传 64MB 上限在 sshUploadFile 内部也拦；写文件冲突回 isError + conflict；
 * - 审批：readonly 只放行只读工具；strict 对非只读一律 ask；ask 模式安全命令 allow、危险命令 ask、
 *   写远程文件 / 新配置类工具 ask；auto 全放行；ssh_action 带 commandId 时先解开保存的命令，
 *   勾了确认或危险命一律 ask，解不开 fail-closed，不能被额外 `command` 字段短路。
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
const SSH = await import("../src/ssh.ts");
const STORE = await import("../src/ssh-store.ts");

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
    async probe() {
      calls.push({ kind: "probe", server: server.id });
      return "linux";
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
    "ssh_dashboard",
    "ssh_monitor",
    "ssh_activity",
    "ssh_list_files",
    "ssh_list_drives",
    "ssh_read_file",
    "ssh_write_file",
    "ssh_upload",
    "ssh_download",
    "ssh_mkdir",
    "ssh_rename",
    "ssh_delete_file",
    "ssh_chmod",
    "ssh_save_command",
    "ssh_delete_command",
    "ssh_save_server",
    "ssh_delete_server",
    "ssh_detect_os",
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
  assert.equal(conflict.result.isError, true);
  assert.equal(JSON.parse(conflict.text).code, "conflict");
  assert.equal(JSON.parse(conflict.text).mtime, 999);
  assert.equal(fake.files.has("/root/conflict.txt"), false);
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

  const acts = await callTool("ssh_activity", { serverId: "ai-33" });
  assert.ok(JSON.parse(acts.text).entries.some((e) => e.tool === "ssh_write_file" && e.ok === false));
});

test("tools/call：文件操作非零退出码报错；上传 64MB 上限；写死的 AI 服务器不能被 ssh_save_server 改", async () => {
  fake = fakeRunner();
  ctx.runner = {
    ...fake.runner,
    exec: async (srv, creds, cmd) => {
      if (cmd.startsWith("mv -- ")) return { output: "mv: cannot move", exitCode: 1 };
      return fake.runner.exec(srv, creds, cmd);
    },
  };
  const renamed = await callTool("ssh_rename", { serverId: "ai-33", from: "/tmp/a", to: "/tmp/b" });
  assert.equal(renamed.result.isError, true);
  assert.match(renamed.text, /重命名失败/);

  const srv = STORE.getSshServer("ai-33");
  const big = Buffer.alloc(64 * 1024 * 1024 + 1);
  await assert.rejects(
    () => SSH.sshUploadFile(srv, { publicReq: false, runner: fake.runner }, "/root/big.bin", big),
    /太大/,
  );

  const modAi = await callTool("ssh_save_server", { serverId: "ai-33", host: "10.0.0.1", user: "root" });
  assert.equal(modAi.result.isError, true);
});

test("tools/call 新工具：目录 / 盘符 / 仪表盘 / 建目录改名删权限 / 配置 / 记录", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;

  const ls = await callTool("ssh_list_files", { serverId: "ai-33", path: "/root" });
  assert.equal(JSON.parse(ls.text).path, "/root");
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd.includes("/root")));

  const drives = await callTool("ssh_list_drives", { serverId: "ai-33" });
  assert.ok(Array.isArray(JSON.parse(drives.text).drives));

  const dash = await callTool("ssh_dashboard", { serverId: "ai-33" });
  const data = JSON.parse(dash.text);
  assert.ok(data.overview && Array.isArray(data.disks) && data.mem);

  await callTool("ssh_mkdir", { serverId: "ai-33", path: "/tmp/dir" });
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd.includes("mkdir -p") && c.cmd.includes("/tmp/dir")));
  await callTool("ssh_rename", { serverId: "ai-33", from: "/tmp/a", to: "/tmp/b" });
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd.startsWith("mv -- ")));
  await callTool("ssh_delete_file", { serverId: "ai-33", path: "/tmp/b" });
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd.startsWith("rm -rf -- ")));
  await callTool("ssh_chmod", { serverId: "ai-33", path: "/tmp/c", mode: "644" });
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd.includes("chmod 644")));
  const badMode = await callTool("ssh_chmod", { serverId: "ai-33", path: "/tmp/c", mode: "x" });
  assert.equal(badMode.result.isError, true);

  const saved = await callTool("ssh_save_command", {
    serverId: "ai-33",
    label: "看日志",
    cmd: "tail -n 20 /var/log/syslog",
    confirm: false,
  });
  const cmd = JSON.parse(saved.text).command;
  assert.equal(cmd.confirm, false);
  const ran = await callTool("ssh_action", { serverId: "ai-33", commandId: cmd.id });
  assert.ok(ran.text.includes("cmd-output"));
  await callTool("ssh_delete_command", { serverId: "ai-33", commandId: cmd.id });
  assert.equal(
    JSON.parse((await callTool("ssh_servers", {})).text).servers.find((s) => s.id === "ai-33").commands.length,
    0,
  );

  const acts = await callTool("ssh_activity", { serverId: "ai-33" });
  assert.ok(JSON.parse(acts.text).entries.some((e) => e.tool === "ssh_exec"));

  const made = await callTool("ssh_save_server", {
    host: "10.0.0.9",
    user: "bob",
    port: 2222,
    password: "p@ss",
    sudoPassword: "s3cret",
  });
  const newSrv = JSON.parse(made.text).server;
  assert.ok(newSrv.id);
  assert.equal(made.text.includes("p@ss") || made.text.includes("s3cret"), false);
  const newActs = await callTool("ssh_activity", { serverId: newSrv.id });
  assert.ok(JSON.parse(newActs.text).entries.length > 0);
  assert.equal(newActs.text.includes("p@ss") || newActs.text.includes("s3cret"), false);
  const det = await callTool("ssh_detect_os", { serverId: newSrv.id });
  assert.equal(JSON.parse(det.text).os, "linux");
  await callTool("ssh_delete_server", { serverId: newSrv.id });
  assert.equal(JSON.parse((await callTool("ssh_servers", {})).text).servers.length, 3);
  const rmFixed = await callTool("ssh_delete_server", { serverId: "ai-33" });
  assert.equal(rmFixed.result.isError, true);
});

test("tools/call ssh_monitor：临时启动取第一轮后停下，只带请求的那台，日志按行截断", async () => {
  let running = false;
  const state = {
    id: "ai-33",
    label: "172.28.1.33",
    host: "172.28.1.33",
    user: "root",
    status: "init",
    err: "",
    last: 0,
    gpus: [],
    procs: [],
    load: null,
    gpu_err: "",
    log_err: "",
    model: null,
    sys: null,
    sys_static: null,
    hist: [],
    logs: [],
  };
  ctx.monitor = {
    get running() {
      return running;
    },
    start() {
      running = true;
      state.status = "up";
      state.logs = [
        [1, "one"],
        [2, "two"],
        [3, "three"],
      ];
    },
    stop() {
      running = false;
    },
    snapshot() {
      return { now: 1, interval: 5, servers: [state] };
    },
  };
  const mon = await callTool("ssh_monitor", { serverId: "ai-33", logs: 1 });
  const snap = JSON.parse(mon.text);
  assert.equal(snap.servers.length, 1);
  assert.equal(snap.servers[0].status, "up");
  assert.deepEqual(snap.servers[0].logs, [[3, "three"]]);
  assert.equal(running, false);
  const bad = await callTool("ssh_monitor", { serverId: "ai-73" });
  assert.equal(bad.result.isError, true);
  delete ctx.monitor;
});

test("approval-gate：新工具的分类与 commandId 解开", () => {
  // 只读工具在 readonly 下放行，新配置类工具全部拦
  for (const name of ["ssh_list_files", "ssh_list_drives", "ssh_dashboard", "ssh_monitor", "ssh_activity"]) {
    assert.equal(GATE.sshGateDecision("readonly", `mcp__ssh__${name}`, {}), "allow", name);
  }
  for (const name of [
    "ssh_mkdir",
    "ssh_rename",
    "ssh_delete_file",
    "ssh_chmod",
    "ssh_save_command",
    "ssh_delete_command",
    "ssh_save_server",
    "ssh_delete_server",
    "ssh_detect_os",
  ]) {
    assert.equal(GATE.sshGateDecision("readonly", `mcp__ssh__${name}`, {}), "block", name);
    assert.equal(GATE.sshGateDecision("strict", `mcp__ssh__${name}`, {}), "ask", name);
    assert.equal(GATE.sshGateDecision("ask", `mcp__ssh__${name}`, {}), "ask", name);
  }
  assert.equal(GATE.sshGateDecision("ask", "mcp__ssh__ssh_dashboard", { serverId: "ai-33" }), "allow");
  assert.equal(GATE.sshGateDecision("ask", "mcp__ssh__ssh_monitor", { serverId: "ai-33" }), "allow");
  assert.equal(
    GATE.sshGateDecision("ask", "mcp__ssh__ssh_save_server", { host: "h", user: "u", password: "p" }),
    "ask",
  );
});

test("approval-gate：自定义命令 commandId 解开成正文与 confirm 标记", () => {
  const file = path.join(stateRoot, "ssh", "commands.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      commands: {
        "ai-33": [
          { id: "c-safe", label: "看目录", cmd: "ls -la", confirm: false },
          { id: "c-confirm", label: "重启", cmd: "ls -la", confirm: true },
          { id: "c-danger", label: "清掉", cmd: "rm -rf /tmp/x", confirm: false },
        ],
      },
    }),
  );
  const prev = process.env.PI_WEB_ALLOW_FILE;
  process.env.PI_WEB_ALLOW_FILE = path.join(stateRoot, "allow", "test.json");
  try {
    assert.equal(
      GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", commandId: "c-safe" }),
      "allow",
    );
    assert.equal(
      GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", commandId: "c-confirm" }),
      "ask",
    );
    assert.equal(
      GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", commandId: "c-danger" }),
      "ask",
    );
    // 解不开（表里没有 / 文件不在）按有风险处理，不能静默放行
    assert.equal(GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", commandId: "nope" }), "ask");
    // 额外的 command 字段不能把 commandId 短路（ssh_action 执行的是保存的命令，不是 command）
    assert.equal(
      GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", commandId: "c-danger", command: "ls" }),
      "ask",
    );
    assert.equal(
      GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", commandId: "c-confirm", command: "ls" }),
      "ask",
    );
    assert.equal(
      GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", commandId: "c-safe", command: "ls" }),
      "allow",
    );
    assert.equal(
      GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-73", commandId: "c-safe" }),
      "ask",
    );
    delete process.env.PI_WEB_ALLOW_FILE;
    assert.equal(
      GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", commandId: "c-safe" }),
      "ask",
    );
    // 内置动作不受影响
    assert.equal(GATE.sshGateDecision("ask", "mcp__ssh__ssh_action", { serverId: "ai-33", actionId: "disk" }), "allow");
  } finally {
    if (prev === undefined) delete process.env.PI_WEB_ALLOW_FILE;
    else process.env.PI_WEB_ALLOW_FILE = prev;
  }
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
