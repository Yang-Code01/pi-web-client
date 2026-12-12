/**
 * 用例库左栏：组 → 子组（套件）二级树 + 新建用例 + 改组名。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import { groupSuites } from "./order.ts";

export interface GroupColumnOpts {
  host: HTMLElement;
  groups: { name: string; n: number }[];
  cases: { group: string; suite?: string }[];
  loaded: boolean;
  currentGroup: string | null;
  currentSuite: string | null;
  groupRename: { input: HTMLInputElement; from: string } | null;
  onNew: () => void;
  onPickGroup: (group: string, suite: string | null) => void;
  onStartRename: (group: string) => void;
  onCommitRename: (from: string, to: string) => void;
  onCancelRename: () => void;
}

export function paintGroupsColumn(o: GroupColumnOpts): void {
  const host = o.host;
  const top = host.querySelector<HTMLElement>(".e2e-list")?.scrollTop ?? 0;
  const editing = o.groupRename?.input ?? null;
  const caret = editing && document.activeElement === editing ? (editing.selectionStart ?? 0) : null;
  host.replaceChildren();

  const head = el("div", "e2e-col-h");
  head.append(el("span", "", tr("组")), el("span", "spacer"));
  const add = el("button", "btn ghost e2e-add", tr("新建用例"));
  add.type = "button";
  add.onclick = o.onNew;
  head.append(add);
  host.append(head);

  if (!o.groups.length) {
    host.append(el("div", "e2e-empty", o.loaded ? tr("还没有用例") : tr("读取中…")));
    return;
  }

  const list = el("div", "e2e-list");
  for (const g of o.groups) {
    list.append(paintGroupRow(o, g));
    if (g.name === o.currentGroup) {
      const sub = paintSuiteSublist(o, g.name);
      if (sub) list.append(sub);
    }
  }
  host.append(list);
  list.scrollTop = top;
  host.append(renameBox(o));
  if (editing && caret !== null) {
    editing.focus();
    editing.setSelectionRange(caret, caret);
  }
}

function paintGroupRow(o: GroupColumnOpts, g: { name: string; n: number }): HTMLElement {
  const on = g.name === o.currentGroup && o.currentSuite === null;
  const row = el("button", `e2e-row${on ? " on" : ""}`);
  row.type = "button";
  row.append(el("span", "e2e-row-name", g.name), el("span", "e2e-count", String(g.n)));
  row.title = tr("{p1} 条用例", { p1: g.n });
  row.onclick = () => o.onPickGroup(g.name, null);
  return row;
}

function paintSuiteSublist(o: GroupColumnOpts, groupName: string): HTMLElement | null {
  const suites = groupSuites(o.cases, groupName);
  if (!suites.length) return null;
  const sub = el("div", "e2e-suites");
  for (const s of suites) {
    const label = s.suite || tr("未分子组");
    const sRow = el("button", `e2e-suite-row${o.currentSuite === s.suite ? " on" : ""}`);
    sRow.type = "button";
    sRow.append(el("span", "e2e-row-name", label), el("span", "e2e-count", String(s.count)));
    sRow.onclick = () => o.onPickGroup(groupName, s.suite);
    sub.append(sRow);
  }
  return sub;
}

function renameBox(o: GroupColumnOpts): HTMLElement {
  const box = el("div", "e2e-rename");
  if (o.groupRename) {
    const { input, from } = o.groupRename;
    const ok = el("button", "btn primary", tr("保存"));
    ok.type = "button";
    ok.onclick = () => {
      const to = input.value.trim();
      if (!to || to === from) o.onCancelRename();
      else o.onCommitRename(from, to);
    };
    const no = el("button", "btn ghost", tr("取消"));
    no.type = "button";
    no.onclick = o.onCancelRename;
    box.append(input, ok, no);
    return box;
  }
  if (!o.currentGroup) return box;
  const ren = el("button", "btn ghost e2e-rename-btn", tr("改组名"));
  ren.type = "button";
  ren.onclick = () => o.onStartRename(o.currentGroup!);
  box.append(ren);
  return box;
}
