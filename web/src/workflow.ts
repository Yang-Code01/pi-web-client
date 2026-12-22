/**
 * 右栏「工作流」页签的数据（# 工作流页签）。
 *
 * 它只回答两件事：**现在在哪一步、下一步是什么**。执行面板回答的是「刚刚发生了什么」，
 * 两边的数据源不同：这里读的是已经跑过的技能（`/skill:<name>` 与读 SKILL.md 的隐式触发），
 * 执行面板读的是工具调用时间线。
 *
 * 纯函数，单测在 `web/tests/workflow-unit.mjs`。桥不参与：一条工作流的进度只对当前会话有意义，
 * 存在页面 localStorage 里（`pi.workflow.<sessionId>`），换会话就换一份。
 */

export interface WorkflowStep {
  id: string;
  /** 中文原文即 i18n 键，渲染处包 `tr()`。 */
  label: string;
  desc: string;
  /** 这一步的技能说明（多行中文）：右栏展开成一张小卡片，留空就不显示。 */
  skillDesc?: string;
  /** 主动完成后要插进输入框的技能（`/skill:<name> `）。 */
  skill?: string;
  /** 任一技能跑过都算这一步有证据（收尾那种一步含两个技能的）。 */
  skills?: readonly string[];
  /** 可跳过：不计入分母，也不挡当前步。 */
  optional?: boolean;
  /** 这一步之后可以走哪几步；不写就是数组里的下一项。第一个是默认路线。 */
  next?: readonly string[];
}

export interface Workflow {
  id: string;
  name: string;
  summary: string;
  /** 第一步；不写就是 steps[0]。 */
  start?: string;
  steps: readonly WorkflowStep[];
}

