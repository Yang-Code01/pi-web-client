/**
 * 管理员终端走「命名管道 + 提权中转进程」（terminal.ts 的 spawnElevated / term-elevated-host.ts）。
 *
 * 这里不弹 UAC：`launch` 换成直接（不提权）起中转进程，验的是管道协议本身 ——
 * 握手要对上 token、shell 的输出能转回来、退出码能传回来、关标签能把中转进程带走、UAC 取消立刻报错。
 *
 * 跑法：node --experimental-strip-types bridge/tests/term-elevated-unit.mjs（只在 Windows 上有意义）
 */
import assert from "node:assert/strict";
import net from "node:net";
import { spawn } from "node:child_process";
import { test } from "node:test";
import {
  Terminals,
  spawnElevated,
  elevatedHostScript,
  elevateLaunchScript,
  launchElevatedHost,
} from "../src/terminal.ts";

const win = process.platform === "win32";
const cmd = {
  file: process.env.ComSpec ?? "C:/Windows/System32/cmd.exe",
  cwd: process.cwd(),
  cols: 80,
  rows: 24,
  env: { ...process.env },
};

/** 不提权地起中转进程：参数与 UAC 那条一模一样。 */
function plainLaunch(children) {
  return (pipe, token) => {
    const child = spawn(process.execPath, [elevatedHostScript(), pipe, token], { stdio: "ignore", windowsHide: true });
    children?.push(child);
    return Promise.resolve(0);
  };
}

function collector() {
  const out = { data: "", exit: null };
  let wake = () => {};
  const changed = () =>
    new Promise((r) => {
      wake = r;
    });
  return {
    out,
    hooks: {
      onData: (d) => {
        out.data += d;
        wake();
      },
      onExit: (c) => {
        out.exit = c;
        wake();
      },
    },
    async until(pred, ms = 15000) {
      const end = Date.now() + ms;
      while (!pred()) {
        const left = end - Date.now();
        if (left <= 0) throw new Error(`timeout; got ${JSON.stringify(out)}`);
        await Promise.race([changed(), new Promise((r) => setTimeout(r, Math.min(left, 200)))]);
      }
    },
  };
}

test("输出与退出码经管道转回来", { skip: !win }, async () => {
  const c = collector();
  const proc = await spawnElevated({ ...cmd, args: ["/c", "echo admin-relay-ok& exit 7"] }, c.hooks, plainLaunch());
  assert.ok(!("error" in proc), JSON.stringify(proc));
  await c.until(() => c.out.exit !== null);
  assert.match(c.out.data, /admin-relay-ok/);
  assert.equal(c.out.exit, 7);
});

test("输入写得进去；kill 之后中转进程自己退出", { skip: !win }, async () => {
  const c = collector();
  const kids = [];
  const proc = await spawnElevated({ ...cmd, args: ["/q", "/k"] }, c.hooks, plainLaunch(kids));
  assert.ok(!("error" in proc));
  proc.resize(100, 30);
  proc.write("echo typed-%COMSPEC:~0,1%-ok\r");
  await c.until(() => /typed-.-ok/.test(c.out.data));
  const gone = new Promise((r) => kids[0].on("exit", r));
  proc.kill();
  await Promise.race([gone, new Promise((_, j) => setTimeout(() => j(new Error("host did not exit")), 8000))]);
});

test("token 对不上的连接被拒，正主照样能连", { skip: !win }, async () => {
  const c = collector();
  const proc = await spawnElevated({ ...cmd, args: ["/c", "echo real-host"] }, c.hooks, (pipe, token) => {
    // 冒牌货先连、发错 token：应被断开，不影响后面的正主。
    const bad = net.connect(pipe, () => bad.write(`${JSON.stringify({ t: "hello", token: "nope" })}\n`));
    bad.on("error", () => {});
    return new Promise((r) => bad.on("close", r)).then(() => plainLaunch()(pipe, token));
  });
  assert.ok(!("error" in proc), JSON.stringify(proc));
  await c.until(() => c.out.exit !== null);
  assert.match(c.out.data, /real-host/);
});

test("UAC 点了取消：立刻报错，不干等两分钟", async () => {
  const t0 = Date.now();
  const res = await spawnElevated({ ...cmd, args: [] }, collector().hooks, () => Promise.resolve(1223));
  assert.ok("error" in res);
  assert.match(res.error, /取消/);
  assert.ok(Date.now() - t0 < 2000);
});

test("真的启动器（去掉 -Verb RunAs）：Start-Process 的引号与路径都对", { skip: !win }, async () => {
  const c = collector();
  const proc = await spawnElevated({ ...cmd, args: ["/c", "echo via-start-process"] }, c.hooks, (pipe, token) =>
    launchElevatedHost(pipe, token, false),
  );
  assert.ok(!("error" in proc), JSON.stringify(proc));
  await c.until(() => c.out.exit !== null);
  assert.match(c.out.data, /via-start-process/);
});

test("启动脚本：带 -Verb RunAs、隐藏窗口、每个参数自带双引号", () => {
  const s = elevateLaunchScript("my pipe", "tok");
  assert.match(s, /-Verb RunAs -WindowStyle Hidden/);
  assert.ok(s.includes(`'"my pipe"','"tok"'`), s);
  assert.doesNotMatch(elevateLaunchScript("p", "t", false), /RunAs/);
});

test("shell 一启动就退出：先有 term.opened、再有 exit，不留幽灵标签", async () => {
  const events = [];
  const terms = new Terminals({
    onData: (id, d) => events.push(["data", id, d]),
    onExit: (id, c) => events.push(["exit", id, c]),
  });
  const opened = await terms.openAdmin({ cwd: process.cwd() }, (_spec, hooks) => {
    hooks.onData("bye");
    hooks.onExit(3);
    return Promise.resolve({ write() {}, resize() {}, kill() {} });
  });
  assert.ok(!("error" in opened));
  // 调用方（index.ts）拿到结果就同步广播 term.opened：这一刻还不该报退出。
  events.push(["opened", opened.id]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    events.map((e) => e[0]),
    ["data", "opened", "exit"],
  );
  assert.equal(events[2][2], 3);
  assert.equal(terms.list().length, 0);
});
