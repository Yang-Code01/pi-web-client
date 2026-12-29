/**
 * 学习台的专用会话池（#866）：一条追问链一支 pi 子进程。
 *
 * 「不出现在左栏会话列表里」靠的是事实而不是过滤：会话文件写进 `--session-dir` 指的独立目录，
 * 而左栏那份清单是扫磁盘扫出来的（`sessions.ts` 的 `metas()`），扫不到的目录自然没有它。
 *
 * 这里只验池子的行为：一问一答拼出文本、同一条链同一时刻只允许一个、不同链互不影响、停止后保留
 * 已收到的内容并标中断、进程意外退出要报错、闲置一段时间自动释放、第二条问题复用同一个进程。
 * 子进程是注入的假货（与 `docs/PLAN-learning.md` S2 说的「模型侧用假 RPC 子进程」同一回事），
 * 于是不用 pi、不花模型调用。
 *
 *   node --experimental-strip-types bridge/tests/learning-agent-unit.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { LearningAgent, NO_WORKSPACE } = await import("../src/learning/agent.ts");
const { nativeCatalogPath } = await import("../src/pi.ts");

/** 假子进程：照 `RpcChild` 的接口来（event / request / kill / alive）。 */
function fakeChild() {
  const listeners = new Map();
  const child = {
    alive: true,
    killed: 0,
    requests: [],
    emit(type, frame) {
      for (const fn of listeners.get(type) ?? []) fn(frame);
    },
    on(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    async request(command, payload) {
      child.requests.push({ command, payload });
      return { disposition: "handled" };
    },
    kill() {
      child.killed += 1;
      child.alive = false;
      child.emit("exit", "killed");
    },
  };
  return child;
}

/** 起一个池子，返回池子与「每次 spawn 出来的假子进程」。 */
function makePool(opts = {}) {
  const spawned = [];
  const spawns = [];
  const agent = new LearningAgent({
    cli: "/fake/pi.mjs",
    sessionsRoot: "/state/learning/sessions",
    logDir: "/state/logs",
    idleMs: opts.idleMs ?? 60 * 60 * 1000,
    now: opts.now,
    ...(opts.filesDirOf ? { filesDirOf: opts.filesDirOf } : {}),
    ...(opts.guardPath ? { guardPath: opts.guardPath } : {}),
    spawn: (options) => {
      spawns.push(options);
      const child = fakeChild();
      spawned.push(child);
      return child;
    },
  });
  return { agent, spawned, spawns };
}

const KEY = { wsKey: "F:/proj-a", slug: "topic-1", thread: "t1" };

test("一问一答：把 text_delta 拼成整段文本，结束时给 interrupted: false", { timeout: 5000 }, async () => {
  const { agent, spawned } = makePool();
  const all = [];
  const running = agent.ask(KEY, {
    text: "讲讲索引",
    onDelta: (chunk) => all.push(chunk),
  });
  await Promise.resolve();
  spawned[0].emit("event", { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "先看" } });
  spawned[0].emit("event", {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "索引的结构。" },
  });
  spawned[0].emit("event", { type: "agent_settled" });
  const res = await running;
  assert.equal(res.text, "先看索引的结构。");
  assert.equal(res.interrupted, false);
  assert.deepEqual(all, ["先看", "索引的结构。"], "每一段都实时给了回调（页面靠它边收边画）");
  assert.equal(spawned[0].requests[0].command, "prompt");
  assert.equal(spawned[0].requests[0].payload.message, "讲讲索引");
});

test("同一条追问链同一时刻只允许一次回答：第二个请求被明确拒绝", { timeout: 5000 }, async () => {
  const { agent, spawned } = makePool();
  const first = agent.ask(KEY, { text: "第一问" });
  await Promise.resolve();
  await assert.rejects(() => agent.ask(KEY, { text: "第二问" }), /正在回答|忙/);
  spawned[0].emit("event", { type: "agent_settled" });
  await first;
  // 结束之后又能问了，而且是同一个进程（没重开）。
  const again = agent.ask(KEY, { text: "第三问" });
  await Promise.resolve();
  assert.equal(spawned.length, 1, "复用同一个子进程");
  spawned[0].emit("event", { type: "agent_settled" });
  await again;
});

test("不同的追问链各用各的进程，互不阻塞", { timeout: 5000 }, async () => {
  const { agent, spawned } = makePool();
  const a = agent.ask(KEY, { text: "链 A" });
  const b = agent.ask({ ...KEY, thread: "t2" }, { text: "链 B" });
  await Promise.resolve();
  assert.equal(spawned.length, 2);
  spawned[0].emit("event", {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "A 的答案" },
  });
  spawned[1].emit("event", {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "B 的答案" },
  });
  spawned[0].emit("event", { type: "agent_settled" });
  spawned[1].emit("event", { type: "agent_settled" });
  assert.equal((await a).text, "A 的答案");
  assert.equal((await b).text, "B 的答案");
});