/** 第一版内置三套。结构留口：加一套只是往这个数组里加一项，页面与桥都不用动。 */
export const WORKFLOWS: readonly Workflow[] = [
  {
    id: "matt-main",
    name: "Matt Pocock · 主流程",
    summary: "从想法到 PR 的一条主路；原型只在需要摸到答案时插进来。",
    steps: [
      {
        id: "grill",
        label: "拷问需求",
        desc: "把想法和边界问清，决定当场写进文档",
        skill: "grill-with-docs",
        skillDesc:
          "grill-with-docs 用一轮轮追问把想法逼到清楚：逐个敲定边界、取舍和失败情形，直到没有含糊的地方；过程中把定下来的术语与决定当场写进项目词汇表或决策记录，不等到最后再补文档。",
        next: ["prototype", "spec", "implement"],
      },
      {
        id: "prototype",
        label: "可运行原型",
        desc: "需要看到或摸到答案时先做一版；可跳过",
        skill: "prototype",
        skillDesc:
          "prototype 做一个用完就扔的原型来回答一个具体问题：逻辑或状态模型拿不准就做可点的单页演示，界面观感拿不准就做几个结构差异明显的变体；不进正式代码，只留下验证过的结论。",
        optional: true,
        next: ["spec"],
      },
      {
        id: "spec",
        label: "写规格",
        desc: "PRD：目标、非目标、验收标准",
        skill: "to-spec",
        skillDesc:
          "to-spec 把当前对话里已经谈定的内容直接整理成规格：复述问题与方案，列出用户故事、实施决定、测试决定与不在范围内的事；不再访谈，只汇总已有结论，并发布到项目的 issue 追踪器。",
        next: ["tickets", "implement"],
      },
      {
        id: "tickets",
        label: "拆成票",
        desc: "每张票可独立交付、可独立验证",
        skill: "to-tickets",
        skillDesc:
          "to-tickets 把计划、规格或对话拆成一组纵向切片的票：每张票独立可交付、可验证，并写明它被哪些票阻塞；发到配置好的 issue 追踪器，作为后续按任务图并行实现的入口。",
        next: ["implement", "implement-spec"],
      },
      {
        id: "implement",
        label: "实现",
        desc: "一轮一票：TDD → 自检 → 提交",
        skill: "implement",
        skillDesc:
          "implement 按规格或票把工作做出来：先读清目标与测试接缝，用测试守住行为（红→绿循环），小步提交并在完成前核对验证结果；规格没写清的地方先确认再动手。",
        next: ["review"],
      },
      {
        id: "implement-spec",
        label: "并行实现",
        desc: "票多时按任务图并行实现，再统一评审",
        skill: "implement-spec",
        skillDesc:
          "implement-spec 把 to-spec 与 to-tickets 的产出整份实现：在一条集成分支上按票的阻塞关系排出前沿，逐票交给实现子代理（各自隔离 worktree）并合并回来，全部完成后统一做双轴 code-review、修复并收尾 PR。",
        next: ["review"],
      },
      {
        id: "review",
        label: "评审与修复",
        desc: "实现会自动调 code-review；看结论并修掉问题",
        skill: "code-review",
        skillDesc:
          "code-review 从固定基点开始做两轴评审：一轴对照仓库的编码规范（含异味基线），一轴对照原始规格或 issue；两轴由并行子代理分别跑完，再按 Standards / Spec 分开列出问题，不混在一起排序。",
        next: ["ship"],
      },
      {
        id: "ship",
        label: "PR + 复盘",
        desc: "开 PR；合入后记下这次学到什么",
        skills: ["pr", "retro"],
        skillDesc:
          "pr 用来写一份简洁的 PR 正文：按模板给出 Summary（图、diff 草图或目录树）、Evidence（改前改后的截图或测试输出）与 Merge Danger（门与影响半径）；retro 则读这次会话的原始记录，从导航、自动检查、编码规范、工具开销等类别找改进工作环境的候选，交给你决定。",
      },
    ],
  },
  {
    id: "matt-quick",
    name: "Matt Pocock · 快速通道",
    summary: "需求已经清楚时走最短的一条：拷问、实现、评审、开 PR。",
    steps: [
      {
        id: "grill",
        label: "快速拷问",
        desc: "把目标和边界问清，不再单独写规格",
        skill: "grill-me",
        skillDesc:
          "grill-me 用一轮轮追问把计划和设计压到没有偷懒的假设：每轮问清边界与取舍，直到双方要实现的东西理解一致；只做访谈，不写文档也不开始实现。",
        next: ["implement"],
      },
      {
        id: "implement",
        label: "实现",
        desc: "直接做，过程中用测试守住",
        skill: "implement",
        skillDesc:
          "implement 按规格或票把工作做出来：先读清目标与测试接缝，用测试守住行为（红→绿循环），小步提交并在完成前核对验证结果；规格没写清的地方先确认再动手。",
        next: ["review"],
      },
      {
        id: "review",
        label: "评审与修复",
        desc: "实现会自动调 code-review；看结论并修掉问题",
        skill: "code-review",
        skillDesc:
          "code-review 从固定基点开始做两轴评审：一轴对照仓库的编码规范（含异味基线），一轴对照原始规格或 issue；两轴由并行子代理分别跑完，再按 Standards / Spec 分开列出问题，不混在一起排序。",
        next: ["ship"],
      },
      {
        id: "ship",
        label: "PR + 复盘",
        desc: "开 PR；合入后记下这次学到什么",
        skills: ["pr", "retro"],
        skillDesc:
          "pr 用来写一份简洁的 PR 正文：按模板给出 Summary（图、diff 草图或目录树）、Evidence（改前改后的截图或测试输出）与 Merge Danger（门与影响半径）；retro 则读这次会话的原始记录，从导航、自动检查、编码规范、工具开销等类别找改进工作环境的候选，交给你决定。",
      },
    ],
  },
  {
    id: "matt-bug",
    name: "Matt Pocock · 修 bug",
    summary: "先复现再改；测试先行，PR 说清根因。",
    steps: [
      {
        id: "diagnose",
        label: "诊断",
        desc: "先复现、找证据，再改代码",
        skill: "diagnosing-bugs",
        skillDesc:
          "diagnosing-bugs 是一套对付难 bug 与性能回退的诊断循环：先复现并保留证据，再按假设与实验逐步收窄范围，找到根因后才改代码；改完用回归测试与验证证明修好了。",
      },
      {
        id: "tdd",
        label: "测试先行",
        desc: "先写会失败的测试，再让它变绿",
        skill: "tdd",
        skillDesc:
          "tdd 是红→绿循环的参考规范：先写一个在既定接缝上失败的测试，再写刚好让它变绿的最小实现；只测公开接口上的行为，一次一个纵向切片，重构留给评审阶段。",
      },
      {
        id: "review",
        label: "评审与修复",
        desc: "看回归风险与测试覆盖；有问题就修",
        skill: "code-review",
        skillDesc:
          "code-review 从固定基点开始做两轴评审：一轴对照仓库的编码规范（含异味基线），一轴对照原始规格或 issue；两轴由并行子代理分别跑完，再按 Standards / Spec 分开列出问题，不混在一起排序。",
      },
      {
        id: "ship",
        label: "PR",
        desc: "小步提交，说明根因与验证",
        skill: "pr",
        skillDesc:
          "pr 用来写一份简洁的 PR 正文：按模板给出 Summary（图、diff 草图或目录树）、Evidence（改前改后的截图或测试输出）与 Merge Danger（门与影响半径），少写铺垫，术语用项目词汇表。",
      },
    ],
  },
  {
    id: "matt-arch",
    name: "Matt Pocock · 架构",
    summary: "先找该加深的模块，再定接口；实现按票推进。",
    steps: [
      {
        id: "scan",
        label: "找深化点",
        desc: "从调用点看哪些模块该合并或加深",
        skill: "improve-codebase-architecture",
        skillDesc:
          "improve-codebase-architecture 扫描代码库里的架构摩擦点，提出把浅模块加深的候选项并生成可视化报告；你选定一项后，它再用一轮追问把方案打磨清楚，目标是可测试性与 AI 可导航性。",
      },
      {
        id: "design",
        label: "设计接口",
        desc: "先定接口与缝，再写实现",
        skill: "codebase-design",
        skillDesc:
          "codebase-design 提供设计深模块的共同词汇：围绕小接口背后的大量行为、干净的接缝与通过接口可测试来讨论模块设计；在需要定接口、找接缝或重构模块时当作参考词典使用。",
      },
      {
        id: "prototype",
        label: "可运行原型",
        desc: "接口拿不准时先做一版；可跳过",
        skill: "prototype",
        skillDesc:
          "prototype 做一个用完就扔的原型来回答一个具体问题：逻辑或状态模型拿不准就做可点的单页演示，界面观感拿不准就做几个结构差异明显的变体；不进正式代码，只留下验证过的结论。",
        optional: true,
      },
      {
        id: "spec",
        label: "写规格",
        desc: "把目标与非目标写清楚",
        skill: "to-spec",
        skillDesc:
          "to-spec 把当前对话里已经谈定的内容直接整理成规格：复述问题与方案，列出用户故事、实施决定、测试决定与不在范围内的事；不再访谈，只汇总已有结论，并发布到项目的 issue 追踪器。",
      },
      {
        id: "tickets",
        label: "拆成票",
        desc: "按可独立验证的切片拆",
        skill: "to-tickets",
        skillDesc:
          "to-tickets 把计划、规格或对话拆成一组纵向切片的票：每张票独立可交付、可验证，并写明它被哪些票阻塞；发到配置好的 issue 追踪器，作为后续按任务图并行实现的入口。",
      },
      {
        id: "implement",
        label: "实现",
        desc: "一轮一票，保持可运行",
        skill: "implement",
        skillDesc:
          "implement 按规格或票把工作做出来：先读清目标与测试接缝，用测试守住行为（红→绿循环），小步提交并在完成前核对验证结果；规格没写清的地方先确认再动手。",
      },
      {
        id: "review",
        label: "评审与修复",
        desc: "看接口是否变浅、测试是否够；有问题就修",
        skill: "code-review",
        skillDesc:
          "code-review 从固定基点开始做两轴评审：一轴对照仓库的编码规范（含异味基线），一轴对照原始规格或 issue；两轴由并行子代理分别跑完，再按 Standards / Spec 分开列出问题，不混在一起排序。",
      },
      {
        id: "ship",
        label: "PR + 复盘",
        desc: "开 PR；合入后复盘设计债",
        skills: ["pr", "retro"],
        skillDesc:
          "pr 用来写一份简洁的 PR 正文：按模板给出 Summary（图、diff 草图或目录树）、Evidence（改前改后的截图或测试输出）与 Merge Danger（门与影响半径）；retro 则读这次会话的原始记录，从导航、自动检查、编码规范、工具开销等类别找改进工作环境的候选，交给你决定。",
      },
    ],
  },
];

