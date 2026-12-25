import test from "node:test";
import assert from "node:assert/strict";
import { execView } from "../src/exec-view.ts";

const user = (id, ts, text = `round ${id}`) => ({ id, ts, kind: "user", text, images: [] });
const assistant = (id, ts, text = "done") => ({ id, ts, kind: "assistant", text, thinking: "" });
const tool = (id, ts, status, extra = {}) => ({
  id,
  ts,
  kind: "tool",
  toolCallId: `call-${id}`,
  name: "bash",
  args: { command: id },
  status,
  ...extra,
});
const base = {
  phase: "idle",
  streamChars: 0,
  selectedRound: null,
  now: Date.parse("2025-01-01T00:00:10Z"),
  stats: null,
  roundStats: {},
};

test("an idle view with no loaded turns has an empty previous-turn summary", () => {
  assert.deepEqual(execView({ ...base, items: [], stats: null, roundStats: {} }), {
    now: { kind: "idle", previousDurationMs: null, succeeded: null, activeTools: [] },
    runningChildren: [],
    timeline: [],
    rounds: [],
    selectedRound: null,
    plan: null,
    copilot: null,
    metrics: {
      durationMs: null,
      toolCount: 0,
      failureCount: 0,
      cost: null,
      credits: null,
      otherCost: null,
      tokens: null,
      main: { cost: null, credits: null, otherCost: null, tokens: null },
      subagents: { cost: 0, credits: 0, otherCost: 0, tokens: 0 },
      contextTokens: null,
      contextWindow: null,
      contextPercent: null,
    },
  });
});

test("session context usage is visible before the first turn", () => {
  const view = execView({
    ...base,
    items: [],
    stats: { tokens: { total: 15 }, cost: 0.01, contextTokens: 1000, contextWindow: 200000 },
  });

  assert.equal(view.metrics.cost, null);
  assert.equal(view.metrics.tokens, null);
  assert.equal(view.metrics.contextTokens, 1000);
  assert.equal(view.metrics.contextWindow, 200000);
  assert.equal(view.metrics.contextPercent, 0.5);
});

test("idle view summarizes the loaded previous turn duration and failures", () => {
  const view = execView({
    ...base,
    items: [
      user("u1", "2025-01-01T00:00:00Z"),
      tool("t1", "2025-01-01T00:00:03Z", "error", { isError: true, durationMs: 1200 }),
      assistant("a1", "2025-01-01T00:00:08Z"),
    ],
  });

  assert.equal(view.now.kind, "idle");
  assert.equal(view.now.previousDurationMs, 8000);
  assert.equal(view.now.succeeded, false);
  assert.deepEqual(view.rounds, [{ id: "u1", ordinal: 1 }]);
});

test("current round duration advances with the clock while active", () => {
  const view = execView({
    ...base,
    phase: "thinking",
    items: [user("u1", "2025-01-01T00:00:00Z")],
  });

  assert.equal(view.metrics.durationMs, 10000);
});

test("thinking and writing phases expose streamed character count and recent summary", () => {
  const items = [user("u1", "2025-01-01T00:00:00Z")];
  assert.deepEqual(
    execView({ ...base, items, phase: "thinking", streamChars: 17, streamSummary: "先检查现有实现。" }).now,
    { kind: "thinking", characters: 17, summary: "先检查现有实现。", activeTools: [] },
  );
  assert.deepEqual(
    execView({ ...base, items, phase: "writing", streamChars: 42, streamSummary: "改动已经验证。" }).now,
    { kind: "writing", characters: 42, summary: "改动已经验证。", activeTools: [] },
  );
});

