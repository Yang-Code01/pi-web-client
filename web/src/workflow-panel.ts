/**
 * 右栏第五颗「工作流」页签的渲染（# 工作流页签）。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 的做法）：这里只管画，状态、存盘与桥的同步留在 App，
 * 通过 `WorkflowPanelHost` 拿。这一页答两件事：**现在在哪一步、下一步是什么**；
 * 执行面板答的是「刚刚发生了什么」。
 */

import { createEl as el, stampOf } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import {
  nextUpIndex,
  rowActionable,
  rowShowsFork,
  setChoice,
  setOverride,
  skillCheck,
  BUILTIN_SKILL_SOURCE,
  stepNextIds,
  stepSkills,
  workflowProgress,
  type SkillCheck,
  type SkillPresence,
  type StepProgress,
  type WorkflowProgress,
  type WorkflowState,
} from "./workflow.ts";
import { wfT, type SourcedWorkflow, type WorkflowOrigin } from "./workflow-edit.ts";

export interface WorkflowPanelHost {
  sessionId(): string | undefined;
  state(): WorkflowState;
  saveState(next: WorkflowState): void;
  /** 自动证据（已加载条目 + 记过的，各取最后一次）。 */
  evidence(state: WorkflowState): Map<string, number>;
  /** 项目 > 全局 > 内置合并后的全部流程。 */
  workflows(): SourcedWorkflow[];
  workflow(id: string): SourcedWorkflow;
  /** 当前步 / 合约开关变了就同步给桥（App 负责 diff 与发送）。 */
  sync(): void;
  /** 按会话要一遍自定义流程（App 负责去重）。 */
  ensureStore(): void;
  /** 重画右栏（存过盘之后调用）。 */
  rerender(): void;
  insertCommand(command: string): void;
  openSkill(skill: string): void;
  openGraph(id: string, mode?: "view" | "edit"): void;
  openStepSheet(progress: WorkflowProgress, index: number, t: (text: string) => string): void;
  hasOlderHistory(): boolean;
  /** pi 现在认的技能名（`/skill:` 能用的）。 */
  liveSkills(): ReadonlySet<string> | null;
  /** 盘上装着的技能名（#964）；null = 还没向桥要回来，此时只按 pi 的清单判。 */
  installedOnDisk(): ReadonlySet<string> | null;
  /** 重新加载当前会话：新装的技能文件夹要它才进 pi。不可用时按钮自己禁用。 */
  reloadSession(): void;
  sessionOwned(): boolean;
  sessionRunning(): boolean;
}

/** 一次渲染里到处要用的那几样，省得每个小函数都收五个参数。 */
interface Ctx {
  host: WorkflowPanelHost;
  state: WorkflowState;
  workflow: SourcedWorkflow;
  progress: WorkflowProgress;
  /** 缺技能三态（#964）：只看路线未完成的步。 */
  check: SkillCheck;
  all: SourcedWorkflow[];
  t: (text: string) => string;
  rerender: (next: WorkflowState) => void;
}

/** 缺技能提示条展开没展开：按流程记，重画不丢（不存 localStorage，刷新页面回到收起）。 */
const missOpen = new Set<string>();

export function renderWorkflowPanel(host: WorkflowPanelHost): HTMLElement {
  host.sync();
  host.ensureStore();
  const panel = el("div", "wf-panel");
  if (!host.sessionId()) {
    panel.append(el("div", "empty", tr("打开一个会话后，工作流会跟着这个会话记录进度。")));
    return panel;
  }
  const state = host.state();
  const workflow = host.workflow(state.selected);
  const progress = workflowProgress(workflow, host.evidence(state), state.overrides[workflow.id], state.choices);
  const ctx: Ctx = {
    host,
    state,
    workflow,
    progress,
    check: skillCheck(progress, host.liveSkills(), host.installedOnDisk()),
    all: host.workflows(),
    t: (text: string): string => wfT(workflow, text),
    rerender: (next: WorkflowState) => {
      host.saveState(next);
      host.rerender();
    },
  };
  panel.append(headCard(ctx), contractRow(ctx));
  const skills = skillsBanners(ctx);
  if (skills) panel.append(skills);
  if (host.hasOlderHistory()) {
    panel.append(el("div", "wf-partial", tr("更早的记录还没加载，自动判定可能偏低；不对就手动点步骤。")));
  }
  panel.append(stepsHeader(ctx), stepsList(ctx));
  const pending = nextUpIndex(ctx.progress);
  if (pending < 0) {
    const done = el("div", "wf-all-done");
    done.append(el("b", "", tr("这条路走完了。")), el("span", "", tr("可以换一条，或点上面的步骤重跑。")));
    panel.append(done);
  }
  panel.append(branchesSection(ctx));
  return panel;
}

