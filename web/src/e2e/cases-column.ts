/**
 * 用例库中栏：套件一键全跑横幅 + 按依赖关系排序的用例流 + 底部「发布整组」（D559 / D561 / D565）。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import type { BatchRunState } from "./batch-dialog.ts";
import type { BatchSummary } from "./batch-record-dialog.ts";
import { batchButtonState, dependentsMap } from "./order.ts";
import { timeText } from "./runs.ts";

export interface CaseColumnRow {
  group: string;
  name: string;
  command: string;
  suite?: string;
  dependsOn?: string[];
}

export interface CaseColumnOpts {
  /** 中栏那一列（`.e2e-col`）。 */
  host: HTMLElement;
  filter: string;
  group: string | null;
  suite: string | null;
  /** 当前选中的用例名（画高亮）。 */
  current: string | null;
  loaded: boolean;
  /** 已按依赖关系排序并筛选过的这一组/子组用例。 */
  rows: CaseColumnRow[];
  /** 正在运行的用例键集合（`${group}\u0000${name}`）。 */
  runningKeys?: Set<string>;
  /** 当前活跃的批量执行任务（用于展示执行中可查进度与跨组互斥）。 */
  activeBatch?: BatchRunState | null;
  /** 整组的名字：发布整组用的是它，不是筛选后的那几条。 */
  whole: string[];
  /** 当前组整组里可自动执行的用例包数（主按钮「一键全部执行（整组 N）」）。 */
  groupRunnableCount: number;
  /** 当前组是否有批量执行记录（决定「显示记录」是否出现）。 */
  hasBatchRecords?: boolean;
  /** 当前组最近一条批量记录的摘要（中栏显示「上次批量」概要）。 */
  lastBatch?: BatchSummary | null;
  onFilter: (value: string) => void;
  onPick: (group: string, name: string) => void | Promise<void>;
  onRunAllGroup?: () => void;
  onRunList?: (rows: CaseColumnRow[]) => void;
  onOpenBatch?: () => void;
  onOpenBatchRecord?: () => void;
  onOpenGroupRecords?: () => void;
  publishFoot: (names: string[]) => HTMLElement;
}

/** 第一次建：标题行 + 过滤框，返回下面那段容器（之后只换它里面的东西）。 */
export function caseColumn(o: CaseColumnOpts): HTMLElement {
  o.host.replaceChildren();
  const head = el("div", "e2e-col-h");
  head.append(el("span", "", tr("用例")));
  const input = el("input", "e2e-filter");
  input.type = "search";
  input.placeholder = tr("筛选用例");
  input.value = o.filter;
  input.oninput = () => o.onFilter(input.value);
  const slot = el("div", "e2e-case-slot");
  o.host.append(head, input, slot);
  return slot;
}

function batchSummaryLabel(sum: BatchSummary): string {
  const parts = [sum.status === "aborted" ? tr("已中止") : "", tr("{p1} 通过", { p1: sum.pass })];
  if (sum.fail) parts.push(tr("{p1} 失败", { p1: sum.fail }));
  if (sum.blocked) parts.push(tr("{p1} 受阻", { p1: sum.blocked }));
  return tr("上次批量：{p1}", { p1: parts.filter(Boolean).join(" · ") });
}

function hasRecordEntry(o: CaseColumnOpts): boolean {
  const batchBtn = Boolean(o.hasBatchRecords && o.onOpenBatchRecord);
  const groupBtn = Boolean(o.onOpenGroupRecords && o.whole.length > 0);
  return batchBtn || groupBtn || Boolean(o.lastBatch);
}

function paintRecordButtons(acts: HTMLElement, o: CaseColumnOpts): void {
  if (o.hasBatchRecords && o.onOpenBatchRecord) {
    acts.append(barButton(tr("显示记录"), "e2e-record-btn", o.onOpenBatchRecord));
  }
  if (o.onOpenGroupRecords && o.whole.length > 0) {
    acts.append(barButton(tr("组记录与产物"), "e2e-record-btn", o.onOpenGroupRecords));
  }
  if (!o.lastBatch) return;
  const note = el("span", "e2e-last-batch", batchSummaryLabel(o.lastBatch));
  note.title = timeText(o.lastBatch.startedAt);
  acts.append(note);
}

function suiteBar(o: CaseColumnOpts): HTMLElement | null {
  if (!o.group) return null;
  const listRunnable = o.rows.filter((r) => r.command.startsWith("pi-e2e:v1:"));
  const whole = o.groupRunnableCount;
  const activeSame = o.activeBatch?.status === "running" && o.activeBatch.group === o.group;
  const showRun = whole > 1 || activeSame;
  if (!showRun && !hasRecordEntry(o)) return null;
  const bar = el("div", "e2e-suite-bar");
  const acts = el("div", "e2e-suite-acts");
  if (showRun) paintRunButtons(acts, o, listRunnable, whole);
  paintRecordButtons(acts, o);
  bar.append(el("span", "e2e-suite-bar-name", o.suite ?? o.group), acts);
  return bar;
}

