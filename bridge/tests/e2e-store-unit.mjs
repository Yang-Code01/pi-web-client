/**
 * e2e 用例库存储的单元测试（D559 / D560 / D563）。
 *
 * 跑法：`node --experimental-strip-types --test bridge/tests/e2e-store-unit.mjs`
 * 每个用例都把 `PI_WEB_STATE` 指到一个临时目录：不碰真的状态目录，也不碰任何人的用例。
 *
 * **每条用例自己起现场**（`beforeEach` 清空 + 建一条 ABC-123 的夹具）：以前是第 3 条建、第 7 条改名、
 * 第 12 条删的链式共享，单跑任何一条都拿不到前一条的数据，`--test-name-pattern` 一用就红。
 *
 * 钉住的几件事：
 * - 目录名就是身份：非法名字一律拒绝，不做 slug 化（否则页面上的名字与盘上对不上）；
 * - 账本（最近 5 次）放在用例目录**之外**：用例目录将来要能整包发布 / 进 git；
 * - 组没有组表：改组名 = 批量改这一组里每条用例的 `case.json`；
 * - 覆盖写之前先确认旧文件读得出来（读不动就拒写，别把命令 / 期望擦成空）。
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-e2e-state-"));
process.env.PI_WEB_STATE = stateRoot;

const { asText, checkName, looksLikeTicket, RUN_KEEP } = await import("../src/e2e/model.ts");
const { e2eRoot, listCases, readCase, recordRun, removeCase, renameGroup, runsRoot, saveCase } =
  await import("../src/e2e/store.ts");
const { BATCH_KEEP, allBatchSummaries, batchesRoot, readBatches, recordBatch } = await import("../src/e2e/batch.ts");
const { artifactsRoot, cleanAll, cleanStats } = await import("../src/e2e/clean.ts");

// 收尾删掉临时状态目录（node:test 下断言失败也是一次正常退出，照样走这里）。
process.on("exit", () => {
  try {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  } catch {
    /* 删不掉就留着，别在退出时抛 */
  }
});

const FIX = { group: "ABC-123", name: "登录后能进首页" };

/** 每个用例一条干净的现场 + 一条夹具（单独跑也不会缺数据）。 */
beforeEach(() => {
  fs.rmSync(e2eRoot(), { recursive: true, force: true });
  fs.rmSync(runsRoot(), { recursive: true, force: true });
  fs.rmSync(batchesRoot(), { recursive: true, force: true });
  fs.rmSync(artifactsRoot(), { recursive: true, force: true });
  saveCase({ ...FIX, meta: { command: "npm run e2e:login", cwd: "/tmp", expect: "进首页" } });
});

test("名字校验：拒绝路径分隔符、点开头与系统保留名", () => {
  assert.equal(checkName("组", "ABC-123"), null);
  assert.equal(checkName("用例", "登录后能进首页"), null);
  assert.match(checkName("组", ""), /请填写/);
  assert.match(checkName("组", "a/b"), /不能包含/);
  assert.match(checkName("组", "a\\b"), /不能包含/);
  assert.match(checkName("组", ".hidden"), /点开头/);
  assert.match(checkName("组", "con"), /系统保留名/);
});

test("组名像不像票号", () => {
  assert.equal(looksLikeTicket("ABC-123"), true);
  assert.equal(looksLikeTicket("登录回归"), false);
  assert.equal(looksLikeTicket("abc-123"), false);
});

test("unknown 收口：字符串原样、数字转字符串、别的给空串", () => {
  assert.equal(asText("x"), "x");
  assert.equal(asText(7), "7");
  assert.equal(asText({}), "");
  assert.equal(asText(null), "");
  assert.equal(asText("abcdef", 3), "abc");
});