test("a running tool exposes its args and elapsed time while timeline is newest first", () => {
  const view = execView({
    ...base,
    phase: "tool",
    items: [
      user("u1", "2025-01-01T00:00:00Z"),
      tool("t1", "2025-01-01T00:00:02Z", "error", { durationMs: 1500 }),
      tool("t2", "2025-01-01T00:00:07Z", "running"),
    ],
  });

  assert.equal(view.now.kind, "tool");
  assert.deepEqual(view.now.activeTools, [{ id: "t2", name: "bash", args: { command: "t2" }, elapsedMs: 3000 }]);
  assert.deepEqual(
    view.timeline.map((row) => row.id),
    ["t2", "t1"],
  );
  assert.deepEqual(
    view.timeline.map((row) => row.durationMs),
    [3000, 1500],
  );
  assert.equal(view.timeline[0].status, "running");
  assert.equal(view.timeline[1].status, "error");
});

test("skills are labeled as skill steps, and older rounds use only loaded items", () => {
  const view = execView({
    ...base,
    selectedRound: "u1",
    phase: "thinking",
    items: [
      user("u1", "2025-01-01T00:00:00Z"),
      { id: "s1", ts: "2025-01-01T00:00:01Z", kind: "skill", name: "review", description: "Review" },
      assistant("a1", "2025-01-01T00:00:02Z"),
      user("u2", "2025-01-01T00:00:03Z"),
      tool("t2", "2025-01-01T00:00:04Z", "running"),
    ],
  });

  assert.deepEqual(view.rounds, [
    { id: "u1", ordinal: 1 },
    { id: "u2", ordinal: 2 },
  ]);
  assert.equal(view.selectedRound, "u1");
  assert.equal(view.now.kind, "idle");
  assert.deepEqual(
    view.timeline.map((row) => row.label),
    ["review"],
  );
  assert.equal(view.timeline[0].kind, "skill");
  assert.equal(view.timeline[0].args, "");
  assert.equal(view.timeline[0].durationMs, null);
});

test("round metrics subtract its baseline and count only non-todo tools and tool failures", () => {
  const start = { tokens: { total: 100 }, cost: 0.2, contextTokens: 1000, contextWindow: 10000 };
  const current = { tokens: { total: 175 }, cost: 0.45, contextTokens: 9000, contextWindow: 10000 };
  const view = execView({
    ...base,
    items: [
      user("u1", "2025-01-01T00:00:00Z"),
      tool("t1", "2025-01-01T00:00:02Z", "ok"),
      { ...tool("todo", "2025-01-01T00:00:03Z", "ok"), name: "todo" },
      { id: "s1", ts: "2025-01-01T00:00:04Z", kind: "skill", name: "review", description: "Review" },
      tool("t2", "2025-01-01T00:00:06Z", "error", { isError: true }),
      assistant("a1", "2025-01-01T00:00:08Z"),
    ],
    stats: current,
    roundStats: { u1: { baseline: start, final: current } },
  });

  assert.deepEqual(view.metrics, {
    durationMs: 8000,
    toolCount: 2,
    failureCount: 1,
    cost: 0.25,
    credits: null,
    otherCost: null,
    tokens: 75,
    main: { cost: 0.25, credits: null, otherCost: null, tokens: 75 },
    subagents: { cost: 0, credits: 0, otherCost: 0, tokens: 0 },
    contextTokens: 9000,
    contextWindow: 10000,
    contextPercent: 90,
  });
});

test("historical round metrics use that round's final snapshot", () => {
  const oldStart = { tokens: { total: 100 }, cost: 0.2, contextTokens: 1000, contextWindow: 10000 };
  const oldEnd = { tokens: { total: 140 }, cost: 0.45, contextTokens: 5000, contextWindow: 10000 };
  const current = { tokens: { total: 900 }, cost: 3, contextTokens: 8000, contextWindow: 10000 };
  const view = execView({
    ...base,
    selectedRound: "u1",
    items: [
      user("u1", "2025-01-01T00:00:00Z"),
      assistant("a1", "2025-01-01T00:00:04Z"),
      user("u2", "2025-01-01T00:00:05Z"),
      assistant("a2", "2025-01-01T00:00:09Z"),
    ],
    stats: current,
    roundStats: {
      u1: { baseline: oldStart, final: oldEnd },
      u2: { baseline: oldEnd, final: current },
    },
  });

  assert.equal(view.selectedRound, "u1");
  assert.deepEqual(view.metrics, {
    durationMs: 4000,
    toolCount: 0,
    failureCount: 0,
    cost: 0.25,
    credits: null,
    otherCost: null,
    tokens: 40,
    main: { cost: 0.25, credits: null, otherCost: null, tokens: 40 },
    subagents: { cost: 0, credits: 0, otherCost: 0, tokens: 0 },
    contextTokens: 5000,
    contextWindow: 10000,
    contextPercent: 50,
  });
});