function barButton(label: string, extra: string, onclick: () => void): HTMLButtonElement {
  const btn = el("button", `btn ghost e2e-run-all ${extra}`.trim(), label);
  btn.type = "button";
  btn.onclick = onclick;
  return btn;
}

function paintRunButtons(acts: HTMLElement, o: CaseColumnOpts, listRunnable: CaseColumnRow[], whole: number): void {
  const st = batchButtonState(o.activeBatch, o.group);
  if (st.kind === "active") {
    const active = el(
      "button",
      "btn e2e-run-all running",
      tr("执行中（{p1}/{p2}）· 查看进度", { p1: st.done, p2: st.total }),
    );
    active.type = "button";
    active.title = tr("正在执行中，点击查看当前执行步骤与实时日志");
    active.onclick = () => o.onOpenBatch?.();
    acts.append(active);
    return;
  }
  if (!o.group || whole <= 1) return;
  const blocked = st.kind === "blocked";
  const main = el("button", "btn primary e2e-run-all", tr("一键全部执行（整组 {p1}）", { p1: whole }));
  main.type = "button";
  if (blocked) {
    main.disabled = true;
    main.title = tr("「{p1}」正在批量执行中，完成后可启动新的批量任务", { p1: st.group });
  } else {
    main.title = tr("按依赖顺序依次执行整组全部用例包（含所有子组，单条失败继续跑完）");
    main.onclick = () => o.onRunAllGroup?.();
  }
  acts.append(main);
  if (listRunnable.length >= 1 && listRunnable.length < whole) {
    const list = barButton(tr("仅跑当前列表（{p1}）", { p1: listRunnable.length }), "", () =>
      o.onRunList?.(listRunnable),
    );
    if (blocked) {
      list.disabled = true;
      list.title = tr("「{p1}」正在批量执行中，完成后可启动新的批量任务", { p1: st.group });
    } else {
      list.title = tr("只执行当前中栏列表里的用例包");
    }
    acts.append(list);
  }
}

export function paintCaseSlot(slot: HTMLElement, o: CaseColumnOpts): void {
  const top = slot.querySelector<HTMLElement>(".e2e-list")?.scrollTop ?? 0;
  slot.replaceChildren();
  if (!o.group) {
    slot.append(el("div", "e2e-empty", tr("先在左边选一个组")));
    return;
  }
  const bar = suiteBar(o);
  if (bar) slot.append(bar);
  if (!o.rows.length) {
    let why = tr("这个组里还没有用例");
    if (!o.loaded) why = tr("读取中…");
    else if (o.whole.length) why = tr("没有匹配的用例");
    slot.append(el("div", "e2e-empty", why));
    if (o.whole.length) slot.append(o.publishFoot(o.whole));
    return;
  }
  const depCounts = dependentsMap(o.rows);
  const orderOf = new Map(o.rows.map((r, i) => [r.name, i + 1]));
  const list = el("div", "e2e-list");
  o.rows.forEach((c, idx) => {
    const validDeps = (c.dependsOn ?? []).filter((d) => orderOf.has(d));
    const downCount = depCounts.get(c.name) ?? 0;
    const isChild = validDeps.length > 0;
    const row = el("button", `e2e-row${c.name === o.current ? " on" : ""}${isChild ? " dep-child" : ""}`);
    row.type = "button";
    const num = el("span", `e2e-order-num${downCount > 0 ? " root" : ""}`, String(idx + 1));
    const main = el("span", "e2e-row-main");
    main.append(el("span", "e2e-row-name", c.name));
    if (downCount > 0 || isChild) {
      const sub = el("span", "e2e-row-deps");
      if (downCount > 0) sub.append(el("span", "e2e-dep-chip root", tr("前置 · {p1} 条依赖", { p1: downCount })));
      if (isChild) {
        const firstDep = validDeps[0];
        const firstNo = orderOf.get(firstDep) ?? 1;
        sub.append(el("span", "e2e-dep-chip", tr("依赖 #{p1}", { p1: firstNo })));
      }
      main.append(sub);
    }
    const tags = el("span", "e2e-tags");
    if (o.runningKeys?.has(`${c.group}\u0000${c.name}`)) tags.append(el("span", "e2e-tag running", tr("运行中")));
    if (!c.command) tags.append(el("span", "e2e-tag", tr("手工")));
    row.append(num, main, tags);
    row.title = c.command || tr("手工用例：只能人工跑");
    row.onclick = () => o.onPick(c.group, c.name);
    list.append(row);
  });
  slot.append(list, o.publishFoot(o.whole));
  list.scrollTop = top;
}