test("停止：杀进程，已收到的内容保留并标 interrupted", { timeout: 5000 }, async () => {
  const { agent, spawned } = makePool();
  const running = agent.ask(KEY, { text: "这一条会被打断" });
  await Promise.resolve();
  spawned[0].emit("event", {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "说到一半" },
  });
  agent.stop(KEY);
  const res = await running;
  assert.equal(res.interrupted, true);
  assert.equal(res.text, "说到一半", "已经出来的内容不能丢");
  assert.equal(spawned[0].killed, 1);
});

test("进程意外退出：ask 报错（带原因），池子里也不留死进程", { timeout: 5000 }, async () => {
  const { agent, spawned } = makePool();
  const running = agent.ask(KEY, { text: "会挂掉的一问" });
  await Promise.resolve();
  spawned[0].emit("event", { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "半截" } });
  spawned[0].alive = false;
  spawned[0].emit("exit", "pi 进程意外退出（code 1）");
  await assert.rejects(() => running, /意外退出/);
  // 下一次提问会重新拉起一个。
  const next = agent.ask(KEY, { text: "再问一次" });
  await Promise.resolve();
  assert.equal(spawned.length, 2, "死掉的那个不留在池子里");
  spawned[1].emit("event", { type: "agent_settled" });
  await next;
});

test("闲置释放：一会儿没人问就把进程收掉，池子里不再占着", { timeout: 5000 }, async () => {
  const { agent, spawned } = makePool({ idleMs: 30 });
  const running = agent.ask(KEY, { text: "问一句" });
  await Promise.resolve();
  spawned[0].emit("event", { type: "agent_settled" });
  await running;
  assert.equal(agent.liveCount(), 1, "刚答完还留着（下一条问题接着用）");
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(spawned[0].killed, 1, "闲置到点被收掉");
  assert.equal(agent.liveCount(), 0);
});

test("会话目录与模型参数：每个链一个目录，模型按设置传进去", { timeout: 5000 }, async () => {
  const { agent, spawns } = makePool();
  const running = agent.ask(KEY, { text: "问一句", model: "openai/gpt-5", thinking: "high" });
  await Promise.resolve();
  const opts = spawns[0];
  const at = opts.args.indexOf("--session-dir");
  assert.ok(at >= 0, "一定要带 --session-dir（否则会写进被扫描的会话根）");
  const dir = opts.args[at + 1];
  assert.match(dir, /proj-a/, `目录里要能认出工作区（${dir}）`);
  assert.match(dir, /topic-1/, "还要认得出是哪个学习台");
  assert.match(dir, /t1/, "以及哪条追问链");
  assert.match(opts.args.join(" "), /--model openai\/gpt-5/);
  assert.match(opts.args.join(" "), /--thinking high/);
  spawns[0] && agent.stop(KEY);
  await running.catch(() => {});
});

test("没有会话（~no-workspace）：cwd 落在一个中立的目录，不写进别人家的工作区", { timeout: 5000 }, async () => {
  const { agent, spawns } = makePool();
  const running = agent.ask({ ...KEY, wsKey: "~no-workspace" }, { text: "问一句" });
  await Promise.resolve();
  const opts = spawns[0];
  assert.doesNotMatch(opts.cwd, /proj-a/);
  agent.stop({ ...KEY, wsKey: "~no-workspace" });
  await running.catch(() => {});
});

test("换了模型：换一个进程重新拉起（模型窗选完要立刻生效）", { timeout: 5000 }, async () => {
  const { agent, spawned } = makePool();
  const first = agent.ask(KEY, { text: "用旧模型问", model: "a/one" });
  await Promise.resolve();
  spawned[0].emit("event", { type: "agent_settled" });
  await first;
  const second = agent.ask(KEY, { text: "用新模型问", model: "b/two" });
  await Promise.resolve();
  assert.equal(spawned.length, 2, "模型换了就得换一个进程（参数是 spawn 时定死的）");
  assert.equal(spawned[0].killed, 1);
  spawned[1].emit("event", { type: "agent_settled" });
  await second;
});