// ---- 头卡：弹出式选择器（macOS popup button）+ 一句说明 + 进度
function headCard(ctx: Ctx): HTMLElement {
  const head = el("div", "wf-head");
  const picker = el("div", "wf-picker");
  picker.append(workflowSelect(ctx), el("span", "wf-caret"));
  head.append(picker, el("div", "wf-summary", ctx.t(ctx.workflow.summary)), progressBar(ctx));
  return head;
}

function workflowSelect(ctx: Ctx): HTMLElement {
  const select = el("select", "wf-select");
  select.setAttribute("aria-label", tr("选择工作流"));
  // 分组：内置（改过的也留在原位，标「已改」）/ 项目 / 全局。
  const groups: [WorkflowOrigin, string][] = [
    ["builtin", tr("内置")],
    ["project", tr("项目")],
    ["global", tr("全局")],
  ];
  for (const [origin, label] of groups) {
    const items = ctx.all.filter((w) =>
      origin === "builtin" ? w.origin === "builtin" || w.overridesBuiltin : w.origin === origin && !w.overridesBuiltin,
    );
    if (!items.length) continue;
    const group = el("optgroup");
    group.label = label;
    for (const w of items) {
      const option = el("option", "", wfT(w, w.name) + (w.overridesBuiltin ? tr("（已改）") : ""));
      option.value = w.id;
      option.selected = w.id === ctx.workflow.id;
      group.append(option);
    }
    select.append(group);
  }
  select.onchange = () => ctx.rerender({ ...ctx.state, selected: ctx.host.workflow(select.value).id });
  return select;
}

function progressBar(ctx: Ctx): HTMLElement {
  const prog = el("div", "wf-progress");
  const bar = el("div", "wf-bar");
  const fill = el("span", "wf-bar-fill");
  const { done, total } = ctx.progress;
  fill.style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
  bar.append(fill);
  const count = el("div", "wf-count");
  count.append(el("span", "", tr("{p1} / {p2} 步", { p1: done, p2: total })));
  // 可选步不进分母，但它还没做完时不能说「全部完成」。
  if (nextUpIndex(ctx.progress) < 0) count.append(el("span", "wf-count-done", tr("全部完成")));
  prog.append(bar, count);
  return prog;
}

// ---- 合约开关：设置行 + 开关；缺省关，关着时右栏只是进度板。
function contractRow(ctx: Ctx): HTMLElement {
  const contract = el("label", "wf-contract");
  const text = el("span", "wf-contract-text");
  text.append(
    el("span", "wf-contract-title", tr("让模型按这条流程走")),
    el(
      "span",
      "wf-contract-hint",
      tr("打开后每轮把当前步告诉模型，并在写规格 / 拆票步偷写代码时提醒一次；关着时只在右栏记进度。"),
    ),
  );
  const toggle = el("input");
  toggle.type = "checkbox";
  toggle.setAttribute("role", "switch");
  toggle.checked = ctx.state.active;
  toggle.dataset.act = "wf-active";
  toggle.onchange = () => ctx.rerender({ ...ctx.state, active: toggle.checked });
  contract.append(text, toggle);
  return contract;
}

