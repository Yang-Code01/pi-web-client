/**
 * HTTP `/api/ssh*`（`bridge/src/ssh.ts`）：
 * 服务器 CRUD、公开动作/自定义命令执行、主机仪表盘、文件区（列目录/读/写/上传/下载/新建/改名/删除/改权限）、
 * 公网请求一律 403。执行器与 scp 用假 runner 注入，不碰真实服务器。
 *
 * Run: node --experimental-strip-types --test bridge/tests/ssh-http-unit.mjs
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-ssh-http-"));
process.env.PI_WEB_STATE = stateRoot;

const H = await import("../src/ssh.ts");

const LINUX_DASH = [
  "__OVERVIEW__",
  "web-prod-01",
  "Linux 5.15.0-105-generic",
  "Ubuntu 22.04.4 LTS",
  "up 23 days, 4 hours",
  "__DISK__",
  "Filesystem     1024-blocks     Used Available Capacity Mounted on",
  "/dev/sda2         102400000 61000000  33000000      62% /",
  "/dev/sdb1         500000000 318000000 150000000     65% /data",
  "__MEM__",
  "MemTotal:        8192000 kB",
  "MemFree:         1100000 kB",
  "MemAvailable:    4100000 kB",
  "SwapTotal:       2000000 kB",
  "SwapFree:        1940000 kB",
  "__PROC__",
  "USER PID %CPU %MEM COMMAND",
  "www-data 1842 12.4 4.8 nginx: worker process",
  "root 4210 6.1 2.2 python3 /opt/monitor/agent.py",
  "__SVC__",
  "nginx.service loaded active running A high performance web server",
  "ssh.service loaded active running OpenBSD Secure Shell server",
  "__PORT__",
  "tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:*",
  "tcp LISTEN 0 511 0.0.0.0:80 0.0.0.0:*",
  "__LOG__",
  "2025-12-18T10:22:11+0900 web-prod-01 nginx[1842]: GET /health 200",
  "2025-12-18T10:22:13+0900 web-prod-01 nginx[1842]: error: connect() failed",
].join("\n");

function fakeRunner() {
  const calls = [];
  const remoteFiles = new Map();
  const runner = {
    async exec(server, creds, cmd) {
      calls.push({ kind: "exec", server: server.id, cmd, creds });
      if (cmd.includes("__DISK__")) return { output: LINUX_DASH, exitCode: 0 };
      if (cmd.includes("stat -c '%s|%Y'")) {
        const p = cmd.includes("big.log")
          ? "99999999|1766000500"
          : cmd.includes("conflict")
            ? "3|2222"
            : "23|1766000500";
        return { output: p, exitCode: 0 };
      }
      if (cmd.startsWith("base64 -w0")) {
        const bytes = cmd.includes("bin.dat") ? Buffer.from([0x61, 0x00, 0x0a, 0x62]) : Buffer.from("Hello");
        return { output: bytes.toString("base64"), exitCode: 0 };
      }
      if (cmd.startsWith("df -h"))
        return { output: "Filesystem Size Used Avail Use% Mounted on\n/dev/sda2 98G 61G 33G 66% /", exitCode: 0 };
      if (cmd.startsWith("cd -- "))
        return { output: "app.log|f|1234|644|1766000100\nlogs|d|-|755|1766000000", exitCode: 0 };
      if (cmd.startsWith("hostnamectl")) return { output: "Static hostname: ai-host\n", exitCode: 0 };
      return { output: "", exitCode: 0 };
    },
    async scp(direction, server, creds, local, remote) {
      calls.push({ kind: "scp", direction, server: server.id, local, remote });
      if (direction === "upload") remoteFiles.set(remote, fs.readFileSync(local, "utf8"));
      else fs.writeFileSync(local, remoteFiles.get(remote) ?? "remote-data");
    },
  };
  return { runner, calls, remoteFiles };
}

let fake = fakeRunner();
const monitorCalls = [];
const ctx = {
  publicReq: false,
  runner: undefined,
  monitor: {
    start() {
      monitorCalls.push("start");
    },
    stop() {
      monitorCalls.push("stop");
    },
    snapshot() {
      return { now: 1, interval: 5, servers: [] };
    },
  },
};
ctx.runner = fake.runner;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (await H.handleSsh(req, res, url, ctx)) return;
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => {
  server.close();
  try {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

async function call(method, url, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    if (typeof body === "string" || Buffer.isBuffer(body)) init.body = body;
    else {
      init.body = JSON.stringify(body);
      init.headers["content-type"] = "application/json";
    }
  }
  const res = await fetch(base + url, init);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON（下载） */
  }
  return { status: res.status, text, json, headers: res.headers };
}

