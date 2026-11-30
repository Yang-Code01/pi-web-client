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
  /** 主动完成后要插进输入框的技能（`/skill:<name> `）。 */
  skill?: string;
  /** 任一技能跑过都算这一步有证据（收尾那种一步含两个技能的）。 */
  skills?: readonly string[];
  /** 可跳过：不计入分母，也不挡当前步。 */
  optional?: boolean;
}

export interface Workflow {
  id: string;
  name: string;
  summary: string;
  steps: readonly WorkflowStep[];
}

/** 第一版内置三套。结构留口：加一套只是往这个数组里加一项，页面与桥都不用动。 */
export const WORKFLOWS: readonly Workflow[] = [
  {
    id: "matt-main",
    name: "Matt Pocock · 主流程",
    summary: "从想法到 PR 的一条主路；原型只在需要摸到答案时插进来。",
    steps: [
      { id: "grill", label: "拷问需求", desc: "把想法和边界问清，决定当场写进文档", skill: "grill-with-docs" },
      { id: "prototype", label: "可运行原型", desc: "需要看到或摸到答案时先做一版；可跳过", skill: "prototype", optional: true },
      { id: "spec", label: "写规格", desc: "PRD：目标、非目标、验收标准", skill: "to-spec" },
      { id: "tickets", label: "拆成票", desc: "每张票可独立交付、可独立验证", skill: "to-tickets" },
      { id: "implement", label: "实现", desc: "一轮一票：TDD → 自检 → 提交", skill: "implement" },
      { id: "review", label: "代码评审", desc: "Standards + Spec 两轴并行", skill: "code-review" },
      { id: "ship", label: "PR + 复盘", desc: "开 PR；合入后记下这次学到什么", skills: ["pr", "retro"] },
    ],
  },
  {
    id: "matt-bug",
    name: "Matt Pocock · 修 bug",
    summary: "先复现再改；测试先行，PR 说清根因。",
    steps: [
      { id: "diagnose", label: "诊断", desc: "先复现、找证据，再改代码", skill: "diagnosing-bugs" },
      { id: "tdd", label: "测试先行", desc: "先写会失败的测试，再让它变绿", skill: "tdd" },
      { id: "review", label: "代码评审", desc: "看回归风险与测试覆盖", skill: "code-review" },
      { id: "ship", label: "PR", desc: "小步提交，说明根因与验证", skill: "pr" },
    ],
  },
  {
    id: "matt-arch",
    name: "Matt Pocock · 架构",
    summary: "先找该加深的模块，再定接口；实现按票推进。",
    steps: [
      { id: "scan", label: "找深化点", desc: "从调用点看哪些模块该合并或加深", skill: "improve-codebase-architecture" },
      { id: "design", label: "设计接口", desc: "先定接口与缝，再写实现", skill: "codebase-design" },
      { id: "prototype", label: "可运行原型", desc: "接口拿不准时先做一版；可跳过", skill: "prototype", optional: true },
      { id: "spec", label: "写规格", desc: "把目标与非目标写清楚", skill: "to-spec" },
      { id: "tickets", label: "拆成票", desc: "按可独立验证的切片拆", skill: "to-tickets" },
      { id: "implement", label: "实现", desc: "一轮一票，保持可运行", skill: "implement" },
      { id: "review", label: "代码评审", desc: "接口是否变浅、测试是否够", skill: "code-review" },
      { id: "ship", label: "PR + 复盘", desc: "开 PR；合入后复盘设计债", skills: ["pr", "retro"] },
    ],
  },
];

export const DEFAULT_WORKFLOW_ID = "matt-main";

export interface WorkflowState {
  selected: string;
  /** 手动覆盖：true = 手动完成，false = 手动未完成；缺键 = 信自动证据。 */
  overrides: Record<string, Record<string, boolean>>;
}

export function defaultWorkflowState(): WorkflowState {
  return { selected: DEFAULT_WORKFLOW_ID, overrides: {} };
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
    const at =
      typeof ts === "number" && Number.isFinite(ts)
        ? ts
        : typeof ts === "string"
          ? Date.parse(ts) || 0
          : 0;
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
  /** 证据时间（毫秒），没有证据就是 undefined。 */
  evidenceTs?: number;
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
): WorkflowProgress {
  const rows: StepProgress[] = workflow.steps.map((step) => {
    const hits = stepSkills(step)
      .map((skill) => [skill, evidence.get(skill)] as const)
      .filter(([, ts]) => ts !== undefined);
    const auto = hits.length > 0;
    const evidenceTs = auto ? Math.max(...hits.map(([, ts]) => ts ?? 0)) : undefined;
    const manual = Object.prototype.hasOwnProperty.call(overrides ?? {}, step.id) ? Boolean(overrides?.[step.id]) : null;
    const done = manual === null ? auto : manual;
    return { step, done, auto, manual, evidenceTs, optional: Boolean(step.optional) };
  });
  const required = rows.filter((r) => !r.optional);
  const done = required.filter((r) => r.done).length;
  const current = rows.findIndex((r) => !r.optional && !r.done);
  return { done, total: required.length, current, steps: rows };
}

/** 改一份手动覆盖；`null` = 删键、恢复自动。 */
export function setOverride(state: WorkflowState, workflowId: string, stepId: string, value: boolean | null): WorkflowState {
  const overrides: Record<string, Record<string, boolean>> = { ...state.overrides };
  const forWorkflow = { ...(overrides[workflowId] ?? {}) };
  if (value === null) delete forWorkflow[stepId];
  else forWorkflow[stepId] = value;
  if (Object.keys(forWorkflow).length) overrides[workflowId] = forWorkflow;
  else delete overrides[workflowId];
  return { ...state, overrides };
}

/** 读 localStorage 时校验：未知工作流 / 未知步骤 / 非布尔都不进页面状态。 */
export function parseWorkflowState(raw: unknown, workflows: readonly Workflow[] = WORKFLOWS): WorkflowState {
  const out = defaultWorkflowState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const value = raw as { selected?: unknown; overrides?: unknown };
  if (typeof value.selected === "string" && workflows.some((w) => w.id === value.selected)) out.selected = value.selected;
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
  return out;
}