test("waiting phase keeps overlapping running tools visible", () => {
  const view = execView({
    ...base,
    phase: "waiting",
    items: [
      user("u1", "2025-01-01T00:00:00Z"),
      tool("t1", "2025-01-01T00:00:01Z", "running"),
      tool("t2", "2025-01-01T00:00:02Z", "running"),
    ],
  });
  assert.equal(view.now.kind, "tool");
  assert.deepEqual(
    view.now.activeTools.map((active) => active.id),
    ["t1", "t2"],
  );
});

test("waiting phase is distinct from idle when no tool remains active", () => {
  const view = execView({ ...base, phase: "waiting", items: [user("u1", "2025-01-01T00:00:00Z")] });
  assert.equal(view.now.kind, "waiting");
});

test("subagent runs attach to their dispatch and show one child level of steps", () => {
  const dispatch = {
    ...tool("dispatch", "2025-01-01T00:00:02Z", "ok"),
    toolCallId: "call-delegate",
    name: "acp_delegate",
  };
  const view = execView({
    ...base,
    items: [user("u1", "2025-01-01T00:00:00Z"), dispatch],
    childSessionsAvailable: true,
    childRuns: [
      {
        runId: "del_child",
        toolCallId: "call-delegate",
        agent: "researcher",
        task: "inspect the files",
        state: "running",
        items: [tool("child-tool", "2025-01-01T00:00:03Z", "ok", { result: "found it" })],
        stats: { tokens: { total: 40 }, cost: 0.02, contextTokens: null, contextWindow: null },
      },
    ],
  });

  assert.deepEqual(view.timeline[0].subagent, {
    runId: "del_child",
    agent: "researcher",
    task: "inspect the files",
    status: "running",
    steps: [
      {
        id: "child-tool",
        kind: "tool",
        label: "bash",
        args: { command: "child-tool" },
        status: "success",
        durationMs: null,
        result: "found it",
        planTaskId: null,
      },
    ],
    plan: null,
    stats: { cost: 0.02, credits: null, otherCost: null, tokens: 40 },
    locked: false,
  });
  assert.equal(
    "subagent" in view.timeline[0].subagent.steps[0],
    false,
    "grandchildren stay a single non-expandable line",
  );
  assert.deepEqual(view.metrics.subagents, { cost: 0.02, credits: 0, otherCost: 0, tokens: 40 });
});

test("a skill step carries its description, why and path into the step note", () => {
  const dispatch = {
    ...tool("dispatch", "2025-01-01T00:00:02Z", "ok"),
    toolCallId: "call-delegate",
    name: "acp_delegate",
  };
  const view = execView({
    ...base,
    items: [user("u1", "2025-01-01T00:00:00Z"), dispatch],
    childSessionsAvailable: true,
    childRuns: [
      {
        runId: "del_child",
        toolCallId: "call-delegate",
        agent: "researcher",
        task: "inspect the files",
        state: "running",
        items: [
          {
            id: "s1",
            ts: "2025-01-01T00:00:03Z",
            kind: "skill",
            name: "review",
            description: "Review the diff",
            why: "diff 很大",
            path: "/skills/review/SKILL.md",
          },
          { id: "s2", ts: "2025-01-01T00:00:04Z", kind: "skill", name: "bare", description: "" },
        ],
        stats: { tokens: { total: 40 }, cost: 0.02, contextTokens: null, contextWindow: null },
      },
    ],
  });

  const steps = view.timeline[0].subagent.steps;
  const named = steps.find((step) => step.id === "s1");
  const bare = steps.find((step) => step.id === "s2");
  assert.equal(named.kind, "skill");
  assert.equal(named.args, "");
  assert.equal(named.note, "Review the diff\ndiff 很大\n/skills/review/SKILL.md");
  assert.equal(bare.note, undefined, "a skill with nothing to say carries no note");
});

