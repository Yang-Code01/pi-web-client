/**
 * 功能区（D658）：按逆出的 WPS 演示主页签排法做 8 个页签——开始 / 插入 / 设计 / 切换 / 动画 /
 * 幻灯片放映 / 审阅 / 视图。
 *
 * 只做第一期范围里真能生效的命令（页管理、节、查找、放映、视图、缩放、隐藏、重用）；
 * 元素级字体/形状/动画编辑与需要写回而本期不做的参数，按钮一律 disabled + title 写明原因，不摆假按钮。
 */
import { icon, type IconName } from "../icons.ts";
import { tr } from "../i18n/index.ts";
import { SLIDE_LAYOUT_LABELS } from "../../../bridge/src/slides/protocol.ts";
import type { SlidesStore } from "./store.ts";
import type { ButtonSpec, MenuEntry, RibbonHost } from "./ribbon-types.ts";
import { buildAnimationTab, buildShowTab, buildReviewTab, buildViewTab } from "./ribbon-more.ts";
export type { ButtonSpec, MenuEntry, RibbonBuilder, RibbonFlags, RibbonHost, ViewMode } from "./ribbon-types.ts";

const R_ELEMENT = tr("元素格式编辑不在第一期：这里只做预览、放映与页管理，请用本机程序打开编辑元素");
const R_INSERT = tr("插入元素（表格 / 图片 / 形状 / 图表等）不在第一期：请用本机程序打开编辑");
const R_TRANS = tr("修改切换效果与换片时间不在第一期：当前页参数只读展示，可用本机程序打开修改");
const R_COMMENT = tr("批注写回不在第一期：这里只读展示已有批注");
const R_THEME = tr("主题 / 变体 / 页面尺寸写回不在第一期：只读展示当前值");

const TRANSITION_LABELS: Record<string, string> = {
  none: "无",
  fade: "淡入",
  push: "推入",
  wipe: "擦除",
  cut: "切出",
  blinds: "百叶窗",
  cover: "覆盖",
  split: "分割",
  zoom: "缩放",
  random: "随机",
};

function transitionLabel(kind: string): string {
  return TRANSITION_LABELS[kind] ?? kind;
}