export const DEFAULT_WORKFLOW_ID = "matt-main";

export interface WorkflowState {
  selected: string;
  /**
   * 用户有没有把这条流程交给模型（合约开关）。缺省 false：只在右栏看进度，模型那边什么都不注入——
   * 没碰过工作流的会话（翻译、查资料）不能被「先别写代码」绑住。
   */
  active: boolean;
  /** 手动覆盖：true = 手动完成，false = 手动未完成；缺键 = 信自动证据。 */
  overrides: Record<string, Record<string, boolean>>;
  /** 分叉选择：workflowId → stepId → 下一步的 stepId；缺键 = 走 next[0]。 */
  choices: Record<string, Record<string, string>>;
  /**
   * 见过的技能证据（技能名 → 最后一次的毫秒时间）。聊天是分页加载的，较早的条目不在页面里时
   * 光靠已加载的条目会把进度算低；见过一次就记下，之后与已加载的合并。
   */
  seen: Record<string, number>;
}

export function defaultWorkflowState(): WorkflowState {
  return { selected: DEFAULT_WORKFLOW_ID, active: false, overrides: {}, choices: {}, seen: {} };
}

/** 要不要把当前步告诉模型：用户启用了合约，且工作流页签没在设置里关掉。 */
export function shouldSendWorkflowHint(state: WorkflowState, tabVisible: boolean): boolean {
  return state.active && tabVisible;
}

