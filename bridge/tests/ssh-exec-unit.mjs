/**
 * SSH 执行器（`bridge/src/ssh-exec.ts`）：参数拼装、pty 密码/sudo 自动应答、远程标记解析、文件列表解析。
 * 不碰真实服务器：所有进程交互都用假的 spawner 喂数据。
 *
 * Run: node --experimental-strip-types bridge/tests/ssh-exec-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const E = await import("../src/ssh-exec.ts");

const PW_SRV = {
  id: "s1",
  name: "web-prod-01",
  label: "",
  user: "ubuntu",
  host: "10.0.0.5",
  port: 2222,
  os: "linux",
  monitor: false,
  auth: "password",
  keyPath: "",
  hasPassword: true,
  hasSudoPassword: true,
};
const KEY_SRV = {
  ...PW_SRV,
  id: "ai-33",
  user: "root",
  host: "172.28.1.33",
  port: 22,
  auth: "key",
  keyPath: "~/.ssh/gpu_monitor_key",
};
const CRED = { password: "pw", sudoPassword: "spw" };

function makeHandle() {
  const h = {
    writes: [],
    killed: false,
    dataCb: null,
    exitCb: null,
    write(d) {
      h.writes.push(d);
    },
    kill() {
      h.killed = true;
    },
    onData(cb) {
      h.dataCb = cb;
    },
    onExit(cb) {
      h.exitCb = cb;
    },
    emit(d) {
      h.dataCb?.(d);
    },
    exit(code) {
      h.exitCb?.(code);
    },
  };
  return h;
}

/** 启动一次 runSshCommand，返回 { promise, getHandle, spawned }。 */
function startRun(srv, cred, command, opts = {}) {
  let handle = null;
  let spawned = null;
  const promise = E.runSshCommand(srv, cred, command, {
    ...opts,
    spawner: (file, args) => {
      spawned = { file, args };
      handle = makeHandle();
      return handle;
    },
  });
  return {
    promise,
    get handle() {
      return handle;
    },
    get spawned() {
      return spawned;
    },
  };
}

test("buildSshArgs：端口、不校验主机密钥、用户名@主机；密码登录不带 -i", () => {
  const args = E.buildSshArgs(PW_SRV, CRED);
  assert.ok(args.includes("-p"));
  assert.equal(args[args.indexOf("-p") + 1], "2222");
  assert.ok(args.includes("StrictHostKeyChecking=no"));
  assert.ok(args.some((a) => a.startsWith("UserKnownHostsFile=")));
  assert.equal(args.includes("-i"), false);
  assert.equal(args[args.length - 1], "ubuntu@10.0.0.5");
  assert.equal(
    args.some((a) => a.includes("pw")),
    false,
  );
});

test("buildSshArgs：私钥登录带 -i（展开 ~）与 IdentitiesOnly=yes", () => {
  const args = E.buildSshArgs(KEY_SRV, { password: "", sudoPassword: "" });
  assert.ok(args.includes("-i"));
  const key = args[args.indexOf("-i") + 1];
  assert.match(key, /gpu_monitor_key/);
  assert.equal(key.startsWith("~"), false);
  assert.ok(args.includes("IdentitiesOnly=yes"));
  assert.equal(args[args.length - 1], "root@172.28.1.33");
});

test("wrapRemoteCommand：Linux 追加 __SSH_END__<退出码>__；Windows 走 powershell -EncodedCommand 且自己打标记", () => {
  const linux = E.wrapRemoteCommand("linux", "df -h");
  assert.ok(linux.startsWith("df -h"));
  assert.match(linux, /__SSH_END__%d__/);
  const win = E.wrapRemoteCommand("windows", "Get-Service | Select-Object Name");
  const m = win.match(/powershell -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/=]+)/);
  assert.ok(m, "要带 -EncodedCommand");
  const script = Buffer.from(m[1], "base64").toString("utf16le");
  assert.ok(script.includes("Get-Service | Select-Object Name"));
  assert.ok(script.includes("$ProgressPreference='SilentlyContinue'"));
  assert.ok(script.includes('Write-Output "__SSH_END__$($__c)__"'));
  assert.equal(win.includes("echo __SSH_END__%ERRORLEVEL%"), false);
});

test("runSshCommand：读到密码提示自动写入密码，收到标记返回输出与退出码", async () => {
  const run = startRun(PW_SRV, CRED, "df -h");
  run.handle.emit("ubuntu@10.0.0.5's password: ");
  assert.deepEqual(run.handle.writes, ["pw\r"]);
  run.handle.emit("\r\nhello\r\n__SSH_END__0__\r\n");
  const res = await run.promise;
  assert.equal(res.exitCode, 0);
  assert.equal(res.output, "hello");
  assert.equal(run.spawned.file, "ssh");
  assert.ok(run.spawned.args[run.spawned.args.length - 1].includes("__SSH_END__"));
});