test("新建 → 列表 → 读取：正文是桥写的骨架", () => {
  const dir = path.join(e2eRoot(), FIX.group, FIX.name);
  assert.match(readCase(FIX.group, FIX.name).body, /## 步骤/);
  assert.ok(fs.existsSync(path.join(dir, "case.json")));
  assert.ok(fs.existsSync(path.join(dir, "CASE.md")));

  const list = listCases();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, FIX.name);
  assert.deepEqual(readCase(FIX.group, FIX.name).runs, []);
});

test("覆盖保存保留 createdAt（编辑不改老时间）", () => {
  const before = readCase(FIX.group, FIX.name);
  const after = saveCase({ ...FIX, body: "# 改过", meta: { command: "x" } });
  assert.equal(after.createdAt, before.createdAt);
  assert.equal(after.body, "# 改过");
  assert.equal(after.command, "x");
  // 没传的字段沿用盘上那份。
  assert.equal(after.cwd, "/tmp");
});

test("手工用例：命令为空也算正牌条目", () => {
  saveCase({ group: "手工", name: "人工点一遍", meta: { command: "" } });
  assert.equal(readCase("手工", "人工点一遍").command, "");
});

test("账本只留最近 5 次，且落在用例目录之外", () => {
  for (let i = 0; i < RUN_KEEP + 2; i++) {
    recordRun(FIX.group, FIX.name, { result: i === 0 ? "pass" : "fail", note: `第 ${i} 次` });
  }
  const runs = readCase(FIX.group, FIX.name).runs;
  assert.equal(runs.length, RUN_KEEP);
  assert.equal(runs[0].note, `第 ${RUN_KEEP + 1} 次`);
  assert.equal(fs.existsSync(path.join(e2eRoot(), FIX.group, FIX.name, "runs.json")), false);
  assert.ok(fs.existsSync(path.join(runsRoot(), FIX.group, `${FIX.name}.json`)));
});

test("改名：用例搬到新名字，旧目录不留幽灵，账本跟着走", () => {
  recordRun(FIX.group, FIX.name, { result: "pass" });
  saveCase({ group: FIX.group, name: "登录-改名后", from: FIX });
  assert.equal(readCase(FIX.group, FIX.name), null);
  const moved = readCase(FIX.group, "登录-改名后");
  assert.equal(moved.runs.length, 1);
  assert.equal(moved.group, FIX.group);
  assert.equal(moved.command, "npm run e2e:login", "字段跟着搬");
});

test("改名时整块搬目录：shots/ 这类附带文件不能跟着名字一起没了", () => {
  const dir = path.join(e2eRoot(), FIX.group, FIX.name);
  fs.mkdirSync(path.join(dir, "shots"), { recursive: true });
  fs.writeFileSync(path.join(dir, "shots", "a.png"), "fake-png");
  saveCase({ group: FIX.group, name: "带截图-新名", from: FIX });
  assert.ok(fs.existsSync(path.join(e2eRoot(), FIX.group, "带截图-新名", "shots", "a.png")));
  assert.ok(!fs.existsSync(dir));
});

test("旧位置（from）来自页面帧：名字不合法直接拒，不拿它去拼路径", () => {
  assert.throws(
    () => saveCase({ group: FIX.group, name: "x", from: { group: "../../escape", name: "x" } }),
    /不能包含/,
  );
  assert.throws(() => saveCase({ group: FIX.group, name: "x", from: { group: FIX.group, name: "../x" } }), /不能包含/);
});

test("改组名 = 批量改这一组里每条的 group 字段；撞名拒绝", () => {
  saveCase({ group: "手工", name: "别组的一条" });
  const n = renameGroup(FIX.group, "ABC-456");
  assert.equal(n, 1);
  assert.equal(readCase(FIX.group, FIX.name), null);
  assert.equal(readCase("ABC-456", FIX.name).group, "ABC-456");
  assert.throws(() => renameGroup("ABC-456", "手工"), /已经存在/);
});