test("公网请求：所有 /api/ssh* 一律 403", async () => {
  const prev = ctx.publicReq;
  ctx.publicReq = true;
  try {
    for (const [m, u, b] of [
      ["GET", "/api/ssh/servers"],
      ["POST", "/api/ssh/servers", { host: "h", user: "u" }],
      ["POST", "/api/ssh/exec", { serverId: "ai-33", command: "id" }],
      ["GET", "/api/ssh/files?serverId=ai-33&path=/root"],
      ["POST", "/api/ssh/monitor", { on: true }],
    ]) {
      const r = await call(m, u, b);
      assert.equal(r.status, 403, `${m} ${u}`);
      assert.equal(r.json.code, "public_forbidden");
    }
  } finally {
    ctx.publicReq = prev;
  }
});

test("服务器 CRUD：列表含 3 台 AI；新增/删除；AI 服务器不可删", async () => {
  const list = await call("GET", "/api/ssh/servers");
  assert.equal(list.status, 200);
  assert.equal(list.json.ok, true);
  assert.deepEqual(
    list.json.servers.map((s) => s.id),
    ["ai-33", "ai-73", "ai-192"],
  );
  const added = await call("POST", "/api/ssh/servers", {
    host: "10.6.8.30",
    user: "ops",
    auth: "key",
    keyPath: "~/.ssh/id_ed25519",
  });
  assert.equal(added.status, 200);
  const id = added.json.server.id;
  assert.equal(added.json.server.host, "10.6.8.30");
  const afterAdd = await call("GET", "/api/ssh/servers");
  assert.equal(afterAdd.json.servers.length, 4);
  const del = await call("POST", "/api/ssh/servers/delete", { id });
  assert.equal(del.status, 200);
  const delAi = await call("POST", "/api/ssh/servers/delete", { id: "ai-33" });
  assert.equal(delAi.status, 400);
  assert.equal(delAi.json.code, "monitored");
});

test("exec：内置动作按 actionId 查命令；自定义命令直接跑；未知动作/服务器报错", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;
  const r = await call("POST", "/api/ssh/exec", { serverId: "ai-33", actionId: "disk" });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.label, "磁盘空间");
  assert.equal(r.json.cmd, "df -h");
  assert.match(r.json.output, /Filesystem/);
  assert.equal(r.json.exitCode, 0);
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd === "df -h" && c.server === "ai-33"));

  const custom = await call("POST", "/api/ssh/exec", { serverId: "ai-73", command: "ls -la /root" });
  assert.equal(custom.status, 200);
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd === "ls -la /root" && c.server === "ai-73"));

  const badAct = await call("POST", "/api/ssh/exec", { serverId: "ai-33", actionId: "nope" });
  assert.equal(badAct.status, 400);
  assert.equal(badAct.json.code, "invalid_action");
  const noSrv = await call("POST", "/api/ssh/exec", { serverId: "missing", command: "id" });
  assert.equal(noSrv.status, 404);
  assert.equal(noSrv.json.code, "not_found");
});

test("dashboard：解析 Linux 各段（概况/磁盘/内存/进程/服务/端口/日志）", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;
  const r = await call("GET", "/api/ssh/dashboard?serverId=ai-33");
  assert.equal(r.status, 200);
  const d = r.json.dashboard;
  assert.equal(d.overview.host, "web-prod-01");
  assert.equal(d.overview.os, "Ubuntu 22.04.4 LTS");
  assert.equal(d.disks[0].mount, "/");
  assert.ok(Math.abs(d.disks[0].pct - 62) < 1);
  assert.ok(d.mem.totalGb > 7 && d.mem.totalGb < 9);
  assert.equal(d.procs.length, 2);
  assert.equal(d.procs[0].user, "www-data");
  assert.equal(d.services[0].name, "nginx.service");
  assert.equal(d.ports[0].proto, "tcp");
  assert.equal(d.ports[0].addr, "0.0.0.0:22");
  assert.equal(d.logs.length, 2);
  assert.equal(d.logs[1].level, "error");
});