/** 已加载条目的证据与记下的证据合并（各取最后一次）。 */
export function mergeEvidence(
  seen: Readonly<Record<string, number>>,
  live: ReadonlyMap<string, number>,
): Map<string, number> {
  const out = new Map<string, number>(Object.entries(seen));
  for (const [skill, ts] of live) if ((out.get(skill) ?? -1) < ts) out.set(skill, ts);
  return out;
}

/** 合并后的证据比记下的多（新技能或更晚的时间）才需要回写。 */
export function evidenceChanged(seen: Readonly<Record<string, number>>, merged: ReadonlyMap<string, number>): boolean {
  if (merged.size !== Object.keys(seen).length) return true;
  for (const [skill, ts] of merged) if (seen[skill] !== ts) return true;
  return false;
}

export function workflowById(id: string, workflows: readonly Workflow[] = WORKFLOWS): Workflow {
  return workflows.find((w) => w.id === id) ?? workflows[0];
}

/** 页面上真的会跑的技能名；`/skill:foo` 与裸 `foo` 都归一成 `foo`。 */
export function normalizeSkill(value: string | undefined): string {
  return (value ?? "").trim().replace(/^\/?skill:/i, "");
}

export function stepSkills(step: WorkflowStep): string[] {
  const out = [step.skill, ...(step.skills ?? [])].map(normalizeSkill).filter(Boolean);
  return [...new Set(out)];
}

/** 这一步允许的下一步；显式 next 优先，否则就是数组里的下一项。 */
export function stepNextIds(workflow: Workflow, step: WorkflowStep): string[] {
  const ids =
    step.next ??
    (() => {
      const at = workflow.steps.indexOf(step);
      return at >= 0 && at + 1 < workflow.steps.length ? [workflow.steps[at + 1]!.id] : [];
    })();
  const known = new Set(workflow.steps.map((s) => s.id));
  return [...new Set(ids.filter((id) => known.has(id)))];
}

/**
 * 当前选择下实际要走的那条路。choice 不合法（旧数据 / 步骤被删）就回落到 next[0]；
 * 环路直接截断，页面不会因为一条坏选择转圈。
 */