test("runSshCommand：sudo 提示优先用 sudo 密码，没有就退回登录密码", async () => {
  const run = startRun(PW_SRV, CRED, "sudo systemctl restart nginx");
  run.handle.emit("line1\r\n[sudo] password for ubuntu: ");
  assert.deepEqual(run.handle.writes, ["spw\r"]);
  run.handle.emit("\r\nline2\r\n__SSH_END__0__\r\n");
  const res = await run.promise;
  assert.equal(res.output, "line1\nline2");

  const run2 = startRun(PW_SRV, { password: "pw", sudoPassword: "" }, "sudo id");
  run2.handle.emit("[sudo] password for ubuntu: ");
  assert.deepEqual(run2.handle.writes, ["pw\r"]);
  run2.handle.emit("\r\nok\r\n__SSH_END__0__\r\n");
  await run2.promise;
});

test("runSshCommand：没等到标记就退出 → 报错带退出码与输出尾巴", async () => {
  const run = startRun(PW_SRV, CRED, "cat /etc/shadow");
  run.handle.emit("Permission denied\r\n");
  run.handle.exit(255);
  await assert.rejects(
    run.promise,
    (err) =>
      err instanceof E.SshExecError &&
      err.code === "exit" &&
      /255/.test(err.message) &&
      /Permission denied/.test(err.message),
  );
});

test("runSshCommand：超时会 kill 并报 timeout", async () => {
  const run = startRun(PW_SRV, CRED, "sleep 100", { timeoutMs: 30 });
  await assert.rejects(run.promise, (err) => err instanceof E.SshExecError && err.code === "timeout");
  assert.equal(run.handle.killed, true);
});

test("buildScpArgs / runScpTransfer：密码提示自动应答，退出码 0 才算成功", async () => {
  const up = E.buildScpArgs("upload", PW_SRV, "C:/tmp/a.txt", "/home/ubuntu/a.txt");
  assert.equal(up[0], "-P");
  assert.ok(up.includes("-P"));
  assert.equal(up[up.indexOf("-P") + 1], "2222");
  assert.equal(up[up.length - 1], "ubuntu@10.0.0.5:/home/ubuntu/a.txt");
  assert.ok(up.includes("C:/tmp/a.txt"));

  let handle;
  let spawned;
  const p = E.runScpTransfer("upload", PW_SRV, CRED, "C:/tmp/a.txt", "/home/ubuntu/a.txt", {
    spawner: (file, args) => {
      spawned = { file, args };
      handle = makeHandle();
      return handle;
    },
  });
  handle.emit("ubuntu@10.0.0.5's password: ");
  assert.deepEqual(handle.writes, ["pw\r"]);
  handle.exit(0);
  await p;
  assert.equal(spawned.file, "scp");

  let h2;
  const p2 = E.runScpTransfer("upload", PW_SRV, CRED, "a", "/b", {
    spawner: () => (h2 = makeHandle()),
  });
  h2.exit(1);
  await assert.rejects(p2, (err) => err instanceof E.SshExecError && err.code === "exit");
});

test("文件列表：Linux 管道格式解析（目录在前、按名排序、大小/权限/时间）", () => {
  const text = [
    "app.log|f|1234|644|1766000100",
    "logs|d|-|755|1766000000",
    "config.yml|f|88|600|1766000200",
    "src|d|-|700|1766000300",
  ].join("\n");
  const list = E.parsePosixListing(text);
  assert.deepEqual(
    list.map((x) => x.name),
    ["logs", "src", "app.log", "config.yml"],
  );
  assert.equal(list[0].dir, true);
  assert.equal(list[2].size, 1234);
  assert.equal(list[2].perm, "644");
  assert.equal(list[2].mtime, 1766000100);
});

test("文件列表：Windows Get-ChildItem ConvertTo-Json 解析（单个对象与数组都认）", () => {
  const arr = JSON.stringify([
    { Name: "logs", PSIsContainer: true, Length: null, LastWriteTime: "2026-12-17T10:24:00Z" },
    { Name: "app.config", PSIsContainer: false, Length: 1832, LastWriteTime: "2026-12-17T16:02:00Z" },
  ]);
  const list = E.parseWindowsListing(arr);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, "logs");
  assert.equal(list[0].dir, true);
  assert.equal(list[1].name, "app.config");
  assert.equal(list[1].dir, false);
  assert.equal(list[1].size, 1832);
  assert.equal(list[1].mtime, Math.floor(Date.parse("2026-12-17T16:02:00Z") / 1000));
  const one = E.parseWindowsListing(
    JSON.stringify({ Name: "only.txt", PSIsContainer: false, Length: 3, LastWriteTime: "2026-12-17T16:02:00Z" }),
  );
  assert.deepEqual(
    one.map((x) => x.name),
    ["only.txt"],
  );
});

