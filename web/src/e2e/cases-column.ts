/**
 * 用例库中栏：组内用例列表 + 底部「发布整组」（D559 / D561 / D565）。
 *
 * 为什么单独一个模块：`panel.ts` 卡在 800 行上限（D498），而这里只是「把给定的一批用例画出来」，
 * 不持有状态 —— 数据与回调都由 `E2eLibrary` 交进来。
 *
 * 输入框只在第一次建：以前每敲一个字就整列 `replaceChildren()`，正在输入的元素被摘掉，焦点直接丢，
 * 筛选实际上只能一个字一个字打。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";

export interface CaseColumnOpts {
  /** 中栏那一列（`.e2e-col`）。 */
  host: HTMLElement;
  filter: string;
  group: string | null;
  /** 当前选中的用例名（画高亮）。 */
  current: string | null;
  loaded: boolean;
  /** 已经按筛选框过滤过的这一组用例。 */
  rows: { group: string; name: string; command: string }[];
  /** 正在运行的用例键集合（`${group}\u0000${name}`）。 */
  runningKeys?: Set<string>;
  /** 整组的名字：发布整组用的是它，不是筛选后的那几条。 */
  whole: string[];
  onFilter: (value: string) => void;
  onPick: (group: string, name: string) => void | Promise<void>;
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

export function paintCaseSlot(slot: HTMLElement, o: CaseColumnOpts): void {
  // 每次重画都是新建一个滚动容器（scrollTop 归零）：点一条靠下的用例会整列弹回顶部。
  const top = slot.querySelector<HTMLElement>(".e2e-list")?.scrollTop ?? 0;
  slot.replaceChildren();
  if (!o.group) {
    slot.append(el("div", "e2e-empty", tr("先在左边选一个组")));
    return;
  }
  if (!o.rows.length) {
    // `rows` 已经过了筛选框：组里明明有、只是没命中时不能说「还没有用例」，否则用户会去重复建。
    let why = tr("这个组里还没有用例");
    if (!o.loaded) why = tr("读取中…");
    else if (o.whole.length) why = tr("没有匹配的用例");
    slot.append(el("div", "e2e-empty", why));
    if (o.whole.length) slot.append(o.publishFoot(o.whole));
    return;
  }
  const list = el("div", "e2e-list");
  for (const c of o.rows) {
    const row = el("button", `e2e-row${c.name === o.current ? " on" : ""}`);
    row.type = "button";
    const tags = el("span", "e2e-tags");
    if (o.runningKeys?.has(`${c.group}\u0000${c.name}`)) tags.append(el("span", "e2e-tag running", tr("运行中")));
    if (!c.command) tags.append(el("span", "e2e-tag", tr("手工")));
    row.append(el("span", "e2e-row-name", c.name), tags);
    row.title = c.command || tr("手工用例：只能人工跑");
    row.onclick = () => o.onPick(c.group, c.name);
    list.append(row);
  }
  slot.append(list, o.publishFoot(o.whole));
  list.scrollTop = top;
}