test("没有工作区：cwd 落中立目录，而且那个目录先被建出来", { timeout: 5000 }, async () => {
  // 真事：`spawn` 的 cwd 不存在时抛的是 `ENOENT`，报的却是可执行文件的名字 ——
  // 隔离实例里就是被这句「spawn …node.exe ENOENT」带偏过（node 好好在）。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "learning-cwd-"));
  const sessionsRoot = path.join(root, "learning", "sessions");
  const seen = [];
  const agent = new LearningAgent({
    cli: "/fake/pi.mjs",
    sessionsRoot,
    logDir: root,
    idleMs: 60 * 60 * 1000,
    spawn: (options) => {
      seen.push(options);
      return fakeChild();
    },
  });
  const running = agent.ask({ wsKey: NO_WORKSPACE, slug: "no-ws", thread: "t1" }, { text: "没有会话也要能问" });
  await Promise.resolve();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].cwd, sessionsRoot, "中立目录就是 sessionsRoot");
  assert.ok(fs.existsSync(seen[0].cwd), "而且它必须已经存在（不然 spawn 会 ENOENT）");
  agent.stop({ wsKey: NO_WORKSPACE, slug: "no-ws", thread: "t1" });
  await running.catch(() => {});
  fs.rmSync(root, { recursive: true, force: true });
});

test("工作区目录已经没了（删掉的会话）：也退到中立目录，不死在 spawn 上", { timeout: 5000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "learning-cwd2-"));
  const sessionsRoot = path.join(root, "sessions");
  const seen = [];
  const agent = new LearningAgent({
    cli: "/fake/pi.mjs",
    sessionsRoot,
    logDir: root,
    idleMs: 6e4,
    spawn: (options) => {
      seen.push(options);
      return fakeChild();
    },
  });
  const key = { wsKey: path.join(root, "gone-dir"), slug: "s", thread: "t" };
  const running = agent.ask(key, { text: "问一句" });
  await Promise.resolve();
  assert.equal(seen[0].cwd, sessionsRoot, "工作区不在就落到中立目录");
  assert.ok(fs.existsSync(sessionsRoot));
  agent.stop(key);
  await running.catch(() => {});
  fs.rmSync(root, { recursive: true, force: true });
});

test("没有工作区那个占位串与页面那一份同值（跨包不共享常量，靠这条把两边钉在一起）", () => {
  assert.equal(NO_WORKSPACE, "~no-workspace");
});

test("每一条链都带 `--session-id`：闲置释放后重新拉起时上下文能接上", async () => {
  const { agent, spawned, spawns } = makePool();
  const running = agent.ask(KEY, { text: "第一句" });
  await Promise.resolve();
  assert.ok(spawns[0].args.includes("--session-id"), JSON.stringify(spawns[0].args));
  assert.ok(spawns[0].args.includes("--approve"), "学习台带 --approve（D649）");
  assert.equal(spawns[0].args[spawns[0].args.indexOf("--session-id") + 1], "chain");
  assert.ok(spawns[0].args.includes("--session-dir"));
  spawned[0].emit("event", { type: "agent_settled" });
  await running;
});

test("工具面与写入线（#893）：只声明五个工具、只加载写入线扩展、cwd 落在学习台目录", async () => {
  const files = path.join("/state/learning/topics/topic-1", "files");
  const { agent, spawned, spawns } = makePool({ filesDirOf: () => files, guardPath: "/state/ext/learning-guard.ts" });
  const running = agent.ask(KEY, { text: "讲讲索引" });
  await Promise.resolve();

  const at = (flag) => spawns[0].args[spawns[0].args.indexOf(flag) + 1];
  assert.equal(at("--tools"), "read,grep,find,ls,write", "工具面就是这五个（不给 bash / codemode）");
  assert.ok(spawns[0].args.includes("--no-extensions"), "别把网页会话那些扩展带进学习台");
  assert.equal(at("--extension"), "/state/ext/learning-guard.ts", "写入线扩展要在 -e 里");
  assert.ok(spawns[0].args.includes(nativeCatalogPath()), "Copilot direct 凭据靠它换端点，缺了就 401");
  assert.equal(spawns[0].cwd, path.dirname(files), "cwd 是这个学习台自己的目录（相对路径就落在这儿）");
  assert.equal(spawns[0].env?.PI_LEARNING_FILES, files, "扩展靠这个环境变量知道唯一可写根");

  spawned[0].emit("event", { type: "agent_settled" });
  await running;
});

test("没给 filesDirOf（老用法）时不硬塞 cwd 与工具面：行为与 #893 之前一样", async () => {
  const { agent, spawned, spawns } = makePool();
  const running = agent.ask(KEY, { text: "讲讲索引" });
  await Promise.resolve();
  // 工具面与扩展仍然收紧（这是会话本身的性质，不取决于谁知道 files/ 在哪）。
  assert.ok(spawns[0].args.includes("--tools"));
  assert.equal(spawns[0].env?.PI_LEARNING_FILES, undefined);
  spawned[0].emit("event", { type: "agent_settled" });
  await running;
});
