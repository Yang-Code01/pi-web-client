/**
 * 演示文稿工作台浮窗（D209 → D658）：自绘 OOXML 画布 + 页管理写回 + 全屏放映 + 纸面对照。
 *
 * 外壳沿用 `.sd.sld`（和表格浮窗同一套拖拽/几何记忆/层带），内容是本地的演示稿工作台：
 * 标题栏（自绘 / 纸面对照切换、撤销重做、保存、用本机程序打开）+ 功能区 + 左侧缩略图/大纲 +
 * 中央舞台/浏览/备注页/PDF 子层 + 右侧批注 + 底部状态栏。
 * 未保存的改动都留在本地模型里（Ctrl+Z 零网络），点「保存」才一次性写回并留 `.bak`。
 */
import { icon } from "../icons.ts";
import { errText, tr } from "../i18n/index.ts";
import { clampNum, dragFloat, measureFloat, pinFloat, type FloatBox } from "../floatwin.ts";
import { clearGeom, loadGeom, saveDockGeom } from "../dialoggeom.ts";
import { slidesApi } from "./api.ts";
import { SlidesStore } from "./store.ts";
import { SlidesShow } from "./show.ts";
import { SlidesRibbon, type RibbonFlags, type RibbonHost, type ViewMode } from "./ribbon.ts";
import { SlidesLeftPanel, type LeftTab } from "./left-panel.ts";
import { DeckViews, type DeckViewsHost } from "./views.ts";
import { FindBar } from "./find-bar.ts";
import { ReuseDialog } from "./reuse-dialog.ts";

const MIN_W = 760;
const MIN_H = 480;

export interface SlidesDialogOpts {
  token: string;
  name: string;
  path: string;
  /** 桥数出来的页数（null = 认不出，不影响转换）。 */
  pages: number | null;
  /** 这台机器能不能做 PDF 纸面对照（没 PowerPoint / LibreOffice 时自绘画布照常可用）。 */
  engine: boolean;
  scale: () => number;
  onOpen: () => Promise<void>;
  onReveal: () => Promise<void>;
  onReopen: () => void;
  onClose: () => void;
  onRaise: () => void;
}

