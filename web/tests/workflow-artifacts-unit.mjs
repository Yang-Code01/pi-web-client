/**
 * 「这一步的产物」只回答时间窗里发生了什么：不猜、不跨步、不在没有证据时编记录。
 *
 * Run: node --experimental-strip-types web/tests/workflow-artifacts-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  stepArtifacts,
  stepBundle,
  stepCommands,
  stepLinks,
  stepTimeWindow,
  stepTranscript,
} from "../src/workflow-artifacts.ts";

const steps = [
  { step: { id: "spec" }, done: true, auto: true, manual: null, evidenceFrom: 1000, evidenceTs: 1000, optional: false },
  {
    step: { id: "tickets" },
    done: true,
    auto: true,
    manual: null,
    evidenceFrom: 2000,
    evidenceTs: 2000,
    optional: false,
  },
  { step: { id: "implement" }, done: false, auto: false, manual: null, optional: false },
];

const items = [
  {
    kind: "bash",
    ts: 1100,
    command: "gh issue create --title spec",
    output: "https://github.com/acme/app/issues/12",
    exitCode: 0,
  },
  { kind: "tool", ts: 1200, name: "write", args: { path: "docs/spec.md" }, result: "ok" },
  { kind: "tool", ts: 1500, name: "open_preview", args: { path: "docs/spec.md" } },
  { kind: "assistant", ts: 1300, text: "规格已经写好。" },
  { kind: "assistant", ts: 1700, text: "下一步拆票。" },
  { kind: "tool", ts: 1800, name: "edit", args: { file_path: "web/src/app.ts" }, result: "ok" },
  { kind: "tool", ts: 2500, name: "write", args: { path: "outside.md" } },
  { kind: "tool", ts: 1600, name: "open_preview", args: { path: "docs/other.md" } },
];

test("时间窗：从本步最早证据到下一步最早证据", () => {
  assert.deepEqual(stepTimeWindow(steps, 0, 9000), { from: 1000, to: 2000 });
  assert.deepEqual(stepTimeWindow(steps, 1, 9000), { from: 2000, to: 9000 }, "最后一步到 now");
  assert.equal(stepTimeWindow(steps, 2, 9000), null, "没有证据就没有窗口");
});

test("产物：只收写/交付，写入优先于打开，窗口外丢掉", () => {
  const window = stepTimeWindow(steps, 0, 9000);
  assert.deepEqual(stepArtifacts(items, window), [
    { path: "web/src/app.ts", ts: 1800, tool: "edit" },
    { path: "docs/other.md", ts: 1600, tool: "open_preview" },
    { path: "docs/spec.md", ts: 1200, tool: "write" },
  ]);
  assert.deepEqual(stepArtifacts(items, null), []);
});

test("链接：issue / PR 去重，从 bash 输出与正文里抓", () => {
  const window = stepTimeWindow(steps, 0, 9000);
  const links = stepLinks(
    [
      ...items,
      { kind: "assistant", ts: 1900, text: "见 https://github.com/acme/app/pull/7 。" },
      { kind: "tool", ts: 1950, name: "write", args: { path: "x" }, result: "https://github.com/acme/app/issues/12" },
    ],
    window,
  );
  assert.deepEqual(
    links.map((link) => link.url),
    ["https://github.com/acme/app/issues/12", "https://github.com/acme/app/pull/7"],
  );
  assert.deepEqual(
    links.map((link) => link.label),
    ["Issue #12", "PR #7"],
  );
});

test("命令：bash + 工具，跳过 open_preview，保留错误状态", () => {
  const window = stepTimeWindow(steps, 0, 9000);
  const commands = stepCommands(items, window);
  assert.deepEqual(
    commands.map((row) => row.label),
    ["gh issue create --title spec", "write docs/spec.md", "edit web/src/app.ts"],
  );
  assert.equal(commands[0].error, false);
  assert.equal(commands[2].name, "edit");
});

test("对话摘要：窗口内 assistant，取最近几条", () => {
  const window = stepTimeWindow(steps, 0, 9000);
  assert.deepEqual(
    stepTranscript(items, window).map((row) => row.text),
    ["规格已经写好。", "下一步拆票。"],
  );
  assert.deepEqual(
    stepTranscript(items, window, 1).map((row) => row.text),
    ["下一步拆票。"],
  );
});

test("bundle 汇总，缺证据时全空", () => {
  const bundle = stepBundle(items, steps, 0, 9000);
  assert.equal(bundle.artifacts.length, 3);
  assert.equal(bundle.links.length, 1);
  assert.equal(bundle.commands.length, 3);
  assert.equal(bundle.transcript.length, 2);

  const empty = stepBundle(items, steps, 2, 9000);
  assert.deepEqual(empty, { window: null, artifacts: [], links: [], commands: [], transcript: [] });
});

test("实时推来的工具条目没有 ts：沿用前一条，不整批漏掉（prototype 步无文件的 bug）", () => {
  const live = [
    { kind: "user", ts: "1970-01-01T00:00:01.000Z", text: "/skill:prototype" },
    { kind: "assistant", ts: "1970-01-01T00:00:01.100Z", text: "先做逻辑原型。" },
    { kind: "tool", name: "write", args: { path: "web/proto/logic.html" } },
    { kind: "tool", name: "edit", args: { path: "web/proto/logic.html" } },
    { kind: "assistant", ts: "1970-01-01T00:00:02.500Z", text: "下一步写规格。" },
  ];
  const liveSteps = [
    {
      step: { id: "prototype" },
      done: true,
      auto: true,
      manual: null,
      evidenceFrom: 1000,
      evidenceTs: 1000,
      optional: true,
    },
    { step: { id: "spec" }, done: false, auto: false, manual: null, optional: false },
  ];
  const bundle = stepBundle(live, liveSteps, 0, 9000);
  assert.deepEqual(
    bundle.artifacts.map((art) => [art.path, art.tool]),
    [["web/proto/logic.html", "edit"]],
  );
});