test("running children show subscribed plan steps and fall back to their task", () => {
  const view = execView({
    ...base,
    items: [],
    childRuns: [
      {
        runId: "child-plan",
        toolCallId: "call-child-plan",
        agent: "researcher",
        task: "inspect and summarize",
        state: "running",
        plan: {
          listedRound: "child-u1",
          tasks: [{ id: 1, subject: "Summarize findings", activeForm: "Summarizing findings", status: "in_progress" }],
        },
        items: [],
      },
      {
        runId: "child-tool",
        toolCallId: "call-child-tool",
        agent: "runner",
        task: "inspect the files",
        state: "running",
        items: [tool("child-live-tool", "2025-01-01T00:00:09Z", "running")],
      },
      {
        runId: "child-unsubscribed",
        toolCallId: "call-child-unsubscribed",
        agent: "writer",
        task: "write the report",
        state: "running",
        items: [],
      },
      {
        runId: "child-done",
        toolCallId: "call-child-done",
        agent: "worker",
        task: "finished task",
        state: "done",
        items: [],
      },
    ],
  });

  assert.deepEqual(view.runningChildren, [
    {
      runId: "child-plan",
      agent: "researcher",
      step: "Summarizing findings",
      elapsedMs: null,
      task: "inspect and summarize",
    },
    { runId: "child-tool", agent: "runner", step: "bash", elapsedMs: null, task: "inspect the files" },
    {
      runId: "child-unsubscribed",
      agent: "writer",
      step: "write the report",
      elapsedMs: null,
      task: "write the report",
    },
  ]);
});

test("child plan snapshots count attributed steps without making todo calls into steps", () => {
  const firstPlan = {
    listedRound: "child-u1",
    tasks: [
      { id: 1, subject: "检查输入", status: "in_progress" },
      { id: 2, subject: "写结论", status: "pending", blockedBy: [1] },
    ],
  };
  const latestPlan = {
    listedRound: "child-u1",
    tasks: [
      { id: 1, subject: "检查输入", status: "completed" },
      { id: 2, subject: "写结论", activeForm: "正在写结论", status: "in_progress", blockedBy: [1] },
    ],
  };
  const childDispatch = {
    ...tool("dispatch", "2025-01-01T00:00:02Z", "ok"),
    toolCallId: "call-child-plan",
    name: "acp_delegate",
  };
  const view = execView({
    ...base,
    items: [user("u1", "2025-01-01T00:00:00Z"), childDispatch],
    childSessionsAvailable: true,
    childRuns: [
      {
        runId: "child-plan",
        toolCallId: "call-child-plan",
        agent: "researcher",
        task: "inspect and summarize",
        state: "running",
        plan: latestPlan,
        items: [
          user("child-u1", "2025-01-01T00:00:00Z"),
          { ...tool("child-todo-1", "2025-01-01T00:00:01Z", "ok"), name: "todo", plan: firstPlan },
          tool("child-step-1", "2025-01-01T00:00:02Z", "ok"),
          { ...tool("child-todo-2", "2025-01-01T00:00:03Z", "ok"), name: "todo", plan: latestPlan },
          tool("child-step-2", "2025-01-01T00:00:04Z", "running"),
        ],
      },
    ],
  });

  const child = view.timeline[0].subagent;
  assert.deepEqual(child.plan, {
    done: 1,
    total: 2,
    listedRound: "child-u1",
    listedRoundOrdinal: null,
    activeTaskId: 2,
    staleTools: null,
    tasks: [
      { id: 1, subject: "检查输入", activeForm: undefined, status: "completed", waitingOn: [], stepCount: 1 },
      { id: 2, subject: "写结论", activeForm: "正在写结论", status: "in_progress", waitingOn: [], stepCount: 1 },
    ],
  });
  assert.deepEqual(
    child.steps.map((step) => [step.id, step.planTaskId]),
    [
      ["child-step-2", 2],
      ["child-step-1", 1],
    ],
  );
  assert.equal(
    child.steps.some((step) => step.kind === "tool" && step.label === "todo"),
    false,
  );
});