test("删除：组空了就一起消失（没有空组），别的组不受影响", () => {
  saveCase({ group: "单独", name: "只有一条" });
  assert.equal(removeCase("单独", "只有一条"), true);
  assert.equal(fs.existsSync(path.join(e2eRoot(), "单独")), false);
  assert.equal(listCases().length, 1, "只剩夹具那条");
  assert.equal(removeCase("不存在", "也没有"), false);
});

test("覆盖写前的闸：case.json 读不出来就拒绝保存，命令 / 期望原样留着", () => {
  const dir = path.join(e2eRoot(), FIX.group, FIX.name);
  const file = path.join(dir, "case.json");
  fs.writeFileSync(file, "{ 半截");
  assert.throws(() => saveCase({ ...FIX, body: "# 新正文" }), /读不出来/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ 半截", "盘上那份一个字都不该动");
});

test("正文读不动时 readCase 抛错，而不是回退成骨架", () => {
  const dir = path.join(e2eRoot(), FIX.group, FIX.name);
  fs.rmSync(path.join(dir, "CASE.md"));
  fs.mkdirSync(path.join(dir, "CASE.md")); // 目录：readFileSync 会抛 EISDIR，不是「文件不在」
  assert.throws(() => readCase(FIX.group, FIX.name), /EISDIR|EACCES|EPERM|illegal operation/i);
});

test("列表跳过读不动的 case.json，而不是摆一条空壳用例", () => {
  saveCase({ group: "BAD-0", name: "坏的", meta: { command: "echo hi" } });
  fs.writeFileSync(path.join(e2eRoot(), "BAD-0", "坏的", "case.json"), "{ 半截");
  const names = listCases().map((c) => `${c.group}/${c.name}`);
  assert.deepEqual(names, [`${FIX.group}/${FIX.name}`], "坏的那条被跳过，不是显示成空字段");
});

test("改组名跳过读不动的元数据，不把它擦成空字段", () => {
  saveCase({ group: "BAD-3", name: "a", meta: { command: "echo a", expect: "A" } });
  saveCase({ group: "BAD-3", name: "b", meta: { command: "echo b" } });
  fs.writeFileSync(path.join(e2eRoot(), "BAD-3", "a", "case.json"), "{ 半截");
  const n = renameGroup("BAD-3", "BAD-4");
  assert.equal(n, 1, "读得动的那条才算搬成功");
  assert.equal(
    fs.readFileSync(path.join(e2eRoot(), "BAD-4", "a", "case.json"), "utf8"),
    "{ 半截",
    "坏的那份原样跟过去",
  );
  assert.equal(readCase("BAD-4", "b").command, "echo b", "好的那条字段没被清空");
});

test("只改大小写不算撞名（Windows / macOS 上 existsSync 不区分大小写）", () => {
  saveCase({ group: "Case", name: "Login", from: { group: FIX.group, name: FIX.name } });
  // 组与用例都只改大小写：不该报「已经存在」。
  saveCase({ group: "Case", name: "login", from: { group: "Case", name: "Login" } });
  assert.equal(readCase("Case", "login").name, "login");
  const n = renameGroup("Case", "case");
  assert.equal(n, 1);
  assert.equal(readCase("case", "login").group, "case");
});

test("新建（create）撞上已有用例：报错，不覆盖", () => {
  assert.throws(() => saveCase({ ...FIX, create: true, body: "# 新的" }), /已经有叫/);
  assert.equal(readCase(FIX.group, FIX.name).command, "npm run e2e:login", "原来那条的字段没被冲掉");
});

test("非法名字不进盘", () => {
  assert.throws(() => saveCase({ group: "a/b", name: "x" }), /不能包含/);
});

const batchSnapshot = {
  group: FIX.group,
  name: FIX.name,
  stage: "run",
  status: "pass",
  startedAt: 1000,
  endedAt: 2000,
  log: "",
  tail: "ok",
  steps: [{ id: "run", status: "done", log: "ok" }],
  artifacts: [{ name: "a.png", rel: "output/a.png", path: "/tmp/a.png", size: 3, kind: "image" }],
};

test("批量执行记录：每组只留最近 5 条，摘要只带计数不带快照", () => {
  for (let i = 0; i < BATCH_KEEP + 2; i++) {
    recordBatch({
      id: `b${i}`,
      group: FIX.group,
      suite: "",
      scope: "group",
      status: "done",
      startedAt: 1000 + i,
      endedAt: 2000 + i,
      items: [{ name: FIX.name, status: i === 0 ? "fail" : "pass", run: batchSnapshot }],
    });
  }
  const list = readBatches(FIX.group);
  assert.equal(list.length, BATCH_KEEP);
  assert.equal(list[0].id, `b${BATCH_KEEP + 1}`);
  assert.equal(list[0].items[0].run?.steps?.[0]?.log, "ok");
  const sum = allBatchSummaries().find((x) => x.group === FIX.group && x.id === `b${BATCH_KEEP + 1}`);
  assert.ok(sum, "摘要应包含最新一条批量记录");
  assert.equal(sum.total, 1);
  assert.equal(sum.fail, 0);
  assert.equal(Object.hasOwn(sum, "items"), false);
});

test("批量记录随改组名搬走；组删空收掉，删单条不改写历史", () => {
  recordBatch({
    id: "b1",
    group: FIX.group,
    suite: "",
    scope: "group",
    status: "done",
    startedAt: 1000,
    endedAt: 2000,
    items: [{ name: FIX.name, status: "pass" }],
  });
  renameGroup(FIX.group, "ABC-456");
  assert.equal(readBatches(FIX.group).length, 0);
  assert.equal(readBatches("ABC-456").length, 1);
  saveCase({ group: "ABC-456", name: "第二条" });
  removeCase("ABC-456", FIX.name);
  assert.equal(readBatches("ABC-456").length, 1, "删单条不改写历史批量记录");
  removeCase("ABC-456", "第二条");
  assert.equal(readBatches("ABC-456").length, 0, "组删空后批量记录一起收掉");
});

test("一键清理：清空回归记录、批量记录与整个 e2e-artifacts，用例文件不动；统计按真实磁盘占用", () => {
  recordRun(FIX.group, FIX.name, { result: "pass", note: "via agent" });
  recordBatch({
    id: "b1",
    group: FIX.group,
    suite: "",
    scope: "group",
    status: "aborted",
    startedAt: 1000,
    endedAt: 2000,
    items: [{ name: FIX.name, status: "blocked", error: "已中止执行" }],
  });
  const artRoot = artifactsRoot();
  fs.mkdirSync(path.join(artRoot, "run-old", "output"), { recursive: true });
  fs.writeFileSync(path.join(artRoot, "run-old", "output", "a.bin"), Buffer.alloc(102400));
  fs.mkdirSync(path.join(artRoot, "agent-x"), { recursive: true });
  fs.writeFileSync(path.join(artRoot, "agent-x", "note.txt"), "hello");

  const stats = cleanStats();
  assert.equal(stats.groups, 1);
  assert.equal(stats.cases, 1);
  assert.equal(stats.runs, 1);
  assert.equal(stats.batches, 1);
  assert.equal(stats.artifactDirs, 2);
  assert.equal(stats.artifactBytes, 102405);

  assert.deepEqual(cleanAll(), stats);
  assert.equal(readCase(FIX.group, FIX.name).runs.length, 0);
  assert.equal(readBatches(FIX.group).length, 0);
  assert.equal(fs.existsSync(path.join(artRoot, "run-old")), false);
  assert.equal(fs.existsSync(path.join(artRoot, "agent-x")), false);
  assert.ok(fs.existsSync(path.join(e2eRoot(), FIX.group, FIX.name, "CASE.md")), "用例文件不受影响");

  const again = cleanAll();
  assert.equal(again.runs, 0);
  assert.equal(again.batches, 0);
  assert.equal(again.artifactDirs, 0);
  assert.equal(again.artifactBytes, 0);
});
