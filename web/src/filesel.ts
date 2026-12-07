/**
 * 附件弹层 / 文件管理器浏览页的「多选引用」（D 待编号）。
 *
 * 勾选状态按**绝对路径**记：跨目录、跨筛选、跨分页都保留，确认或关掉面板才清空。
 * 目录行不能勾；表头全选只作用于当前这一页（分页之后也只到已加载那几屏）。
 */

import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { hasPathToken, IMAGE_FILES } from "./paths.ts";

export interface SelItem {
  abs: string;
  name: string;
  image: boolean;
}

export const selItem = (abs: string, name: string): SelItem => ({
  abs,
  name,
  image: IMAGE_FILES.test(name),
});

/** 勾选集：Map 保持插入顺序，确认时按用户勾选的先后插入。 */
export class FileSelection {
  private items = new Map<string, SelItem>();
  private subs = new Set<() => void>();

  get size(): number {
    return this.items.size;
  }

  has(abs: string): boolean {
    return this.items.has(abs);
  }

  add(item: SelItem): void {
    if (this.items.has(item.abs)) return;
    this.items.set(item.abs, item);
    this.emit();
  }

  delete(abs: string): void {
    if (this.items.delete(abs)) this.emit();
  }

  toggle(item: SelItem): void {
    if (this.items.delete(item.abs)) this.emit();
    else {
      this.items.set(item.abs, item);
      this.emit();
    }
  }

  clear(): void {
    if (!this.items.size) return;
    this.items.clear();
    this.emit();
  }

  list(): SelItem[] {
    return [...this.items.values()];
  }

  images(): SelItem[] {
    return this.list().filter((i) => i.image);
  }