function uiScale(): number {
  return Math.max(1, Number(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale")) || 1);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function slideTransitionInfo(store: SlidesStore): string[] {
  const s = store.current();
  const t = s?.transition ?? { kind: "none", advClick: true };
  const dur = t.durMs ?? (t.spd === "slow" ? 1000 : t.spd === "fast" ? 350 : 600);
  const timing = t.advTm
    ? tr("自动换片 {p1} 秒", { p1: String(Math.round(t.advTm / 100) / 10) })
    : t.advClick
      ? tr("单击鼠标时换片")
      : tr("仅键盘 / 菜单翻页");
  return [
    tr("当前页效果：{p1}", { p1: transitionLabel(t.kind) }),
    tr("持续时间：约 {p1} 毫秒", { p1: String(dur) }),
    tr("换片方式：{p1}", { p1: timing }),
  ];
}

export class SlidesRibbon {
  readonly el: HTMLElement;
  readonly host: RibbonHost;
  readonly store: SlidesStore;
  private readonly tabs: HTMLButtonElement[] = [];
  private readonly panes: HTMLElement[] = [];
  private readonly refreshers: (() => void)[] = [];
  private readonly updaters: (() => void)[] = [];
  private active = "home";
  private menuEl: HTMLElement | null = null;

  constructor(host: RibbonHost) {
    this.host = host;
    this.store = host.store;
    this.el = el("div", "sls-rb");
    this.el.setAttribute("role", "toolbar");
    const tabsEl = el("div", "sls-rb-tabs");
    tabsEl.setAttribute("role", "tablist");
    const body = el("div", "sls-rb-body");

    const builders: [string, string, (pane: HTMLElement) => void][] = [
      ["home", tr("开始"), (p) => this.buildHome(p)],
      ["insert", tr("插入"), (p) => this.buildInsert(p)],
      ["design", tr("设计"), (p) => this.buildDesign(p)],
      ["transition", tr("切换"), (p) => this.buildTransition(p)],
      ["animation", tr("动画"), (p) => buildAnimationTab(this, p)],
      ["show", tr("幻灯片放映"), (p) => buildShowTab(this, p)],
      ["review", tr("审阅"), (p) => buildReviewTab(this, p)],
      ["view", tr("视图"), (p) => buildViewTab(this, p)],
    ];
    for (const [id, label, build] of builders) {
      const tab = el("button", "sls-rb-tab", tr(label));
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.dataset.tab = id;
      tab.onclick = () => this.setTab(id);
      tabsEl.append(tab);
      this.tabs.push(tab);

      const pane = el("div", "sls-rb-pane");
      pane.dataset.tab = id;
      build(pane);
      body.append(pane);
      this.panes.push(pane);
    }
    this.el.append(tabsEl, body);
    document.addEventListener("pointerdown", (ev) => {
      if (this.menuEl && !this.menuEl.contains(ev.target as Node)) this.closeMenu();
    });
    this.setTab("home");
  }

  addUpdater(fn: () => void): void {
    this.updaters.push(fn);
  }

  update(): void {
    for (const fn of this.refreshers) fn();
    for (const fn of this.updaters) fn();
  }

  private setTab(id: string): void {
    this.active = id;
    this.tabs.forEach((t) => t.classList.toggle("on", t.dataset.tab === id));
    this.panes.forEach((p) => {
      p.hidden = p.dataset.tab !== id;
    });
    this.closeMenu();
    this.update();
  }

  // ---------------------------------------------------------------- 构件

  group(pane: HTMLElement, cap: string, build: (row: HTMLElement) => void): HTMLElement {
    const g = el("div", "sls-rb-grp");
    const row = el("div", "sls-rb-row");
    build(row);
    g.append(row, el("div", "sls-rb-cap", tr(cap)));
    pane.append(g);
    return g;
  }

  addBtn(parent: HTMLElement, spec: ButtonSpec): HTMLButtonElement {
    const b = el("button", `sls-rb-b${spec.big ? " big" : ""}${spec.cls ? ` ${spec.cls}` : ""}`);
    b.type = "button";
    if (spec.icon) b.append(icon(spec.icon, { size: spec.big ? 18 : 13 }));
    const span = el("span");
    b.append(span);
    b.onclick = () => spec.run?.();
    this.refreshers.push(() => {
      const blocked = Boolean(spec.edit && this.store.readOnly);
      b.disabled = spec.disabled === true || blocked;
      span.textContent = typeof spec.label === "function" ? spec.label() : tr(spec.label);
      b.title = blocked
        ? this.store.readOnlyReason
        : (spec.reason ?? spec.title ?? tr(typeof spec.label === "string" ? spec.label : ""));
      b.classList.toggle("on", Boolean(spec.on?.()));
    });
    parent.append(b);
    return b;
  }

  addMenuBtn(
    parent: HTMLElement,
    label: string,
    entries: () => MenuEntry[],
    opts?: { icon?: IconName; big?: boolean; title?: string; edit?: boolean },
  ): HTMLButtonElement {
    const b = el("button", `sls-rb-b${opts?.big ? " big" : ""}`);
    b.type = "button";
    if (opts?.icon) b.append(icon(opts.icon, { size: opts.big ? 18 : 13 }));
    const span = el("span", undefined, tr(label));
    const caret = el("span", undefined, "▾");
    b.append(span, caret);
    b.onclick = (ev) => {
      ev.stopPropagation();
      this.openMenu(b, entries());
    };
    this.refreshers.push(() => {
      b.disabled = Boolean(opts?.edit && this.store.readOnly);
      b.title = b.disabled ? this.store.readOnlyReason : (opts?.title ?? tr(label));
    });
    parent.append(b);
    return b;
  }

  addCheck(
    parent: HTMLElement,
    label: string,
    get: () => boolean,
    set: (v: boolean) => void,
    opts?: { edit?: boolean; title?: string },
  ): void {
    const wrap = el("label", "sls-rb-check");
    const box = el("input");
    box.type = "checkbox";
    box.onchange = () => set(box.checked);
    const span = el("span", undefined, tr(label));
    wrap.append(box, span);
    if (opts?.title) wrap.title = opts.title;
    this.refreshers.push(() => {
      box.checked = get();
      box.disabled = Boolean(opts?.edit && this.store.readOnly);
    });
    parent.append(wrap);
  }

  addInfo(parent: HTMLElement, lines: () => string[], maxWidth = 260): HTMLElement {
    const box = el("div", "sls-rb-info");
    box.style.maxWidth = `${maxWidth}px`;
    this.updaters.push(() => {
      box.textContent = "";
      for (const line of lines()) box.append(el("div", undefined, line));
    });
    parent.append(box);
    return box;
  }

  private openMenu(anchor: HTMLElement, entries: MenuEntry[]): void {
    this.closeMenu();
    const menu = el("div", "sls-menu");
    menu.setAttribute("role", "menu");
    menu.onclick = (ev) => ev.stopPropagation();
    for (const e of entries) {
      if (e.sep) {
        menu.append(el("div", "sls-menu-sep"));
        continue;
      }
      if (e.note) {
        const note = el("div", "sls-menu-note", e.note);
        menu.append(note);
        continue;
      }
      const b = el("button", `sls-menu-item${e.on ? " on" : ""}`);
      b.type = "button";
      b.textContent = e.label ? tr(e.label) : "";
      b.disabled = e.disabled === true || this.store.readOnly;
      if (e.title) b.title = e.title;
      b.onclick = (ev) => {
        ev.stopPropagation();
        this.closeMenu();
        e.run?.();
      };
      menu.append(b);
    }
    this.el.append(menu);
    this.menuEl = menu;
    const ar = anchor.getBoundingClientRect();
    const er = this.el.getBoundingClientRect();
    const scale = uiScale();
    const left = Math.max(4, Math.min(window.innerWidth / scale - menu.offsetWidth - 6, (ar.left - er.left) / scale));
    menu.style.left = `${left}px`;
    menu.style.top = `${(ar.bottom - er.top) / scale + 2}px`;
  }

  private closeMenu(): void {
    this.menuEl?.remove();
    this.menuEl = null;
  }

  private layoutMenuEntries(): MenuEntry[] {
    const store = this.store;
    const entries: MenuEntry[] = [{ note: tr("选择版式会新建一页；更换现有页的版式不在第一期") }];
    for (const l of store.deckMeta.layouts) {
      const label = SLIDE_LAYOUT_LABELS[l.type] ?? l.name ?? l.type;
      entries.push({ label, run: () => store.newSlide(l.part), disabled: store.readOnly });
    }
    return entries;
  }

  private uniqueLayouts(): { part: string; label: string; type: string }[] {
    const seen = new Set<string>();
    const out: { part: string; label: string; type: string }[] = [];
    for (const l of this.store.deckMeta.layouts) {
      const label = SLIDE_LAYOUT_LABELS[l.type] ?? l.name ?? l.type;
      if (seen.has(label)) continue;
      seen.add(label);
      out.push({ part: l.part, label, type: l.type });
    }
    return out;
  }

  // ---------------------------------------------------------------- 开始

  private buildHome(pane: HTMLElement): void {
    this.buildClipboard(pane);
    this.buildSlidesGroup(pane);
    this.group(pane, tr("字体"), (row) => {
      for (const label of [tr("字体 ▾"), tr("字号 ▾"), "B", "I", "U", "S", tr("字色 ▾"), tr("高亮 ▾")]) {
        this.addBtn(row, { label, disabled: true, reason: R_ELEMENT, title: R_ELEMENT });
      }
    });
    this.group(pane, tr("段落"), (row) => {
      for (const label of [
        tr("左对齐"),
        tr("居中"),
        tr("右对齐"),
        tr("两端对齐"),
        tr("项目符号 ▾"),
        tr("编号 ▾"),
        tr("行距 ▾"),
        tr("缩进"),
      ]) {
        this.addBtn(row, { label, disabled: true, reason: R_ELEMENT, title: R_ELEMENT });
      }
    });
    this.group(pane, tr("绘图"), (row) => {
      for (const label of [tr("形状 ▾"), tr("排列 ▾"), tr("快速样式 ▾")]) {
        this.addBtn(row, { label, disabled: true, reason: R_ELEMENT, title: R_ELEMENT });
      }
    });
    this.group(pane, tr("编辑"), (row) => {
      this.addBtn(row, {
        label: tr("查找"),
        icon: "search",
        on: () => this.host.flags().find,
        run: () => this.host.toggle("find"),
        title: tr("在整个演示文稿里查找标题 / 正文 / 备注"),
      });
      this.addBtn(row, { label: tr("替换"), disabled: true, reason: R_ELEMENT, title: tr("文字替换不在第一期") });
      this.addBtn(row, {
        label: tr("选择 ▾"),
        disabled: true,
        reason: R_ELEMENT,
        title: tr("对象选择 / 窗格不在第一期"),
      });
    });
    this.group(pane, tr("放映"), (row) => {
      this.addBtn(row, {
        label: tr("从头开始"),
        icon: "slide",
        big: true,
        title: tr("从头开始放映（F5）"),
        run: () => this.host.startShow(false),
      });
      this.addBtn(row, {
        label: tr("从当前幻灯片开始"),
        icon: "eye",
        big: true,
        title: tr("从当前幻灯片开始放映（Shift+F5）"),
        run: () => this.host.startShow(true),
      });
    });
  }

  private buildClipboard(pane: HTMLElement): void {
    this.group(pane, tr("剪贴板"), (row) => {
      const pasteEntries = (): MenuEntry[] => [
        { note: tr("浏览器剪贴板不提供演示文稿对象，元素粘贴不在第一期：请用本机程序打开") },
        { label: tr("保留源格式"), disabled: true, title: R_ELEMENT },
        { label: tr("使用目标主题"), disabled: true, title: R_ELEMENT },
        { label: tr("只粘贴文本"), disabled: true, title: R_ELEMENT },
      ];
      this.addMenuBtn(row, tr("粘贴"), pasteEntries, {
        icon: "clip",
        big: true,
        title: tr("元素粘贴不在第一期"),
        edit: true,
      });
      for (const label of [tr("剪切"), tr("复制"), tr("格式刷")]) {
        this.addBtn(row, { label, disabled: true, reason: R_ELEMENT, title: R_ELEMENT });
      }
    });
  }

  private buildSlidesGroup(pane: HTMLElement): void {
    this.group(pane, tr("幻灯片"), (row) => {
      this.addMenuBtn(row, tr("新建幻灯片 ▾"), () => this.layoutMenuEntries(), {
        icon: "plus",
        big: true,
        title: tr("选择版式新建幻灯片"),
        edit: true,
      });
      this.addBtn(row, {
        label: tr("复制幻灯片"),
        icon: "copy",
        edit: true,
        title: tr("复制当前幻灯片（Ctrl/Cmd+D）"),
        run: () => this.store.duplicateSlide(),
      });
      this.addBtn(row, {
        label: () => (this.store.current()?.hidden ? tr("取消隐藏") : tr("隐藏幻灯片")),
        icon: "eye",
        edit: true,
        title: tr("隐藏 / 取消隐藏当前幻灯片"),
        run: () => {
          const cur = this.store.current();
          if (cur) this.store.hideSlides([cur.key], !cur.hidden);
        },
      });
      this.addBtn(row, {
        label: tr("删除幻灯片"),
        icon: "trash",
        edit: true,
        cls: "danger",
        title: tr("删除当前幻灯片（Delete）"),
        run: () => this.store.deleteSlides(),
      });
      this.addMenuBtn(
        row,
        tr("节 ▾"),
        () => [
          { label: tr("新增节"), run: () => this.promptAddSection(), disabled: this.store.readOnly },
          { label: tr("重命名节"), run: () => this.promptRenameSection(), disabled: this.store.readOnly },
          { label: tr("删除节"), run: () => this.promptRemoveSection(), disabled: this.store.readOnly },
          { label: tr("上移节"), run: () => this.moveActiveSection(-1), disabled: this.store.readOnly },
          { label: tr("下移节"), run: () => this.moveActiveSection(1), disabled: this.store.readOnly },
        ],
        { title: tr("节管理"), edit: true },
      );
      this.addMenuBtn(row, tr("版式 ▾"), () => this.layoutMenuEntries(), { title: tr("按版式新建幻灯片"), edit: true });
      this.addBtn(row, {
        label: tr("重置幻灯片"),
        disabled: true,
        reason: tr("重置占位符与元素格式不在第一期"),
        title: tr("重置占位符与元素格式不在第一期"),
      });
      this.addBtn(row, {
        label: tr("重用幻灯片"),
        icon: "copy",
        edit: true,
        title: tr("从本机另一份 .pptx 插入页"),
        run: () => this.host.reuse(),
      });
    });
  }

  private promptAddSection(): void {
    const name = window.prompt(tr("新节的名称"), tr("新建节"));
    const id = this.store.addSection();
    if (id && name?.trim()) this.store.renameSection(id, name.trim());
  }

  private promptRenameSection(): void {
    const id = this.store.current()?.sectionId;
    if (!id) return;
    const name = window.prompt(tr("重命名节"), this.store.sectionName(id));
    if (name?.trim()) this.store.renameSection(id, name.trim());
  }

  private promptRemoveSection(): void {
    const id = this.store.current()?.sectionId;
    if (!id) return;
    if (window.confirm(tr("删除节「{p1}」？幻灯片会保留。", { p1: this.store.sectionName(id) }))) {
      this.store.removeSection(id);
    }
  }

  private moveActiveSection(dir: -1 | 1): void {
    const id = this.store.current()?.sectionId;
    if (id) this.store.moveSection(id, dir);
  }

  // ---------------------------------------------------------------- 插入

  private buildInsert(pane: HTMLElement): void {
    this.group(pane, tr("幻灯片"), (row) => {
      this.addBtn(row, {
        label: tr("新建幻灯片"),
        icon: "plus",
        big: true,
        edit: true,
        title: tr("按默认版式新建一页"),
        run: () => this.store.newSlide(),
      });
      this.addMenuBtn(row, tr("版式 ▾"), () => this.layoutMenuEntries(), {
        title: tr("选择版式新建幻灯片"),
        edit: true,
      });
      this.addBtn(row, { label: tr("重用幻灯片"), icon: "copy", edit: true, run: () => this.host.reuse() });
    });
    this.group(pane, tr("表格与插图"), (row) => {
      const illus: [string, IconName][] = [
        [tr("表格 ▾"), "table"],
        [tr("图片 ▾"), "image"],
        [tr("形状 ▾"), "box"],
        [tr("图表 ▾"), "pie"],
      ];
      for (const [label, ic] of illus) {
        this.addBtn(row, { label, icon: ic, big: true, disabled: true, reason: R_INSERT, title: R_INSERT });
      }
    });
    this.group(pane, tr("更多"), (row) => {
      for (const label of [
        tr("图标"),
        tr("3D 模型"),
        "SmartArt",
        tr("屏幕录制"),
        tr("音频"),
        tr("视频"),
        tr("公式"),
        tr("符号"),
      ]) {
        this.addBtn(row, { label, disabled: true, reason: R_INSERT, title: R_INSERT });
      }
    });
    this.group(pane, tr("链接与批注"), (row) => {
      this.addBtn(row, {
        label: tr("链接 ▾"),
        icon: "link",
        disabled: true,
        reason: tr("超链接编辑不在第一期：画布上已有的链接可以直接点击"),
        title: tr("超链接编辑不在第一期"),
      });
      this.addBtn(row, { label: tr("动作"), disabled: true, reason: R_INSERT, title: R_INSERT });
      this.addBtn(row, { label: tr("批注"), icon: "bubble", disabled: true, reason: R_COMMENT, title: R_COMMENT });
      this.addBtn(row, {
        label: tr("页眉页脚"),
        disabled: true,
        reason: tr("页眉页脚 / 日期 / 页码写回不在第一期"),
        title: tr("页眉页脚 / 日期 / 页码写回不在第一期"),
      });
    });
  }

  // ---------------------------------------------------------------- 设计

  private buildDesign(pane: HTMLElement): void {
    const store = this.store;
    this.group(pane, tr("主题"), (row) => {
      const swatches = el("div", "sls-rb-swatches");
      for (const key of [
        "dk1",
        "lt1",
        "dk2",
        "lt2",
        "accent1",
        "accent2",
        "accent3",
        "accent4",
        "accent5",
        "accent6",
      ]) {
        const sw = el("span", "sls-rb-swatch");
        sw.style.background = store.theme.colors[key] ?? "transparent";
        sw.title = `${key}: ${store.theme.colors[key] ?? ""}`;
        swatches.append(sw);
      }
      row.append(swatches);
      this.addInfo(row, () => [tr("主题：{p1}", { p1: store.theme.name || tr("默认主题") })], 160);
      this.addBtn(row, { label: tr("主题 ▾"), disabled: true, reason: R_THEME, title: R_THEME });
      this.addBtn(row, { label: tr("变体 ▾"), disabled: true, reason: R_THEME, title: R_THEME });
    });
    this.group(pane, tr("幻灯片大小"), (row) => {
      this.addInfo(
        row,
        () => {
          const wCm = store.width / 360000;
          const hCm = store.height / 360000;
          const ratio = store.width / store.height;
          const tag =
            Math.abs(ratio - 16 / 9) < 0.02 ? "16:9" : Math.abs(ratio - 4 / 3) < 0.02 ? "4:3" : ratio.toFixed(2);
          return [tr("页面：{p1} × {p2} cm（{p3}）", { p1: wCm.toFixed(1), p2: hCm.toFixed(1), p3: tag })];
        },
        200,
      );
      this.addBtn(row, { label: tr("自定义大小 ▾"), disabled: true, reason: R_THEME, title: R_THEME });
    });
    this.group(pane, tr("版式"), (row) => {
      const Box = el("div", "sls-rb-layouts");
      for (const l of this.uniqueLayouts()) {
        const b = el("button", "sls-rb-layout");
        b.type = "button";
        b.disabled = true;
        b.title = tr("更换现有页的版式不在第一期；可在「新建幻灯片」时选版式");
        const skel = el("span", "sls-rb-layout-skel");
        const name = el("span", "sls-rb-layout-name", l.label);
        b.append(skel, name);
        Box.append(b);
      }
      row.append(Box);
    });
  }

  // ---------------------------------------------------------------- 切换

  private buildTransition(pane: HTMLElement): void {
    this.group(pane, tr("切换到此幻灯片"), (row) => {
      this.addInfo(row, () => slideTransitionInfo(this.store), 230);
      this.addBtn(row, {
        label: tr("预览切换"),
        icon: "eye",
        title: tr("在画布上预览这一页的切换效果"),
        run: () => this.host.playTransition(),
      });
    });
    this.group(pane, tr("效果（只读）"), (row) => {
      for (const kind of ["none", "fade", "push", "wipe", "cut"]) {
        this.addBtn(row, {
          label: transitionLabel(kind),
          disabled: true,
          reason: R_TRANS,
          title: R_TRANS,
          on: () => (this.store.current()?.transition.kind ?? "none") === kind,
        });
      }
    });
    this.group(pane, tr("计时（只读）"), (row) => {
      this.addInfo(
        row,
        () => [
          tr("单击鼠标时换片：{p1}", { p1: this.store.current()?.transition.advClick === false ? tr("否") : tr("是") }),
          tr("自动换片时间：{p1}", {
            p1: this.store.current()?.transition.advTm
              ? tr("{p1} 秒", { p1: String(Math.round((this.store.current()?.transition.advTm ?? 0) / 100) / 10) })
              : tr("未设置"),
          }),
        ],
        210,
      );
      this.addBtn(row, { label: tr("全部应用"), disabled: true, reason: R_TRANS, title: R_TRANS });
    });
  }
}