test("路径转义：shQuote 处理单引号；listingCommand 按系统带对路径", () => {
  assert.equal(E.shQuote("a'b"), "'a'\\''b'");
  assert.ok(E.listingCommand("linux", "/home/ubuntu").includes("/home/ubuntu"));
  assert.ok(E.listingCommand("windows", "C:\\apps\\web").includes("Get-ChildItem"));
});

test("probeRemoteOs：uname 成功算 linux，远端不认 uname 算 windows（本地化报错乱码也不影响），连接失败抛错", async () => {
  const run = (emit, exitCode) => {
    let h = null;
    const p = E.probeRemoteOs({ ...PW_SRV, os: "auto" }, CRED, {
      spawner: () => {
        h = makeHandle();
        return h;
      },
    });
    h.emit(emit);
    h.exit(exitCode);
    return p;
  };
  assert.equal(await run("Linux\r\n", 0), "linux");
  assert.equal(await run("MINGW64_NT-10.0-19045\r\n", 0), "windows");
  assert.equal(await run("'uname' 不是内部或外部命令，也不是可运行的程序\r\n", 1), "windows");
  assert.equal(
    await run("'uname' \ufffd\u0341A\ufffd\ufffd\ufffd\ufffdR\ufffd}\ufffd\ufffd\ufffdh\ufffd", 1),
    "windows",
    "Windows 的本地化 cmd 报错经 CP932 被解成乱码时，探测仍应判成 Windows",
  );
  await assert.rejects(
    () => run("Permission denied (publickey).\r\n", 255),
    (e) => e.code === "exit",
  );
});

test("resolveExecutable：Windows 上 node-pty 需要绝对路径（ssh/scp 真的能找到文件）", async () => {
  const path = await import("node:path");
  const fs = await import("node:fs");
  for (const name of ["ssh", "scp"]) {
    const resolved = E.resolveExecutable(name);
    if (process.platform === "win32") {
      assert.ok(path.isAbsolute(resolved), `${name} 应是绝对路径：${resolved}`);
      assert.equal(fs.existsSync(resolved), true, `${resolved} 应存在`);
    } else {
      assert.equal(resolved, name);
    }
  }
});

test("cleanOutput：剥掉 Windows 终端标题 OSC、ANSI 与 known_hosts 警告行", async () => {
  const run = startRun(PW_SRV, CRED, "echo Linux");
  const esc = String.fromCharCode(27);
  const bel = String.fromCharCode(7);
  run.handle.emit(`${esc}]0;C:\\WINDOWS\\System32\\OpenSSH\\ssh.EXE${bel}`);
  run.handle.emit("Warning: Permanently added '10.0.0.5' (ED25519) to the list of known hosts.\r\n");
  run.handle.emit(`${esc}[32mLinux${esc}[0m\r\n`);
  run.handle.emit("__SSH_END__0__");
  const r = await run.promise;
  assert.equal(r.output, "Linux");
});

test("Windows 输出折行成 base64 也能还原（文件列表 JSON / 仪表盘 JSON）", async () => {
  const A = await import("../src/ssh-actions.ts");
  const wrapB64 = (s) =>
    Buffer.from(s, "utf8")
      .toString("base64")
      .replace(/(.{100})/g, "$1\n");
  const listing = '{"Name":"a.txt","PSIsContainer":false,"Length":12,"LastWriteTime":"2025-12-18T10:00:00+09:00"}';
  const entries = E.parseWindowsListing(wrapB64(listing));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, "a.txt");
  const dash = JSON.stringify({
    overview: { host: "h", os: "Windows", kernel: "10", uptime: "up 1 days" },
    disks: [],
    mem: { totalGb: 8, usedGb: 4, swapTotalGb: 0, swapUsedGb: 0 },
    procs: [],
    services: [],
    ports: [],
    logs: [],
  });
  const d = A.parseDashboard("windows", wrapB64(dash));
  assert.equal(d.overview.host, "h");
  assert.equal(d.mem.totalGb, 8);
  // 普通 JSON 仍然解析（兼容旧输出）
  assert.equal(A.parseDashboard("windows", dash).overview.os, "Windows");
});