type Mode = "draw" | "paper";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class SlidesDialog {
  readonly root: HTMLElement;
  private readonly opts: SlidesDialogOpts;
  private readonly head: HTMLElement;
  private readonly body: HTMLElement;
  private wbEl: HTMLElement | null = null;
  private store: SlidesStore | null = null;
  private unsub: (() => void) | null = null;
  private ribbon: SlidesRibbon | null = null;
  private left: SlidesLeftPanel | null = null;
  private views: DeckViews | null = null;
  private findBar: FindBar | null = null;
  private commentsEl: HTMLElement | null = null;
  private commentsList: HTMLElement | null = null;
  private statusInfo: HTMLElement | null = null;
  private statusDirty: HTMLElement | null = null;
  private statusMeta: HTMLElement | null = null;
  private zoomPct: HTMLButtonElement | null = null;
  private viewBtns: HTMLButtonElement[] = [];
  private modeBtns: HTMLButtonElement[] = [];
  private undoBtn: HTMLButtonElement | null = null;
  private redoBtn: HTMLButtonElement | null = null;
  private saveBtn: HTMLButtonElement | null = null;
  private saveLabel: HTMLElement | null = null;

  private mode: Mode = "draw";
  private view: ViewMode = "normal";
  private grid = false;
  private guides = false;
  private rulers = false;
  private notesVisible = true;
  private commentsVisible = false;
  private loop = false;
  private zoomValue = 100;
  private notice = "";
  private noticeErr = false;
  private noticeTimer = 0;
  private show: SlidesShow | null = null;
  private saving = false;
  private closed = false;

  constructor(opts: SlidesDialogOpts) {
    this.opts = opts;
    this.root = el("section", "sd sld");
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", opts.name);

    const grip = el("div", "sd-grip");
    grip.title = tr("拖动改高度（双击复原）");
    const resize = el("div", "sd-resize");
    resize.title = tr("拖动改大小（双击复原）");

    this.head = el("header", "sd-head");
    const headIc = el("span", "sd-ico");
    headIc.append(icon("slide", { size: 15 }));
    const who = el("div", "sd-who");
    who.append(el("span", "sd-name", opts.name), el("span", "sd-path", opts.path));
    this.head.append(headIc, who, this.buildModeTabs(), this.buildHeadActions());

    this.body = el("div", "sd-body");
    this.body.append(el("div", "sd-msg", tr("正在读取演示文稿…")));
    this.root.append(grip, this.head, this.body, resize);
    this.wireGeom(grip, resize);

    if (/\.(ppsx|pps)$/i.test(opts.name)) {
      this.note(tr("这是放映格式：在这里翻页看；用本机程序打开会直接全屏放映"));
    }
  }

  // ---------------------------------------------------------------- 头部

  private buildModeTabs(): HTMLElement {
    const group = el("div", "sls-head-group");
    for (const [mode, label] of [
      ["draw", tr("自绘")],
      ["paper", tr("纸面对照")],
    ] as [Mode, string][]) {
      const b = el("button", `sd-btn sls-modetab${mode === this.mode ? " on" : ""}`, label);
      b.type = "button";
      b.dataset.mode = mode;
      b.title = mode === "draw" ? tr("自绘画布（直接渲染 OOXML）") : tr("PDF 纸面对照（看原稿排版）");
      b.onclick = () => this.setMode(mode);
      this.modeBtns.push(b);
      group.append(b);
    }
    return group;
  }

  private buildHeadActions(): HTMLElement {
    const wrap = el("div", "sls-head-group");
    const mk = (
      cls: string,
      ic: Parameters<typeof icon>[0] | null,
      label: string,
      title: string,
      onClick: () => void,
    ) => {
      const b = el("button", cls);
      b.type = "button";
      b.title = title;
      b.setAttribute("aria-label", title);
      if (ic) b.append(icon(ic, { size: 13 }));
      const span = el("span", undefined, label);
      if (label) b.append(span);
      b.onclick = onClick;
      wrap.append(b);
      return { b, span };
    };
    const undo = mk("sd-btn sls-txtbtn", null, tr("撤销"), tr("撤销（Ctrl/Cmd+Z）"), () => this.store?.undo());
    const redo = mk("sd-btn sls-txtbtn", null, tr("重做"), tr("重做（Ctrl/Cmd+Shift+Z / Ctrl+Y）"), () =>
      this.store?.redo(),
    );
    this.undoBtn = undo.b;
    this.redoBtn = redo.b;
    const save = mk("sd-btn sd-save", "save", tr("保存"), tr("保存到磁盘（Ctrl/Cmd+S）"), () => void this.save());
    this.saveBtn = save.b;
    this.saveLabel = save.span;
    const open = mk("sd-btn", "monitor", "", tr("用本机程序打开"), () => void this.opts.onOpen());
    open.b.dataset.act = "open";
    const close = mk("sd-btn sd-close", "close", "", tr("关闭"), () => this.close());
    close.b.dataset.act = "close";
    return wrap;
  }

  /** 打开之后由 app 调用：先摆好位置，再开始读 meta。 */
  open(): void {
    this.applyGeom();
    void this.load();
  }

  close(): void {
    if (this.closed) return;
    if (!this.confirmDirty()) return;
    this.forceDestroy();
    this.opts.onClose();
  }

  /** app 的 Esc 层直接调这里：有未保存改动时先问一句。 */
  destroy(): void {
    if (this.closed) return;
    if (!this.confirmDirty()) return;
    this.forceDestroy();
  }

  private confirmDirty(): boolean {
    if (!this.store || this.store.readOnly || !this.store.isDirty()) return true;
    return window.confirm(tr("有未保存的改动，确定关闭？"));
  }

  private forceDestroy(): void {
    this.closed = true;
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("keydown", this.onKeyDown, true);
    window.clearTimeout(this.noticeTimer);
    this.show?.destroy();
    this.show = null;
    this.unsub?.();
    this.unsub = null;
    this.views?.destroy();
    this.views = null;
    this.left?.destroy();
    this.left = null;
    this.ribbon = null;
    this.store = null;
    this.root.remove();
  }

  // ---------------------------------------------------------------- 读取 meta

  private async load(): Promise<void> {
    try {
      const res = await slidesApi.meta(this.opts.token);
      if (this.closed) return;
      this.store = new SlidesStore({ token: this.opts.token, mtime: res.mtime, meta: res.meta });
      this.loop = Boolean(res.meta.show.loop);
      this.buildWorkbench();
      this.unsub = this.store.subscribe(() => this.onStoreChange());
      this.onStoreChange();
      if (this.store.activeKey) void this.store.ensureSlide(this.store.activeKey);
    } catch (err: unknown) {
      if (this.closed) return;
      this.renderLoadError(errText(err));
    }
  }

  private renderLoadError(text: string): void {
    const box = el("div", "sld-error");
    box.append(el("div", "sd-pg-line", text));
    const acts = el("div", "sld-acts");
    const retry = el("button", "sd-act", tr("重试"));
    retry.type = "button";
    retry.onclick = () => {
      this.body.replaceChildren(el("div", "sd-msg", tr("正在读取演示文稿…")));
      void this.load();
    };
    const open = el("button", "sd-act", tr("用本机程序打开"));
    open.type = "button";
    open.onclick = () => void this.opts.onOpen();
    acts.append(retry, open);
    box.append(acts);
    const msg = el("div", "sd-msg");
    msg.append(box);
    this.body.replaceChildren(msg);
  }

  // ---------------------------------------------------------------- 工作台骨架

  private buildWorkbench(): void {
    const store = this.store!;
    const wb = el("div", "sls-wb");
    this.wbEl = wb;
    this.ribbon = new SlidesRibbon(this.ribbonHost());
    this.findBar = new FindBar({
      store,
      onJump: (key) => this.jumpTo(key),
      onClose: () => this.refreshChrome(),
    });
    this.views = new DeckViews(this.viewsHost());
    this.views.bindStore(store);
    this.left = new SlidesLeftPanel({ store, onReuse: () => this.openReuse() });

    const main = el("div", "sls-main");
    main.append(this.left.el, this.views.el, this.buildCommentsPanel());
    const status = this.buildStatusBar();
    wb.append(this.ribbon.el, this.findBar.el, main, status);
    this.body.replaceChildren(wb);
    window.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("resize", this.onResize);
  }

  private buildCommentsPanel(): HTMLElement {
    const aside = el("aside", "sls-right");
    aside.hidden = !this.commentsVisible;
    aside.append(el("div", "sls-right-head", tr("批注")));
    this.commentsList = el("div", "sls-comments");
    aside.append(this.commentsList);
    this.commentsEl = aside;
    return aside;
  }

  private buildStatusBar(): HTMLElement {
    const bar = el("footer", "sls-status");
    this.statusInfo = el("span", "sls-status-info");
    this.statusDirty = el("span", "sls-status-dirty");
    this.statusMeta = el("span", "sls-status-meta");
    const reveal = el("button", "sls-zbtn");
    reveal.type = "button";
    reveal.title = tr("在文件夹中显示");
    reveal.setAttribute("aria-label", tr("在文件夹中显示"));
    reveal.append(icon("folder", { size: 12 }));
    reveal.onclick = () => void this.opts.onReveal();

    const zoom = el("div", "sls-zoom");
    const zOut = el("button", "sls-zbtn", "−");
    zOut.type = "button";
    zOut.title = tr("缩小");
    zOut.onclick = () => this.views?.zoomBy(-1);
    this.zoomPct = el("button", "sls-zoom-pct", "100%");
    this.zoomPct.type = "button";
    this.zoomPct.title = tr("点击适应窗口");
    this.zoomPct.onclick = () => this.views?.zoomBy("fit");
    const zIn = el("button", "sls-zbtn", "+");
    zIn.type = "button";
    zIn.title = tr("放大");
    zIn.onclick = () => this.views?.zoomBy(1);
    zoom.append(zOut, this.zoomPct, zIn);

    const views = el("div", "sls-viewbtns");
    const modes: [ViewMode, Parameters<typeof icon>[0], string][] = [
      ["normal", "slide", tr("普通视图")],
      ["browse", "layers", tr("幻灯片浏览")],
      ["notes", "pencil", tr("备注页")],
      ["reading", "book", tr("阅读视图")],
    ];
    for (const [v, ic, title] of modes) {
      const b = el("button", "sls-vbtn");
      b.type = "button";
      b.title = tr(title);
      b.setAttribute("aria-label", tr(title));
      b.dataset.view = v;
      b.append(icon(ic, { size: 12 }));
      b.onclick = () => this.setView(v);
      this.viewBtns.push(b);
      views.append(b);
    }
    bar.append(this.statusInfo, this.statusDirty, this.statusMeta, reveal, zoom, views);
    return bar;
  }

  // ---------------------------------------------------------------- 宿主回调

  private flags(): RibbonFlags {
    return {
      grid: this.grid,
      guides: this.guides,
      rulers: this.rulers,
      notes: this.notesVisible,
      comments: this.commentsVisible,
      find: this.findBar?.isOpen() ?? false,
      loop: this.loop,
    };
  }

  private ribbonHost(): RibbonHost {
    return {
      store: this.store!,
      view: () => this.view,
      setView: (v) => this.setView(v),
      flags: () => this.flags(),
      toggle: (k) => this.toggleFlag(k),
      setLoop: (loop) => {
        this.loop = loop;
      },
      zoom: () => this.zoomValue,
      zoomBy: (d) => this.views?.zoomBy(d),
      startShow: (fromCurrent, rehearsal) => this.startShow(fromCurrent, rehearsal),
      playTransition: () => {
        this.ensureNormalView();
        this.views?.playTransition();
      },
      playAnim: () => {
        this.ensureNormalView();
        this.views?.playAnim();
      },
      reuse: () => this.openReuse(),
      setLeftTab: (tab: LeftTab) => this.left?.setTab(tab),
    };
  }

  private viewsHost(): DeckViewsHost {
    return {
      store: () => this.store,
      token: () => this.opts.token,
      name: () => this.opts.name,
      engine: () => this.opts.engine,
      mode: () => this.mode,
      view: () => this.view,
      flags: () => this.flags(),
      setView: (v) => this.setView(v),
      onOpenLocal: () => void this.opts.onOpen(),
      onChanged: () => this.refreshChrome(),
    };
  }

  private setMode(mode: Mode): void {
    this.mode = mode;
    this.applyModeUi();
    this.views?.sync();
    this.refreshChrome();
  }

  private applyModeUi(): void {
    for (const b of this.modeBtns) b.classList.toggle("on", b.dataset.mode === this.mode);
  }

  private setView(v: ViewMode): void {
    this.view = v;
    this.applyViewUi();
    this.views?.sync();
    if (v === "browse" || v === "notes") this.mode = "draw";
    this.applyModeUi();
    this.ribbon?.update();
    this.refreshChrome();
  }

  private applyViewUi(): void {
    const reading = this.mode === "draw" && this.view === "reading";
    this.wbEl?.classList.toggle("sls-reading", reading);
    for (const b of this.viewBtns) b.classList.toggle("on", b.dataset.view === this.view);
  }

  private ensureNormalView(): void {
    if (this.mode !== "draw" || this.view !== "normal") {
      this.mode = "draw";
      this.view = "normal";
      this.applyModeUi();
      this.applyViewUi();
      this.views?.sync();
    }
  }

  private toggleFlag(k: "grid" | "guides" | "rulers" | "notes" | "comments" | "find"): void {
    if (k === "find") {
      this.toggleFind();
      return;
    }
    if (k === "grid") this.grid = !this.grid;
    else if (k === "guides") this.guides = !this.guides;
    else if (k === "rulers") this.rulers = !this.rulers;
    else if (k === "notes") this.notesVisible = !this.notesVisible;
    else if (k === "comments") this.commentsVisible = !this.commentsVisible;
    if (this.commentsEl) this.commentsEl.hidden = !this.commentsVisible;
    this.views?.sync();
    this.ribbon?.update();
    this.refreshChrome();
  }

  private toggleFind(): void {
    const fb = this.findBar;
    if (!fb) return;
    if (fb.isOpen()) fb.close();
    else fb.open();
    this.ribbon?.update();
  }

  private jumpTo(key: string): void {
    this.store?.setActive(key);
    if (this.view !== "normal") this.setView("normal");
  }

  private openReuse(): void {
    const store = this.store;
    if (!store) return;
    if (store.readOnly) {
      this.setNotice(store.readOnlyReason, true);
      return;
    }
    const dlg = new ReuseDialog({
      store,
      host: this.root,
      onDone: (message) => {
        this.setNotice(message, false);
        this.refreshChrome();
      },
    });
    dlg.open();
  }

  // ---------------------------------------------------------------- 状态刷新

  private onStoreChange(): void {
    this.views?.sync();
    this.ribbon?.update();
    this.renderComments();
    this.refreshChrome();
  }

  private renderComments(): void {
    const store = this.store;
    const list = this.commentsList;
    if (!store || !list) return;
    const key = store.activeKey;
    const data = key ? store.cachedSlide(key) : null;
    if (key && !data) void store.ensureSlide(key);
    list.replaceChildren();
    const comments = data?.comments ?? [];
    if (!comments.length) {
      list.append(el("div", "sls-comment-empty", tr("这一页没有批注（批注写回不在第一期，只读展示已有批注）")));
      return;
    }
    for (const c of comments) {
      const card = el("div", "sls-comment");
      const who = el("div", "sls-comment-who");
      who.append(el("span", undefined, c.author || tr("未知作者")), el("span", undefined, c.dt ?? ""));
      card.append(who, el("div", "sls-comment-text", c.text));
      list.append(card);
    }
  }

  private setNotice(text: string, isError: boolean, ms = 6000): void {
    this.notice = text;
    this.noticeErr = isError;
    window.clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => {
      this.notice = "";
      this.refreshChrome();
    }, ms);
    this.refreshChrome();
  }

  private note(text: string): void {
    this.setNotice(text, false, 8000);
  }

  private formatLabel(): string {
    const fmt = this.store?.format ?? "unknown";
    if (fmt === "pptx") return "PowerPoint (.pptx)";
    if (fmt === "ppt") return tr("PowerPoint 97-2003 (.ppt，只读)");
    return tr("未知格式");
  }

  private refreshChrome(): void {
    const store = this.store;
    if (!store) return;
    this.zoomValue = this.views?.zoomPercent() ?? 100;
    if (this.zoomPct) this.zoomPct.textContent = `${this.zoomValue}%`;
    const opsCount = store.readOnly ? 0 : store.pendingOps().length;
    this.updateHeadState(store, opsCount);
    this.updateStatusState(store, opsCount);
    for (const b of this.viewBtns) b.classList.toggle("on", b.dataset.view === this.view);
    if (this.commentsEl) this.commentsEl.hidden = !this.commentsVisible;
  }

  private updateHeadState(store: SlidesStore, opsCount: number): void {
    const dirty = opsCount > 0;
    if (this.undoBtn) this.undoBtn.disabled = store.readOnly || !store.canUndo();
    if (this.redoBtn) this.redoBtn.disabled = store.readOnly || !store.canRedo();
    if (this.saveBtn) {
      this.saveBtn.disabled = store.readOnly || !dirty || this.saving;
      this.saveBtn.title = store.readOnly ? store.readOnlyReason : tr("保存到磁盘（Ctrl/Cmd+S）");
    }
    if (this.saveLabel) {
      this.saveLabel.textContent = dirty && !store.readOnly ? tr("保存（{p1}）", { p1: String(opsCount) }) : tr("保存");
    }
  }

  private updateStatusState(store: SlidesStore, opsCount: number): void {
    const dirty = opsCount > 0;
    const idx = store.activeIndex();
    const total = store.slides.length;
    const cur = store.current();
    if (this.statusInfo) {
      const sec = cur?.sectionId ? ` · ${store.sectionName(cur.sectionId)}` : "";
      this.statusInfo.textContent = tr("第 {p1} 张 / 共 {p2} 张{p3}", {
        p1: String(Math.max(0, idx) + 1),
        p2: String(total),
        p3: sec,
      });
    }
    if (this.statusDirty) {
      if (store.readOnly) this.statusDirty.textContent = tr("只读");
      else if (dirty) this.statusDirty.textContent = tr("有 {p1} 项未保存改动", { p1: String(opsCount) });
      else this.statusDirty.textContent = tr("没有未保存改动");
    }
    if (!this.statusMeta) return;
    const wCm = (store.width / 360000).toFixed(1);
    const hCm = (store.height / 360000).toFixed(1);
    const base = tr("{p1} · {p2} × {p3} cm", { p1: this.formatLabel(), p2: wCm, p3: hCm });
    let meta = base;
    let color = "";
    if (this.notice) {
      meta = this.notice;
      color = this.noticeErr ? "var(--sls-accent)" : "";
    } else if (store.readOnly) {
      meta = `${base} · ${store.readOnlyReason}`;
    }
    this.statusMeta.textContent = meta;
    this.statusMeta.style.color = color;
  }

  // ---------------------------------------------------------------- 保存 / 放映

  private async save(): Promise<void> {
    const store = this.store;
    if (!store || store.readOnly || this.saving) return;
    this.saving = true;
    this.refreshChrome();
    try {
      await store.save();
      this.setNotice(tr("已保存到磁盘（首次保存旁边留了一份 .bak 原稿）"), false);
    } catch (err: unknown) {
      this.setNotice(errText(err), true, 12000);
    } finally {
      this.saving = false;
      this.refreshChrome();
    }
  }

  private startShow(fromCurrent: boolean, rehearsal = false): void {
    const store = this.store;
    if (!store || this.show) return;
    void (async () => {
      await store.loadAll();
      if (this.closed || !this.store) return;
      const slides = store.renderAll();
      if (!slides.length) return;
      const startIndex = fromCurrent ? Math.max(0, store.activeIndex()) : 0;
      const show = new SlidesShow({
        token: store.token,
        title: this.opts.name,
        firstSlideNumber: store.firstSlideNumber,
        width: store.width,
        height: store.height,
        theme: store.theme,
        slides,
        mediaUrl: (key) => slidesApi.mediaUrl(store.token, key),
        startIndex,
        loop: this.loop,
        startClock: rehearsal,
        onExit: () => {
          this.show = null;
          this.refreshChrome();
        },
      });
      this.show = show;
      show.mount(document.getElementById("app") ?? document.body);
    })();
  }

  // ---------------------------------------------------------------- 键盘

  private isActiveWindow(): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (active && this.root.contains(active)) return true;
    if (this.root.classList.contains("front")) return true;
    const other = document.querySelector(".sd.front");
    return !other;
  }

  private onKeyDown = (ev: KeyboardEvent): void => {
    if (this.closed || !this.store || ev.isComposing) return;
    const target = ev.target as HTMLElement | null;
    const editing = Boolean(target?.closest?.("input, textarea, select, [contenteditable='true']"));
    const mod = ev.ctrlKey || ev.metaKey;
    if (editing) {
      this.handleEditingKey(ev, mod);
      return;
    }
    if (!this.isActiveWindow()) return;
    this.handleGlobalKey(ev, mod, ev.key);
  };

  private handleEditingKey(ev: KeyboardEvent, mod: boolean): void {
    const key = ev.key;
    if (mod && key.toLowerCase() === "s") {
      ev.preventDefault();
      void this.save();
      return;
    }
    if (key === "F5") {
      ev.preventDefault();
      this.startShow(ev.shiftKey);
    }
  }

  private handleGlobalKey(ev: KeyboardEvent, mod: boolean, key: string): void {
    if (mod && key.toLowerCase() === "s") {
      ev.preventDefault();
      void this.save();
      return;
    }
    if (this.handleHistoryKey(ev, mod, key)) return;
    if (key === "F5") {
      ev.preventDefault();
      this.startShow(ev.shiftKey);
      return;
    }
    if (key === "Escape") {
      this.handleEscape(ev);
      return;
    }
    if (this.handleEditShortcut(ev, mod, key)) return;
    this.handleNavKey(ev, key);
  }

  private handleEscape(ev: KeyboardEvent): void {
    if (this.view === "reading") {
      ev.preventDefault();
      ev.stopPropagation();
      this.setView("normal");
      return;
    }
    if (this.findBar?.isOpen()) {
      ev.preventDefault();
      this.findBar.close();
    }
  }

  private handleHistoryKey(ev: KeyboardEvent, mod: boolean, key: string): boolean {
    const lower = key.toLowerCase();
    if (mod && lower === "z") {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.shiftKey) this.store?.redo();
      else this.store?.undo();
      return true;
    }
    if (mod && lower === "y") {
      ev.preventDefault();
      ev.stopPropagation();
      this.store?.redo();
      return true;
    }
    return false;
  }

  private handleEditShortcut(ev: KeyboardEvent, mod: boolean, key: string): boolean {
    const store = this.store;
    if (!store) return false;
    const lower = key.toLowerCase();
    if (mod && lower === "d") {
      ev.preventDefault();
      store.duplicateSlide();
      return true;
    }
    if (mod && lower === "f") {
      ev.preventDefault();
      this.toggleFind();
      return true;
    }
    if (key === "Delete" || key === "Backspace") {
      if (store.readOnly) return false;
      ev.preventDefault();
      store.deleteSlides();
      return true;
    }
    return false;
  }

  private handleNavKey(ev: KeyboardEvent, key: string): boolean {
    if (this.mode !== "draw") return false;
    if (this.view !== "normal" && this.view !== "reading") return false;
    const nextKeys = ["PageDown", "ArrowRight", "ArrowDown", " "];
    const prevKeys = ["PageUp", "ArrowLeft", "ArrowUp"];
    if (nextKeys.includes(key)) {
      ev.preventDefault();
      this.views?.stepSlide(1);
      return true;
    }
    if (prevKeys.includes(key)) {
      ev.preventDefault();
      this.views?.stepSlide(-1);
      return true;
    }
    if (key === "Home" || key === "End") {
      const store = this.store;
      if (!store?.slides.length) return false;
      ev.preventDefault();
      if (key === "Home") store.setActive(store.slides[0].key);
      else store.setActive(store.slides[store.slides.length - 1].key);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- 几何

  private wireGeom(grip: HTMLElement, resize: HTMLElement): void {
    const opts = { scale: () => this.opts.scale(), inset: () => 0, save: () => this.saveGeom() };
    dragFloat(
      this.head,
      this.root,
      "move",
      (box, dx, dy, view) => {
        this.root.style.left = `${clampNum(box.l + dx, 0, Math.max(0, view.vw - box.w))}px`;
        this.root.style.top = `${clampNum(box.t + dy, 0, Math.max(0, view.vh - box.h))}px`;
      },
      opts,
    );
    this.head.ondblclick = (ev) => {
      if ((ev.target as HTMLElement).closest("button")) return;
      this.resetGeom();
    };
    dragFloat(
      resize,
      this.root,
      "size",
      (box, dx, dy, view) => {
        this.root.style.width = `${clampNum(box.w + dx, MIN_W, Math.max(MIN_W, view.vw - box.l))}px`;
        this.root.style.height = `${clampNum(box.h + dy, MIN_H, Math.max(MIN_H, view.vh - box.t))}px`;
      },
      opts,
    );
    resize.ondblclick = () => this.resetGeom();
    dragFloat(
      grip,
      this.root,
      "grip",
      (box, _dx, dy) => {
        const bottom = box.t + box.h;
        const h = clampNum(box.h - dy, MIN_H, bottom);
        this.root.style.top = `${clampNum(bottom - h, 0, bottom)}px`;
        this.root.style.height = `${h}px`;
      },
      opts,
    );
    grip.ondblclick = () => this.resetGeom();
    this.root.addEventListener("pointerdown", () => this.opts.onRaise(), true);
    this.root.addEventListener("focusin", () => this.opts.onRaise());
    window.addEventListener("resize", this.onResize);
  }

  private onResize = (): void => {
    const s = this.opts.scale();
    const vw = window.innerWidth / s;
    const vh = window.innerHeight / s;
    const box = measureFloat(this.root, s);
    const w = Math.min(box.w, vw);
    const h = Math.min(box.h, vh);
    this.root.style.width = `${w}px`;
    this.root.style.height = `${h}px`;
    pinFloat(this.root, { l: box.l, t: box.t, w, h }, s, 0);
    this.views?.resize();
  };

  private defaults(): FloatBox {
    const s = this.opts.scale();
    const vw = window.innerWidth / s;
    const vh = window.innerHeight / s;
    const w = Math.max(MIN_W, Math.min(1440, vw - 40));
    const h = Math.max(MIN_H, Math.min(920, vh - 40));
    return { l: Math.max(0, (vw - w) / 2), t: Math.max(0, (vh - h) / 2), w, h };
  }

  private readGeom(): Partial<FloatBox> | null {
    return loadGeom("slides");
  }

  private applyGeom(): void {
    const s = this.opts.scale();
    const vw = window.innerWidth / s;
    const vh = window.innerHeight / s;
    const def = this.defaults();
    const stored = this.readGeom();
    const w = clampNum(stored?.w ?? def.w, Math.min(MIN_W, vw), vw);
    const h = clampNum(stored?.h ?? def.h, Math.min(MIN_H, vh), vh);
    this.root.style.width = `${w}px`;
    this.root.style.height = `${h}px`;
    pinFloat(this.root, { l: stored?.l ?? def.l, t: stored?.t ?? def.t, w, h }, s, 0);
  }

  private saveGeom(): void {
    saveDockGeom("slides", measureFloat(this.root, this.opts.scale()));
  }

  private resetGeom(): void {
    clearGeom("slides");
    this.root.classList.remove("pinned");
    for (const prop of ["left", "top", "bottom", "transform", "width", "height"]) this.root.style.removeProperty(prop);
    this.applyGeom();
  }
}