// ---- 缺技能（#964）：一条横幅 + 可展开三组清单；「装」= 往输入框插一句话，不自动发。
// 三个状态：pi 现在认 / 盘上有但要重新加载 / 都没。缺技能不改变进度语义。
// 「还没装」那条与「只差重载」那条**各管各的**：两类同时存在时要两个入口都看得见（绿色那条不能展开）；
// 没装时必做优先当标题，没有必做缺就用可选那一句，否则「可选 · 没装」组永远打不开。
function skillsBanners(ctx: Ctx): HTMLElement | null {
  const parts: HTMLElement[] = [];
  if (ctx.check.required.length) parts.push(missingBanner(ctx, "required"));
  else if (ctx.check.optional.length) parts.push(missingBanner(ctx, "optional"));
  if (ctx.check.pendingReload.length) parts.push(reloadBanner(ctx));
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  const stack = el("div", "wf-miss-stack");
  for (const part of parts) stack.append(part);
  return stack;
}

/** 内置流程整仓装（一句话）；自定义流程只列名字，不猜来源。 */
function installText(ctx: Ctx, names: readonly string[]): string {
  return ctx.workflow.origin === "builtin"
    ? tr("帮我安装 {p1}", { p1: BUILTIN_SKILL_SOURCE })
    : tr("帮我安装这些技能：{p1}", { p1: names.join(tr("、")) });
}

function missingBanner(ctx: Ctx, mode: "required" | "optional"): HTMLElement {
  const names = mode === "required" ? ctx.check.required : ctx.check.optional;
  const box = el("div", "wf-missing");
  const row = el("div", "wf-missing-row");
  const text = el("div", "wf-missing-text");
  const title =
    mode === "required"
      ? tr("这条路线还要 {p1} 个技能没装", { p1: names.length })
      : tr("可选步还有 {p1} 个技能没装", { p1: names.length });
  text.append(el("div", "wf-missing-title", title), el("div", "wf-missing-names", names.join(" · ")));
  const acts = el("div", "wf-missing-acts");
  const install = el("button", "wf-btn primary", tr("全部安装"));
  install.type = "button";
  install.dataset.act = "wf-install";
  install.title = tr("会插到输入框，自己按回车");
  install.onclick = () => ctx.host.insertCommand(installText(ctx, names));
  const open = missOpen.has(ctx.workflow.id);
  const fold = el("button", "wf-btn ghost", open ? tr("收起") : tr("展开"));
  fold.type = "button";
  fold.dataset.act = "wf-miss-fold";
  fold.onclick = () => {
    if (open) missOpen.delete(ctx.workflow.id);
    else missOpen.add(ctx.workflow.id);
    ctx.host.rerender();
  };
  acts.append(install, fold);
  row.append(el("span", "wf-missing-ic", "!"), text, acts);
  box.append(row);
  if (open) box.append(missingList(ctx));
  return box;
}

function missingList(ctx: Ctx): HTMLElement {
  const where = new Map<string, string>();
  for (const row of ctx.progress.steps) {
    if (row.done) continue;
    for (const name of stepSkills(row.step)) if (!where.has(name)) where.set(name, ctx.t(row.step.label));
  }
  const list = el("div", "wf-missing-list");
  const group = (title: string, names: readonly string[], state: SkillPresence): void => {
    if (!names.length) return;
    const box = el("div", "wf-miss-group");
    box.append(el("div", "wf-miss-title", title));
    for (const name of names) {
      const line = el("div", "wf-miss-row");
      line.append(el("code", `wf-miss-name${state === "none" ? " miss" : ""}`, name));
      const label = where.get(name);
      if (label) line.append(el("span", "wf-miss-where", label));
      // 组名已经说了「没装」，行尾就不再重复；只有待重载 / 已装值得单独标一下。
      if (state === "disk") line.append(el("span", "wf-miss-state", tr("待重载")));
      if (state === "live") line.append(el("span", "wf-miss-state on", tr("已装")));
      box.append(line);
    }
    list.append(box);
  };
  group(tr("必做 · 没装"), ctx.check.required, "none");
  group(tr("可选 · 没装"), ctx.check.optional, "none");
  group(tr("装好待重载"), ctx.check.pendingReload, "disk");
  group(tr("已装"), ctx.check.installed, "live");
  return list;
}

