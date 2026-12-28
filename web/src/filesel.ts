/**
 * 附件弹层 / 文件管理器浏览页的「多选引用」（D552）。
 *
 * 勾选状态按**绝对路径**记：跨目录、跨筛选、跨分页都保留，确认或关掉面板才清空。
 * 目录行不能勾；表头全选只作用于当前这一页（分页之后也只到已加载那几屏）。
 */

import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { hasPathToken, IMAGE_FILES, wslUncPath } from "./paths.ts";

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

  /** 一次勾 / 取消一批：只 emit 一次 —— 订阅方是整表同步，逐条 add 会把全选变成 N 次全量刷。 */
  setMany(items: SelItem[], on: boolean): void {
    let changed = false;
    for (const item of items) {
      if (on && !this.items.has(item.abs)) {
        this.items.set(item.abs, item);
        changed = true;
      } else if (!on && this.items.delete(item.abs)) changed = true;
    }
    if (changed) this.emit();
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
  // 引用插进输入框的是 UNC（#1167）：WSL 文件在 Windows 侧也能直接读；去重也按这份 UNC 判。
  const paths = items.filter((i) => !images.includes(i)).map((i) => wslUncPath(i.abs));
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
  cb.title = tr("全选已加载的文件");
  cb.setAttribute("aria-label", tr("全选已加载的文件"));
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
    sel.setMany(items, !all);
  };
  sel.onChange(sync);
  th.append(cb);
  return { th, sync };
}

/** 文件行首的勾选格（目录行只留一个空格子，列位不跳）。`onToggle` 给了就走它（连选锚点要跟着更新）。 */
export function selCell(
  sel: FileSelection,
  item: SelItem,
  onToggle?: () => void,
): { td: HTMLTableCellElement; cb: HTMLInputElement } {
  const td = el("td", "fc-checkcol");
  const cb = el("input", "fc-cb");
  cb.type = "checkbox";
  cb.title = tr("勾选 {p1}", { p1: item.name });
  cb.setAttribute("aria-label", tr("勾选 {p1}", { p1: item.name }));
  cb.onclick = (ev) => ev.stopPropagation();
  cb.onchange = () => (onToggle ? onToggle() : sel.toggle(item));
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

  /** 确认按钮上的说法：弹层里图片走「附加」，两类都有时分开写（浏览页全走引用）。 */
  const goLabel = (): string => {
    const n = sel.size;
    const imgs = sel.images().length;
    const files = n - imgs;
    if (!o.mixImages || imgs === 0) return tr("引用 {p1} 项", { p1: String(n) });
    if (files === 0) return tr("附加 {p1} 项", { p1: String(imgs) });
    return tr("引用 {p1} + 附加 {p2}", { p1: String(files), p2: String(imgs) });
  };
  const update = (): void => {
    const n = sel.size;
    bar.hidden = n === 0;
    if (n === 0) return;
    count.textContent = tr("已选 {p1} 项", { p1: String(n) });
    go.textContent = goLabel();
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
    // 一次一批：逐条 add / delete 会让整表同步跑 M 遍（M × N 次 DOM 写入）。
    sel.setMany(order.slice(a, b + 1), want);
    return;
  }
  sel.toggle(item);
  if (idx >= 0) anchor.i = idx;
}

/** 行内第一颗按钮的三种说法：平常「引用 / 附加」，多选模式下本行未勾「勾选」、已勾「取消勾选」。
 * 文案不能在建行那一刻定死 —— 勾选变化只刷复选框，按钮会一直挂着错的那句话。 */
export interface ActionLabels {
  plain: string;
  plainTitle: string;
  pick: string;
  pickTitle: string;
  unpick: string;
  unpickTitle: string;
}

const ACTION_LABELS = new WeakMap<HTMLElement, ActionLabels>();

/** 登记替身文案并先按「平常」画一次；之后 `paintActionMode` 跟着勾选集换字。 */
export function actionLabels(btn: HTMLElement, labels: ActionLabels): void {
  ACTION_LABELS.set(btn, labels);
  paintActionMode(btn, "plain");
}

