/**
 * e2e 用例库存储的单元测试（D553 / D554 / D557）。
 *
 * 跑法：`node --experimental-strip-types --test bridge/tests/e2e-store-unit.mjs`
 * 每个用例都把 `PI_WEB_STATE` 指到一个临时目录：不碰真的状态目录，也不碰任何人的用例。
 *
 * 钉住的三件事：
 * - 目录名就是身份：非法名字一律拒绝，不做 slug 化（否则页面上的名字与盘上对不上）；
 * - 账本（最近 5 次）放在用例目录**之外**：用例目录将来要能整包发布 / 进 git；
 * - 组没有组表：改组名 = 批量改这一组里每条用例的 `case.json`。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-e2e-state-"));
process.env.PI_WEB_STATE = stateRoot;

const { checkName, looksLikeTicket, RUN_KEEP } = await import("../src/e2e/model.ts");
const { e2eRoot, listCases, readCase, recordRun, removeCase, renameGroup, runsRoot, saveCase } =
  await import("../src/e2e/store.ts");

// 收尾删掉临时状态目录（失败分支的 process.exit(1) 也要走到这里）。
process.on("exit", () => {
  for (const dir of [stateRoot]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 删不掉就留着，别在退出时抛 */
    }
  }
});

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${err.message}`);
  }
}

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

test("新建 → 列表 → 读取：正文是桥写的骨架", () => {
  const one = saveCase({
    group: "ABC-123",
    name: "登录后能进首页",
    meta: { command: "npm run e2e:login", cwd: "/tmp", expect: "进首页" },
  });
  assert.equal(one.group, "ABC-123");
  assert.equal(one.command, "npm run e2e:login");
  assert.match(one.body, /## 步骤/);
  assert.ok(fs.existsSync(path.join(e2eRoot(), "ABC-123", "登录后能进首页", "case.json")));
  assert.ok(fs.existsSync(path.join(e2eRoot(), "ABC-123", "登录后能进首页", "CASE.md")));

  const list = listCases();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "登录后能进首页");

  const read = readCase("ABC-123", "登录后能进首页");
  assert.equal(read.body, one.body);
  assert.deepEqual(read.runs, []);
});

test("覆盖保存保留 createdAt（编辑不改老时间）", () => {
  const before = readCase("ABC-123", "登录后能进首页");
  const after = saveCase({ group: "ABC-123", name: "登录后能进首页", body: "# 改过", meta: { command: "x" } });
  assert.equal(after.createdAt, before.createdAt);
  assert.equal(after.body, "# 改过");
  assert.equal(after.command, "x");
  // 没传的字段沿用盘上那份。
  assert.equal(after.cwd, "/tmp");
});

test("手工用例：命令为空也算正牌条目", () => {
  saveCase({ group: "手工", name: "人工点一遍", meta: { command: "" } });
  const one = readCase("手工", "人工点一遍");
  assert.equal(one.command, "");
});

test("账本只留最近 5 次，且落在用例目录之外", () => {
  for (let i = 0; i < RUN_KEEP + 2; i++) {
    recordRun("ABC-123", "登录后能进首页", { result: i === 0 ? "pass" : "fail", note: `第 ${i} 次` });
  }
  const runs = readCase("ABC-123", "登录后能进首页").runs;
  assert.equal(runs.length, RUN_KEEP);
  assert.equal(runs[0].note, `第 ${RUN_KEEP + 1} 次`);
  assert.equal(fs.existsSync(path.join(e2eRoot(), "ABC-123", "登录后能进首页", "runs.json")), false);
  assert.ok(fs.existsSync(path.join(runsRoot(), "ABC-123", "登录后能进首页.json")));
});

test("改名：用例搬到新名字，旧目录不留幽灵，账本跟着走", () => {
  saveCase({
    group: "ABC-123",
    name: "登录-改名后",
    from: { group: "ABC-123", name: "登录后能进首页" },
  });
  assert.equal(readCase("ABC-123", "登录后能进首页"), null);
  const moved = readCase("ABC-123", "登录-改名后");
  assert.equal(moved.runs.length, RUN_KEEP);
  assert.equal(moved.group, "ABC-123");
});

test("改名时整块搬目录：shots/ 这类附带文件不能跟着名字一起没了", () => {
  // 自己一个组：别的用例还在用 ABC-123 里那条，别把它们的现场搅了。
  saveCase({ group: "SHOTS-1", name: "带截图", meta: { command: "echo hi" } });
  const dir = path.join(e2eRoot(), "SHOTS-1", "带截图");
  fs.mkdirSync(path.join(dir, "shots"), { recursive: true });
  fs.writeFileSync(path.join(dir, "shots", "a.png"), "fake-png");
  saveCase({ group: "SHOTS-1", name: "带截图-新名", from: { group: "SHOTS-1", name: "带截图" } });
  assert.ok(fs.existsSync(path.join(e2eRoot(), "SHOTS-1", "带截图-新名", "shots", "a.png")));
  assert.ok(!fs.existsSync(path.join(e2eRoot(), "SHOTS-1", "带截图")));
  removeCase("SHOTS-1", "带截图-新名"); // 收拾干净：后面的用例还在数全局条数
});

test("旧位置（from）来自页面帧：名字不合法直接拒，不拿它去拼路径", () => {
  assert.throws(
    () => saveCase({ group: "ABC-123", name: "x", from: { group: "../../escape", name: "x" } }),
    /不能包含/,
  );
  assert.throws(() => saveCase({ group: "ABC-123", name: "x", from: { group: "ABC-123", name: "../x" } }), /不能包含/);
});

test("改组名 = 批量改这一组里每条的 group 字段；撞名拒绝", () => {
  const n = renameGroup("ABC-123", "ABC-456");
  assert.equal(n, 1);
  assert.equal(readCase("ABC-123", "登录-改名后"), null);
  assert.equal(readCase("ABC-456", "登录-改名后").group, "ABC-456");
  assert.throws(() => renameGroup("ABC-456", "手工"), /已经存在/);
});

test("删除：组空了就一起消失（没有空组）", () => {
  assert.equal(removeCase("ABC-456", "登录-改名后"), true);
  assert.equal(fs.existsSync(path.join(e2eRoot(), "ABC-456")), false);
  assert.equal(listCases().length, 1);
});

test("覆盖写前的闸：case.json 读不出来就拒绝保存，命令 / 期望原样留着", () => {
  saveCase({ group: "BAD-1", name: "坏元数据", meta: { command: "echo hi", expect: "进首页" } });
  const dir = path.join(e2eRoot(), "BAD-1", "坏元数据");
  const file = path.join(dir, "case.json");
  fs.writeFileSync(file, "{ 半截");
  assert.throws(() => saveCase({ group: "BAD-1", name: "坏元数据", body: "# 新正文" }), /读不出来/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ 半截", "盘上那份一个字都不该动");
  fs.rmSync(path.join(e2eRoot(), "BAD-1"), { recursive: true, force: true });
});

test("正文读不动时 readCase 抛错，而不是回退成骨架", () => {
  saveCase({ group: "BAD-2", name: "正文读不动", body: "# 原文" });
  const dir = path.join(e2eRoot(), "BAD-2", "正文读不动");
  fs.rmSync(path.join(dir, "CASE.md"));
  fs.mkdirSync(path.join(dir, "CASE.md")); // 目录：readFileSync 会抛 EISDIR，不是「文件不在」
  assert.throws(() => readCase("BAD-2", "正文读不动"), /EISDIR|EACCES|EPERM|illegal operation/i);
  fs.rmSync(path.join(e2eRoot(), "BAD-2"), { recursive: true, force: true });
});

test("改组名跳过读不动的元数据，不把它擦成空字段", () => {
  saveCase({ group: "BAD-3", name: "a", meta: { command: "echo a", expect: "A" } });
  saveCase({ group: "BAD-3", name: "b", meta: { command: "echo b" } });
  const badFile = path.join(e2eRoot(), "BAD-3", "a", "case.json");
  fs.writeFileSync(badFile, "{ 半截");
  const n = renameGroup("BAD-3", "BAD-4");
  assert.equal(n, 1, "读得动的那条才算搬成功");
  assert.equal(
    fs.readFileSync(path.join(e2eRoot(), "BAD-4", "a", "case.json"), "utf8"),
    "{ 半截",
    "坏的那份原样跟过去",
  );
  assert.equal(readCase("BAD-4", "b").command, "echo b", "好的那条字段没被清空");
  fs.rmSync(path.join(e2eRoot(), "BAD-4"), { recursive: true, force: true });
});

test("非法名字不进盘", () => {
  assert.throws(() => saveCase({ group: "a/b", name: "x" }), /不能包含/);
});

if (failed) {
  console.error(`\n${failed} 个用例失败`);
  process.exit(1);
}
console.log("\ne2e-store-unit: ok");