test("文件列表 / 读文件 / 超大只读", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;
  const list = await call("GET", "/api/ssh/files?serverId=ai-33&path=%2Froot");
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.json.entries.map((e) => e.name),
    ["logs", "app.log"],
  );
  assert.equal(list.json.entries[1].size, 1234);
  const read = await call("POST", "/api/ssh/file/read", { serverId: "ai-33", path: "/root/a.txt" });
  assert.equal(read.status, 200);
  assert.equal(read.json.ok, true);
  assert.equal(read.json.content, "Hello");
  assert.equal(read.json.mtime, 1766000500);
  const big = await call("POST", "/api/ssh/file/read", { serverId: "ai-33", path: "/root/big.log" });
  assert.equal(big.status, 413);
  assert.equal(big.json.code, "too_large");
  const bin = await call("POST", "/api/ssh/file/read", { serverId: "ai-33", path: "/root/bin.dat" });
  assert.equal(bin.status, 415);
  assert.equal(bin.json.code, "binary");
});

test("写文件：基准 mtime 不一致报 conflict（409），一致就 scp 上传", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;
  const conflict = await call("POST", "/api/ssh/file/write", {
    serverId: "ai-33",
    path: "/root/conflict.txt",
    content: "new content",
    baseMtime: 1111,
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.code, "conflict");
  assert.equal(conflict.json.mtime, 2222);
  assert.equal(
    fake.calls.some((c) => c.kind === "scp"),
    false,
  );

  const ok = await call("POST", "/api/ssh/file/write", {
    serverId: "ai-33",
    path: "/root/a.txt",
    content: "new content",
    baseMtime: 1766000500,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(fake.remoteFiles.get("/root/a.txt"), "new content");
});

test("mkdir / rename / delete / chmod 走 shell 命令；非法 chmod 拒绝", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;
  const mk = await call("POST", "/api/ssh/file/mkdir", { serverId: "ai-33", path: "/root/newdir" });
  assert.equal(mk.status, 200);
  assert.ok(
    fake.calls.some((c) => c.kind === "exec" && c.cmd.includes("mkdir -p --") && c.cmd.includes("/root/newdir")),
  );
  const mv = await call("POST", "/api/ssh/file/rename", { serverId: "ai-33", from: "/root/a.txt", to: "/root/b.txt" });
  assert.equal(mv.status, 200);
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd.includes("mv --") && c.cmd.includes("/root/b.txt")));
  const rm = await call("POST", "/api/ssh/file/delete", { serverId: "ai-33", path: "/root/b.txt" });
  assert.equal(rm.status, 200);
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd.includes("rm -rf --") && c.cmd.includes("/root/b.txt")));
  const ch = await call("POST", "/api/ssh/file/chmod", { serverId: "ai-33", path: "/root/a.txt", mode: "755" });
  assert.equal(ch.status, 200);
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd.includes("chmod 755 --")));
  const bad = await call("POST", "/api/ssh/file/chmod", { serverId: "ai-33", path: "/root/a.txt", mode: "abc" });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.code, "invalid_mode");
});

test("上传（原始字节）与下载返回字节流", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;
  const up = await call("POST", "/api/ssh/file/upload?serverId=ai-33&path=%2Froot%2Fup.txt", "uploaded-bytes");
  assert.equal(up.status, 200);
  assert.equal(up.json.ok, true);
  assert.equal(fake.remoteFiles.get("/root/up.txt"), "uploaded-bytes");
  const down = await fetch(`${base}/api/ssh/file/download?serverId=ai-33&path=%2Froot%2Fup.txt`);
  assert.equal(down.status, 200);
  assert.equal(await down.text(), "uploaded-bytes");
  assert.match(down.headers.get("content-disposition") ?? "", /up\.txt/);
});

test("监视开关：POST /api/ssh/monitor 调 start / stop 并回快照", async () => {
  monitorCalls.length = 0;
  const on = await call("POST", "/api/ssh/monitor", { on: true });
  assert.equal(on.status, 200);
  assert.equal(on.json.ok, true);
  assert.deepEqual(monitorCalls, ["start"]);
  const off = await call("POST", "/api/ssh/monitor", { on: false });
  assert.equal(off.status, 200);
  assert.deepEqual(monitorCalls, ["start", "stop"]);
});

