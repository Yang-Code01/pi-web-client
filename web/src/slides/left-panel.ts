/**
 * 左侧栏（D658）：缩略图 / 大纲两个页签。
 *
 * - 缩略图：每个卡片一个 `StageSurface`（与画布同一套渲染），按 key 复用节点 —— 刷新时
 *   只挪动/更新样式，不先清空、不闪；节标题带折叠与计数；支持多选、右键菜单、HTML5 拖拽排序；
 * - 大纲：只读列出各页标题/正文层级，点条目跳到该页（文字编辑明确不做）。
 */
import { icon } from "../icons.ts";
import { tr } from "../i18n/index.ts";
import { StageSurface } from "./stage.ts";
import { slidesApi } from "./api.ts";
import type { SlidesSlide } from "../../../bridge/src/slides/protocol.ts";
import type { SlidesStore } from "./store.ts";

export type LeftTab = "thumbs" | "outline";

interface ThumbCard {
  root: HTMLElement;
  num: HTMLElement;
  card: HTMLElement;
  badge: HTMLElement;
  stage: StageSurface | null;
  renderedRef: SlidesSlide | null;
}

interface MenuEntry {
  label?: string;
  sep?: boolean;
  disabled?: boolean;
  run?: () => void;
}

export interface LeftPanelOpts {
  store: SlidesStore;
  onReuse: () => void;
}

export function reconcileChildren(parent: HTMLElement, nodes: HTMLElement[]): void {
  let cur = parent.firstElementChild;
  for (const n of nodes) {
    if (cur === n) {
      cur = cur.nextElementSibling;
      continue;
    }
    parent.insertBefore(n, cur);
  }
  while (cur) {
    const next = cur.nextElementSibling;
    cur.remove();
    cur = next;
  }
}