function reloadBanner(ctx: Ctx): HTMLElement {
  const box = el("div", "wf-reload");
  box.append(
    el("span", "wf-reload-ic", "✓"),
    el("span", "wf-reload-text", tr("{p1} 个技能已装好，重新加载会话后可用", { p1: ctx.check.pendingReload.length })),
  );
  const running = ctx.host.sessionRunning();
  const btn = el("button", "wf-btn", tr("重新加载"));
  btn.type = "button";
  btn.dataset.act = "wf-reload-session";
  btn.disabled = running || !ctx.host.sessionOwned();
  btn.title = running ? tr("这一轮结束后再重新加载") : tr("重新加载当前会话");
  btn.onclick = () => ctx.host.reloadSession();
  box.append(btn);
  return box;
}

function stepsHeader(ctx: Ctx): HTMLElement {
  const stepsHead = el("div", "wf-sec-row");
  const explain = el("button", "wf-explain-btn", tr("说明 · 流程图"));
  explain.type = "button";
  explain.dataset.act = "wf-explain";
  explain.title = tr("看这条工作流怎么走、哪里有分叉");
  explain.onclick = () => ctx.host.openGraph(ctx.workflow.id);
  const edit = el("button", "wf-explain-btn", tr("编辑"));
  edit.type = "button";
  edit.dataset.act = "wf-edit";
  edit.title = tr("插入自定义技能、增删步骤、改分叉；可以在内置流程上改，也可以新建");
  edit.onclick = () => ctx.host.openGraph(ctx.workflow.id, "edit");
  const tools = el("div", "wf-sec-tools");
  tools.append(explain, edit);
  stepsHead.append(el("div", "wf-sec-label", tr("步骤")), tools);
  return stepsHead;
}

// ---- 步骤：inset 分组列表，发丝线分隔；轮到的那一步展开说明、动作与分叉。
// 可选步不占「当前」（不进分母），但轮到它时也要能动手，否则可跳过的步就是死的。
function stepsList(ctx: Ctx): HTMLElement {
  const list = el("div", "wf-steps");
  ctx.progress.steps.forEach((row, index) => list.append(stepRow(ctx, row, index)));
  return list;
}

function stepRow(ctx: Ctx, row: StepProgress, index: number): HTMLElement {
  const current = index === ctx.progress.current;
  const ready = !current && rowActionable(ctx.progress, index);
  const item = el("div", stepClass(row, current, ready));
  const body = el("div", "wf-body");
  body.append(rowLine(ctx, row, current));
  if (current || ready) body.append(el("div", "wf-desc", ctx.t(row.step.desc)));
  const meta = rowMeta(ctx, row);
  if (meta) body.append(meta);
  const acts = rowActions(ctx, row, index, ready);
  if (acts) body.append(acts);
  const fork = rowFork(ctx, row, index);
  if (fork) body.append(fork);
  item.append(rowDot(ctx, row), body, artButton(ctx, index));
  return item;
}

function stepClass(row: StepProgress, current: boolean, ready: boolean): string {
  return `wf-step${row.done ? " done" : ""}${current ? " cur" : ""}${row.optional ? " opt" : ""}${ready ? " ready" : ""}`;
}

function rowDot(ctx: Ctx, row: StepProgress): HTMLElement {
  const dot = el("button", "wf-dot");
  dot.type = "button";
  dot.dataset.act = `wf-${row.step.id}`;
  dot.setAttribute("aria-pressed", String(row.done));
  const label = row.done ? tr("点一下改回未完成") : tr("点一下标记完成");
  dot.setAttribute("aria-label", label);
  dot.title = label;
  dot.textContent = row.done ? "✓" : "";
  dot.onclick = () => ctx.rerender(setOverride(ctx.state, ctx.workflow.id, row.step.id, !row.done));
  return dot;
}