test("自定义命令：保存/删除走 /api/ssh/commands，exec 可按 commandId 执行", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;
  const bad = await call("POST", "/api/ssh/commands", { serverId: "ai-33", command: { label: "", cmd: "ls" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.code, "invalid");
  const saved = await call("POST", "/api/ssh/commands", {
    serverId: "ai-33",
    command: { label: "重启 ninfer", cmd: "systemctl restart ninfer" },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.ok, true);
  assert.equal(saved.json.command.confirm, true);
  assert.equal(saved.json.commands.length, 1);
  const id = saved.json.command.id;
  const list = await call("GET", "/api/ssh/servers");
  assert.equal(list.json.servers.find((s) => s.id === "ai-33").commands[0].label, "重启 ninfer");
  const run = await call("POST", "/api/ssh/exec", { serverId: "ai-33", commandId: id });
  assert.equal(run.status, 200);
  assert.equal(run.json.label, "重启 ninfer");
  assert.equal(run.json.cmd, "systemctl restart ninfer");
  assert.ok(fake.calls.some((c) => c.kind === "exec" && c.cmd === "systemctl restart ninfer"));
  const missing = await call("POST", "/api/ssh/exec", { serverId: "ai-33", commandId: "nope" });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.code, "invalid_action");
  const del = await call("POST", "/api/ssh/commands/delete", { serverId: "ai-33", id });
  assert.equal(del.status, 200);
  assert.equal(del.json.commands.length, 0);
  const noSrv = await call("POST", "/api/ssh/commands", { serverId: "ghost", command: { label: "a", cmd: "b" } });
  assert.equal(noSrv.status, 404);
});

test("系统探测：POST /api/ssh/detect 探测并落库；AI 服务器固定 linux 不探测", async () => {
  fake = fakeRunner();
  const probed = [];
  ctx.runner = {
    ...fake.runner,
    async probe(server) {
      probed.push(server.id);
      return "windows";
    },
  };
  const saved = await call("POST", "/api/ssh/servers", { host: "10.6.8.40", user: "ops", os: "auto" });
  const id = saved.json.server.id;
  assert.equal(saved.json.server.os, "auto");
  const det = await call("POST", "/api/ssh/detect", { serverId: id });
  assert.equal(det.status, 200);
  assert.equal(det.json.os, "windows");
  assert.equal(det.json.server.os, "windows");
  assert.equal(probed[0], id);
  const persisted = (await call("GET", "/api/ssh/servers")).json.servers.find((s) => s.id === id);
  assert.equal(persisted.os, "windows");
  const ai = await call("POST", "/api/ssh/detect", { serverId: "ai-73" });
  assert.equal(ai.status, 200);
  assert.equal(ai.json.os, "linux");
  assert.deepEqual(probed, [id]);
  const noSrv = await call("POST", "/api/ssh/detect", { serverId: "ghost" });
  assert.equal(noSrv.status, 404);
});

test("盘符列表（此电脑）与远程文件预览缓存", async () => {
  fake = fakeRunner();
  ctx.runner = fake.runner;
  const lin = await call("GET", "/api/ssh/drives?serverId=ai-73");
  assert.equal(lin.status, 200);
  assert.deepEqual(
    lin.json.drives.map((d) => d.path),
    ["/", "/home/ubuntu"],
  );
  fake = fakeRunner();
  fake.runner.exec = async (_server, _creds, cmd) => {
    if (cmd.includes("Get-PSDrive -PSProvider FileSystem | ForEach-Object")) {
      const json = JSON.stringify([
        { name: "C:", path: "C:\\", usedGb: 540, freeGb: 192 },
        { name: "D:", path: "D:\\", usedGb: 112.5, freeGb: 86 },
      ]);
      return {
        output: Buffer.from(json, "utf8")
          .toString("base64")
          .replace(/(.{100})/g, "$1\n"),
        exitCode: 0,
      };
    }
    return { output: "", exitCode: 0 };
  };
  ctx.runner = fake.runner;
  const win = await call("POST", "/api/ssh/servers", { host: "10.6.8.60", user: "ops", os: "windows" });
  const wid = win.json.server.id;
  const dr = await call("GET", `/api/ssh/drives?serverId=${wid}`);
  assert.equal(dr.status, 200);
  assert.deepEqual(
    dr.json.drives.map((d) => d.name),
    ["C:", "D:"],
  );
  assert.equal(dr.json.drives[0].usedGb, 540);
  fake.remoteFiles.set("/root/app.log", "Hello preview");
  const pv = await call("POST", "/api/ssh/file/preview", { serverId: "ai-33", path: "/root/app.log" });
  assert.equal(pv.status, 200);
  assert.ok(fs.existsSync(pv.json.localPath));
  assert.equal(fs.readFileSync(pv.json.localPath, "utf8"), "Hello preview");
});