export type ActionMode = "plain" | "pick" | "unpick";

/** 模式 → 文案键：查表比三层三元少一次配错的机会。 */
const MODE_KEYS: Record<
  ActionMode,
  { text: "plain" | "pick" | "unpick"; title: "plainTitle" | "pickTitle" | "unpickTitle" }
> = {
  plain: { text: "plain", title: "plainTitle" },
  pick: { text: "pick", title: "pickTitle" },
  unpick: { text: "unpick", title: "unpickTitle" },
};

export function paintActionMode(btn: HTMLElement, mode: ActionMode): void {
  const l = ACTION_LABELS.get(btn);
  if (!l) return;
  const keys = MODE_KEYS[mode];
  btn.textContent = l[keys.text];
  btn.title = l[keys.title];
}

/** 行内第一颗按钮（引用 / 附加）：两种壳只在「平常做什么」与文案上不同，骨架与多选换字共用这一份。 */
export function quoteButton(o: {
  plain: string;
  plainTitle: string;
  /** 当前是否处在多选模式（有勾选）。 */
  picking: () => boolean;
  /** 多选模式下的点击：勾 / 取消这一行。 */
  onPick: () => void;
  /** 没有勾选时的原语义（引用路径 / 附加图片）。 */
  onPlain: () => void;
}): HTMLButtonElement {
  const btn = el("button", "fc-act quote", o.plain);
  btn.type = "button";
  actionLabels(btn, {
    plain: o.plain,
    plainTitle: o.plainTitle,
    pick: tr("勾选"),
    pickTitle: tr("勾选这一行"),
    unpick: tr("取消勾选"),
    unpickTitle: tr("取消勾选这一行"),
  });
  btn.onclick = () => (o.picking() ? o.onPick() : o.onPlain());
  return btn;
}

/** 行内第二颗按钮「打开」：两种壳的文案与回调完全一样。 */
export function openButton(name: string, onClick: () => void): HTMLButtonElement {
  const open = el("button", "fc-act", tr("打开"));
  open.type = "button";
  open.title = tr("在预览里打开 {p1}", { p1: name });
  open.onclick = () => onClick();
  return open;
}

/** 浏览页行内两颗按钮：有勾选时第一颗是「勾选」，否则图片/文件沿用「引用」。 */
export function browserFileActions(o: {
  abs: string;
  name: string;
  sel?: FileSelection;
  /** 多选模式下「勾 / 取消这一行」交给调用方：锚点只活在 dirpicker 里（`toggleSelIn`）。 */
  pick?: () => void;
  quote: (abs: string) => void;
  open: (abs: string) => void;
}): HTMLElement[] {
  const item = selItem(o.abs, o.name);
  const quote = quoteButton({
    plain: tr("引用"),
    plainTitle: tr("把 {p1} 的路径引用到输入框", { p1: o.name }),
    picking: () => (o.sel?.size ?? 0) > 0,
    onPick: () => (o.pick ? o.pick() : o.sel?.toggle(item)),
    onPlain: () => o.quote(o.abs),
  });
  return [quote, openButton(o.name, () => o.open(o.abs))];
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

/** 把勾选集同步回已画出来的行（翻页 / 筛选 / 键盘勾选都走这里），最后再刷表头三态。
 * 行内第一颗按钮的文案也在这里换：勾选变化不会重画行，不能指望建行时定死的字。 */
export function syncSelRows(
  sel: FileSelection | undefined,
  rows: Map<string, { row: HTMLElement; cb: HTMLInputElement; actions?: HTMLElement[] }>,
  after?: () => void,
): void {
  const picking = (sel?.size ?? 0) > 0;
  for (const [abs, r] of rows) {
    const on = sel?.has(abs) === true;
    r.cb.checked = on;
    r.row.classList.toggle("on", on);
    const first = r.actions?.[0];
    if (first) {
      let mode: ActionMode = "plain";
      if (picking) mode = on ? "unpick" : "pick";
      paintActionMode(first, mode);
    }
  }
  after?.();
}