  onChange(fn: () => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  private emit(): void {
    for (const fn of this.subs) fn();
  }
}

export interface SelDelivery {
  /** 还没出现在输入框里的路径（去重后）。 */
  paths: string[];
  /** 弹层语义下走「附加」的图片；浏览页恒为空（图片也按路径引用）。 */
  images: SelItem[];
  /** 因为输入框里已经有而被跳过的条数。 */
  skipped: number;
}

/** 确认时把勾选集拆成「插路径」与「附加图片」，并按 `hasPathToken` 去掉重复的路径。 */
export function deliverSelection(sel: FileSelection, value: string, mixImages: boolean): SelDelivery {
  const items = sel.list();
  const images = mixImages ? items.filter((i) => i.image) : [];
  const paths = items.filter((i) => !images.includes(i)).map((i) => i.abs);
  const fresh = paths.filter((p) => !hasPathToken(value, p));
  return { paths: fresh, images, skipped: paths.length - fresh.length };
}

/** 表头那颗全选框：全选 / 全不选**当前这一页**，部分选中时显示横杠。 */
export function mountSelHead(
  sel: FileSelection,
  page: () => SelItem[],
): { th: HTMLTableCellElement; sync: () => void } {
  const th = el("th", "fc-checkcol");
  const cb = el("input", "fc-cb");
  cb.type = "checkbox";
  cb.title = tr("全选这一页");
  cb.setAttribute("aria-label", tr("全选这一页"));
  const sync = (): void => {
    const items = page();
    const on = items.filter((i) => sel.has(i.abs)).length;
    cb.checked = items.length > 0 && on === items.length;
    cb.indeterminate = on > 0 && on < items.length;
  };
  cb.onclick = (ev) => ev.stopPropagation();
  cb.onchange = () => {
    const items = page();
    const all = items.length > 0 && items.every((i) => sel.has(i.abs));
    for (const item of items) {
      if (all) sel.delete(item.abs);
      else sel.add(item);
    }
  };
  sel.onChange(sync);
  th.append(cb);
  return { th, sync };
}

/** 文件行首的勾选格（目录行只留一个空格子，列位不跳）。 */
export function selCell(sel: FileSelection, item: SelItem): { td: HTMLTableCellElement; cb: HTMLInputElement } {
  const td = el("td", "fc-checkcol");
  const cb = el("input", "fc-cb");
  cb.type = "checkbox";
  cb.title = tr("勾选 {p1}", { p1: item.name });
  cb.setAttribute("aria-label", tr("勾选 {p1}", { p1: item.name }));
  cb.onclick = (ev) => ev.stopPropagation();
  cb.onchange = () => sel.toggle(item);
  td.append(cb);
  return { td, cb };
}

export const emptySelCell = (): HTMLTableCellElement => el("td", "fc-checkcol");

export interface SelBarOpts {
  selection: FileSelection;
  /** 弹层里图片走「附加」；浏览页全走「引用」。 */
  mixImages: boolean;
  onConfirm: (sel: FileSelection) => void;
  onClear?: () => void;
}

/** 页脚确认条：0 勾时整条隐藏；窄版只留按钮（计数 / 清空让位）。 */
export function mountSelBar(o: SelBarOpts): HTMLElement {
  const sel = o.selection;
  const bar = el("div", "sel-bar");
  bar.hidden = true;
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", tr("多选引用"));
  const count = el("span", "sel-bar__count");
  const clear = el("button", "btn ghost sel-bar__clear", tr("清空"));
  clear.type = "button";
  const go = el("button", "btn primary sel-bar__go");
  go.type = "button";
  bar.append(count, clear, go);

  const update = (): void => {
    const n = sel.size;
    bar.hidden = n === 0;
    if (n === 0) return;
    count.textContent = tr("已选 {p1} 项", { p1: String(n) });
    const imgs = sel.images().length;
    const files = n - imgs;
    go.textContent =
      o.mixImages && imgs > 0 && files > 0
        ? tr("引用 {p1} + 附加 {p2}", { p1: String(files), p2: String(imgs) })
        : o.mixImages && imgs > 0
          ? tr("附加 {p1} 项", { p1: String(imgs) })
          : tr("引用 {p1} 项", { p1: String(n) });
  };
  clear.onclick = () => {
    o.onClear?.();
    sel.clear();
  };
  go.onclick = () => {
    if (sel.size) o.onConfirm(sel);
  };
  sel.onChange(update);
  update();
  return bar;
}

/** Shift 连选：从锚点按当前页顺序连到这一条；不带 Shift 就是切换单行并记新锚点。 */
export function toggleSelIn(
  sel: FileSelection,
  order: SelItem[],
  item: SelItem,
  shift: boolean,
  anchor: { i: number },
): void {
  const idx = order.findIndex((o) => o.abs === item.abs);
  if (shift && anchor.i >= 0 && anchor.i < order.length && idx >= 0) {
    const want = !sel.has(item.abs);
    const a = Math.min(anchor.i, idx);
    const b = Math.max(anchor.i, idx);
    for (let k = a; k <= b; k++) {
      if (want) sel.add(order[k]);
      else sel.delete(order[k].abs);
    }
    return;
  }
  sel.toggle(item);
  if (idx >= 0) anchor.i = idx;
}

/** 浏览页行内两颗按钮：有勾选时第一颗是「勾选」，否则图片/文件沿用「引用」。 */
export function browserFileActions(o: {
  abs: string;
  name: string;
  sel?: FileSelection;
  quote: (abs: string) => void;
  open: (abs: string) => void;
}): HTMLElement[] {
  const chosen = (o.sel?.size ?? 0) > 0;
  const quote = el("button", "fc-act quote", chosen ? tr("勾选") : tr("引用"));
  quote.type = "button";
  quote.title = chosen ? tr("勾选这一行") : tr("把 {p1} 的路径引用到输入框", { p1: o.name });
  quote.onclick = () => {
    if (o.sel && o.sel.size > 0) {
      o.sel.toggle(selItem(o.abs, o.name));
      return;
    }
    o.quote(o.abs);
  };
  const open = el("button", "fc-act", tr("打开"));
  open.type = "button";
  open.title = tr("在预览里打开 {p1}", { p1: o.name });
  open.onclick = () => o.open(o.abs);
  return [quote, open];
}

export interface MenuItem {
  label: string;
  run: () => void;
}

/** Q-008 右键菜单的条目（脚本 / 打开 / 复制路径）；怎么显示交给调用方。 */
export function browserFileMenu(
  name: string,
  h: {
    runScript: (admin: boolean) => void;
    open: () => void;
    copy: () => void;
    show: (items: MenuItem[]) => void;
  },
): void {
  const items: MenuItem[] = [];
  if (/\.(ps1|psm1|cmd|bat)$/i.test(name)) {
    items.push({ label: tr("用 PowerShell 运行"), run: () => h.runScript(false) });
    items.push({ label: tr("以管理员身份运行"), run: () => h.runScript(true) });
  }
  items.push({ label: tr("打开"), run: h.open });
  items.push({ label: tr("复制路径"), run: h.copy });
  h.show(items);
}

/** 把勾选集同步回已画出来的行（翻页 / 筛选 / 键盘勾选都走这里），最后再刷表头三态。 */
export function syncSelRows(
  sel: FileSelection | undefined,
  rows: Map<string, { row: HTMLElement; cb: HTMLInputElement }>,
  after?: () => void,
): void {
  for (const [abs, r] of rows) {
    const on = sel?.has(abs) === true;
    r.cb.checked = on;
    r.row.classList.toggle("on", on);
  }
  after?.();
}

/** 勾选行的键盘：空格切换、Enter 走行语义；子按钮上的按键不抢。 */
export function wireSelectRow(
  row: HTMLElement,
  onToggle: (ev: KeyboardEvent) => void,
  onAction: (ev: KeyboardEvent) => void,
): void {
  row.tabIndex = 0;
  row.onkeydown = (ev) => {
    if (ev.target !== row) return;
    if (ev.key === " ") {
      ev.preventDefault();
      onToggle(ev);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      onAction(ev);
    }
  };
}