/** 技能 chip 的三态样式（仓库禁嵌套三元）。 */
function skillChipClass(presence: SkillPresence | undefined): string {
  if (presence === "none") return "wf-skill miss";
  if (presence === "disk") return "wf-skill disk";
  return "wf-skill";
}

function rowLine(ctx: Ctx, row: StepProgress, current: boolean): HTMLElement {
  const line = el("div", "wf-line");
  const title = el("span", "wf-title", ctx.t(row.step.label));
  if (!current) title.title = ctx.t(row.step.desc);
  line.append(title);
  for (const skill of stepSkills(row.step)) {
    const presence = row.done ? undefined : ctx.check.presence[skill];
    const chip = el("code", skillChipClass(presence), skill);
    if (presence === "none") chip.title = tr("这个技能还没装");
    else if (presence === "disk") chip.title = tr("装好了，重新加载会话后可用");
    line.append(chip);
    if (presence === "none") line.append(el("span", "wf-skill-tag", tr("未装")));
    else if (presence === "disk") line.append(el("span", "wf-skill-tag ok", tr("待重载")));
  }
  if (row.optional) line.append(el("span", "wf-opt", tr("可跳过")));
  return line;
}

function artButton(ctx: Ctx, index: number): HTMLElement {
  const art = el("button", "wf-art");
  art.type = "button";
  art.title = tr("看这一步的产物与对话");
  art.setAttribute("aria-label", tr("产物"));
  art.append(icon("fileText", { size: 14 }));
  art.onclick = () => ctx.host.openStepSheet(ctx.progress, index, ctx.t);
  return art;
}

/** 「自动 · 12:00」「手动完成 恢复自动」那一行；什么都没有就不画。 */
function rowMeta(ctx: Ctx, row: StepProgress): HTMLElement | null {
  const meta = el("div", "wf-meta");
  if (row.evidenceTs) {
    meta.append(el("span", "wf-auto", tr("自动 · {p1}", { p1: stampOf(new Date(row.evidenceTs).toISOString()) })));
  }
  if (row.manual !== null) {
    meta.append(el("span", `wf-manual${row.manual ? " on" : ""}`, row.manual ? tr("手动完成") : tr("手动未完成")));
    const reset = el("button", "wf-reset", tr("恢复自动"));
    reset.type = "button";
    reset.onclick = () => ctx.rerender(setOverride(ctx.state, ctx.workflow.id, row.step.id, null));
    meta.append(reset);
  }
  return meta.childElementCount ? meta : null;
}

