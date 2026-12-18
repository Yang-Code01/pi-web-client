/**
 * 会话时间统计的桥端折算：转录条目 → 逐条工具调用 / 模型请求 / 轮次起点。
 *
 * Run: node --experimental-strip-types --test bridge/tests/session-stats-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { ctxModelsFromLines, mergeModelStats, programOf, statsFromEntries, toolSummary } from "../src/session-stats.ts";

const user = (id, parentId, ts, text = "hi") => ({
  type: "message",
  id,
  parentId,
  timestamp: new Date(ts).toISOString(),
  message: { role: "user", content: [{ type: "text", text }] },
});
const assistant = (id, parentId, ts, over = {}) => ({
  type: "message",
  id,
  parentId,
  timestamp: new Date(ts + 1000).toISOString(),
  message: {
    role: "assistant",
    model: "test-model",
    content: [],
    ...over,
  },
});
const toolResult = (id, parentId, ts, over = {}) => ({
  type: "message",
  id,
  parentId,
  timestamp: new Date(ts).toISOString(),
  message: { role: "toolResult", toolCallId: "call_1", content: [], ...over },
});

test("programOf 跳过前置赋值并取程序名", () => {
  assert.equal(programOf("pnpm --prefix web run typecheck"), "pnpm");
  assert.equal(programOf("FOO=1 BAR=2 /usr/bin/node script.js"), "node");
  assert.equal(programOf('"C:\\Program Files\\node\\node.exe" x.js'), "node");
  assert.equal(programOf("   "), undefined);
  assert.equal(programOf(undefined), undefined);
});

test("toolSummary 收出可读摘要与程序名", () => {
  assert.deepEqual(toolSummary("bash", { command: "git status" }), { label: "git status", program: "git" });
  assert.deepEqual(toolSummary("read", { path: "a/b.ts" }), { label: "a/b.ts" });
  assert.deepEqual(toolSummary("subagent", { agent: "explore", task: "找耗时" }), { label: "explore · 找耗时" });
  assert.deepEqual(toolSummary("grep", { pattern: "durationMs", path: "web/src" }), { label: "durationMs · web/src" });
  assert.equal(toolSummary("mcp__x", { query: "a" }).label, '{"query":"a"}');
});

test("逐条工具调用带耗时、状态、程序与轮次；模型请求带 durationMs", () => {
  const entries = [
    user("u1", null, 1000),
    assistant("a1", "u1", 1500, {
      durationMs: 800,
      timestamp: 1500,
      usage: { output: 42 },
      content: [
        { type: "toolCall", id: "call_1", name: "bash", arguments: { command: "pnpm test" } },
        { type: "toolCall", id: "call_2", name: "read", arguments: { path: "a.ts" } },
      ],
    }),
    toolResult("r1", "a1", 6000, { toolCallId: "call_1", durationMs: 4200, isError: false }),
    toolResult("r2", "r1", 6500, {
      toolCallId: "call_2",
      durationMs: 300,
      isError: true,
      content: [{ type: "text", text: "ENOENT: a.ts" }],
    }),
    user("u2", "r2", 9000, "next"),
    assistant("a2", "u2", 9500, {
      durationMs: 500,
      content: [{ type: "toolCall", id: "call_1", name: "bash", arguments: { command: "pnpm test" } }],
    }),
  ];
  const out = statsFromEntries(entries, false);
  assert.equal(out.turnStarts.length, 2);
  assert.equal(out.turnStarts[0], 1000);
  assert.equal(out.turnStarts[1], 9000);
  assert.equal(out.models.length, 2);
  assert.equal(out.models[0].durationMs, 800);
  assert.equal(out.models[0].outputTokens, 42);
  assert.equal(out.models[0].turn, 1);
  assert.equal(out.models[1].turn, 2);
  assert.equal(out.calls.length, 3);
  const [c1, c2, c3] = out.calls;
  assert.equal(c1.name, "bash");
  assert.equal(c1.program, "pnpm");
  assert.equal(c1.label, "pnpm test");
  assert.equal(c1.durationMs, 4200);
  assert.equal(c1.status, "ok");
  assert.equal(c1.turn, 1);
  assert.equal(c2.name, "read");
  assert.equal(c2.durationMs, 300);
  assert.equal(c2.status, "error");
  assert.match(c2.error, /ENOENT/);
  assert.equal(c3.turn, 2);
  assert.equal(c3.durationMs, null);
  assert.equal(c3.status, "unknown");
  assert.equal(c3.key, c1.key, "同工具同参数的 key 相同");
});

test("运行中只标最后一轮未落定调用 running，旧轮遗留保持 unknown", () => {
  const entries = [
    user("u1", null, 1000),
    assistant("a1", "u1", 1500, {
      durationMs: 300,
      content: [{ type: "toolCall", id: "call_old", name: "bash", arguments: { command: "old" } }],
    }),
    user("u2", "a1", 9000),
    assistant("a2", "u2", 9500, {
      durationMs: 300,
      content: [{ type: "toolCall", id: "call_new", name: "bash", arguments: { command: "new" } }],
    }),
  ];
  const out = statsFromEntries(entries, true);
  const byId = Object.fromEntries(out.calls.map((c) => [c.id, c]));
  assert.equal(byId.call_old.status, "unknown");
  assert.equal(byId.call_new.status, "running");
});

test("孤儿 toolResult 各有各的 key，不会被误标重复", () => {
  const entries = [
    user("u1", null, 1000),
    toolResult("r1", "u1", 2000, { toolCallId: "missing_1", toolName: "bash", durationMs: 100 }),
    toolResult("r2", "r1", 3000, { toolCallId: "missing_2", toolName: "bash", durationMs: 200 }),
  ];
  const out = statsFromEntries(entries, false);
  assert.equal(out.calls.length, 2);
  assert.notEqual(out.calls[0].key, out.calls[1].key);
  assert.equal(out.calls[0].key.includes("orphan:r1"), true);
});

test("ctxlog usage 行带出 waitMs / durationMs，mergeModelStats 按长度对齐", () => {
  const lines = [
    { seq: 1, ts: 1000, kind: "request", turn: 1, model: "test-model" },
    {
      seq: 2,
      ts: 1000,
      kind: "usage",
      atSeq: 1,
      model: "test-model",
      durationMs: 800,
      waitMs: 200,
      usage: { output: 42 },
    },
  ];
  const ctx = ctxModelsFromLines(lines);
  assert.deepEqual(ctx, [
    { id: "m2", model: "test-model", durationMs: 800, waitMs: 200, ts: 1000, turn: 1, outputTokens: 42 },
  ]);
  const base = [{ id: "b1", model: "test-model", durationMs: 700, waitMs: null, ts: 1000, turn: 1, outputTokens: 10 }];
  const enriched = mergeModelStats(base, ctx);
  assert.equal(enriched[0].durationMs, 800);
  assert.equal(enriched[0].waitMs, 200);
  assert.equal(enriched[0].outputTokens, 42);
  assert.equal(enriched[0].id, "b1", "保留转录一侧的 id / turn");
  const partial = mergeModelStats(
    [...base, { id: "b2", model: "x", durationMs: 5000, waitMs: null, ts: 2000, turn: 2, outputTokens: null }],
    ctx,
  );
  assert.equal(partial[0].waitMs, null, "ctxlog 更少时按尾部对齐，不污染前一条");
  assert.equal(partial[1].waitMs, 200);
});

test("模型请求时间戳优先用 message.timestamp（请求开始）", () => {
  const entries = [user("u1", null, 1000), assistant("a1", "u1", 1500, { timestamp: 1500, durationMs: 300 })];
  const out = statsFromEntries(entries, false);
  assert.equal(out.models[0].ts, 1500);
  assert.equal(out.models[0].waitMs, null);
});

test("运行中时没有结果的末次调用标 running", () => {
  const entries = [
    user("u1", null, 1000),
    assistant("a1", "u1", 1500, {
      durationMs: 300,
      content: [{ type: "toolCall", id: "call_1", name: "bash", arguments: { command: "sleep 99" } }],
    }),
  ];
  const running = statsFromEntries(entries, true);
  assert.equal(running.calls[0].status, "running");
  const done = statsFromEntries(entries, false);
  assert.equal(done.calls[0].status, "unknown");
});