export function workflowPath(
  workflow: Workflow,
  choices: Record<string, Record<string, string>> | undefined,
): WorkflowStep[] {
  const byId = new Map(workflow.steps.map((step) => [step.id, step] as const));
  const picked = choices?.[workflow.id] ?? {};
  const out: WorkflowStep[] = [];
  const seen = new Set<string>();
  let currentId: string | undefined = workflow.start ?? workflow.steps[0]?.id;
  while (currentId && !seen.has(currentId)) {
    const step = byId.get(currentId);
    if (!step) break;
    seen.add(currentId);
    out.push(step);
    const nextIds = stepNextIds(workflow, step);
    if (!nextIds.length) break;
    const chosen: string | undefined = picked[currentId];
    const nextId: string | undefined = chosen !== undefined && nextIds.includes(chosen) ? chosen : nextIds[0];
    if (!nextId) break;
    currentId = nextId;
  }
  return out;
}

/** 只取工作流需要的那几个字段，避免 workflow.ts 依赖 types.ts。 */
export interface WorkflowItemLike {
  kind: string;
  /** 会话条目里是 ISO 字符串；单测里也允许毫秒数。 */
  ts?: number | string;
  skill?: string;
  name?: string;
  text?: string;
}

/**
 * 从会话条目里收「哪个技能跑过、最后一次是什么时候」。
 * 显式 `/skill:` 看 `item.skill`；隐式触发看 skill 条目的 `name`；最后再从文本里兜一次。
 */
export function skillEvidence(items: readonly WorkflowItemLike[]): Map<string, number> {
  const out = new Map<string, number>();
  const add = (raw: string | undefined, ts: number | string | undefined) => {
    const skill = normalizeSkill(raw);
    if (!skill) return;
    let at = 0;
    if (typeof ts === "number" && Number.isFinite(ts)) at = ts;
    else if (typeof ts === "string") at = Date.parse(ts) || 0;
    if ((out.get(skill) ?? -1) <= at) out.set(skill, at);
  };
  for (const item of items) {
    if (item.kind === "skill") add(item.name, item.ts);
    if (item.skill) add(item.skill, item.ts);
    if (item.text) {
      for (const m of item.text.matchAll(/\/skill:([\w.-]+)/g)) add(m[1], item.ts);
    }
  }
  return out;
}

export interface StepProgress {
  step: WorkflowStep;
  done: boolean;
  /** 自动证据说跑过。 */
  auto: boolean;
  /** 用户手动改过：true / false；没改过是 null。 */
  manual: boolean | null;
  /** 证据时间（毫秒，最后一次），没有证据就是 undefined。 */
  evidenceTs?: number;
  /** 证据时间（毫秒，第一次）：给「这一步的产物」划时间窗用。 */
  evidenceFrom?: number;
  /** 可选步：完成与否都不进分母。 */
  optional: boolean;
}

export interface WorkflowProgress {
  /** 必做步里完成了几个。 */
  done: number;
  total: number;
  /** 当前步在 `steps` 里的下标；全部完成是 -1。 */
  current: number;
  steps: StepProgress[];
}

export function workflowProgress(
  workflow: Workflow,
  evidence: ReadonlyMap<string, number>,
  overrides: Record<string, boolean> | undefined,
  choices?: Record<string, Record<string, string>>,
): WorkflowProgress {
  const rows: StepProgress[] = workflowPath(workflow, choices).map((step) => {
    const hits = stepSkills(step)
      .map((skill) => [skill, evidence.get(skill)] as const)
      .filter(([, ts]) => ts !== undefined);
    const auto = hits.length > 0;
    const evidenceTs = auto ? Math.max(...hits.map(([, ts]) => ts ?? 0)) : undefined;
    const evidenceFrom = auto ? Math.min(...hits.map(([, ts]) => ts ?? 0)) : undefined;
    const manual = Object.prototype.hasOwnProperty.call(overrides ?? {}, step.id)
      ? Boolean(overrides?.[step.id])
      : null;
    const done = manual === null ? auto : manual;
    return { step, done, auto, manual, evidenceTs, evidenceFrom, optional: Boolean(step.optional) };
  });
  const required = rows.filter((r) => !r.optional);
  const done = required.filter((r) => r.done).length;
  const current = rows.findIndex((r) => !r.optional && !r.done);
  return { done, total: required.length, current, steps: rows };
}

/** 路径上第一个还没完成的步（可选步也算）。当前步不一定等于它：可选步不进分母，不占「当前」。 */
export function nextUpIndex(progress: WorkflowProgress): number {
  return progress.steps.findIndex((row) => !row.done);
}

