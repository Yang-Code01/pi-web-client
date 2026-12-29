/**
 * 工作流「说明 · 流程图」弹窗的零碎部件：标题徽标、节点状态，以及右栏技能说明的卡片与编辑字段。
 *
 * 拆出来是为了让 `workflow-graph-sheet.ts` 这份巨石文件不再变长（size-budget）。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import type { Workflow, WorkflowStep } from "./workflow.ts";
import { plainWorkflow, type SourcedWorkflow } from "./workflow-edit.ts";

/** 弹窗标题旁的来源徽标文字。 */
export function wfBadgeText(current: SourcedWorkflow, fresh: boolean): string {
  if (fresh) return tr("新流程 · 未保存");
  if (current.overridesBuiltin)
    return current.origin === "global" ? tr("内置 · 已改（全局）") : tr("内置 · 已改（项目）");
  if (current.origin === "builtin") return tr("内置");
  return current.origin === "global" ? tr("全局") : tr("项目");
}

/** 流程图节点在当前路线上的状态：不在路线上 / 做完 / 当前 / 可跳过 / 未开始。 */
export function wfNodeState(
  row: { done: boolean; optional?: boolean } | undefined,
  id: string,
  currentId: string | undefined,
): "off" | "done" | "cur" | "opt" | "todo" {
  if (!row) return "off";
  if (row.done) return "done";
  if (id === currentId) return "cur";
  if (row.optional) return "opt";
  return "todo";
}

/** 右栏节点详情里的技能说明卡片；没写说明就返回 null（整块不显示）。 */
export function skillNoteCard(
  step: WorkflowStep,
  skills: readonly string[],
  t: (text: string) => string,
): HTMLElement | null {
  const note = step.skillDesc?.trim();
  if (!note) return null;
  const card = el("div", "wf-g-skill-desc");
  const cap = el("div", "wf-g-skill-desc-cap");
  cap.append(el("span", "", tr("技能说明")));
  if (skills.length) cap.append(el("code", "", skills.join(" · ")));
  card.append(cap, el("p", "wf-g-skill-desc-body", t(note)));
  return card;
}

/** 编辑态里的「技能说明」多行输入框。 */
export function skillNoteTextarea(step: WorkflowStep, onChange: (value: string) => void): HTMLTextAreaElement {
  const box = el("textarea", "wf-input");
  box.rows = 4;
  box.value = step.skillDesc ?? "";
  box.dataset.act = "wf-ed-skilldesc";
  box.oninput = () => onChange(box.value);
  return box;
}

/** 内置流程的文案走 i18n；项目/全局流程原样返回。 */
export function localizeWorkflow(w: SourcedWorkflow): Workflow {
  const plain = plainWorkflow(w);
  if (w.origin !== "builtin") return plain;
  return {
    ...plain,
    name: tr(w.name),
    summary: tr(w.summary),
    steps: plain.steps.map((s) => ({ ...s, label: tr(s.label), desc: tr(s.desc) })),
  };
}
