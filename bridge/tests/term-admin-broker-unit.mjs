/**
 * 管理员 AI 命令（#816 / D496）：每会话一个常驻提权中转（`ElevatedBroker`），授权一次、之后复用；
 * 空闲超时 / 会话关闭作废，之后再用要重新授权。
 *
 * 不弹 UAC：`launch` 换成直接（不提权）起 `term-elevated-host`，参数与 UAC 那条一样；数 launch 次数就是数 UAC 次数。
 *
 * 跑法：node --experimental-strip-types --test bridge/tests/term-admin-broker-unit.mjs（只在 Windows 上有意义）
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { after, test } from "node:test";
import { Terminals, ElevatedBroker, elevatedHostScript } from "../src/terminal.ts";
import { handleTermApi } from "../src/term-api.ts";

after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 1000).unref());

const win = process.platform === "win32";
const node = JSON.stringify(process.execPath);
const nodeCmd = (js) => (win ? `& ${node} -e "${js}"` : `${node} -e "${js}"`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 不提权地起中转；记下每个中转子进程，好验它退没退。 */
function rig({ idleMs = 60_000, cancel = false } = {}) {
  const hosts = [];
  const launch = (pipe, token) => {
    if (cancel) return Promise.resolve(1223);
    const child = spawn(process.execPath, ["--experimental-strip-types", elevatedHostScript(), pipe, token], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.exited = new Promise((r) => child.on("exit", (code) => r(code)));
    hosts.push(child);
    return Promise.resolve(0);
  };
  const events = [];
  const terminals = new Terminals(
    {
      onData: () => {},
      onExit: (id, code) => events.push({ exit: id, code }),
      onGone: (id) => events.push({ gone: id }),
    },
    { makeBroker: (onClosed) => new ElevatedBroker(launch, idleMs, onClosed) },
  );
  const announced = [];
  const deps = (sessionId = "sess-a") => ({
    terminals,
    sessionId,
    sessionCwd: process.cwd(),
    announce: (o) => announced.push(o),
    pollMs: 50,
  });
  return { hosts, terminals, deps, announced, events };
}

async function runAdmin(r, command, { sessionId = "sess-a", grant = false } = {}) {
  return (await handleTermApi("run", { command, admin: true, grant }, r.deps(sessionId))).body;
}

async function readUntilDone(r, id, sessionId = "sess-a") {
  const end = Date.now() + 30_000;
  for (;;) {
    const body = (await handleTermApi("read", { id, waitMs: 5000 }, r.deps(sessionId))).body;
    if (!body.running || Date.now() > end) return body;
  }
}

test("没授权：先回 needs-grant，不 launch（不弹 UAC）", { skip: !win }, async () => {
  const r = rig();
  const body = await runAdmin(r, "echo hi");
  assert.equal(body.ok, false);
  assert.equal(body.reason, "needs-grant");
  assert.equal(r.hosts.length, 0);
  assert.equal(r.terminals.adminGranted("sess-a"), false);
});

test(
  "授权后同一会话两条管理员命令只 launch 一次；输出与退出码回来；标签同时是 AI + 管理员",
  { skip: !win },
  async () => {
    const r = rig();
    const first = await runAdmin(r, nodeCmd("console.log('adm-one'); process.exit(4)"), { grant: true });
    assert.equal(first.ok, true, JSON.stringify(first));
    const done1 = await readUntilDone(r, first.id);
    assert.equal(done1.exitCode, 4);
    assert.match(done1.output, /adm-one/);
    assert.equal(r.terminals.adminGranted("sess-a"), true);

    const second = await runAdmin(r, nodeCmd("console.log('adm-two')"));
    assert.equal(second.ok, true, `第二条不该再要授权：${JSON.stringify(second)}`);
    const done2 = await readUntilDone(r, second.id);
    assert.equal(done2.exitCode, 0);
    assert.match(done2.output, /adm-two/);
    assert.equal(r.hosts.length, 1, "UAC（launch）只有一次");

    const opened = r.announced.find((o) => o.id === second.id);
    assert.equal(opened.admin, true);
    assert.equal(opened.ai, true);

    // 别的会话不沾光：它还要自己授权。
    const other = await runAdmin(r, "echo x", { sessionId: "sess-b" });
    assert.equal(other.reason, "needs-grant");
    r.terminals.dropAdmin("sess-a");
  },
);

test("term_kill 停掉提权命令，中转留着；dropAdmin（会话关闭）让中转退出、授权作废", { skip: !win }, async () => {
  const r = rig();
  const run = await runAdmin(r, nodeCmd("setInterval(() => {}, 1000)"), { grant: true });
  assert.equal(run.ok, true, JSON.stringify(run));
  await sleep(800);
  const killed = (await handleTermApi("kill", { id: run.id }, r.deps())).body;
  assert.equal(killed.ok, true);
  const done = await readUntilDone(r, run.id);
  assert.equal(done.running, false);
  assert.equal(r.terminals.adminGranted("sess-a"), true, "kill 一条命令不作废授权");

  r.terminals.dropAdmin("sess-a");
  const code = await Promise.race([r.hosts[0].exited, sleep(5000).then(() => "timeout")]);
  assert.notEqual(code, "timeout", "会话关闭后中转进程要退出");
  assert.equal(r.terminals.adminGranted("sess-a"), false);
  assert.equal((await runAdmin(r, "echo again")).reason, "needs-grant");
});

test("空闲超时：授权作废、中转退出；再用要重新授权并重新 launch", { skip: !win }, async () => {
  const r = rig({ idleMs: 600 });
  const run = await runAdmin(r, nodeCmd("console.log('idle')"), { grant: true });
  assert.equal(run.ok, true, JSON.stringify(run));
  await readUntilDone(r, run.id);
  const code = await Promise.race([r.hosts[0].exited, sleep(5000).then(() => "timeout")]);
  assert.notEqual(code, "timeout", "空闲后中转进程要退出");
  assert.equal(r.terminals.adminGranted("sess-a"), false);
  assert.equal((await runAdmin(r, "echo again")).reason, "needs-grant");
  const again = await runAdmin(r, nodeCmd("console.log('back')"), { grant: true });
  assert.equal(again.ok, true, JSON.stringify(again));
  await readUntilDone(r, again.id);
  assert.equal(r.hosts.length, 2, "作废后重新 launch（重新 UAC）");
  r.terminals.dropAdmin("sess-a");
});

test("命令还在跑时不因空闲作废", { skip: !win }, async () => {
  const r = rig({ idleMs: 400 });
  const run = await runAdmin(r, nodeCmd("setTimeout(() => console.log('late'), 1500)"), { grant: true });
  assert.equal(run.ok, true, JSON.stringify(run));
  const done = await readUntilDone(r, run.id);
  assert.equal(done.exitCode, 0);
  assert.match(done.output, /late/);
  r.terminals.dropAdmin("sess-a");
});

test("UAC 点了取消：admin-failed，授权没留下", { skip: !win }, async () => {
  const r = rig({ cancel: true });
  const body = await runAdmin(r, "echo x", { grant: true });
  assert.equal(body.ok, false);
  assert.equal(body.reason, "admin-failed");
  assert.match(body.text, /取消/);
  assert.equal(r.terminals.adminGranted("sess-a"), false);
});

test("非 Windows 且没注入中转：admin-unsupported", { skip: win }, async () => {
  const terminals = new Terminals({ onData: () => {}, onExit: () => {} });
  const body = (
    await handleTermApi(
      "run",
      { command: "id", admin: true, grant: true },
      { terminals, sessionId: "s", sessionCwd: process.cwd(), announce: () => {} },
    )
  ).body;
  assert.equal(body.reason, "admin-unsupported");
});