/**
 * 技能在这台机器上的三种状态（#964）：pi 现在认（live）/ 盘上有但要重新加载（disk）/ 没有（none）。
 * 新装进盘上的技能文件夹不会自己出现在正在跑的 pi 里，「装了」和「能用」是两回事。
 */
export type SkillPresence = "live" | "disk" | "none";

export interface SkillCheck {
  /** 路线上没完成步要用的技能 → 三态（按路线顺序）。 */
  presence: Record<string, SkillPresence>;
  /** 必做步里没装的技能（去重、按路线顺序）。 */
  required: string[];
  /** 可选步里没装的技能。 */
  optional: string[];
  /** 盘上有、等重新加载的技能（必做与可选都算）：reload 一下就都能用，不分开报。 */
  pendingReload: string[];
  /** 路线上已经装好的技能（含已完成步用到的，给展开清单的「已装」组）。 */
  installed: string[];
}

/**
 * 缺技能检测：只看**沿路未完成的步**（分叉按已选的那条），已完成的不再要求。
 * 名字精确匹配，不猜别名。两份清单只要有一份还没回来（null），就什么都不报：
 * 报「没装 / 待重载」会把人推去重装或重载一遍，而本地扫盘与 `skills` 帧都只是一帧的时间。
 */
export function skillCheck(
  progress: WorkflowProgress,
  live: ReadonlySet<string> | null,
  onDisk: ReadonlySet<string> | null,
): SkillCheck {
  const check: SkillCheck = { presence: {}, required: [], optional: [], pendingReload: [], installed: [] };
  if (!onDisk || !live) return check;
  const add = (list: string[], name: string): void => {
    if (!list.includes(name)) list.push(name);
  };
  for (const row of progress.steps) {
    for (const name of stepSkills(row.step)) {
      const state: SkillPresence = live.has(name) ? "live" : onDisk.has(name) ? "disk" : "none";
      if (state === "live") add(check.installed, name);
      // 已完成的步不再要求：它的技能缺不缺都不进清单，行内也不标记。
      if (row.done) continue;
      check.presence[name] = state;
      if (state === "none") add(row.optional ? check.optional : check.required, name);
      // 可选步的「待重载」也归到这里：只差 reload 的技能不进 optional（那不是没装），
      // 不收的话可选步的 chip 标着「待重载」、横幅却什么都不出。
      if (state === "disk") add(check.pendingReload, name);
    }
  }
  // 必做步提过的技能不再算可选：同一个技能可能同时被必做步与可选步引用，
  // 两边都收会让横幅的 N 重复计数、展开清单里同一行出现两次。
  check.optional = check.optional.filter((name) => !check.required.includes(name));
  return check;
}

/**
 * 内置流程整仓装（用户定的：一句话，不逐个技能报目录）。内置流程的技能都在这个仓库里；
 * 自定义流程没来源可写，只列名字。文案在页面上拼（要过 `tr()`）。
 */
export const BUILTIN_SKILL_SOURCE = "github.com/mattpocock/skills";

/**
 * 这一行现在能不能动手（展开说明、插命令、选路线）。当前步当然能；
 * 可选步不占「当前」，但轮到它时（它前面都做完了）也得能动手，否则「可跳过」就变成了「点不了」。
 */
export function rowActionable(progress: WorkflowProgress, index: number): boolean {
  const row = progress.steps[index];
  if (!row || row.done) return false;
  if (index === progress.current) return true;
  return row.optional && index === nextUpIndex(progress);
}

/**
 * 这一行要不要画「接下来」的分叉：
 * - 轮到了就能选（当前步、或轮到它的可选步）；
 * - 已经走过的分叉只在「它选的那条正是当前步、且当前步自己不再分叉」时留一个改选口：
 *   实现那一层的岔（逐票 / 并行）是在拆票步上选的，拆票做完后还得能改；但走过的每一层
 *   分叉都列一遍会把面板塞满（选项还会互相重复）。
 */
