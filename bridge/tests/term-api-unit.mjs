/**
 * `term_run` 的回环接口逻辑（#815 B，bridge/src/term-api.ts）：拿本机 `Terminals` 真起命令进程（ConPTY，不开窗口）。
 *
 * 跑法：node --experimental-strip-types --test bridge/tests/term-api-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.PI_WEB_TERM_LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "term-log-test-"));
import { after, test } from "node:test";
import { Terminals, MAX_AI_TERMS, commandShell } from "../src/terminal.ts";
import { handleTermApi, plainTerminalText } from "../src/term-api.ts";

// node-pty 的 ConPTY 句柄会把事件循环挂住：用例跑完给一秒收尾，然后退出。
after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 1000).unref());

function rig(sessionId = "sess-a") {
  const events = [];
  const terminals = new Terminals({
    onData: () => {},
    onExit: (id, code) => events.push({ exit: id, code }),
    onGone: (id) => events.push({ gone: id }),
  });
  const announced = [];
  const deps = { terminals, sessionId, sessionCwd: process.cwd(), announce: (o) => announced.push(o), pollMs: 50 };
  return { terminals, deps, announced, events };
}

const node = JSON.stringify(process.execPath);
const nodeCmd = (js) => (process.platform === "win32" ? `& ${node} -e "${js}"` : `${node} -e "${js}"`);

test("plainTerminalText 去掉控制序列、进度条只留最后一段", () => {
  assert.equal(
    plainTerminalText("\u001b[32mok\u001b[0m\r\n10%\r50%\r100%\r\n\u001b]0;title\u0007end"),
    "ok\n100%\nend",
  );
});

test("commandShell：Windows 走 PowerShell -Command，其它走 sh -lc", () => {
  const exists = () => true;
  const win = commandShell("echo hi", "win32", { ProgramFiles: "C:/PF", SystemRoot: "C:/W" }, exists);
  assert.equal(win.id, "pwsh");
  assert.ok(win.args.includes("-Command"));
  assert.match(win.args.at(-1), /echo hi/);
  const nix = commandShell("echo hi", "linux", { SHELL: "/bin/zsh" }, exists);
  assert.deepEqual(nix.args, ["-lc", "echo hi"]);
});

test("run + read(waitMs) 拿到输出和退出码；AI 标签退出后还在", async () => {
  const { terminals, deps, announced } = rig();
  const run = await handleTermApi("run", { command: nodeCmd("console.log('hi-'+1);process.exit(3)") }, deps);
  assert.equal(run.body.ok, true, JSON.stringify(run.body));
  assert.equal(announced.length, 1);
  assert.equal(announced[0].ai, true);
  assert.equal(announced[0].owner, "sess-a");
  const read = await handleTermApi("read", { id: run.body.id, waitMs: 20000 }, deps);
  assert.equal(read.body.ok, true);
  assert.equal(read.body.running, false);
  assert.equal(read.body.exitCode, 3);
  assert.match(read.body.output, /hi-1/);
  // 完整输出落文件：退出后换成纯文本（没有 ESC）。
  assert.ok(read.body.logPath, "read 带 logPath");
  let log = "";
  for (let i = 0; i < 50; i++) {
    log = fs.readFileSync(read.body.logPath, "utf8");
    if (/hi-1/.test(log) && !log.includes("\u001b")) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(log, /hi-1/);
  assert.ok(!log.includes("\u001b"), "日志里不该有控制码");
  // 退出后标签仍在（页面能看、模型能再读），用户关掉才没。
  assert.ok(terminals.describe(run.body.id));
  terminals.closeAll();
});

test("后台命令：read 在跑 → send 输入 → 读到回显 → kill", async () => {
  const { terminals, deps } = rig();
  const js =
    "process.stdin.on('data',d=>console.log('got:'+String(d).trim()));console.log('ready');setInterval(()=>{},1000)";
  const run = await handleTermApi("run", { command: nodeCmd(js) }, deps);
  assert.equal(run.body.ok, true, JSON.stringify(run.body));
  const id = run.body.id;
  try {
    const r1 = await handleTermApi("read", { id, waitMs: 1000 }, deps);
    assert.equal(r1.body.running, true);
    // 等进程真在读 stdin 了再输入（Windows PowerShell 起得慢）。
    for (let i = 0; i < 150 && !/ready/.test((await handleTermApi("read", { id }, deps)).body.output); i++)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal((await handleTermApi("send", { id, text: "ping\r" }, deps)).body.ok, true);
    let seen = "";
    for (let i = 0; i < 100 && !/got:ping/.test(seen); i++) {
      await new Promise((r) => setTimeout(r, 100));
      seen = (await handleTermApi("read", { id }, deps)).body.output;
    }
    assert.match(seen, /got:ping/);
    assert.equal((await handleTermApi("kill", { id }, deps)).body.ok, true);
    const r2 = await handleTermApi("read", { id, waitMs: 10000 }, deps);
    assert.equal(r2.body.running, false);
    assert.equal((await handleTermApi("send", { id, text: "x" }, deps)).body.reason, "exited");
  } finally {
    terminals.closeAll();
  }
});

test("别的会话拿不到这个 id：not-found；admin 没授权先回 needs-grant（非 Windows：admin-unsupported）", async () => {
  const a = rig("sess-a");
  const run = await handleTermApi("run", { command: nodeCmd("setTimeout(()=>{},3000)") }, a.deps);
  const other = { ...a.deps, sessionId: "sess-b" };
  for (const action of ["read", "send", "kill"]) {
    assert.equal((await handleTermApi(action, { id: run.body.id, text: "x" }, other)).body.reason, "not-found", action);
  }
  assert.equal((await handleTermApi("read", { id: "nope" }, a.deps)).body.reason, "not-found");
  assert.equal(
    (await handleTermApi("run", { command: "echo", admin: true }, a.deps)).body.reason,
    process.platform === "win32" ? "needs-grant" : "admin-unsupported",
  );
  assert.equal((await handleTermApi("run", { command: "  " }, a.deps)).body.reason, "command");
  a.terminals.closeAll();
});

test("AI 标签不占用户的 4 个名额；每会话上限满了先收最旧的已结束标签", async () => {
  const { terminals, deps, events } = rig();
  const ids = [];
  for (let i = 0; i < MAX_AI_TERMS; i++) {
    const run = await handleTermApi("run", { command: nodeCmd(`process.exit(${i})`) }, deps);
    assert.equal(run.body.ok, true, JSON.stringify(run.body));
    ids.push(run.body.id);
    await handleTermApi("read", { id: run.body.id, waitMs: 20000 }, deps);
  }
  // 用户自己的终端照开（4 个名额与 AI 无关）。
  const user = terminals.open({});
  assert.ok(!("error" in user), JSON.stringify(user));
  const extra = await handleTermApi("run", { command: nodeCmd("process.exit(9)") }, deps);
  assert.equal(extra.body.ok, true);
  assert.equal(terminals.describe(ids[0]), null, "最旧的已结束标签被收掉");
  assert.ok(
    events.some((e) => e.gone === ids[0]),
    "收掉时通知页面（term.gone）",
  );
  terminals.closeAll();
});
