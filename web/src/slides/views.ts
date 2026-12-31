/**
 * 工作台中央区域（D658）：普通/阅读视图的舞台 + 网格/参考线/标尺 + 备注栏、
 * 幻灯片浏览网格、备注页视图，以及「纸面对照」PDF 面板。
 *
 * 舞台与缩略图共用 `StageSurface`，缩略图卡片按 key 复用节点（不先清空、不闪）。
 */
import { tr } from "../i18n/index.ts";
import { slidesApi } from "./api.ts";
import { PdfPane } from "./pdf-pane.ts";
import { StageSurface } from "./stage.ts";
import { reconcileChildren } from "./left-panel.ts";
import type { RibbonFlags, ViewMode } from "./ribbon.ts";
import type { SlidesStore } from "./store.ts";
import type { SlidesSlide } from "../../../bridge/src/slides/protocol.ts";

export interface DeckViewsHost {
  store(): SlidesStore | null;
  token(): string;
  name(): string;
  engine(): boolean;
  mode(): "draw" | "paper";
  view(): ViewMode;
  flags(): RibbonFlags;
  setView(v: ViewMode): void;
  onOpenLocal(): void;
  onChanged(): void;
}

interface BrowseCard {
  root: HTMLElement;
  thumb: HTMLElement;
  stage: StageSurface;
  rendered: SlidesSlide | null;
  num: HTMLElement;
  title: HTMLElement;
  badge: HTMLElement;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function transitionClass(kind: string): string {
  if (kind.includes("push")) return "sls-tr-push";
  if (kind.includes("wipe") || kind.includes("blinds")) return "sls-tr-wipe";
  return "sls-tr-fade";
}

export class DeckViews {
  readonly el: HTMLElement;
  private readonly host: DeckViewsHost;
  private store: SlidesStore | null = null;

  private drawCenter: HTMLElement | null = null;
  private stageArea: HTMLElement | null = null;
  private stageWrap: HTMLElement | null = null;
  private stage: StageSurface | null = null;
  private gridLayer: HTMLElement | null = null;
  private guideH: HTMLElement | null = null;
  private guideV: HTMLElement | null = null;
  private rulerTop: HTMLElement | null = null;
  private rulerLeft: HTMLElement | null = null;
  private notesPane: HTMLElement | null = null;
  private notesView: HTMLElement | null = null;
  private notesEdit: HTMLTextAreaElement | null = null;
  private notesEditBtn: HTMLButtonElement | null = null;
  private notesEditing = false;
  private stageKey: string | null = null;
  private stageData: SlidesSlide | null = null;

  private browseEl: HTMLElement | null = null;
  private browseCards = new Map<string, BrowseCard>();

  private notesPageEl: HTMLElement | null = null;
  private notesPageStage: StageSurface | null = null;
  private notesPageData: SlidesSlide | null = null;
  private notesPageKey: string | null = null;
  private notesPageText: HTMLTextAreaElement | null = null;

  private paperPane: PdfPane | null = null;
  private paperPaneHost: HTMLElement | null = null;

  private zoomPref: number | null = null;
  private animTimer = 0;
  private animPreviewKey: string | null = null;
  private ro: ResizeObserver | null = null;
  private destroyed = false;

