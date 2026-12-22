/**
 * 工作流页签的纯逻辑（# 工作流页签）。
 *
 * 这一页的可信度全靠「进度从哪来」：技能真的跑过才算自动完成，手动点击只压过自动证据，
 * 可选步不进分母。这里把这几条钉死，页面只负责画。
 *
 * Run: node --experimental-strip-types web/tests/workflow-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_WORKFLOW_ID,
  WORKFLOWS,
  defaultWorkflowState,
  evidenceChanged,
  mergeEvidence,
  nextUpIndex,
  rowActionable,
  rowShowsFork,
  shouldSendWorkflowHint,
  normalizeSkill,
  parseWorkflowState,
  setChoice,
  setOverride,
  skillCheck,
  skillEvidence,
  stepNextIds,
  stepSkills,
  workflowById,
  workflowPath,
  workflowProgress,
} from "../src/workflow.ts";

const main = workflowById("matt-main");
const ids = (workflow) => workflow.steps.map((step) => step.id);

test("内置工作流与步骤顺序", () => {
  assert.deepEqual(
    WORKFLOWS.map((w) => w.id),
    ["matt-main", "matt-quick", "matt-bug", "matt-arch"],
  );
  assert.deepEqual(ids(main), [
    "grill",
    "prototype",
    "spec",
    "tickets",
    "implement",
    "implement-spec",
    "review",
    "ship",
  ]);
  assert.deepEqual(ids(workflowById("matt-quick")), ["grill", "implement", "review", "ship"]);
  assert.deepEqual(ids(workflowById("matt-bug")), ["diagnose", "tdd", "review", "ship"]);
  assert.deepEqual(ids(workflowById("matt-arch")), [
    "scan",
    "design",
    "prototype",
    "spec",
    "tickets",
    "implement",
    "review",
    "ship",
  ]);
  assert.equal(workflowById("nope").id, WORKFLOWS[0].id, "未知 id 回落第一套，页面不白屏");
  assert.equal(DEFAULT_WORKFLOW_ID, "matt-main");
});

test("内置流程每一步都有技能说明，同一技能在各流程里的说明一致", () => {
  const steps = WORKFLOWS.flatMap((workflow) => workflow.steps.map((step) => ({ workflow, step })));
  const single = new Map();
  for (const { workflow, step } of steps) {
    const note = step.skillDesc?.trim() ?? "";
    assert.ok(note, `${workflow.id}/${step.id} 缺技能说明`);
    assert.ok(note.length > 20, `${workflow.id}/${step.id} 的技能说明太短`);
    const skills = stepSkills(step);
    for (const skill of skills) assert.ok(note.includes(skill), `${workflow.id}/${step.id} 没提到技能 ${skill}`);
    if (skills.length !== 1) continue;
    const seen = single.get(skills[0]);
    if (seen) assert.equal(note, seen, `${skills[0]} 在不同流程里的单技能说明不一致`);
    else single.set(skills[0], note);
  }
  for (const { workflow, step } of steps) {
    const note = step.skillDesc?.trim() ?? "";
    for (const skill of stepSkills(step)) {
      const canonical = single.get(skill);
      if (canonical)
        assert.ok(note.includes(canonical), `${workflow.id}/${step.id} 里 ${skill} 的措辞与单技能步不一致`);
    }
  }
  const multiOnly = new Set();
  for (const { step } of steps) for (const skill of stepSkills(step)) if (!single.has(skill)) multiOnly.add(skill);
  for (const skill of multiOnly) {
    const notes = steps
      .filter(({ step }) => stepSkills(step).includes(skill))
      .map(({ step }) => step.skillDesc?.trim() ?? "");
    assert.ok(notes.length > 0 && notes.every((note) => note === notes[0]), `${skill} 在组合步骤里的说明不一致`);
  }
});

test("分叉：默认走 next[0]，显式选择才换路", () => {
  assert.deepEqual(stepNextIds(main, main.steps[0]), ["prototype", "spec", "implement"]);
  assert.deepEqual(
    workflowPath(main, undefined).map((s) => s.id),
    ["grill", "prototype", "spec", "tickets", "implement", "review", "ship"],
  );
  assert.deepEqual(
    workflowPath(main, { "matt-main": { grill: "implement" } }).map((s) => s.id),
    ["grill", "implement", "review", "ship"],
    "直接实现：4 步",
  );
  assert.deepEqual(
    workflowPath(main, { "matt-main": { tickets: "implement-spec" } }).map((s) => s.id),
    ["grill", "prototype", "spec", "tickets", "implement-spec", "review", "ship"],
    "并行实现：仍是 6 步",
  );
  assert.deepEqual(
    workflowPath(main, { "matt-main": { grill: "nope" } }).map((s) => s.id),
    ["grill", "prototype", "spec", "tickets", "implement", "review", "ship"],
    "旧数据里的坏选择回落到默认，不白屏",
  );
});

test("进度只算选中路径：直接实现是 4 步", () => {
  const choices = { "matt-main": { grill: "implement" } };
  const p = workflowProgress(main, new Map(), undefined, choices);
  assert.equal(p.total, 4);
  assert.deepEqual(
    p.steps.map((r) => r.step.id),
    ["grill", "implement", "review", "ship"],
  );
  assert.equal(p.current, 0);
});

test("技能名归一：/skill:foo、skill:foo、foo 都是 foo", () => {
  assert.equal(normalizeSkill("/skill:to-spec"), "to-spec");
  assert.equal(normalizeSkill("skill:to-spec"), "to-spec");
  assert.equal(normalizeSkill(" to-spec "), "to-spec");
  assert.equal(normalizeSkill(undefined), "");
  assert.deepEqual(stepSkills(main.steps[7]), ["pr", "retro"]);
  assert.deepEqual(stepSkills(main.steps[0]), ["grill-with-docs"]);
});

test("技能证据：显式 / 隐式 / 文本兜底，取最后一次时间", () => {
  const evidence = skillEvidence([
    { kind: "skill", name: "grill-with-docs", ts: "2026-11-30T03:00:00.000Z" },
    { kind: "user", skill: "grill-with-docs", ts: "2026-11-30T05:00:00.000Z" },
    { kind: "user", skill: "to-spec", ts: 200 },
    { kind: "assistant", text: "先 /skill:prototype 试一版", ts: 400 },
    { kind: "assistant", text: "还要 /skill:prototype 再来一次", ts: 150 },
    { kind: "assistant", text: "没有技能", ts: 999 },
  ]);
  assert.equal(
    evidence.get("grill-with-docs"),
    Date.parse("2026-11-30T05:00:00.000Z"),
    "会话条目的 ISO 时间要换算成毫秒",
  );
  assert.equal(evidence.get("to-spec"), 200);
  assert.equal(evidence.get("prototype"), 400, "文本兜底也取最新");
  assert.equal(evidence.size, 3);
});

test("初始进度：6 个必做步，当前拷问需求", () => {
  const p = workflowProgress(main, new Map(), undefined);
  assert.equal(p.total, 6, "7 步里 prototype 可跳过，不进分母");
  assert.equal(p.done, 0);
  assert.equal(p.current, 0);
  assert.equal(p.steps[1].optional, true);
});

test("自动证据推进当前步；可选步完成不挡路也不加分", () => {
  const evidence = new Map([
    ["grill-with-docs", 10],
    ["to-spec", 20],
    ["prototype", 30],
  ]);
  const p = workflowProgress(main, evidence, undefined);
  assert.equal(p.done, 2);
  assert.equal(p.steps[1].done, true, "可选步自己有完成态");
  assert.equal(p.current, 3, "prototype 不计入分母，当前直接到拆成票");
});

test("全部必做步有证据：current = -1", () => {
  const evidence = new Map([
    ["grill-with-docs", 10],
    ["to-spec", 20],
    ["to-tickets", 30],
    ["implement", 40],
    ["code-review", 50],
    ["pr", 60],
  ]);
  const p = workflowProgress(main, evidence, undefined);
  assert.equal(p.done, 6);
  assert.equal(p.total, 6);
  assert.equal(p.current, -1);
});

test("可选步轮到自己时也能动手：nextUp / rowActionable", () => {
  const evidence = new Map([["grill-with-docs", 10]]);
  const p = workflowProgress(main, evidence, undefined);
  assert.equal(p.current, 2, "当前步是写规格，原型不占当前");
  assert.equal(nextUpIndex(p), 1, "路径上第一个没做完的是原型");
  assert.equal(rowActionable(p, 1), true, "原型轮到它了，展开动作");
  assert.equal(rowActionable(p, 2), true, "当前步也能动手");
  assert.equal(rowActionable(p, 3), false, "还没轮到的步不展开");
  assert.equal(rowActionable(p, 0), false, "做完了的步不展开");

  const early = workflowProgress(main, new Map(), undefined);
  assert.equal(rowActionable(early, 1), false, "拷问还没做完，原型不能先动");
  assert.equal(nextUpIndex(early), 0);
});

test("走过的分叉只在它指向当前步时留改选口", () => {
  const evidence = new Map([
    ["grill-with-docs", 10],
    ["to-spec", 20],
  ]);
  const atTickets = workflowProgress(main, evidence, undefined);
  assert.equal(atTickets.current, 3, "当前步是拆成票，它自己就有分叉");
  assert.equal(rowShowsFork(main, atTickets, 3), true, "当前步自己的分叉照画");
  assert.equal(rowShowsFork(main, atTickets, 2), false, "当前步自己有分叉时，写规格那行不再重复一条");

  const afterTickets = workflowProgress(main, evidence, { tickets: true });
  assert.equal(afterTickets.current, 4, "拆票做完，当前是实现");
  assert.equal(rowShowsFork(main, afterTickets, 3), true, "拆票的分叉指向当前步，留改选口");
  assert.equal(rowShowsFork(main, afterTickets, 0), false, "拷问的分叉早已走完，不重复列");
  assert.equal(rowShowsFork(main, afterTickets, 2), false, "写规格也不是当前步的来路");
  assert.equal(rowShowsFork(main, afterTickets, 4), false, "当前步（实现）自己没有分叉");
  assert.equal(rowShowsFork(main, afterTickets, 6), false, "还没走到的步不画");

  const parallel = workflowProgress(main, evidence, { tickets: true }, { "matt-main": { tickets: "implement-spec" } });
  assert.equal(parallel.steps[parallel.current]?.step.id, "implement-spec");
  assert.equal(
    rowShowsFork(main, parallel, 3, { tickets: "implement-spec" }),
    true,
    "改选到并行实现后，拆票那行的改选口还在",
  );

  const early = workflowProgress(main, new Map(), undefined);
  assert.equal(rowShowsFork(main, early, 0), true, "起点自己的分叉照画");
  assert.equal(rowShowsFork(main, early, 1), false, "还没走到的步不画");
});

test("手动完成压过自动；手动未完成压过证据；恢复自动回到证据", () => {
  const evidence = new Map([["grill-with-docs", 10]]);
  const done = workflowProgress(main, evidence, { grill: true, spec: true });
  assert.equal(done.steps[0].manual, true);
  assert.equal(done.steps[0].done, true);
  assert.equal(done.steps[2].auto, false);
  assert.equal(done.steps[2].done, true, "没跑过也能手动标记完成");
  assert.equal(done.done, 2);
  assert.equal(done.current, 3);

  const undone = workflowProgress(main, evidence, { grill: false });
  assert.equal(undone.steps[0].auto, true);
  assert.equal(undone.steps[0].done, false, "手动未完成必须压过自动证据");
  assert.equal(undone.current, 0);

  const reset = workflowProgress(main, evidence, {});
  assert.equal(reset.steps[0].manual, null);
  assert.equal(reset.steps[0].done, true);
});

test("setChoice 不改原状态；null 删键并清掉空工作流", () => {
  const base = defaultWorkflowState();
  const one = setChoice(base, "matt-main", "grill", "implement");
  assert.deepEqual(base.choices, {}, "原状态不动");
  assert.deepEqual(one.choices, { "matt-main": { grill: "implement" } });
  const two = setChoice(one, "matt-main", "spec", "implement");
  assert.deepEqual(two.choices, { "matt-main": { grill: "implement", spec: "implement" } });
  const three = setChoice(two, "matt-main", "grill", null);
  assert.deepEqual(three.choices, { "matt-main": { spec: "implement" } });
  const four = setChoice(three, "matt-main", "spec", null);
  assert.deepEqual(four.choices, {}, "最后一个选择删掉后不留空对象");
});

test("setOverride 不改原状态；null 删键并清掉空工作流", () => {
  const base = defaultWorkflowState();
  const one = setOverride(base, "matt-main", "grill", true);
  assert.deepEqual(base.overrides, {}, "原状态不动");
  assert.deepEqual(one.overrides, { "matt-main": { grill: true } });
  const two = setOverride(one, "matt-main", "spec", false);
  assert.deepEqual(two.overrides, { "matt-main": { grill: true, spec: false } });
  const three = setOverride(two, "matt-main", "grill", null);
  assert.deepEqual(three.overrides, { "matt-main": { spec: false } });
  const four = setOverride(three, "matt-main", "spec", null);
  assert.deepEqual(four.overrides, {}, "最后一个覆盖删掉后不留空对象");
});

test("parseWorkflowState：只收已知工作流 / 步骤 / 布尔", () => {
  assert.deepEqual(parseWorkflowState(undefined), defaultWorkflowState());
  assert.deepEqual(parseWorkflowState(null), defaultWorkflowState());
  assert.deepEqual(parseWorkflowState([]), defaultWorkflowState());
  assert.deepEqual(parseWorkflowState("matt-bug"), defaultWorkflowState());
  assert.deepEqual(
    parseWorkflowState({
      selected: "matt-bug",
      overrides: {
        "matt-bug": { diagnose: true, tdd: false },
        "matt-main": { grill: "yes", nope: true },
        unknown: { x: true },
      },
    }),
    {
      selected: "matt-bug",
      active: false,
      overrides: { "matt-bug": { diagnose: true, tdd: false } },
      choices: {},
      seen: {},
    },
    "未知工作流 / 未知步骤 / 非布尔全丢掉，choices 补空",
  );
  assert.deepEqual(
    parseWorkflowState({ selected: "unknown", overrides: { "matt-main": { grill: true } } }),
    { selected: "matt-main", active: false, overrides: { "matt-main": { grill: true } }, choices: {}, seen: {} },
    "selected 不认识就回到默认，但合法覆盖保留",
  );
  assert.deepEqual(
    parseWorkflowState({
      choices: {
        "matt-main": { grill: "implement", spec: "nope", tickets: "implement-spec" },
        "matt-bug": { diagnose: "tdd" },
        unknown: { grill: "implement" },
      },
    }).choices,
    {
      "matt-main": { grill: "implement", tickets: "implement-spec" },
      "matt-bug": { diagnose: "tdd" },
    },
    "只保留该步 next 里真的存在的选择",
  );
});

test("合约开关：缺省关；只有 active 且页签可见才发 hint", () => {
  assert.equal(defaultWorkflowState().active, false, "没碰过工作流的会话不注入");
  assert.equal(parseWorkflowState({ active: true }).active, true);
  assert.equal(parseWorkflowState({ active: "yes" }).active, false, "非 true 一律关");
  const on = { ...defaultWorkflowState(), active: true };
  assert.equal(shouldSendWorkflowHint(defaultWorkflowState(), true), false);
  assert.equal(shouldSendWorkflowHint(on, true), true);
  assert.equal(shouldSendWorkflowHint(on, false), false, "页签在设置里关掉时也不发");
});

test("证据合并：记下的与已加载的各取最后一次；分页没加载的不丢", () => {
  const seen = { "to-spec": 100, "grill-me": 50 };
  const merged = mergeEvidence(
    seen,
    new Map([
      ["grill-me", 40],
      ["to-tickets", 200],
    ]),
  );
  assert.deepEqual(Object.fromEntries(merged), { "to-spec": 100, "grill-me": 50, "to-tickets": 200 });
  assert.equal(evidenceChanged(seen, merged), true);
  assert.equal(evidenceChanged(seen, mergeEvidence(seen, new Map([["to-spec", 90]]))), false, "更早的证据不触发回写");
  assert.deepEqual(parseWorkflowState({ seen: { "to-spec": 5, bad: "x", neg: -1 } }).seen, { "to-spec": 5 });
});

// #964：这几条共用一份夹具（已装名单 + 已经跑过的步），改一处就够。
const LIVE_SKILLS = ["grill-with-docs", "implement", "code-review", "retro"];
const DONE_GRILL = [["grill-with-docs", 10]];
function checkWith({ live = LIVE_SKILLS, onDisk = [], evidence = DONE_GRILL, choices } = {}) {
  const progress = workflowProgress(main, new Map(evidence), undefined, choices);
  return skillCheck(progress, new Set(live), new Set(onDisk));
}

test("缺技能检测：只看沿路未完成的步，三态分得开（#964）", () => {
  const check = checkWith();
  assert.deepEqual(check.required, ["to-spec", "to-tickets", "pr"], "必做未装按路线顺序");
  assert.deepEqual(check.optional, ["prototype"], "可选步单独一组");
  // 按集合比：「已装」是按路线顺序累加的，夹具换个顺序不该红。
  assert.deepEqual(new Set(check.installed), new Set(LIVE_SKILLS), "已装集合（不卡顺序）");
  assert.deepEqual(check.pendingReload, []);
  assert.equal(check.presence["to-spec"], "none");
  // 一步绑两个技能时（ship = pr + retro）要能分开看：按钮按主技能自己的三态判，不按整步最差的。
  assert.equal(check.presence["pr"], "none");
  assert.equal(check.presence["retro"], "live");
});

test("缺技能检测：盘上有、pi 还没认 = 待重载，不算没装", () => {
  const check = checkWith({ onDisk: [...LIVE_SKILLS, "to-spec"] });
  assert.deepEqual(check.required, ["to-tickets", "pr"], "待重载的不算没装");
  assert.deepEqual(check.pendingReload, ["to-spec"]);
  assert.equal(check.presence["to-spec"], "disk");
});

test("缺技能检测：可选步的「待重载」也算待重载，不能两头漏", () => {
  const check = checkWith({ onDisk: [...LIVE_SKILLS, "prototype"] });
  assert.deepEqual(check.pendingReload, ["prototype"], "可选步只差 reload 也要有个入口（横幅）");
  assert.ok(!check.optional.includes("prototype"), "待重载不是没装");

  // 其余全装好、只剩那个可选技能在盘上：横幅会是绿色的「重新加载」那一条。
  const only = checkWith({
    live: [...LIVE_SKILLS, "to-spec", "to-tickets", "pr"],
    onDisk: [...LIVE_SKILLS, "prototype"],
  });
  assert.deepEqual(only.required, []);
  assert.deepEqual(only.optional, []);
  assert.deepEqual(only.pendingReload, ["prototype"]);
});

test("缺技能检测：走完的步不再要技能；换分叉就换要求", () => {
  const done = [...DONE_GRILL, ["prototype", 20], ["to-spec", 30], ["to-tickets", 40]];
  const check = checkWith({ live: [], evidence: done });
  assert.ok(!check.required.includes("to-spec"), "写规格已完成，不再要求");
  // prototype 本来只会进 optional，所以要断言 optional 里没有它才算测到「可选步完成就不再列」。
  assert.ok(!check.optional.includes("prototype"), "可选步完成就不再列");
  assert.deepEqual(check.required, ["implement", "code-review", "pr", "retro"]);

  const alt = checkWith({ live: [], evidence: done, choices: { "matt-main": { tickets: "implement-spec" } } });
  assert.ok(alt.required.includes("implement-spec"), "并行实现那条路要的是 implement-spec");
  assert.ok(!alt.required.includes("implement"), "另一条岔路（逐票实现）不再算进来");

  // 完成步不参与三态：一个都没装时也不该把它算成「缺」（上面 live 是空的，才测得到）。
  assert.ok(!("grill-with-docs" in check.presence), "已完成的步不进 presence");
});

test("缺技能检测：盘上清单还没回来时什么都不报，不把「还没读到」当成「盘上是空的」", () => {
  const progress = workflowProgress(main, new Map(DONE_GRILL), undefined);
  const unknown = skillCheck(progress, new Set(LIVE_SKILLS), null);
  const noLive = skillCheck(progress, null, new Set());
  const empty = skillCheck(progress, new Set(LIVE_SKILLS), new Set());
  assert.deepEqual(unknown.required, [], "报成没装的话，横幅上的「全部安装」会叫人把已装的再装一遍");
  assert.deepEqual(unknown.pendingReload, []);
  assert.deepEqual(unknown.presence, {}, "还没读到就不猜三态");
  assert.deepEqual(noLive.required, [], "pi 的清单还没到时也不报（否则盘上已有的会被判成待重载）");
  assert.deepEqual(noLive.presence, {});
  assert.ok(empty.required.includes("to-spec"), "清单回来了且是空的，才是真的没装");
  assert.deepEqual(empty.pendingReload, []);
});

test("缺技能检测：同一个技能被必做步与可选步同时引用时只算必做（不重复计数）", () => {
  const dup = {
    id: "dup",
    name: "重复引用",
    summary: "",
    steps: [
      { id: "a", label: "必做", desc: "", skill: "shared" },
      { id: "b", label: "可选", desc: "", skill: "shared", optional: true },
    ],
  };
  const progress = workflowProgress(dup, new Map(), undefined);
  const check = skillCheck(progress, new Set(), new Set());
  assert.deepEqual(check.required, ["shared"], "必做步先占位");
  assert.deepEqual(check.optional, [], "同一技能不再进可选组");
});
