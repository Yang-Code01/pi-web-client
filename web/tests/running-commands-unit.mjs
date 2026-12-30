/**
 * 「运行中命令模型」（#1183）：给定工具事件 / 终端帧的序列与时间，应当出现哪些行。
 *
 * Run: node --experimental-strip-types --test web/tests/running-commands-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { RunningCommands } from "../src/running-commands.ts";
import { isLongTask } from "../src/running-command-kind.ts";

// 行为用例用短命令名：范围过滤在文件末尾单独测。
const allCommands = () => new RunningCommands(() => true);

const T0 = 1_000_000;
const at = (seconds) => T0 + seconds * 1000;

const start = (model, id, command, seconds = 0, { name = "bash", sessionId = "s1", args = {} } = {}) =>
  model.tool(
    { type: "tool", phase: "start", sessionId, toolCallId: id, name, args: { command, ...args } },
    at(seconds),
  );
const update = (model, id, partial, seconds, sessionId = "s1") =>
  model.tool({ type: "tool", phase: "update", sessionId, toolCallId: id, partial }, at(seconds));
const commandsOf = (view) => view.rows.map((row) => row.command);

test("bash / powershell 运行超过 3 秒才出现一行，带命令与用时", () => {
  const model = allCommands();
  start(model, "c1", "npm install");
  start(model, "c2", "Get-ChildItem", 0, { name: "powershell" });
  assert.deepEqual(model.view("s1", at(2.9)).rows, []);
  const view = model.view("s1", at(5));
  assert.deepEqual(commandsOf(view), ["npm install", "Get-ChildItem"]);
  assert.equal(view.rows[0].status, "running");
  assert.equal(view.rows[0].elapsedMs, 5000);
  assert.equal(view.rows[0].background, false);
  assert.equal(view.rows[0].stop, "turn");
  assert.equal(view.rows[0].dismissable, false);
});

test("非命令类工具与别的会话的命令不出现", () => {
  const model = allCommands();
  start(model, "c1", "x", 0, { name: "read" });
  start(model, "c2", "bg", 0, { name: "bg_run" });
  start(model, "c3", "other", 0, { sessionId: "s2" });
  assert.deepEqual(model.view("s1", at(10)).rows, []);
  assert.deepEqual(commandsOf(model.view("s2", at(10))), ["other"]);
});

test("最新一行与末尾 10 行随运行中输出更新；空行不算", () => {
  const model = allCommands();
  start(model, "c1", "npm install");
  assert.equal(model.view("s1", at(4)).rows[0].latestLine, "");
  update(model, "c1", `${Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join("\n")}\n\n`, 4);
  const [row] = model.view("s1", at(5)).rows;
  assert.equal(row.latestLine, "line 15");
  assert.equal(row.tail.length, 10);
  assert.equal(row.tail[0], "line 6");
});

test("回车刷新只显示最新状态，颜色码与光标控制码清掉", () => {
  const model = allCommands();
  start(model, "c1", "wget x");
  update(model, "c1", "\u001b[32m开始\u001b[0m\r\n 10% [=>   ]\r 45% [==>  ]\r", 4);
  assert.deepEqual(model.view("s1", at(5)).rows[0].tail, ["开始", " 45% [==>  ]"]);
  // ConPTY 用光标定位换行而不发 \n。
  update(model, "c1", "\u001b]0;title\u0007first\u001b[2;1Hsecond\u001b[K", 6);
  assert.deepEqual(model.view("s1", at(7)).rows[0].tail, ["first", "second"]);
});

test("百分比取最新一行里最后一个；认不出就是 null", () => {
  const model = allCommands();
  start(model, "c1", "dl");
  const percentAfter = (text) => {
    update(model, "c1", text, 4);
    return model.view("s1", at(5)).rows[0].percent;
  };
  assert.equal(percentAfter("Downloading 12% of 2 files, 45.5%"), 45.5);
  assert.equal(percentAfter("100%|██████████|"), 100);
  assert.equal(percentAfter("50 %"), 50);
  assert.equal(percentAfter("30% done\nResolving packages..."), null);
  assert.equal(percentAfter("GET http://x/a%20b.zip"), null);
  assert.equal(percentAfter("load 250% cpu"), null);
  assert.equal(percentAfter("45.2/100 MB"), null);
});

const end = (model, id, seconds, { isError = false, result = "", durationMs, sessionId = "s1" } = {}) =>
  model.tool({ type: "tool", phase: "end", sessionId, toolCallId: id, isError, result, durationMs }, at(seconds));

test("成功的行显示完成与用时，几秒后自己消失", () => {
  const model = allCommands();
  start(model, "c1", "make");
  end(model, "c1", 12, { result: "done", durationMs: 11_500 });
  const [row] = model.view("s1", at(13)).rows;
  assert.equal(row.status, "done");
  assert.equal(row.elapsedMs, 11_500);
  assert.equal(row.latestLine, "done");
  assert.equal(row.stop, null);
  assert.equal(row.dismissable, false);
  assert.deepEqual(model.view("s1", at(15.1)).rows, []);
});

test("几秒内结束的命令，不论成败都不出现", () => {
  const model = allCommands();
  start(model, "ok", "ls");
  start(model, "bad", "false");
  end(model, "ok", 1);
  end(model, "bad", 2, { isError: true });
  assert.deepEqual(model.view("s1", at(2.5)).rows, []);
  assert.deepEqual(model.view("s1", at(20)).rows, []);
});

test("失败的行一直留着，× 关掉；发下一条消息时也清掉（只清本会话）", () => {
  const model = allCommands();
  start(model, "c1", "a");
  start(model, "c2", "b");
  start(model, "c3", "c", 0, { sessionId: "s2" });
  start(model, "c4", "still-running");
  end(model, "c1", 5, { isError: true, result: "boom\nCommand exited with code 1" });
  end(model, "c2", 5, { isError: true });
  end(model, "c3", 5, { isError: true, sessionId: "s2" });
  const view = model.view("s1", at(3600));
  const failed = view.rows.find((row) => row.command === "a");
  assert.equal(failed.status, "failed");
  assert.equal(failed.elapsedMs, 5000);
  assert.equal(failed.latestLine, "Command exited with code 1");
  assert.equal(failed.dismissable, true);
  model.dismiss("c1");
  assert.deepEqual(commandsOf(model.view("s1", at(3601))), ["still-running", "b"]);
  model.userSent("s1");
  assert.deepEqual(commandsOf(model.view("s1", at(3602))), ["still-running"]);
  assert.deepEqual(commandsOf(model.view("s2", at(3602))), ["c"]);
});

test("结束时的结果被桥截掉了尾部，仍显示最后一次运行中输出", () => {
  const model = allCommands();
  start(model, "c1", "build");
  update(model, "c1", "compiling\nerror: the real reason", 5);
  end(model, "c1", 6, { isError: true, result: "head ".repeat(4000) });
  assert.equal(model.view("s1", at(7)).rows[0].latestLine, "error: the real reason");
});

test("最多 3 行，其余计进「还有 N 个在运行」；AI 在等的优先于失败的", () => {
  const model = allCommands();
  start(model, "f", "failed", 0);
  end(model, "f", 4, { isError: true });
  for (const n of [1, 2]) start(model, `c${n}`, `cmd${n}`, n);
  let view = model.view("s1", at(20));
  assert.deepEqual(commandsOf(view), ["cmd1", "cmd2", "failed"]);
  assert.equal(view.overflow, 0);
  for (const n of [3, 4]) start(model, `c${n}`, `cmd${n}`, n);
  view = model.view("s1", at(20));
  assert.deepEqual(commandsOf(view), ["cmd1", "cmd2", "cmd3"]);
  assert.equal(view.overflow, 1);
});

test("needsTick：有东西在跑（含还没到 3 秒的）或完成行等着消失时为真", () => {
  const model = allCommands();
  assert.equal(model.view("s1", at(0)).needsTick, false);
  start(model, "c1", "make");
  assert.equal(model.view("s1", at(1)).needsTick, true);
  end(model, "c1", 10);
  assert.equal(model.view("s1", at(11)).needsTick, true);
  assert.equal(model.view("s1", at(20)).needsTick, false);
  start(model, "c2", "x", 20);
  end(model, "c2", 30, { isError: true });
  assert.equal(model.view("s1", at(31)).needsTick, false);
});

// ---- 终端标签 ----

const tab = (id, command, seconds, { owner = "s1", running = true, ...rest } = {}) => ({
  id,
  ai: true,
  owner,
  command,
  running,
  startedAt: at(seconds),
  exitCode: null,
  ...rest,
});
const opened = (model, id, command, seconds, options) =>
  model.term({ type: "term.opened", ...tab(id, command, seconds, options) }, at(seconds));
const data = (model, id, text, seconds) => model.term({ type: "term.data", id, data: text }, at(seconds));
const exit = (model, id, code, seconds) => model.term({ type: "term.exit", id, code }, at(seconds));
const termRun = (model, id, command, seconds, args = {}) =>
  start(model, id, command, seconds, { name: "term_run", args });
const oneRow = (model, seconds) => {
  const { rows } = model.view("s1", at(seconds));
  assert.equal(rows.length, 1, JSON.stringify(rows));
  return rows[0];
};

test("放到后台的终端命令一行，带后台标记、可停可收起；只看本会话的 AI 标签", () => {
  const model = allCommands();
  opened(model, "t1", "npm run dev", 0);
  opened(model, "t2", "other session", 0, { owner: "s2" });
  model.term({ type: "term.opened", id: "t3", shell: "pwsh", cwd: "/" }, at(0));
  data(model, "t1", "ready in ", 1);
  data(model, "t1", "300ms\r\n", 1);
  data(model, "t3", "user shell", 1);
  assert.deepEqual(model.view("s1", at(2)).rows, []);
  const row = oneRow(model, 8);
  assert.equal(row.command, "npm run dev");
  assert.equal(row.background, true);
  assert.equal(row.latestLine, "ready in 300ms");
  assert.equal(row.elapsedMs, 8000);
  assert.equal(row.termId, "t1");
  assert.equal(row.stop, "terminal");
  assert.equal(row.dismissable, true);
});

test("前台 term_run：工具调用与终端标签是同一条命令，只出一行", () => {
  const model = allCommands();
  termRun(model, "c1", "npm install", 0);
  assert.equal(oneRow(model, 4).termId, null);
  assert.equal(oneRow(model, 4).stop, "turn");
  opened(model, "t1", "npm install", 5);
  update(model, "c1", "stale partial", 6);
  data(model, "t1", "fetch 40%", 6);
  const row = oneRow(model, 10);
  assert.equal(row.termId, "t1");
  assert.equal(row.background, false);
  assert.equal(row.latestLine, "fetch 40%");
  assert.equal(row.percent, 40);
  assert.equal(row.stop, "terminal");
  assert.equal(row.dismissable, false);
});

test("前台 term_run 以非 0 退出是失败，0 是完成；工具结束帧不改结论", () => {
  for (const [code, status] of [
    [1, "failed"],
    [0, "done"],
  ]) {
    const model = allCommands();
    termRun(model, "c1", "make", 0);
    opened(model, "t1", "make", 0);
    exit(model, "t1", code, 10);
    assert.equal(oneRow(model, 10.5).status, status);
    end(model, "c1", 11, { result: `命令已结束，exit ${code}` });
    const row = oneRow(model, 11);
    assert.equal(row.status, status);
    assert.equal(row.background, false);
    assert.equal(row.elapsedMs, 10_000);
    assert.equal(row.stop, null);
  }
});

test("term_run 等待超时后命令仍在跑：转成后台行", () => {
  const model = allCommands();
  termRun(model, "c1", "pip install torch", 0);
  opened(model, "t1", "pip install torch", 0);
  end(model, "c1", 600, { result: "命令还在跑（终端标签 t1）" });
  let row = oneRow(model, 601);
  assert.equal(row.status, "running");
  assert.equal(row.background, true);
  // 10 分钟从转后台起算：默认等待超时正好 600 秒，不能一转后台就折掉。
  assert.equal(model.view("s1", at(1200)).rows.length, 1);
  assert.equal(model.view("s1", at(1201)).background.count, 1);
  exit(model, "t1", 2, 1202);
  row = oneRow(model, 1203);
  assert.equal(row.status, "failed");
  assert.equal(row.background, true);
});

test("wait:false 从一开始就是后台行；相同命令的两个调用各绑各的标签", () => {
  const model = allCommands();
  termRun(model, "bg", "watch", 0, { wait: false });
  opened(model, "t1", "watch", 0);
  end(model, "bg", 0.2, { result: "已启动（id t1）" });
  assert.equal(oneRow(model, 5).background, true);
  termRun(model, "fg", "watch", 6);
  opened(model, "t2", "watch", 6);
  const rows = model.view("s1", at(12)).rows;
  assert.deepEqual(
    rows.map((row) => [row.termId, row.background]),
    [
      ["t2", false],
      ["t1", true],
    ],
  );
});

test("刷新后用终端列表与回放取回仍在跑的标签；早已退出的不出现", () => {
  const model = allCommands();
  model.term(
    { type: "term.list", items: [tab("t1", "dev", 0), tab("t2", "old", 0, { running: false, exitCode: 1 })] },
    at(100),
  );
  assert.equal(oneRow(model, 100).elapsedMs, 100_000);
  model.term({ type: "term.replay", ...tab("t1", "dev", 0), data: "line a\nline b\n" }, at(101));
  model.term({ type: "term.replay", ...tab("t1", "dev", 0), data: "line a\nline b\n" }, at(102));
  assert.deepEqual(oneRow(model, 102).tail, ["line a", "line b"]);
});

test("标签被关掉（term.gone）后这一行消失；AI 还在等的工具调用也不再冒出来", () => {
  const model = allCommands();
  opened(model, "t1", "dev", 0);
  termRun(model, "c1", "make", 0);
  opened(model, "t2", "make", 0);
  model.term({ type: "term.gone", id: "t1" }, at(5));
  model.term({ type: "term.gone", id: "t2" }, at(5));
  assert.deepEqual(model.view("s1", at(6)).rows, []);
  end(model, "c1", 7, { result: "读结果失败" });
  assert.deepEqual(model.view("s1", at(8)).rows, []);
});

test("没起来的 term_run：报错留红行，没有标签又没报错的不谎称完成", () => {
  const model = allCommands();
  termRun(model, "c1", "denied", 0);
  termRun(model, "c2", "no-terminal", 0);
  end(model, "c1", 30, { isError: true, result: "blocked" });
  end(model, "c2", 30, { result: "没跑起来：太多了" });
  const row = oneRow(model, 31);
  assert.equal(row.command, "denied");
  assert.equal(row.status, "failed");
});

test("超过 3 行时 AI 在等的排在后台前面", () => {
  const model = allCommands();
  for (const n of [1, 2, 3]) opened(model, `t${n}`, `bg${n}`, n);
  start(model, "c1", "waiting", 10);
  const view = model.view("s1", at(20));
  assert.deepEqual(commandsOf(view), ["waiting", "bg1", "bg2"]);
  assert.equal(view.overflow, 1);
});

test("后台命令超过 10 分钟折成计数，可展开再收起；AI 在等的不折", () => {
  const model = allCommands();
  opened(model, "t1", "dev", 0);
  opened(model, "t2", "watch", 0);
  start(model, "c1", "long build", 0);
  let view = model.view("s1", at(600));
  assert.equal(view.rows.length, 3);
  assert.deepEqual(view.background, { count: 0, folded: true });
  view = model.view("s1", at(601));
  assert.deepEqual(commandsOf(view), ["long build"]);
  assert.deepEqual(view.background, { count: 2, folded: true });
  assert.equal(view.overflow, 0);
  model.toggleBackground("s1");
  view = model.view("s1", at(602));
  assert.deepEqual(commandsOf(view), ["long build", "dev", "watch"]);
  assert.deepEqual(view.background, { count: 2, folded: false });
  assert.deepEqual(model.view("s2", at(602)).background, { count: 0, folded: true });
  model.toggleBackground("s1");
  assert.equal(model.view("s1", at(603)).rows.length, 1);
  // 折起来的命令退出了照样报结果。
  exit(model, "t1", 1, 700);
  assert.equal(model.view("s1", at(701)).rows.find((row) => row.command === "dev").status, "failed");
});

test("× 收起的后台命令不再出现，终端列表再报一次也不回来", () => {
  const model = allCommands();
  opened(model, "t1", "dev", 0);
  model.dismiss("t1");
  model.term({ type: "term.list", items: [tab("t1", "dev", 0)] }, at(20));
  data(model, "t1", "x", 21);
  exit(model, "t1", 1, 22);
  assert.deepEqual(model.view("s1", at(30)).rows, []);
  assert.deepEqual(model.view("s1", at(700)).background, { count: 0, folded: true });
});

test("发下一条消息也清掉失败的终端行", () => {
  const model = allCommands();
  opened(model, "t1", "dev", 0);
  exit(model, "t1", 1, 5);
  assert.equal(oneRow(model, 6).status, "failed");
  model.userSent("s1");
  assert.deepEqual(model.view("s1", at(7)).rows, []);
});

test("断线期间退出或消失的标签，以重连后的终端列表为准", () => {
  const model = allCommands();
  opened(model, "t1", "a", 0);
  opened(model, "t2", "b", 0);
  model.term(
    { type: "term.list", items: [tab("t1", "a", 0, { running: false, exitCode: 1, endedAt: at(8) })] },
    at(50),
  );
  const row = oneRow(model, 50);
  assert.equal(row.status, "failed");
  assert.equal(row.elapsedMs, 8000);
});

// ---- 刷新页面 / 切回会话 ----

// `ts` 是那条助手消息开始生成的时刻，比命令真正开跑早；`startedAt` 是桥记的开跑时刻。
const toolItem = (id, command, seconds, { name = "bash", status = "running", ...rest } = {}) => ({
  id: `i:${id}`,
  kind: "tool",
  toolCallId: id,
  name,
  args: { command },
  ts: new Date(at(seconds - 30)).toISOString(),
  ...(status === "running" ? { startedAt: at(seconds) } : {}),
  status,
  ...rest,
});

test("刷新后从会话记录取回还在跑的命令，用时从命令开始算", () => {
  const model = allCommands();
  model.load(
    "s1",
    [
      { id: "u", kind: "user", text: "go", images: [] },
      toolItem("c0", "done already", 0, { status: "ok" }),
      toolItem("c1", "npm ci", 40),
    ],
    at(100),
  );
  const row = oneRow(model, 100);
  assert.equal(row.command, "npm ci");
  assert.equal(row.elapsedMs, 60_000);
  assert.equal(row.latestLine, "");
  update(model, "c1", "added 10 packages", 101);
  assert.equal(oneRow(model, 101).latestLine, "added 10 packages");
});

test("刷新后前台 term_run 与终端列表仍是一行，不论谁先到", () => {
  const item = toolItem("c1", "make", 0, { name: "term_run" });
  const list = { type: "term.list", items: [tab("t1", "make", 1)] };
  for (const listFirst of [true, false]) {
    const model = allCommands();
    if (listFirst) model.term(list, at(10));
    model.load("s1", [item], at(10));
    if (!listFirst) model.term(list, at(10));
    const row = oneRow(model, 10);
    assert.equal(row.termId, "t1", `listFirst=${listFirst}`);
    assert.equal(row.background, false, `listFirst=${listFirst}`);
    // 重复载入同一份记录不会多出一行。
    model.load("s1", [item], at(10));
    assert.equal(oneRow(model, 11).termId, "t1");
  }
});

test("切走期间结束的命令，切回来按会话记录收尾", () => {
  const model = allCommands();
  start(model, "ok", "good");
  start(model, "bad", "broken", 1);
  start(model, "fg", "make", 2, { name: "term_run" });
  opened(model, "t1", "make", 2);
  model.load(
    "s1",
    [
      toolItem("ok", "good", 0, { status: "ok", durationMs: 5000 }),
      toolItem("bad", "broken", 1, { status: "error", isError: true, result: "nope", durationMs: 5000 }),
      toolItem("fg", "make", 2, { name: "term_run", status: "ok" }),
    ],
    at(100),
  );
  const view = model.view("s1", at(100));
  assert.deepEqual(commandsOf(view), ["broken", "make"]);
  assert.equal(view.rows[0].status, "failed");
  assert.equal(view.rows[0].latestLine, "nope");
  assert.equal(view.rows[1].background, true);
});

test("载入记录之后又收到同一调用的开始帧，不会多出一行", () => {
  const model = allCommands();
  model.load("s1", [toolItem("c1", "make", 0, { name: "term_run" })], at(5));
  model.term({ type: "term.opened", ...tab("t1", "make", 0) }, at(0));
  termRun(model, "c1", "make", 6);
  assert.equal(oneRow(model, 10).elapsedMs, 10_000);
});

// ---- 审批 / 会话停下 / 热部署 / 时钟偏差 ----

const phase = (model, kind, id, seconds, { command = "npm i", name = "bash" } = {}) =>
  model.tool({ type: "tool", phase: kind, sessionId: "s1", toolCallId: id, name, args: { command } }, at(seconds));

test("等审批期间不显示、不计时；放行后从放行时起算", () => {
  const model = allCommands();
  start(model, "c1", "npm i");
  phase(model, "hold", "c1", 0.1);
  assert.deepEqual(model.view("s1", at(60)).rows, []);
  assert.equal(model.view("s1", at(60)).needsTick, false);
  phase(model, "resume", "c1", 100);
  assert.deepEqual(model.view("s1", at(102)).rows, []);
  assert.equal(oneRow(model, 105).elapsedMs, 5000);
});

test("还没开跑的工具条目（没有 startedAt）刷新后不取回", () => {
  const model = allCommands();
  model.load("s1", [{ ...toolItem("c1", "npm i", 0), startedAt: undefined }], at(10));
  assert.deepEqual(model.view("s1", at(60)).rows, []);
});

test("会话不再 running：AI 在等的行收掉，终端标签还在跑的转后台，失败行留着", () => {
  const model = allCommands();
  model.sessionRunning("s1", true, at(0));
  start(model, "bad", "broken");
  end(model, "bad", 5, { isError: true });
  start(model, "c1", "npm i");
  termRun(model, "c2", "make", 0);
  opened(model, "t1", "make", 0);
  model.sessionRunning("s1", false, at(10));
  const view = model.view("s1", at(60));
  assert.deepEqual(commandsOf(view), ["broken", "make"]);
  assert.equal(view.rows[1].background, true);
});

test("会话停下后迟到的放行帧与记录里的运行中条目都不再起行", () => {
  const model = allCommands();
  model.sessionRunning("s1", false, at(0));
  phase(model, "resume", "c1", 1);
  model.load("s1", [toolItem("c2", "npm ci", 0)], at(1));
  assert.deepEqual(model.view("s1", at(60)).rows, []);
});

test("热部署后记录里是 unknown 而会话仍在跑：行不撤", () => {
  const model = allCommands();
  model.sessionRunning("s1", true, at(0));
  start(model, "c1", "npm ci");
  termRun(model, "c2", "make", 0);
  opened(model, "t1", "make", 0);
  model.load("s1", [toolItem("c1", "npm ci", 0, { status: "unknown" })], at(20));
  const view = model.view("s1", at(20));
  assert.deepEqual(commandsOf(view), ["npm ci", "make"]);
  assert.equal(view.rows[1].background, false);
});

test("实时的 term.opened 按页面时间计时，不受桥与页面的时钟偏差影响", () => {
  const model = allCommands();
  model.term({ type: "term.opened", ...tab("t1", "dev", -600) }, at(0));
  assert.equal(oneRow(model, 5).elapsedMs, 5000);
  // 断线期间退出：用时按桥自己的起止算。
  model.term(
    { type: "term.list", items: [tab("t1", "dev", -600, { running: false, exitCode: 1, endedAt: at(-590) })] },
    at(20),
  );
  assert.equal(oneRow(model, 20).elapsedMs, 10_000);
});

test("停止按钮停的是什么：终端命令、整轮回复，或没有可停的", () => {
  const model = allCommands();
  start(model, "c1", "a");
  opened(model, "t1", "dev", 0);
  start(model, "c2", "b");
  end(model, "c2", 5, { isError: true });
  assert.deepEqual(
    ["c1", "t1", "c2", "nope"].map((id) => model.stopKind(id)),
    ["turn", "terminal", null, null],
  );
});

// ---- 范围：只画下载 / 安装类与有百分比的（D653） ----

test("下载 / 安装类命令认得出，普通命令与引号里的字样不算", () => {
  for (const command of [
    "npm install",
    "cd web && npm ci",
    "npm --prefix web ci",
    "pnpm add left-pad",
    "python -m pip install torch",
    "uv pip install -r requirements.txt",
    "sudo apt-get -y install jq",
    "winget install Git.Git",
    "timeout 600 git clone https://x/y.git",
    "curl -L -o a.zip https://x/a.zip",
    "wget https://x/a.zip",
    "Invoke-WebRequest https://x/a.zip -OutFile a.zip",
    "docker compose pull",
    "npx playwright install chromium",
  ])
    assert.equal(isLongTask(command), true, command);
  for (const command of [
    'cd "E:/repo" && git status',
    "cd E:/repo && timeout 15 git fetch origin main; git log",
    "grep -rn 'npm install' docs",
    "npm run typecheck",
    "curl -s http://127.0.0.1:7864/health",
    'curl -s -o /dev/null -w "%{http_code}" http://localhost/health',
    "curl -so NUL http://x",
    'curl --output="/dev/null" http://x',
    "npm " + "--aa ".repeat(40) + "run x",
    "node --test tests/install-unit.mjs",
    "git -C x log --oneline",
  ])
    assert.equal(isLongTask(command), false, command);
});

test("范围外的命令跑再久、失败了也不占行；打印过百分比后一直占行", () => {
  const model = new RunningCommands();
  start(model, "c1", "git fetch");
  start(model, "c2", "node build.mjs");
  start(model, "c3", "npm install");
  end(model, "c1", 5, { isError: true });
  assert.deepEqual(commandsOf(model.view("s1", at(20))), ["npm install"]);
  update(model, "c2", "bundling 40%", 21);
  assert.deepEqual(commandsOf(model.view("s1", at(22))), ["node build.mjs", "npm install"]);
  update(model, "c2", "bundling 40%\nwriting files", 23);
  assert.deepEqual(commandsOf(model.view("s1", at(24))), ["node build.mjs", "npm install"]);
});

test("放到后台的命令（启动的项目、服务）不论是什么命令都占行，崩了留红行（D654）", () => {
  const model = new RunningCommands();
  termRun(model, "c1", ".\\scripts\\start.bat", 0, { wait: false });
  opened(model, "t1", ".\\scripts\\start.bat", 0);
  end(model, "c1", 0.2);
  termRun(model, "c2", "node server.mjs", 0);
  opened(model, "t2", "node server.mjs", 0);
  // AI 还在等的普通命令不占行，等超时转到后台才出现。
  assert.deepEqual(commandsOf(model.view("s1", at(5))), [".\\scripts\\start.bat"]);
  end(model, "c2", 10, { result: "命令还在跑（终端标签 t2）" });
  assert.deepEqual(commandsOf(model.view("s1", at(11))), [".\\scripts\\start.bat", "node server.mjs"]);
  exit(model, "t1", 1, 20);
  assert.equal(model.view("s1", at(21)).rows.find((row) => row.termId === "t1").status, "failed");
});

test("百分比在写入时就记下：3 秒前打印、随后被盖过也算", () => {
  const model = new RunningCommands();
  start(model, "c1", "node build.mjs");
  update(model, "c1", "bundling \u001b[32m100%", 1);
  update(model, "c1", "bundling 100%\nwriting files", 2);
  termRun(model, "c2", "node pack.mjs", 0);
  opened(model, "t1", "node pack.mjs", 0);
  data(model, "t1", "4", 1);
  data(model, "t1", "0%\r\nwriting files", 2);
  assert.deepEqual(commandsOf(model.view("s1", at(5))), ["node build.mjs", "node pack.mjs"]);
});