  constructor(host: DeckViewsHost) {
    this.host = host;
    this.el = el("div", "sls-center");
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.onResize());
    }
  }

  bindStore(store: SlidesStore): void {
    this.store = store;
    this.buildStage();
    this.el.append(this.drawCenter!);
    this.ro?.observe(this.el);
  }

  destroy(): void {
    this.destroyed = true;
    window.clearTimeout(this.animTimer);
    this.ro?.disconnect();
    this.stage?.destroy();
    this.notesPageStage?.destroy();
    for (const c of this.browseCards.values()) c.stage.destroy();
    this.browseCards.clear();
    this.paperPane?.destroy();
    this.el.remove();
  }

  // ---------------------------------------------------------------- 舞台骨架

  private buildStage(): void {
    const store = this.store!;
    this.drawCenter = el("div", "sls-draw");
    this.stageArea = el("div", "sls-stage-area");
    this.rulerTop = el("div", "sls-ruler-top");
    this.rulerLeft = el("div", "sls-ruler-left");
    this.stageWrap = el("div", "sls-stage-wrap");
    this.stage = new StageSurface({
      width: store.width,
      height: store.height,
      theme: store.theme,
      mediaUrl: (k) => slidesApi.mediaUrl(store.token, k),
      showPrompts: true,
      className: "sls-main-stage",
      onOpenLink: (t) => this.followLink(t),
    });
    this.gridLayer = el("div", "sls-grid-layer");
    this.gridLayer.hidden = true;
    this.guideH = el("div", "sls-guide-h");
    this.guideV = el("div", "sls-guide-v");
    this.guideH.hidden = true;
    this.guideV.hidden = true;
    this.stageWrap.append(this.stage.el, this.gridLayer, this.guideH, this.guideV);
    this.stageArea.append(this.rulerTop, this.rulerLeft, this.stageWrap);
    this.stageArea.addEventListener("click", () => this.onStageClick());
    this.buildNotesPane();
    this.drawCenter.append(this.stageArea, this.notesPane!);
  }

  private buildNotesPane(): void {
    const pane = el("div", "sls-notes-pane");
    const head = el("div", "sls-notes-head");
    head.append(el("span", "sls-notes-head-name", tr("备注")));
    this.notesEditBtn = el("button", "sls-notes-head-btn", tr("编辑"));
    this.notesEditBtn.type = "button";
    this.notesEditBtn.onclick = () => this.toggleNotesEdit();
    head.append(this.notesEditBtn);
    this.notesView = el("div", "sls-notes-view");
    this.notesView.onclick = () => this.startNotesEdit();
    this.notesEdit = el("textarea", "sls-notes-edit");
    this.notesEdit.placeholder = tr("在这一页的备注里写点什么…");
    this.notesEdit.hidden = true;
    this.notesEdit.addEventListener("input", () => {
      const store = this.store;
      const key = store?.activeKey;
      if (store && key && this.notesEdit) store.setNotes(key, this.notesEdit.value);
    });
    this.notesEdit.addEventListener("blur", () => this.endNotesEdit());
    pane.append(head, this.notesView, this.notesEdit);
    this.notesPane = pane;
  }

  private toggleNotesEdit(): void {
    if (this.notesEditing) this.endNotesEdit();
    else this.startNotesEdit();
  }

  private startNotesEdit(): void {
    const store = this.store;
    const key = store?.activeKey;
    if (!store || !key || store.readOnly || !this.notesEdit || !this.notesView) return;
    if (this.notesEditing) return;
    store.beginNotesEdit(key);
    this.notesEditing = true;
    const text = store.current()?.notes ?? "";
    this.notesEdit.value = text;
    this.notesEdit.hidden = false;
    this.notesView.hidden = true;
    if (this.notesEditBtn) this.notesEditBtn.textContent = tr("完成");
    this.notesEdit.focus();
  }

  private endNotesEdit(): void {
    if (!this.notesEditing) return;
    this.notesEditing = false;
    if (this.notesEdit) this.notesEdit.hidden = true;
    if (this.notesView) this.notesView.hidden = false;
    if (this.notesEditBtn) this.notesEditBtn.textContent = tr("编辑");
    this.host.onChanged();
  }

  private renderNotesPane(): void {
    const store = this.store;
    if (!store || !this.notesPane || !this.notesView || !this.notesEdit) return;
    const visible = this.host.mode() === "draw" && this.host.view() === "normal" && this.host.flags().notes;
    this.notesPane.hidden = !visible;
    const key = store.activeKey;
    const text = key ? (store.current()?.notes ?? "") : "";
    if (!this.notesEditing) {
      this.notesView.textContent = text || tr("这一页没有备注（点击添加；只在预览里写，保存后才落盘）");
      this.notesView.classList.toggle("empty", !text);
    }
    this.notesEdit.readOnly = store.readOnly;
    if (this.notesEditBtn) this.notesEditBtn.disabled = store.readOnly || !key;
  }

  // ---------------------------------------------------------------- 同步

  sync(): void {
    if (this.destroyed || !this.store) return;
    const mode = this.host.mode();
    const view = this.host.view();
    if (this.drawCenter) this.drawCenter.hidden = mode !== "draw" || (view !== "normal" && view !== "reading");
    this.applyViewContainers(mode, view);
    if (mode === "paper") {
      this.showPaper();
      return;
    }
    this.hidePaper();
    if (view === "browse") this.syncBrowse();
    else if (view === "notes") this.syncNotesPage();
    else this.syncStage();
    this.syncOverlays();
  }

  private applyViewContainers(mode: "draw" | "paper", view: ViewMode): void {
    if (mode === "paper") return;
    if (view === "browse" && !this.browseEl) {
      this.browseEl = el("div", "sls-browse");
      this.el.append(this.browseEl);
    }
    if (this.browseEl) this.browseEl.hidden = view !== "browse";
    if (view === "notes" && !this.notesPageEl) this.buildNotesPage();
    if (this.notesPageEl) this.notesPageEl.hidden = view !== "notes";
  }

  private syncOverlays(): void {
    const flags = this.host.flags();
    if (this.gridLayer) this.gridLayer.hidden = !flags.grid;
    if (this.guideH) this.guideH.hidden = !flags.guides;
    if (this.guideV) this.guideV.hidden = !flags.guides;
    if (this.rulerTop) this.rulerTop.hidden = !flags.rulers;
    if (this.rulerLeft) this.rulerLeft.hidden = !flags.rulers;
    this.stageArea?.classList.toggle("has-rulers", flags.rulers);
    this.renderNotesPane();
  }

  private syncStage(): void {
    const store = this.store!;
    const key = store.activeKey;
    if (!key) return;
    if (key !== this.stageKey) {
      this.endNotesEdit();
      this.stageKey = key;
      this.stageData = null;
    }
    const data = store.cachedSlide(key);
    if (data && data !== this.stageData && this.animPreviewKey !== key) {
      this.stageData = data;
      this.stage?.render(data, { playAnimations: false });
    }
    if (!data) void store.ensureSlide(key);
    this.renderNotesPane();
    this.applyZoom();
  }

  private followLink(t: { href?: string; linkPart?: string; slideIndex?: number; action?: string }): void {
    const store = this.store;
    if (!store) return;
    if (t.action) {
      const idx = store.activeIndex();
      const next =
        t.action === "next"
          ? idx + 1
          : t.action === "prev"
            ? idx - 1
            : t.action === "first"
              ? 0
              : store.slides.length - 1;
      this.goToSlideIndex(next);
      return;
    }
    if (t.slideIndex !== undefined) {
      this.goToSlideIndex(t.slideIndex);
      return;
    }
    if (t.linkPart) {
      const target = store.slides.findIndex(
        (s) => s.part === t.linkPart || (s.part?.endsWith(t.linkPart!.split("/").pop() ?? "") ?? false),
      );
      if (target >= 0) store.setActive(store.slides[target].key);
      return;
    }
    if (t.href) window.open(t.href, "_blank", "noopener,noreferrer");
  }

  private onStageClick(): void {
    if (this.host.view() !== "reading") return;
    this.stepSlide(1);
  }

  stepSlide(dir: 1 | -1): void {
    const store = this.store;
    if (!store?.slides.length) return;
    const n = store.slides.length;
    let idx = store.activeIndex();
    for (let k = 0; k < n; k++) {
      idx = (idx + dir + n) % n;
      if (!store.slides[idx].hidden) {
        store.setActive(store.slides[idx].key);
        return;
      }
    }
  }

  private goToSlideIndex(index: number): void {
    const store = this.store;
    if (!store || index < 0 || index >= store.slides.length) return;
    store.setActive(store.slides[index].key);
  }

  // ---------------------------------------------------------------- 缩放与尺寸

  zoomPercent(): number {
    if (this.zoomPref !== null) return Math.round(this.zoomPref);
    return Math.round((this.stage?.getScale() ?? 1) * 100);
  }

  zoomBy(delta: number | "fit" | "reset"): void {
    if (delta === "fit") this.zoomPref = null;
    else if (delta === "reset") this.zoomPref = 100;
    else {
      const base = this.zoomPref ?? (this.stage?.getScale() ?? 1) * 100;
      this.zoomPref = Math.max(20, Math.min(400, base + delta * 10));
    }
    this.applyZoom();
    this.host.onChanged();
  }

  private applyZoom(): void {
    const stage = this.stage;
    const area = this.stageArea;
    if (!stage || !area) return;
    const useRulers = this.host.flags().rulers;
    const pad = (useRulers ? 34 : 16) * 2;
    const maxW = area.clientWidth - pad;
    const maxH = area.clientHeight - pad;
    if (maxW > 20 && maxH > 20) {
      if (this.zoomPref === null) stage.fit(maxW, maxH, 10);
      else stage.setZoomPct(this.zoomPref);
    }
    if (this.gridLayer) {
      const step = Math.max(8, 48 * stage.getScale());
      this.gridLayer.style.backgroundSize = `${step}px ${step}px`;
    }
  }

  private onResize(): void {
    if (this.destroyed) return;
    if (this.host.mode() === "draw" && (this.host.view() === "normal" || this.host.view() === "reading")) {
      this.applyZoom();
    }
    this.refitBrowse();
    this.refitNotesPage();
  }

  resize(): void {
    this.onResize();
  }

  // ---------------------------------------------------------------- 浏览视图

  private syncBrowse(): void {
    const store = this.store!;
    if (!this.browseEl) return;
    const survive = new Set(store.slides.map((s) => s.key));
    for (const [key, card] of this.browseCards) {
      if (survive.has(key)) continue;
      card.stage.destroy();
      card.root.remove();
      this.browseCards.delete(key);
    }
    const nodes: HTMLElement[] = [];
    store.slides.forEach((s, index) => {
      let card = this.browseCards.get(s.key);
      card ??= this.createBrowseCard(s.key);
      card.num.textContent = tr("第 {p1} 张", { p1: String(index + 1) });
      card.title.textContent = s.title ? s.title : tr("未命名幻灯片");
      card.badge.hidden = !s.hidden;
      card.root.classList.toggle("on", store.activeKey === s.key);
      card.root.classList.toggle("sel", store.selection.has(s.key) && store.selection.size > 1);
      card.root.classList.toggle("hidden-slide", s.hidden);
      const data = store.cachedSlide(s.key);
      if (data && data !== card.rendered) {
        card.rendered = data;
        card.stage.render(data, { playAnimations: false });
      }
      if (!data) void store.ensureSlide(s.key);
      nodes.push(card.root);
    });
    reconcileChildren(this.browseEl, nodes);
    this.refitBrowse();
  }

  private createBrowseCard(key: string): BrowseCard {
    const store = this.store!;
    const root = el("div", "sls-browse-card");
    const thumb = el("div", "sls-browse-thumb");
    thumb.style.aspectRatio = `${store.width} / ${store.height}`;
    const stage = new StageSurface({
      width: store.width,
      height: store.height,
      theme: store.theme,
      mediaUrl: (k) => slidesApi.mediaUrl(store.token, k),
      showPrompts: false,
    });
    thumb.append(stage.el);
    const badge = el("span", "sls-thumb-badge", tr("隐藏"));
    badge.hidden = true;
    thumb.append(badge);
    const cap = el("div", "sls-browse-cap");
    const num = el("span", "sls-browse-num");
    const title = el("span", "sls-browse-title");
    cap.append(num, title);
    root.append(thumb, cap);
    root.onclick = (ev) => store.select(key, { toggle: ev.ctrlKey || ev.metaKey, range: ev.shiftKey });
    root.ondblclick = () => {
      store.setActive(key);
      this.host.setView("normal");
    };
    const card: BrowseCard = { root, thumb, stage, rendered: null, num, title, badge };
    this.browseCards.set(key, card);
    return card;
  }

  private refitBrowse(): void {
    if (!this.browseEl || this.browseEl.hidden) return;
    const ratio = (this.store?.height ?? 9) / (this.store?.width ?? 16);
    for (const card of this.browseCards.values()) {
      if (!card.root.isConnected) continue;
      const w = card.thumb.clientWidth - 2;
      if (w > 10) card.stage.fit(w, w * ratio, 100);
    }
  }

  // ---------------------------------------------------------------- 备注页视图

  private buildNotesPage(): void {
    const store = this.store!;
    this.notesPageEl = el("div", "sls-notepage");
    const holder = el("div", "sls-notepage-stage");
    this.notesPageStage = new StageSurface({
      width: store.width,
      height: store.height,
      theme: store.theme,
      mediaUrl: (k) => slidesApi.mediaUrl(store.token, k),
      showPrompts: true,
      onOpenLink: (t) => this.followLink(t),
    });
    holder.append(this.notesPageStage.el);
    const area = el("textarea", "sls-notepage-text");
    area.placeholder = tr("这一页的备注…");
    area.addEventListener("focus", () => {
      const key = this.store?.activeKey;
      if (key && !this.store?.readOnly) this.store?.beginNotesEdit(key);
    });
    area.addEventListener("input", () => {
      const key = this.store?.activeKey;
      if (key) this.store?.setNotes(key, area.value);
    });
    this.notesPageText = area;
    this.notesPageEl.append(holder, area);
    this.el.append(this.notesPageEl);
  }

  private syncNotesPage(): void {
    const store = this.store!;
    if (!this.notesPageEl || !this.notesPageStage) return;
    const key = store.activeKey;
    if (!key) return;
    if (key !== this.notesPageKey) {
      this.notesPageKey = key;
      this.notesPageData = null;
    }
    const data = store.cachedSlide(key);
    if (data && data !== this.notesPageData) {
      this.notesPageData = data;
      this.notesPageStage.render(data, { playAnimations: false });
    }
    if (!data) void store.ensureSlide(key);
    if (this.notesPageText) {
      this.notesPageText.readOnly = store.readOnly;
      if (document.activeElement !== this.notesPageText) this.notesPageText.value = store.current()?.notes ?? "";
    }
    this.refitNotesPage();
  }

  private refitNotesPage(): void {
    if (!this.notesPageEl || this.notesPageEl.hidden || !this.notesPageStage) return;
    const store = this.store;
    if (!store) return;
    const avail = Math.max(240, Math.min(720, this.notesPageEl.clientWidth - 40));
    this.notesPageStage.fit(avail, avail * (store.height / store.width), 10);
  }

  // ---------------------------------------------------------------- 纸面对照

  private showPaper(): void {
    if (!this.paperPane) {
      this.paperPane = new PdfPane({
        token: this.host.token(),
        name: this.host.name(),
        engine: this.host.engine(),
        onOpenLocal: () => this.host.onOpenLocal(),
      });
      this.el.append(this.paperPane.el);
    }
    this.paperPane.el.hidden = false;
    this.paperPane.show();
  }

  private hidePaper(): void {
    if (this.paperPane) this.paperPane.el.hidden = true;
  }

  // ---------------------------------------------------------------- 动画 / 切换预览

  playTransition(): void {
    const store = this.store;
    const stage = this.stage;
    if (!store || !stage) return;
    const slide = store.renderSlide(store.activeKey ?? "");
    const kind = slide?.transition.kind ?? "none";
    if (!slide || kind === "none" || kind === "cut") return;
    const dur =
      slide.transition.durMs ?? (slide.transition.spd === "slow" ? 1000 : slide.transition.spd === "fast" ? 350 : 600);
    stage.el.style.animationDuration = `${dur}ms`;
    stage.el.classList.remove("sls-tr-fade", "sls-tr-push", "sls-tr-wipe");
    void stage.el.offsetWidth;
    stage.el.classList.add(transitionClass(kind));
    window.setTimeout(() => stage.el.classList.remove("sls-tr-fade", "sls-tr-push", "sls-tr-wipe"), dur + 60);
  }

  playAnim(): void {
    const store = this.store;
    const stage = this.stage;
    const key = store?.activeKey;
    const data = key ? store?.cachedSlide(key) : null;
    if (!store || !stage || !key || !data) return;
    window.clearTimeout(this.animTimer);
    this.animPreviewKey = key;
    this.stageData = data;
    stage.render(data, { playAnimations: true });
    const tick = (): void => {
      if (this.destroyed || !this.stage) return;
      if (this.stage.advanceAnimation()) {
        this.animTimer = window.setTimeout(tick, 700);
      } else {
        this.animPreviewKey = null;
        this.stageData = null;
        this.syncStage();
        this.host.onChanged();
      }
    };
    this.animTimer = window.setTimeout(tick, 450);
  }
}