test("child totals aggregate only loaded subagent runs with available statistics", () => {
  const dispatch = (id, callId) => ({
    ...tool(id, "2025-01-01T00:00:02Z", "ok"),
    toolCallId: callId,
    name: "subagent",
  });
  const view = execView({
    ...base,
    items: [user("u1", "2025-01-01T00:00:00Z"), dispatch("d1", "call-1"), dispatch("d2", "call-2")],
    childRuns: [
      {
        runId: "run-1",
        toolCallId: "call-1",
        agent: "worker",
        task: "one",
        state: "done",
        items: [],
        stats: { tokens: { total: 25 }, cost: 0.01, contextTokens: null, contextWindow: null },
      },
      {
        runId: "run-2",
        toolCallId: "call-2",
        agent: "worker",
        task: "two",
        state: "failed",
        items: [],
        stats: { tokens: { total: 10 }, cost: 0.03, contextTokens: null, contextWindow: null },
      },
      {
        runId: "other-round",
        toolCallId: "old-call",
        agent: "worker",
        task: "old",
        state: "done",
        items: [],
        stats: { tokens: { total: 100 }, cost: 1, contextTokens: null, contextWindow: null },
      },
    ],
  });

  assert.deepEqual(view.metrics.subagents, { cost: 0.04, credits: 0, otherCost: 0, tokens: 35 });
  assert.equal(view.timeline.length, 2, "unmatched runs do not create phantom rows");
});

test("dispatch run ids remain visible but disabled without child-session capability or on public access", () => {
  const dispatch = {
    ...tool("dispatch", "2025-01-01T00:00:02Z", "ok", { result: "Delegated (runId `del_child`)." }),
    name: "acp_delegate",
  };
  const local = execView({ ...base, items: [user("u1", "2025-01-01T00:00:00Z"), dispatch] });
  assert.equal(local.timeline[0].subagent.runId, "del_child");
  assert.equal(local.timeline[0].subagent.locked, true);

  const publicView = execView({
    ...base,
    items: [user("u1", "2025-01-01T00:00:00Z"), dispatch],
    childSessionsAvailable: true,
    publicAccess: true,
  });
  assert.equal(publicView.timeline[0].subagent.locked, true);
});

test("plan progress excludes deleted tasks and resolves its listing round across the full index", () => {
  const view = execView({
    ...base,
    items: [user("u70", "2025-01-01T00:00:00Z")],
    plan: {
      listedRound: "u2",
      tasks: [
        { id: 1, subject: "已完成", status: "completed" },
        { id: 2, subject: "正在写", activeForm: "正在写测试", status: "in_progress" },
        { id: 3, subject: "等前置", status: "pending", blockedBy: [1, 2, 4, 99] },
        { id: 4, subject: "已删除", status: "deleted" },
      ],
    },
    planRounds: [
      { id: "u2", ordinal: 2 },
      { id: "u70", ordinal: 70 },
    ],
  });

  assert.deepEqual(view.plan, {
    done: 1,
    total: 3,
    listedRound: "u2",
    listedRoundOrdinal: 2,
    activeTaskId: 2,
    staleTools: null,
    tasks: [
      { id: 1, subject: "已完成", status: "completed", activeForm: undefined, waitingOn: [], stepCount: 0 },
      { id: 2, subject: "正在写", status: "in_progress", activeForm: "正在写测试", waitingOn: [], stepCount: 0 },
      { id: 3, subject: "等前置", status: "pending", activeForm: undefined, waitingOn: [2], stepCount: 0 },
    ],
  });
});