export function rowShowsFork(
  workflow: Workflow,
  progress: WorkflowProgress,
  index: number,
  choices?: Record<string, string>,
): boolean {
  const row = progress.steps[index];
  if (!row) return false;
  const nextIds = stepNextIds(workflow, row.step);
  if (nextIds.length < 2) return false;
  if (rowActionable(progress, index)) return true;
  const currentRow = progress.current >= 0 ? progress.steps[progress.current] : undefined;
  if (!row.done || !currentRow) return false;
  if (stepNextIds(workflow, currentRow.step).length > 1) return false;
  const chosen = choices?.[row.step.id];
  return (chosen && nextIds.includes(chosen) ? chosen : nextIds[0]) === currentRow.step.id;
}

/** 改一份手动覆盖；`null` = 删键、恢复自动。 */
export function setOverride(
  state: WorkflowState,
  workflowId: string,
  stepId: string,
  value: boolean | null,
): WorkflowState {
  const overrides: Record<string, Record<string, boolean>> = { ...state.overrides };
  const forWorkflow = { ...(overrides[workflowId] ?? {}) };
  if (value === null) delete forWorkflow[stepId];
  else forWorkflow[stepId] = value;
  if (Object.keys(forWorkflow).length) overrides[workflowId] = forWorkflow;
  else delete overrides[workflowId];
  return { ...state, overrides };
}

/** 改一份分叉选择；`null` = 删键、回到 next[0]。 */
export function setChoice(
  state: WorkflowState,
  workflowId: string,
  stepId: string,
  value: string | null,
): WorkflowState {
  const choices: Record<string, Record<string, string>> = { ...state.choices };
  const forWorkflow = { ...(choices[workflowId] ?? {}) };
  if (value === null) delete forWorkflow[stepId];
  else forWorkflow[stepId] = value;
  if (Object.keys(forWorkflow).length) choices[workflowId] = forWorkflow;
  else delete choices[workflowId];
  return { ...state, choices };
}

/** 读 localStorage 时校验：未知工作流 / 未知步骤 / 非布尔都不进页面状态。 */
export function parseWorkflowState(raw: unknown, workflows: readonly Workflow[] = WORKFLOWS): WorkflowState {
  const out = defaultWorkflowState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const value = raw as { selected?: unknown; active?: unknown; overrides?: unknown; choices?: unknown; seen?: unknown };
  if (typeof value.selected === "string" && workflows.some((w) => w.id === value.selected))
    out.selected = value.selected;
  out.active = value.active === true;
  if (value.seen && typeof value.seen === "object" && !Array.isArray(value.seen)) {
    for (const [skill, ts] of Object.entries(value.seen as Record<string, unknown>)) {
      if (skill && typeof ts === "number" && Number.isFinite(ts) && ts >= 0) out.seen[skill] = ts;
    }
  }
  if (value.overrides && typeof value.overrides === "object" && !Array.isArray(value.overrides)) {
    for (const [workflowId, steps] of Object.entries(value.overrides as Record<string, unknown>)) {
      const workflow = workflows.find((w) => w.id === workflowId);
      if (!workflow || !steps || typeof steps !== "object" || Array.isArray(steps)) continue;
      const kept: Record<string, boolean> = {};
      for (const [stepId, choice] of Object.entries(steps as Record<string, unknown>)) {
        if (workflow.steps.some((s) => s.id === stepId) && typeof choice === "boolean") kept[stepId] = choice;
      }
      if (Object.keys(kept).length) out.overrides[workflowId] = kept;
    }
  }
  if (value.choices && typeof value.choices === "object" && !Array.isArray(value.choices)) {
    for (const [workflowId, steps] of Object.entries(value.choices as Record<string, unknown>)) {
      const workflow = workflows.find((w) => w.id === workflowId);
      if (!workflow || !steps || typeof steps !== "object" || Array.isArray(steps)) continue;
      const kept: Record<string, string> = {};
      for (const [stepId, choice] of Object.entries(steps as Record<string, unknown>)) {
        const step = workflow.steps.find((s) => s.id === stepId);
        if (!step || typeof choice !== "string") continue;
        if (stepNextIds(workflow, step).includes(choice)) kept[stepId] = choice;
      }
      if (Object.keys(kept).length) out.choices[workflowId] = kept;
    }
  }
  return out;
}
