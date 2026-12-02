// 工作流流程图排版（web/src/workflow-graph.ts）：分层、汇合、跨层边。
// node --experimental-strip-types --test web/tests/workflow-graph-unit.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { stepSources, workflowGraph } from "../src/workflow-graph.ts";
import { workflowById } from "../src/workflow.ts";

test("主流程：最长路径分层，并行两条落在同一层，汇合在下一层", () => {
  const graph = workflowGraph(workflowById("matt-main"));
  const at = Object.fromEntries(graph.nodes.map((node) => [node.id, node.depth]));
  assert.deepEqual(at, {
    grill: 0,
    prototype: 1,
    spec: 2,
    tickets: 3,
    implement: 4,
    "implement-spec": 4,
    review: 5,
    ship: 6,
  });
  assert.equal(graph.depth, 7);
  assert.equal(graph.breadth, 2);
  const impl = graph.nodes.find((node) => node.id === "implement");
  assert.deepEqual([impl.col, impl.width], [0, 2]);
});

test("跨层边单独编号，普通边不占通道", () => {
  const graph = workflowGraph(workflowById("matt-main"));
  const skips = graph.edges.filter((edge) => edge.skip).map((edge) => `${edge.from}>${edge.to}:${edge.lane}`);
  assert.deepEqual(skips, ["grill>spec:1", "grill>implement:2", "spec>implement:3"]);
  assert.ok(graph.edges.filter((edge) => !edge.skip).every((edge) => edge.lane === 0));
  assert.equal(graph.edges.find((edge) => edge.from === "grill" && edge.to === "prototype").primary, true);
});

test("没写 next 的流程就是一条直线", () => {
  const graph = workflowGraph(workflowById("matt-bug"));
  assert.deepEqual(
    graph.nodes.map((node) => node.depth),
    [0, 1, 2, 3],
  );
  assert.equal(graph.breadth, 1);
  assert.ok(graph.edges.every((edge) => !edge.skip && edge.primary));
});

test("来自：汇合点有两条来路，起点没有", () => {
  const workflow = workflowById("matt-main");
  assert.deepEqual(stepSources(workflow, "review"), ["implement", "implement-spec"]);
  assert.deepEqual(stepSources(workflow, "grill"), []);
});

test("坏数据：环路不死循环，起点走不到的步骤也不丢", () => {
  const workflow = {
    id: "x",
    name: "x",
    summary: "",
    steps: [
      { id: "a", label: "a", desc: "", next: ["b"] },
      { id: "b", label: "b", desc: "", next: ["a"] },
      { id: "c", label: "c", desc: "", next: [] },
    ],
  };
  const graph = workflowGraph(workflow);
  assert.equal(graph.nodes.length, 3);
  assert.ok(graph.nodes.every((node) => Number.isFinite(node.depth)));
});
