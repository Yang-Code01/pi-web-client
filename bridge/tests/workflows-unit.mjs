// 自定义工作流存盘（bridge/src/workflows.ts）：清洗、读写、坏文件跳过。
// node --experimental-strip-types --test bridge/tests/workflows-unit.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wf-store-"));
process.env.PI_AGENT_DIR = path.join(tmp, "agent");
const { deleteWorkflow, listWorkflows, sanitizeWorkflow, saveWorkflow, workflowDir } =
  await import("../src/workflows.ts");

test("清洗：坏 id、重复步骤、悬空去向、指回自己都去掉", () => {
  const w = sanitizeWorkflow({
    id: "my-flow",
    name: "  ",
    summary: 3,
    steps: [
      { id: "a", label: "A", desc: "x", skill: "/skill:grill-me", next: ["b", "a", "nope"], optional: "yes" },
      { id: "a", label: "dup" },
      { id: "bad id!", label: "x" },
      { id: "b", label: "", skills: ["tdd", "tdd", "bad skill"] },
    ],
    start: "zzz",
  });
  assert.equal(w.name, "my-flow");
  assert.equal(w.summary, "");
  assert.deepEqual(
    w.steps.map((s) => s.id),
    ["a", "b"],
  );
  assert.equal(w.steps[0].skill, "grill-me");
  assert.deepEqual(w.steps[0].next, ["b"]);
  assert.ok(!("optional" in w.steps[0]));
  assert.equal(w.steps[1].label, "b");
  assert.deepEqual(w.steps[1].skills, ["tdd"]);
  assert.ok(!("start" in w));
  assert.equal(sanitizeWorkflow({ id: "../x", steps: [{ id: "a" }] }), null);
  assert.equal(sanitizeWorkflow({ id: "x", steps: [] }), null);
});

test("全局 / 项目各存各的，删了就没了；坏文件跳过", () => {
  const cwd = path.join(tmp, "repo");
  const flow = { id: "f1", name: "F1", summary: "", steps: [{ id: "a", label: "A", desc: "" }] };
  saveWorkflow("global", cwd, flow);
  saveWorkflow("project", cwd, { ...flow, name: "项目版" });
  fs.writeFileSync(path.join(workflowDir("project", cwd), "broken.json"), "{oops");
  assert.deepEqual(
    listWorkflows(workflowDir("global", cwd)).map((w) => w.name),
    ["F1"],
  );
  assert.deepEqual(
    listWorkflows(workflowDir("project", cwd)).map((w) => w.name),
    ["项目版"],
  );
  assert.ok(fs.existsSync(path.join(cwd, ".pi", "workflows", "f1.json")));
  assert.equal(deleteWorkflow("project", cwd, "f1"), true);
  assert.equal(deleteWorkflow("project", cwd, "../../etc"), false);
  assert.deepEqual(listWorkflows(workflowDir("project", cwd)), []);
  assert.throws(() => saveWorkflow("project", null, flow), /全局/);
  assert.throws(() => saveWorkflow("global", cwd, { id: "x", steps: [] }), /至少/);
});
