// 自定义工作流：合并来源 + 编辑操作（web/src/workflow-edit.ts）。
// node --experimental-strip-types --test web/tests/workflow-edit-unit.mjs

import test from "node:test";
import assert from "node:assert/strict";
import {
  addNext,
  appendAfter,
  blankWorkflow,
  copyWorkflow,
  insertBetween,
  makeDefaultNext,
  mergeWorkflows,
  plainWorkflow,
  removeNext,
  removeStep,
  uniqueId,
  updateStep,
  workflowProblems,
} from "../src/workflow-edit.ts";
import { stepNextIds, workflowById, WORKFLOWS } from "../src/workflow.ts";

const nexts = (w) => Object.fromEntries(w.steps.map((s) => [s.id, stepNextIds(w, s)]));

test("合并：项目 > 全局 > 内置，内置原位、自定义排后面", () => {
  const custom = { id: "zz", name: "Z 流程", summary: "", steps: [{ id: "a", label: "a", desc: "" }] };
  const g = { ...workflowById("matt-bug"), name: "全局改过" };
  const p = { ...workflowById("matt-bug"), name: "项目改过" };
  const merged = mergeWorkflows({ global: [g, custom], project: [p] });
  assert.equal(merged.length, WORKFLOWS.length + 1);
  const bug = merged.find((w) => w.id === "matt-bug");
  assert.deepEqual([bug.name, bug.origin, bug.overridesBuiltin], ["项目改过", "project", true]);
  assert.equal(merged.at(-1).id, "zz");
  assert.equal(merged.at(-1).overridesBuiltin, false);
  assert.equal(merged[0].origin, "builtin");
});

test("uniqueId：撞名加序号，中文名退回 custom", () => {
  assert.equal(uniqueId("matt-main", ["matt-main"]), "matt-main-2");
  assert.equal(uniqueId("我的流程", []), "custom");
  assert.equal(uniqueId("Bug Fix!", []), "bug-fix");
});

test("复制：新 id、隐式 next 写实", () => {
  const copy = copyWorkflow(
    workflowById("matt-bug"),
    "我的 bug",
    WORKFLOWS.map((w) => w.id),
  );
  assert.equal(copy.id, "matt-bug-2");
  assert.equal(copy.name, "我的 bug");
  assert.ok(copy.steps.every((s) => Array.isArray(s.next)));
  assert.deepEqual(nexts(copy), nexts(workflowById("matt-bug")));
});

test("在边上插一步：默认路线位置不变，新步骤接回原去向", () => {
  const w = workflowById("matt-main");
  const { workflow, id } = insertBetween(w, "grill", "spec", { label: "安全评审", skill: "security-review" });
  const s = nexts(workflow);
  assert.equal(id, "security-review");
  assert.deepEqual(s.grill, ["prototype", "security-review", "implement"]);
  assert.deepEqual(s["security-review"], ["spec"]);
  assert.equal(workflow.steps[workflow.steps.findIndex((x) => x.id === "grill") + 1].id, "security-review");
});

test("线性流程插一步后，后面的隐式关系不被挪乱", () => {
  const w = workflowById("matt-bug");
  const ids = w.steps.map((s) => s.id);
  const { workflow, id } = insertBetween(w, ids[0], ids[1], { label: "x" });
  const s = nexts(workflow);
  assert.deepEqual(s[ids[0]], [id]);
  assert.deepEqual(s[id], [ids[1]]);
  assert.deepEqual(s[ids[1]], [ids[2]]);
});

test("末尾追加 / 最前面插", () => {
  const w = workflowById("matt-bug");
  const last = w.steps.at(-1).id;
  const tail = appendAfter(w, last, { label: "复盘", skill: "retro" });
  assert.deepEqual(nexts(tail.workflow)[last], ["retro"]);
  const head = appendAfter(w, null, { label: "先想想" });
  assert.equal(head.workflow.start, head.id);
  assert.deepEqual(nexts(head.workflow)[head.id], [w.steps[0].id]);
});

test("删一步：前驱接到它的去向，不重复、不指回自己；删起点换起点", () => {
  const w = workflowById("matt-main");
  const out = removeStep(w, "prototype");
  assert.deepEqual(nexts(out).grill, ["spec", "implement"]);
  assert.ok(!out.steps.some((s) => s.id === "prototype"));
  const noStart = removeStep(w, "grill");
  assert.equal(noStart.start, "prototype");
  const one = { id: "o", name: "o", summary: "", steps: [{ id: "a", label: "a", desc: "" }] };
  assert.equal(removeStep(one, "a").steps.length, 1);
});

test("改步骤 / 去向：加分叉、设默认、去掉", () => {
  let w = copyWorkflow(workflowById("matt-bug"), "x", []);
  const [a, b, c] = w.steps.map((s) => s.id);
  w = updateStep(w, a, { label: "改名", skill: "", optional: false });
  assert.equal(w.steps[0].label, "改名");
  assert.ok(!("skill" in w.steps[0]) && !("optional" in w.steps[0]));
  w = addNext(w, a, c);
  w = addNext(w, a, a);
  assert.deepEqual(nexts(w)[a], [b, c]);
  w = makeDefaultNext(w, a, c);
  assert.deepEqual(nexts(w)[a], [c, b]);
  w = removeNext(w, a, b);
  assert.deepEqual(nexts(w)[a], [c]);
});

test("技能说明：编辑保留、空白删字段、旧流程缺字段照旧", () => {
  let w = copyWorkflow(workflowById("matt-bug"), "x", []);
  const id = w.steps[0].id;
  const note = w.steps[0].skillDesc;
  assert.ok(note && note.length > 20, "复制带走内置的技能说明");
  assert.equal(plainWorkflow(w).steps[0].skillDesc, note, "存盘那份保留技能说明");
  w = updateStep(w, id, { skillDesc: "第一行\n第二行" });
  assert.equal(w.steps[0].skillDesc, "第一行\n第二行", "多行说明原样保留");
  w = updateStep(w, id, { skillDesc: "  \n  " });
  assert.ok(!("skillDesc" in w.steps[0]), "只有空白就当没写，删掉字段");
  const old = { id: "o", name: "o", summary: "", steps: [{ id: "a", label: "a", desc: "" }] };
  assert.deepEqual(workflowProblems(old), []);
  assert.equal(plainWorkflow(old).steps[0].skillDesc, undefined, "缺字段的旧流程原样通过");
});

test("保存前检查", () => {
  assert.deepEqual(workflowProblems(blankWorkflow("新流程", "第一步", [])), []);
  assert.deepEqual(workflowProblems({ id: "x", name: " ", summary: "", steps: [{ id: "a", label: "", desc: "" }] }), [
    "name",
    "label",
  ]);
});