test("steps follow the in-progress plan task at their start and todo calls are not steps", () => {
  const snapshot = (activeId) => ({
    listedRound: "u1",
    tasks: [
      { id: 1, subject: "实现", status: activeId === 1 ? "in_progress" : "pending" },
      { id: 2, subject: "验证", status: activeId === 2 ? "in_progress" : "pending" },
    ],
  });
  const view = execView({
    ...base,
    items: [
      user("u1", "2025-01-01T00:00:00Z"),
      { ...tool("todo-1", "2025-01-01T00:00:01Z", "ok"), name: "todo", plan: snapshot(1) },
      tool("t1", "2025-01-01T00:00:02Z", "ok"),
      { id: "s1", ts: "2025-01-01T00:00:03Z", kind: "skill", name: "review", description: "Review" },
      { ...tool("todo-2", "2025-01-01T00:00:04Z", "ok"), name: "todo", plan: snapshot(2) },
      tool("t2", "2025-01-01T00:00:05Z", "ok"),
      {
        ...tool("todo-3", "2025-01-01T00:00:06Z", "ok"),
        name: "todo",
        plan: { listedRound: "u1", tasks: snapshot(null).tasks },
      },
      tool("t3", "2025-01-01T00:00:07Z", "ok"),
    ],
  });

  assert.deepEqual(
    view.timeline.map((row) => [row.id, row.planTaskId]),
    [
      ["t3", null],
      ["t2", 2],
      ["s1", 1],
      ["t1", 1],
    ],
  );
  assert.deepEqual(
    view.plan.tasks.map((task) => [task.id, task.stepCount]),
    [
      [1, 2],
      [2, 1],
    ],
  );
});

test("historical and cross-round plan views use the latest snapshot through the selected round", () => {
  const firstPlan = {
    listedRound: "u1",
    tasks: [{ id: 1, subject: "跨轮任务", status: "in_progress" }],
  };
  const laterPlan = {
    listedRound: "u1",
    tasks: [
      { id: 1, subject: "跨轮任务", status: "completed" },
      { id: 2, subject: "后续任务", status: "in_progress" },
    ],
  };
  const items = [
    user("u1", "2025-01-01T00:00:00Z"),
    { ...tool("todo-1", "2025-01-01T00:00:01Z", "ok"), name: "todo", plan: firstPlan },
    tool("t1", "2025-01-01T00:00:02Z", "ok"),
    user("u2", "2025-01-01T00:00:03Z"),
    tool("t2", "2025-01-01T00:00:04Z", "ok"),
    { ...tool("todo-2", "2025-01-01T00:00:05Z", "ok"), name: "todo", plan: laterPlan },
    tool("t3", "2025-01-01T00:00:06Z", "ok"),
    user("u3", "2025-01-01T00:00:07Z"),
    tool("t4", "2025-01-01T00:00:08Z", "ok"),
  ];
  const planRounds = [
    { id: "u1", ordinal: 1 },
    { id: "u2", ordinal: 2 },
    { id: "u3", ordinal: 3 },
  ];

  const historical = execView({ ...base, items, selectedRound: "u1", planRounds, plan: laterPlan });
  assert.deepEqual(
    historical.plan.tasks.map((task) => task.id),
    [1],
  );
  assert.deepEqual(
    historical.timeline.map((row) => [row.id, row.planTaskId]),
    [["t1", 1]],
  );

  const inherited = execView({ ...base, items, selectedRound: "u2", planRounds, plan: laterPlan });
  assert.deepEqual(
    inherited.plan.tasks.map((task) => [task.id, task.status]),
    [
      [1, "completed"],
      [2, "in_progress"],
    ],
  );
  assert.deepEqual(
    inherited.timeline.map((row) => [row.id, row.planTaskId]),
    [
      ["t3", 2],
      ["t2", 1],
    ],
  );

  const laterWithoutTodo = execView({ ...base, items, selectedRound: "u3", planRounds, plan: laterPlan });
  assert.deepEqual(
    laterWithoutTodo.plan.tasks.map((task) => task.id),
    [1, 2],
  );
  assert.deepEqual(
    laterWithoutTodo.timeline.map((row) => [row.id, row.planTaskId]),
    [["t4", 2]],
  );
});

