/**
 * 自定义工作流（D492）：合并来源 + 编辑操作，全是纯函数，不碰 DOM。
 *
 * 来源：项目 `.pi/workflows/` > 全局 `~/.pi/agent/workflows/` > 内置。同 id 高优先覆盖低优先：
 * 「在内置基础上改」= 存一份同 id；「还原内置」= 删掉那份。
 *
 * 编辑操作都返回新对象（草稿用 structuredClone 起步，改错了直接丢草稿）。
 */

import { stepNextIds, WORKFLOWS, type Workflow, type WorkflowStep } from "./workflow.ts";
import { tr } from "./i18n/index.ts";

export type WorkflowOrigin = "builtin" | "global" | "project";

export interface SourcedWorkflow extends Workflow {
  origin: WorkflowOrigin;
  /** 同 id 的内置流程被这一份盖住了。 */
  overridesBuiltin: boolean;
}

export interface WorkflowStore {
  global: Workflow[];
  project: Workflow[];
}

/** 内置流程的文字是翻译键；自定义的是用户写的原文，不能再过 tr（`|`、`{}` 会被吃掉）。 */
export function wfT(workflow: Workflow, text: string): string {
  return (workflow as SourcedWorkflow).origin === "builtin" ? tr(text) : text;
}

export function mergeWorkflows(store: WorkflowStore, builtin: readonly Workflow[] = WORKFLOWS): SourcedWorkflow[] {
  const builtinIds = new Set(builtin.map((w) => w.id));
  const byId = new Map<string, SourcedWorkflow>();
  for (const w of builtin) byId.set(w.id, { ...w, origin: "builtin", overridesBuiltin: false });
  for (const [origin, list] of [
    ["global", store.global],
    ["project", store.project],
  ] as const) {
    for (const w of list) byId.set(w.id, { ...w, origin, overridesBuiltin: builtinIds.has(w.id) });
  }
  // 顺序：内置原位（被覆盖的也在原位），自定义的按名字排在后面。
  const out: SourcedWorkflow[] = builtin.map((w) => byId.get(w.id)!);
  const custom = [...byId.values()].filter((w) => !builtinIds.has(w.id)).sort((a, b) => a.name.localeCompare(b.name));
  return [...out, ...custom];
}

/** 去掉来源标记，得到要存盘的那份。 */
export function plainWorkflow(workflow: Workflow): Workflow {
  const { id, name, summary, start, steps } = workflow;
  const out: Workflow = { id, name, summary, steps: steps.map((s) => ({ ...s })) };
  if (start) out.start = start;
  return out;
}

/** 由名字生成一个不重名的 id（小写、短横线；中文名退回 `custom`）。 */
export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const slug =
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "custom";
  if (!used.has(slug)) return slug;
  for (let n = 2; ; n += 1) if (!used.has(`${slug}-${n}`)) return `${slug}-${n}`;
}

/** 编辑时把隐式的「下一步 = 数组里下一个」写实：插入 / 删除会挪动数组，隐式关系会悄悄变。 */
export function explicitNext(workflow: Workflow): Workflow {
  return { ...workflow, steps: workflow.steps.map((s) => ({ ...s, next: stepNextIds(workflow, s) })) };
}

export function copyWorkflow(source: Workflow, name: string, taken: Iterable<string>): Workflow {
  const draft = explicitNext(plainWorkflow(source));
  return { ...draft, id: uniqueId(source.id, taken), name };
}

export function blankWorkflow(name: string, firstLabel: string, taken: Iterable<string>): Workflow {
  return {
    id: uniqueId("custom", taken),
    name,
    summary: "",
    steps: [{ id: "step-1", label: firstLabel, desc: "", next: [] }],
  };
}

function stepIdFor(workflow: Workflow, skill: string | undefined): string {
  return uniqueId(
    skill || "step",
    workflow.steps.map((s) => s.id),
  );
}

export interface NewStep {
  label: string;
  skill?: string;
  desc?: string;
}

/**
 * 在一条边 from → to 中间插一步：from 指向 to 的那一项换成新步骤（保持它在去向里的位置，
 * 默认路线不变），新步骤 next = [to]。新步骤放进数组 from 之后，列表顺序跟流程走。
 */
export function insertBetween(
  workflow: Workflow,
  from: string,
  to: string,
  step: NewStep,
): { workflow: Workflow; id: string } {
  const base = explicitNext(workflow);
  const id = stepIdFor(base, step.skill);
  const created: WorkflowStep = { id, label: step.label, desc: step.desc ?? "", next: [to] };
  if (step.skill) created.skill = step.skill;
  const steps = base.steps.map((s) =>
    s.id === from ? { ...s, next: (s.next ?? []).map((n) => (n === to ? id : n)) } : s,
  );
  const at = steps.findIndex((s) => s.id === from);
  steps.splice(at + 1, 0, created);
  return { workflow: { ...base, steps }, id };
}

