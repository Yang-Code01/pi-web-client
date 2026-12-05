/**
 * 学习台的写入线（#893）：`bridge/ext/learning-guard.ts` 的判定。
 *
 * 这一层是纯函数（`verdictOf`）：给定工具、参数、可写根与 cwd，给「拦 + 一句人话」或「放行」。
 * 真跑里它挂在 pi 的 `tool_call` 上，由 `agent.ts` 用 `--tools` + `--no-extensions` + `-e` 一起装进
 * 学习台子进程。这里只钉判定本身，不去起 pi。
 *
 *   node --experimental-strip-types bridge/tests/learning-guard-unit.mjs
 */
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { verdictOf } = await import("../ext/learning-guard.ts");

const TOPIC = path.join(os.tmpdir(), "learning-topic");
const ROOT = path.join(TOPIC, "files");
const scope = { root: ROOT, cwd: TOPIC };

const blocked = (tool, input, over = {}) => verdictOf(tool, input, { ...scope, ...over });
const assertBlocked = (verdict, hint) => {
  assert.ok(verdict && verdict.block, `应当拦下：${hint}`);
  assert.match(verdict.reason, /files\//, `拦下时要说清该写哪儿：${verdict.reason}`);
};

test("命令行类工具一个都不给：bash / powershell / codemode 都拦", () => {
  for (const tool of ["bash", "Bash", "powershell", "term_run", "codemode", "run_command"]) {
    const verdict = blocked(tool, { command: "ls" });
    assert.ok(verdict?.block, `${tool} 应当被拦`);
    assert.match(verdict.reason, /没有命令行工具/, verdict.reason);
  }
});

test("读、搜、找、列：不拦（学习台照样能查资料）", () => {
  for (const tool of ["read", "grep", "find", "ls", "tool_search"]) {
    assert.equal(blocked(tool, { path: "/etc/hosts" }), null, `${tool} 不该被拦`);
  }
});

test("写进 files/：相对路径与绝对路径都放行", () => {
  assert.equal(blocked("write", { path: "files/速查表.md", content: "x" }), null);
  assert.equal(blocked("write", { path: path.join(ROOT, "速查表.md") }), null);
  assert.equal(blocked("edit", { file_path: "files/a.md" }), null);
  assert.equal(blocked("write", { filePath: path.join(ROOT, "sub", "b.md") }), null);
});

test("写出 files/：一律拦下，并说清只能写 files/", () => {
  for (const target of ["topic.json", "../topic.json", "qa/m1.json", path.join(TOPIC, "topic.json")]) {
    assertBlocked(blocked("write", { path: target }), target);
  }
  // 绝对路径指到别人的目录也一样拦。
  assertBlocked(blocked("write", { path: path.join(os.tmpdir(), "outside.md") }), "绝对路径到外面");
  // `files/../topic.json`：字符串看着像在里面，解析完在外面。
  assertBlocked(blocked("write", { path: "files/../topic.json" }), "绕上级目录");
});

test("没配可写根：任何写入都拒（fail-closed，宁可不写也不写穿）", () => {
  const verdict = blocked("write", { path: "files/a.md" }, { root: "" });
  assert.equal(verdict?.block, true);
  assert.match(verdict.reason, /没有配可写目录/);
});

test("没说写哪个文件的写入：也拒（别猜一个默认路径）", () => {
  const verdict = blocked("write", { content: "x" });
  assert.equal(verdict?.block, true);
  assert.match(verdict.reason, /缺 path/);
});

test("写到可写根本身（path 是 files/ 这个目录）：拒 —— 那不是文件", () => {
  assertBlocked(blocked("write", { path: "files" }), "写到根目录");
});

test("cwd 不是学习台目录时，相对路径按 cwd 解析后照样比出外面", () => {
  const verdict = blocked("write", { path: "files/a.md" }, { cwd: os.tmpdir() });
  assert.equal(verdict?.block, true, "相对路径落在别的地方 → 拦");
});