/** 轮到的那一行才给动作：插入命令 / 看 skill 原文；缺技能时换成「安装技能」，没有文件可看就禁用。 */
function rowActions(ctx: Ctx, row: StepProgress, index: number, ready: boolean): HTMLElement | null {
  if (index !== ctx.progress.current && !ready) return null;
  const acts = el("div", "wf-acts");
  const primary = stepSkills(row.step)[0];
  // 按**主技能**自己的三态判（一步可能绑两个技能，比如 pr + retro）：别的技能缺不影响
  // `/skill:pr` 现在能不能用。
  const presence = primary ? (ctx.check.presence[primary] ?? "live") : "live";
  if (presence === "none") {
    if (primary) {
      const install = el("button", "wf-btn primary", tr("安装技能"));
      install.type = "button";
      install.dataset.act = "wf-install-step";
      install.title = tr("会插到输入框，自己按回车");
      install.onclick = () => ctx.host.insertCommand(installText(ctx, stepSkills(row.step)));
      const source = el("button", "wf-btn", tr("查看 skill 原文"));
      source.type = "button";
      source.disabled = true;
      source.title = tr("这个技能还没装，盘上没有它的 SKILL.md");
      acts.append(install, source);
    }
  } else if (presence === "disk") {
    // 盘上有、pi 还没认：`/skill:` 发出去是未知命令，所以插命令按住；但 SKILL.md 就在盘上，
    // 「查看原文」走的是桥的盘上扫描（skillRoots），跟 pi 的命令清单无关，不用等 reload。
    const insert = el("button", "wf-btn primary", tr("插入命令"));
    insert.type = "button";
    insert.disabled = true;
    insert.title = tr("装好了，重新加载会话后可用");
    const source = el("button", "wf-btn", tr("查看 skill 原文"));
    source.type = "button";
    source.onclick = () => ctx.host.openSkill(primary);
    acts.append(insert, source);
  } else if (primary) {
    const insert = el("button", "wf-btn primary", tr("插入命令"));
    insert.type = "button";
    insert.title = tr("把 /skill:{p1} 插到输入框", { p1: primary });
    insert.onclick = () => ctx.host.insertCommand(`/skill:${primary} `);
    const source = el("button", "wf-btn", tr("查看 skill 原文"));
    source.type = "button";
    source.onclick = () => ctx.host.openSkill(primary);
    acts.append(insert, source);
  }
  // 可选步自己带一个明说的出口：不跳就往下走，不用去猜左边那颗圆点是干什么的。
  if (ready) {
    const skip = el("button", "wf-btn", tr("跳过这步"));
    skip.type = "button";
    skip.dataset.act = "wf-skip-step";
    skip.title = tr("可跳过：标记完成，路线直接往下走");
    skip.onclick = () => ctx.rerender(setOverride(ctx.state, ctx.workflow.id, row.step.id, true));
    acts.append(skip);
  }
  return acts.childElementCount ? acts : null;
}

/** 「接下来」的分段控件；这一份的岔什么时候画由 `rowShowsFork` 决定。 */
function rowFork(ctx: Ctx, row: StepProgress, index: number): HTMLElement | null {
  const nextIds = stepNextIds(ctx.workflow, row.step);
  if (!rowShowsFork(ctx.workflow, ctx.progress, index, ctx.state.choices[ctx.workflow.id])) return null;
  const chosen = ctx.state.choices[ctx.workflow.id]?.[row.step.id];
  const effective = chosen && nextIds.includes(chosen) ? chosen : nextIds[0];
  const nextBox = el("div", "wf-next");
  nextBox.append(el("div", "wf-next-title", tr("接下来")));
  const seg = el("div", "wf-seg");
  seg.setAttribute("role", "radiogroup");
  seg.setAttribute("aria-label", tr("接下来"));
  for (const nextId of nextIds) {
    const nextStep = ctx.workflow.steps.find((candidate) => candidate.id === nextId);
    if (!nextStep) continue;
    const on = nextId === effective;
    const button = el("button", `wf-next-btn${on ? " on" : ""}`, ctx.t(nextStep.label));
    button.type = "button";
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(on));
    button.dataset.act = `wf-next-${nextId}`;
    button.onclick = () => ctx.rerender(setChoice(ctx.state, ctx.workflow.id, row.step.id, nextId));
    seg.append(button);
  }
  const forkHint = row.done
    ? tr("改选会重排后面的路线；已经完成的不丢。")
    : tr("选路线会改变后面的步数；已完成的不丢。");
  nextBox.append(seg, el("div", "wf-next-hint", forkHint));
  return nextBox;
}

// ---- 其他流程：胶囊按钮，一行排不下就换行。
function branchesSection(ctx: Ctx): DocumentFragment {
  const frag = document.createDocumentFragment();
  frag.append(el("div", "wf-sec-label", tr("另一条路")));
  const branches = el("div", "wf-branches");
  for (const w of ctx.all) {
    if (w.id === ctx.workflow.id) continue;
    const chip = el("button", "wf-branch", wfT(w, w.name));
    chip.type = "button";
    chip.title = wfT(w, w.summary);
    chip.onclick = () => ctx.rerender({ ...ctx.state, selected: w.id });
    branches.append(chip);
  }
  frag.append(branches, el("div", "wf-branch-hint", tr("切换工作流不会丢进度；每套各记各的。")));
  return frag;
}