/** 接在某一步后面（没有去向的末尾步骤用它）；after 为空就是流程最前面。 */
export function appendAfter(
  workflow: Workflow,
  after: string | null,
  step: NewStep,
): { workflow: Workflow; id: string } {
  const base = explicitNext(workflow);
  const id = stepIdFor(base, step.skill);
  const created: WorkflowStep = { id, label: step.label, desc: step.desc ?? "", next: [] };
  if (step.skill) created.skill = step.skill;
  if (!after) {
    const first = base.start ?? base.steps[0]?.id;
    created.next = first ? [first] : [];
    return { workflow: { ...base, start: id, steps: [created, ...base.steps] }, id };
  }
  const steps = base.steps.map((s) => (s.id === after ? { ...s, next: [...(s.next ?? []), id] } : s));
  const at = steps.findIndex((s) => s.id === after);
  steps.splice(at + 1, 0, created);
  return { workflow: { ...base, steps }, id };
}

/** 删一步：指向它的步骤改指向它的去向（去重、保序），流程不断。删到只剩 0 步不允许。 */
export function removeStep(workflow: Workflow, id: string): Workflow {
  const base = explicitNext(workflow);
  const target = base.steps.find((s) => s.id === id);
  if (!target || base.steps.length <= 1) return base;
  const through = target.next ?? [];
  const steps = base.steps
    .filter((s) => s.id !== id)
    .map((s) => {
      if (!(s.next ?? []).includes(id)) return s;
      const next: string[] = [];
      for (const n of s.next ?? [])
        for (const m of n === id ? through : [n]) if (m !== s.id && !next.includes(m)) next.push(m);
      return { ...s, next };
    });
  const oldStart = base.start ?? base.steps[0]!.id;
  const start = oldStart === id ? (through[0] ?? steps[0]!.id) : base.start;
  const out: Workflow = { ...base, steps };
  if (start) out.start = start;
  else delete out.start;
  return out;
}

export function updateStep(workflow: Workflow, id: string, patch: Partial<Omit<WorkflowStep, "id">>): Workflow {
  return {
    ...workflow,
    steps: workflow.steps.map((s) => {
      if (s.id !== id) return s;
      const next = { ...s, ...patch };
      if (!next.skill) delete next.skill;
      if (!next.optional) delete next.optional;
      if (!next.skillDesc?.trim()) delete next.skillDesc;
      return next;
    }),
  };
}

/** 加一条去向（分叉）。指回自己、已经有的都忽略。 */
export function addNext(workflow: Workflow, id: string, to: string): Workflow {
  const base = explicitNext(workflow);
  if (id === to) return base;
  return {
    ...base,
    steps: base.steps.map((s) =>
      s.id === id && !(s.next ?? []).includes(to) ? { ...s, next: [...(s.next ?? []), to] } : s,
    ),
  };
}

export function removeNext(workflow: Workflow, id: string, to: string): Workflow {
  const base = explicitNext(workflow);
  return {
    ...base,
    steps: base.steps.map((s) => (s.id === id ? { ...s, next: (s.next ?? []).filter((n) => n !== to) } : s)),
  };
}

/** 把某条去向挪到第一个 = 设成默认。 */
export function makeDefaultNext(workflow: Workflow, id: string, to: string): Workflow {
  const base = explicitNext(workflow);
  return {
    ...base,
    steps: base.steps.map((s) =>
      s.id === id && (s.next ?? []).includes(to) ? { ...s, next: [to, ...(s.next ?? []).filter((n) => n !== to)] } : s,
    ),
  };
}

/** 保存前的检查：哪一类问题（界面自己翻译），空数组 = 可以存。 */
export type WorkflowProblem = "name" | "steps" | "label";

export function workflowProblems(workflow: Workflow): WorkflowProblem[] {
  const out: WorkflowProblem[] = [];
  if (!workflow.name.trim()) out.push("name");
  if (!workflow.steps.length) out.push("steps");
  if (workflow.steps.some((s) => !s.label.trim())) out.push("label");
  return out;
}

/** 流程图弹窗里正在改的那一份：关掉弹窗不丢，下次进编辑接着改。 */
export interface WorkflowDraft {
  /** 改的是哪一份（新流程就是它自己的 id）。 */
  baseId: string;
  draft: Workflow;
  scope: "global" | "project";
  dirty: boolean;
  /** 复制 / 新建出来、还没存过盘。 */
  fresh: boolean;
}