test("a missing or empty plan snapshot degrades to no plan", () => {
  const items = [user("u1", "2025-01-01T00:00:00Z")];
  assert.equal(execView({ ...base, items }).plan, null);
  assert.equal(execView({ ...base, items, plan: { listedRound: "u1", tasks: [] } }).plan, null);
});

test("#357: an idle current plan with many tool calls since its last update is flagged stale", () => {
  const items = [user("u1", "2025-01-01T00:00:00Z"), tool("t1", "2025-01-01T00:00:01Z", "ok")];
  const open = {
    listedRound: "u1",
    tasks: [
      { id: 1, subject: "a", status: "completed" },
      { id: 2, subject: "b", status: "in_progress" },
    ],
  };
  assert.equal(execView({ ...base, items, plan: { ...open, sinceUpdate: 7 } }).plan.staleTools, 7);
  // 门槛以下、计划已全关、正在跑、没有这个字段：都不算过期
  assert.equal(execView({ ...base, items, plan: { ...open, sinceUpdate: 4 } }).plan.staleTools, null);
  assert.equal(execView({ ...base, items, plan: { ...open } }).plan.staleTools, null);
  assert.equal(execView({ ...base, items, phase: "tool", plan: { ...open, sinceUpdate: 9 } }).plan.staleTools, null);
  const closed = { listedRound: "u1", sinceUpdate: 9, tasks: [{ id: 1, subject: "a", status: "completed" }] };
  assert.equal(execView({ ...base, items, plan: closed }).plan.staleTools, null);
  // 看历史轮：判的不是当前计划，不报
  const two = [...items, user("u2", "2025-01-01T00:00:02Z")];
  assert.equal(
    execView({ ...base, items: two, selectedRound: "u1", plan: { ...open, sinceUpdate: 9 } }).plan?.staleTools ?? null,
    null,
  );
});

test("current round tail without its user message still shows live plan, now card and steps", () => {
  const livePlan = {
    listedRound: "u9",
    tasks: [
      { id: 1, subject: "已完成", status: "completed" },
      { id: 2, subject: "正在做", status: "in_progress" },
    ],
  };
  // hydratedReset 只同步画最后 60 条：这一轮太长，tail 里一条 user 消息都没有，u9 还在未载入的 head 里。
  const tailItems = [
    assistant("a1", "2025-01-01T00:05:01Z"),
    tool("t1", "2025-01-01T00:05:02Z", "ok"),
    { ...tool("todo-tail", "2025-01-01T00:05:03Z", "ok"), name: "todo", plan: livePlan },
    tool("t2", "2025-01-01T00:05:04Z", "ok"),
  ];
  const view = execView({
    ...base,
    items: tailItems,
    phase: "waiting",
    plan: livePlan,
    planRounds: [
      { id: "u8", ordinal: 1 },
      { id: "u9", ordinal: 2 },
    ],
  });

  assert.equal(view.selectedRound, "u9");
  assert.equal(view.plan?.done, 1);
  assert.equal(view.plan?.total, 2);
  assert.equal(view.now.kind, "waiting");
  assert.deepEqual(
    view.timeline.map((row) => row.id),
    ["t2", "t1"],
  );
  assert.equal(view.metrics.toolCount, 2);

  // 显式回看已载入的历史轮 u8：仍只看 u8 自己的步骤；切回当前轮 u9（u9 的 user 在 tail 里）时只看 u9。
  const mixedItems = [
    user("u8", "2025-01-01T00:00:00Z"),
    tool("u8-tool", "2025-01-01T00:01:00Z", "ok"),
    user("u9", "2025-01-01T00:05:00Z"),
    ...tailItems,
  ];
  const rounds = [
    { id: "u8", ordinal: 1 },
    { id: "u9", ordinal: 2 },
  ];
  const backToU8 = execView({
    ...base,
    items: mixedItems,
    phase: "waiting",
    selectedRound: "u8",
    plan: livePlan,
    planRounds: rounds,
  });
  assert.equal(backToU8.selectedRound, "u8");
  assert.deepEqual(
    backToU8.timeline.map((row) => row.id),
    ["u8-tool"],
  );

  const backToCurrent = execView({ ...base, items: mixedItems, phase: "waiting", plan: livePlan, planRounds: rounds });
  assert.equal(backToCurrent.selectedRound, "u9");
  assert.deepEqual(
    backToCurrent.timeline.map((row) => row.id),
    ["t2", "t1"],
  );
});