function uiScale(): number {
  return Math.max(1, Number(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale")) || 1);
}

export class SlidesLeftPanel {
  readonly el: HTMLElement;
  private readonly opts: LeftPanelOpts;
  private readonly store: SlidesStore;
  private readonly tabsEl: HTMLElement;
  private readonly thumbsEl: HTMLElement;
  private readonly outlineEl: HTMLElement;
  private readonly cards = new Map<string, ThumbCard>();
  private readonly collapsed = new Set<string>();
  private tab: LeftTab = "thumbs";
  private menuEl: HTMLElement | null = null;
  private dragKeys: string[] = [];
  private lastActive: string | null = null;
  private readonly ro: ResizeObserver | null;

  constructor(opts: LeftPanelOpts) {
    this.opts = opts;
    this.store = opts.store;
    this.el = document.createElement("aside");
    this.el.className = "sls-left";
    this.el.setAttribute("aria-label", tr("幻灯片导航"));

    this.tabsEl = document.createElement("div");
    this.tabsEl.className = "sls-left-tabs";
    this.tabsEl.append(this.tabBtn("thumbs", tr("缩略图")), this.tabBtn("outline", tr("大纲")));

    this.thumbsEl = document.createElement("div");
    this.thumbsEl.className = "sls-thumbs";
    this.outlineEl = document.createElement("div");
    this.outlineEl.className = "sls-outline";
    this.outlineEl.hidden = true;

    this.el.append(this.tabsEl, this.thumbsEl, this.outlineEl);

    this.el.addEventListener("contextmenu", (ev) => {
      if ((ev.target as HTMLElement).closest(".sls-menu")) return;
      ev.preventDefault();
      const thumb = (ev.target as HTMLElement).closest<HTMLElement>(".sls-thumb");
      const key = thumb?.dataset.key;
      if (key && !this.store.selection.has(key)) this.store.setActive(key);
      this.openMenu(ev.clientX, ev.clientY, [
        { label: tr("新建幻灯片"), run: () => this.store.newSlide(undefined, this.store.activeKey) },
        { label: tr("复制幻灯片"), run: () => this.store.duplicateSlide() },
        { label: tr("删除幻灯片"), disabled: this.store.readOnly, run: () => this.store.deleteSlides() },
        { label: this.toggleHideLabel(), run: () => this.toggleHide() },
        { sep: true },
        { label: tr("新增节"), run: () => this.addSection() },
        { label: tr("重命名节"), run: () => this.renameSectionOfActive() },
        { label: tr("删除节"), run: () => this.removeSectionOfActive() },
        { label: tr("上移节"), run: () => this.moveSectionOfActive(-1) },
        { label: tr("下移节"), run: () => this.moveSectionOfActive(1) },
        { sep: true },
        { label: tr("重用幻灯片…"), run: () => this.opts.onReuse() },
      ]);
    });

    this.ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => this.refitThumbs()) : null;
    this.ro?.observe(this.thumbsEl);
    this.el.addEventListener("pointerdown", (ev) => {
      if (this.menuEl && !(ev.target as HTMLElement).closest(".sls-menu")) this.closeMenu();
    });
    this.store.subscribe(() => this.refresh());
    this.refresh();
  }

  setTab(tab: LeftTab): void {
    this.tab = tab;
    this.refresh();
    if (tab === "thumbs") this.refitThumbs();
  }

  getTab(): LeftTab {
    return this.tab;
  }

  destroy(): void {
    this.closeMenu();
    this.ro?.disconnect();
    for (const card of this.cards.values()) card.stage?.destroy();
    this.cards.clear();
    this.el.remove();
  }

  private tabBtn(id: LeftTab, label: string): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `sls-left-tab${this.tab === id ? " on" : ""}`;
    b.textContent = label;
    b.dataset.tab = id;
    b.onclick = () => this.setTab(id);
    return b;
  }

  private toggleHideLabel(): string {
    const cur = this.store.current();
    return cur?.hidden ? tr("取消隐藏幻灯片") : tr("隐藏幻灯片");
  }

  private toggleHide(): void {
    const cur = this.store.current();
    if (!cur) return;
    const keys = this.store.selection.size ? [...this.store.selection] : [cur.key];
    const anyVisible = keys.some((k) => !this.store.slideByKey(k)?.hidden);
    this.store.hideSlides(keys, anyVisible);
  }

  private addSection(): void {
    const name = window.prompt(tr("新节的名称"), tr("新建节"));
    const id = this.store.addSection();
    if (id && name?.trim()) this.store.renameSection(id, name);
  }

  private activeSectionId(): string | undefined {
    return this.store.current()?.sectionId;
  }

  private renameSectionOfActive(): void {
    const id = this.activeSectionId();
    if (!id) return;
    const name = window.prompt(tr("重命名节"), this.store.sectionName(id));
    if (name) this.store.renameSection(id, name);
  }

  private removeSectionOfActive(): void {
    const id = this.activeSectionId();
    if (!id) return;
    if (window.confirm(tr("删除节「{p1}」？幻灯片会保留。", { p1: this.store.sectionName(id) })))
      this.store.removeSection(id);
  }

  private moveSectionOfActive(dir: -1 | 1): void {
    const id = this.activeSectionId();
    if (id) this.store.moveSection(id, dir);
  }

  // ---------------------------------------------------------------- 刷新

  private refresh(): void {
    for (const b of Array.from(this.tabsEl.children) as HTMLElement[]) {
      b.classList.toggle("on", b.dataset.tab === this.tab);
    }
    this.thumbsEl.hidden = this.tab !== "thumbs";
    this.outlineEl.hidden = this.tab !== "outline";
    if (this.tab === "thumbs") this.renderThumbs();
    else this.renderOutline();
  }

  private pruneCards(): void {
    const alive = new Set(this.store.slides.map((s) => s.key));
    for (const [key, card] of this.cards) {
      if (alive.has(key)) continue;
      card.stage?.destroy();
      card.root.remove();
      this.cards.delete(key);
    }
  }

  private ensureCard(key: string, index: number): ThumbCard {
    let c = this.cards.get(key);
    if (c) return c;
    const root = document.createElement("div");
    root.className = "sls-thumb";
    root.draggable = true;
    root.dataset.key = key;
    const num = document.createElement("span");
    num.className = "sls-thumb-num";
    const card = document.createElement("div");
    card.className = "sls-thumb-card";
    card.style.aspectRatio = `${this.store.width} / ${this.store.height}`;
    const badge = document.createElement("span");
    badge.className = "sls-thumb-badge";
    badge.hidden = true;
    badge.textContent = tr("隐藏");
    card.append(badge);
    root.append(num, card);
    c = { root, num, card, badge, stage: null, renderedRef: null };
    this.cards.set(key, c);
    num.textContent = String(index + 1);
    return c;
  }

  private mountThumb(c: ThumbCard, key: string): void {
    if (!c.stage) {
      const st = new StageSurface({
        width: this.store.width,
        height: this.store.height,
        theme: this.store.theme,
        mediaUrl: (k) => slidesApi.mediaUrl(this.store.token, k),
        showPrompts: false,
        className: "sls-thumb-stage",
      });
      c.stage = st;
      c.card.append(st.el);
    }
    const slide = this.store.renderSlide(key);
    if (slide && c.renderedRef !== slide) {
      c.renderedRef = slide;
      c.stage.render(slide, { playAnimations: false });
    }
    void this.store.ensureSlide(key);
    this.fitCard(c);
  }

  private fitCard(c: ThumbCard): void {
    if (!c.stage) return;
    const avail = c.card.clientWidth - 2;
    if (avail <= 0) return;
    const ratio = this.store.height / this.store.width;
    c.stage.fit(avail, avail * ratio, 100);
  }

  private refitThumbs(): void {
    for (const c of this.cards.values()) if (c.root.isConnected) this.fitCard(c);
  }

  private renderThumbs(): void {
    this.pruneCards();
    const nodes: HTMLElement[] = [];
    const slides = this.store.slides;
    let prevSec: string | undefined | null = null;
    let skipSection: string | null = null;
    slides.forEach((s, index) => {
      const sec = s.sectionId;
      if (sec !== prevSec && sec) {
        nodes.push(this.sectionHeader(sec));
        skipSection = this.collapsed.has(sec) ? sec : null;
      } else if (!sec) {
        skipSection = null;
      }
      prevSec = sec;
      if (skipSection && sec === skipSection) return;
      const c = this.ensureCard(s.key, index);
      c.num.textContent = String(index + 1);
      c.root.classList.toggle("on", this.store.activeKey === s.key);
      c.root.classList.toggle("sel", this.store.selection.has(s.key) && this.store.selection.size > 1);
      c.root.classList.toggle("hidden-slide", s.hidden);
      c.badge.hidden = !s.hidden;
      this.wireCard(c, s.key);
      nodes.push(c.root);
      this.mountThumb(c, s.key);
    });
    reconcileChildren(this.thumbsEl, nodes);
    this.refitThumbs();
    this.scrollActiveIntoView();
  }

  private sectionHeader(secId: string): HTMLElement {
    const head = document.createElement("button");
    head.type = "button";
    head.className = `sls-sec-head${this.collapsed.has(secId) ? " collapsed" : ""}`;
    head.dataset.section = secId;
    const chev = document.createElement("span");
    chev.className = "sls-sec-chev";
    chev.append(icon("chevron", { size: 11 }));
    const name = document.createElement("span");
    name.className = "sls-sec-name";
    name.textContent = this.store.sectionName(secId) || tr("新建节");
    const count = document.createElement("span");
    count.className = "sls-sec-count";
    count.textContent = tr("{p1} 张", { p1: String(this.store.sectionSlideCount(secId)) });
    head.append(chev, name, count);
    head.onclick = () => {
      if (this.collapsed.has(secId)) this.collapsed.delete(secId);
      else this.collapsed.add(secId);
      this.renderThumbs();
    };
    head.oncontextmenu = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.openSectionMenu(ev.clientX, ev.clientY, secId);
    };
    return head;
  }

  private openSectionMenu(x: number, y: number, secId: string): void {
    this.openMenu(x, y, [
      {
        label: tr("重命名节"),
        run: () => {
          const name = window.prompt(tr("重命名节"), this.store.sectionName(secId));
          if (name) this.store.renameSection(secId, name);
        },
      },
      {
        label: tr("删除节"),
        run: () => {
          if (window.confirm(tr("删除节「{p1}」？幻灯片会保留。", { p1: this.store.sectionName(secId) }))) {
            this.store.removeSection(secId);
          }
        },
      },
      { label: tr("上移节"), run: () => this.store.moveSection(secId, -1) },
      { label: tr("下移节"), run: () => this.store.moveSection(secId, 1) },
      { sep: true },
      {
        label: tr("新增节"),
        run: () => {
          const id = this.store.addSection();
          if (id) {
            const name = window.prompt(tr("新节的名称"), tr("新建节"));
            if (name?.trim()) this.store.renameSection(id, name.trim());
          }
        },
      },
    ]);
  }

  private wireCard(c: ThumbCard, key: string): void {
    if (c.root.dataset.wired === "1") return;
    c.root.dataset.wired = "1";
    c.root.addEventListener("click", (ev) => {
      this.store.select(key, { toggle: ev.ctrlKey || ev.metaKey, range: ev.shiftKey });
    });
    c.root.addEventListener("dragstart", (ev) => {
      this.dragKeys = this.store.selection.has(key) ? [...this.store.selection] : [key];
      ev.dataTransfer?.setData("text/plain", key);
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
    });
    c.root.addEventListener("dragover", (ev) => {
      if (this.dragKeys.includes(key)) return;
      ev.preventDefault();
      const r = c.root.getBoundingClientRect();
      const after = ev.clientY - r.top > r.height / 2;
      c.root.classList.toggle("drop-after", after);
      c.root.classList.toggle("drag-over", !after);
    });
    c.root.addEventListener("dragleave", () => {
      c.root.classList.remove("drop-after", "drag-over");
    });
    c.root.addEventListener("drop", (ev) => {
      ev.preventDefault();
      const r = c.root.getBoundingClientRect();
      const after = ev.clientY - r.top > r.height / 2;
      c.root.classList.remove("drop-after", "drag-over");
      if (this.dragKeys.length) this.store.moveSlides(this.dragKeys, key, after ? "after" : "before");
      this.dragKeys = [];
    });
    c.root.addEventListener("dragend", () => {
      this.dragKeys = [];
      for (const el of this.cards.values()) el.root.classList.remove("drop-after", "drag-over");
    });
  }

  private scrollActiveIntoView(): void {
    const active = this.store.activeKey;
    if (!active || active === this.lastActive) return;
    this.lastActive = active;
    const card = this.cards.get(active);
    if (card?.root.isConnected) card.root.scrollIntoView({ block: "nearest" });
  }

  // ---------------------------------------------------------------- 大纲

  private renderOutline(): void {
    const nodes: HTMLElement[] = [];
    this.store.slides.forEach((s, index) => {
      const entries = s.outline.length
        ? s.outline
        : [{ text: s.title || tr("第 {p1} 张", { p1: String(index + 1) }), level: 0, shapeId: "" }];
      for (const o of entries) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `sls-outline-item lvl${Math.max(0, Math.min(3, o.level))}`;
        b.textContent = o.text.trim() || tr("（空）");
        b.title = tr("第 {p1} 张", { p1: String(index + 1) });
        b.onclick = () => this.store.setActive(s.key);
        nodes.push(b);
      }
    });
    const note = document.createElement("div");
    note.className = "sls-outline-note";
    note.textContent = tr("大纲文字编辑不在第一期：点击条目可跳到对应幻灯片。");
    nodes.push(note);
    reconcileChildren(this.outlineEl, nodes);
  }

  // ---------------------------------------------------------------- 右键菜单

  private openMenu(x: number, y: number, entries: MenuEntry[]): void {
    this.closeMenu();
    const menu = document.createElement("div");
    menu.className = "sls-menu";
    menu.setAttribute("role", "menu");
    for (const e of entries) {
      if (e.sep) {
        const sep = document.createElement("div");
        sep.className = "sls-menu-sep";
        menu.append(sep);
        continue;
      }
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sls-menu-item";
      b.textContent = e.label ?? "";
      b.disabled = e.disabled === true || this.store.readOnly;
      b.onclick = (ev) => {
        ev.stopPropagation();
        this.closeMenu();
        e.run?.();
      };
      menu.append(b);
    }
    this.el.append(menu);
    this.menuEl = menu;
    const rect = this.el.getBoundingClientRect();
    const scale = uiScale();
    const lx = (x - rect.left) / scale;
    const ly = (y - rect.top) / scale;
    const maxL = Math.max(4, this.el.clientWidth - menu.offsetWidth - 4);
    const maxT = Math.max(4, this.el.clientHeight - menu.offsetHeight - 4);
    menu.style.left = `${Math.max(4, Math.min(maxL, lx))}px`;
    menu.style.top = `${Math.max(4, Math.min(maxT, ly))}px`;
  }

  private closeMenu(): void {
    this.menuEl?.remove();
    this.menuEl = null;
  }
}