test("legacy bridge without planRounds still treats a headless tail as the current round", () => {
  const livePlan = {
    listedRound: "u9",
    tasks: [{ id: 1, subject: "正在做", status: "in_progress" }],
  };
  const tailItems = [assistant("a1", "2025-01-01T00:05:01Z"), tool("t1", "2025-01-01T00:05:02Z", "ok")];
  const view = execView({ ...base, items: tailItems, phase: "waiting", plan: livePlan });
  assert.equal(view.plan?.total, 1);
  assert.equal(view.now.kind, "waiting");
  assert.deepEqual(
    view.timeline.map((row) => row.id),
    ["t1"],
  );
  assert.equal(view.metrics.toolCount, 1);

  // 新 user 到达后，过期的片段轮次 id 自动回退到新的当前轮，不卡在空白态
  const nextRoundItems = [...tailItems, user("u10", "2025-01-01T00:06:00Z"), tool("t10", "2025-01-01T00:06:01Z", "ok")];
  const afterNewUser = execView({
    ...base,
    items: nextRoundItems,
    phase: "waiting",
    selectedRound: view.selectedRound,
    plan: livePlan,
    planRounds: [{ id: "u10", ordinal: 1 }],
  });
  assert.equal(afterNewUser.selectedRound, "u10");
  assert.deepEqual(
    afterNewUser.timeline.map((row) => row.id),
    ["t10"],
  );
});

test("round picker lists only loaded rounds while keeping their full-index ordinal", () => {
  // 从 u8 的中段开始载入：tail 里 u8 起点也在 head（比如 u8 也很长），而 u8 本身在 planRounds 里
  const items = [tool("u8-tool", "2025-01-01T00:02:00Z", "ok")];
  const view = execView({
    ...base,
    items,
    planRounds: [
      { id: "u1", ordinal: 1 },
      { id: "u7", ordinal: 7 },
      { id: "u8", ordinal: 8 },
      { id: "u9", ordinal: 9 },
    ],
  });
  // u9 起点未载入：下拉只给已载入可看的轮次，不把选了会弹回当前轮的 u9 放进选项
  assert.deepEqual(view.rounds, []);
  assert.equal(view.selectedRound, "u9");
  assert.deepEqual(
    view.timeline.map((row) => row.id),
    ["u8-tool"],
  );

  // u8 起点已载入、u9 起点未载入：下拉只给 u8（不带选了会弹回的 u9），轮次编号对齐整段索引
  const partial = execView({
    ...base,
    items: [user("u8", "2025-01-01T00:01:00Z"), ...items],
    planRounds: [
      { id: "u1", ordinal: 1 },
      { id: "u8", ordinal: 8 },
      { id: "u9", ordinal: 9 },
    ],
  });
  assert.deepEqual(partial.rounds, [{ id: "u8", ordinal: 8 }]);
  assert.equal(partial.selectedRound, "u9");
});
