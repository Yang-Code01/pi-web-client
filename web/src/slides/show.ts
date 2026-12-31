/**
 * 全屏幻灯片放映（D658）：对齐本机 WPS「幻灯片放映」右键菜单与快捷键。
 *
 * - 触发：F5（从头放映）/ Shift+F5（从当前页放映）/ 功能区「从头开始」「从当前幻灯片开始」；
 * - 翻页：单击（文件 `advClick=false` 时仅键盘/右键菜单翻页）、Space / Enter / N / → / ↓ / PageDown、
 *   ← / ↑ / P / PageUp / Backspace；Home / End 首末页；输入数字 + Enter 跳到指定页；
 * - 播放：按 `p:transition` 播放切换效果（淡入/推入/擦除/切出等）与 `advTm` 自动换片；
 *   有 `p:timing` 入场动画的页按点击步逐批显示；
 * - 工具（对齐 `Slide Show Popup Menu`）：激光笔、圆珠笔 / 水彩笔 / 荧光笔多色墨迹、橡皮擦、
 *   清本页/全篇墨迹、黑屏 `B` / 白屏 `W`、计时暂停/继续、演讲者备注浮层、结束放映 `Esc`。
 */
import { icon } from "../icons.ts";
import { tr } from "../i18n/index.ts";
import { StageSurface } from "./stage.ts";
import { ShowContextMenu } from "./show-menu.ts";
import type { SlidesSlide } from "../../../bridge/src/slides/protocol.ts";

export interface ShowOpts {
  token: string;
  title: string;
  firstSlideNumber?: number;
  width: number;
  height: number;
  theme: import("../../../bridge/src/slides/protocol.ts").SlidesTheme;
  slides: SlidesSlide[];
  mediaUrl: (key: string) => string;
  startIndex: number;
  loop: boolean;
  /** 排练计时：进场就打开计时器 HUD。 */
  startClock?: boolean;
  onExit: () => void;
}

type InkTool = "none" | "laser" | "pen" | "marker" | "highlighter" | "eraser";

interface InkStroke {
  tool: Exclude<InkTool, "none" | "laser">;
  color: string;
  points: { x: number; y: number }[];
}

const NAV_NEXT = [" ", "enter", "n", "arrowright", "arrowdown", "pagedown"];
const NAV_PREV = ["arrowleft", "arrowup", "p", "pageup", "backspace"];
const MODE_KEYS: Record<string, "black" | "white"> = { b: "black", ".": "black", w: "white", ",": "white" };
const TOOL_KEYS: Record<string, InkTool> = { l: "laser", m: "pen", h: "highlighter" };

export class SlidesShow {
  readonly root: HTMLElement;
  private readonly opts: ShowOpts;
  private idx: number;
  private stage: StageSurface;
  private readonly stageHost: HTMLElement;
  private readonly topHud: HTMLElement;
  private readonly notesHud: HTMLElement;
  private readonly counter: HTMLElement;
  private readonly timerLabel: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly inkSvg: SVGSVGElement;
  private readonly ctxMenu = new ShowContextMenu();

  private tool: InkTool = "none";
  private penColor = "#e53935";
  private laserPos: { x: number; y: number } | null = null;
  private drawing: InkStroke | null = null;
  private readonly strokesBySlide = new Map<number, InkStroke[]>();

  private screenMode: "normal" | "black" | "white" = "normal";
  private showNotes = false;
  private showClock = false;
  private numBuf = "";

  private startWall = Date.now();
  private pausedMs = 0;
  private pauseBegan: number | null = null;
  private clockTimer = 0;
  private advTimer = 0;
  private hudTimer = 0;
  private closed = false;

  constructor(opts: ShowOpts) {
    this.opts = opts;
    this.idx = Math.max(0, Math.min(opts.slides.length - 1, opts.startIndex));

    this.root = document.createElement("div");
    this.root.className = "sls-show";
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", tr("幻灯片放映"));

    this.stageHost = document.createElement("div");
    this.stageHost.className = "sls-show-stage";

    this.stage = new StageSurface({
      width: opts.width,
      height: opts.height,
      theme: opts.theme,
      mediaUrl: opts.mediaUrl,
      showPrompts: false,
      onOpenLink: (t) => this.followLink(t),
      className: "sls-show-canvas",
    });
    this.stageHost.append(this.stage.el);

    this.inkSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.inkSvg.classList.add("sls-ink");

    this.topHud = document.createElement("div");
    this.topHud.className = "sls-hud";
    this.counter = document.createElement("span");
    this.counter.className = "sls-hud-counter";
    this.timerLabel = document.createElement("span");
    this.timerLabel.className = "sls-hud-timer";
    this.hint = document.createElement("span");
    this.hint.className = "sls-hud-hint";
    this.hint.textContent = tr("← → 翻页 · B 黑屏 · W 白屏 · L 激光笔 · 右键菜单 · Esc 结束");
    this.topHud.append(
      this.counter,
      this.timerLabel,
      this.hint,
      this.makeHudBtn("bubble", tr("备注"), () => this.toggleNotes()),
      this.makeHudBtn("close", tr("结束放映"), () => this.exit()),
    );

    this.notesHud = document.createElement("div");
    this.notesHud.className = "sls-notes-hud";
    this.notesHud.hidden = true;

    this.root.append(this.stageHost, this.inkSvg, this.topHud, this.notesHud);
    this.wire();
    this.showSlide(this.idx, true);
    if (opts.startClock) this.toggleClock();
  }

  mount(parent: HTMLElement): void {
    parent.append(this.root);
    window.addEventListener("keydown", this.onKeyDown, true);
    document.addEventListener("fullscreenchange", this.onFsChange);
    this.applyViewportSize();
    this.fitStage();
    // 尝试进入浏览器全屏；不允许（iframe 权限或拒绝）就用窗口级覆盖层，照样能用
    if (this.root.requestFullscreen && document.fullscreenElement !== this.root) {
      this.root.requestFullscreen().catch(() => undefined);
    }
    this.scheduleHudHide();
  }

  exit(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    window.removeEventListener("keydown", this.onKeyDown, true);
    document.removeEventListener("fullscreenchange", this.onFsChange);
    if (document.fullscreenElement === this.root) {
      document.exitFullscreen().catch(() => undefined);
    }
    this.root.remove();
    this.opts.onExit();
  }

  destroy(): void {
    this.exit();
  }

  private makeHudBtn(ic: Parameters<typeof icon>[0], title: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sls-hud-btn";
    b.title = title;
    b.append(icon(ic, { size: 14 }));
    b.onclick = (ev) => {
      ev.stopPropagation();
      onClick();
      this.scheduleHudHide();
    };
    return b;
  }

  private clearTimers(): void {
    window.clearInterval(this.clockTimer);
    window.clearTimeout(this.hintTimer);
    window.clearTimeout(this.advTimer);
    window.clearTimeout(this.hudTimer);
  }

  private scheduleHudHide(): void {
    this.topHud.classList.add("vis");
    window.clearTimeout(this.hudTimer);
    this.hudTimer = window.setTimeout(() => {
      if (this.tool === "none") this.topHud.classList.remove("vis");
    }, 2600);
  }

  private fitStage(): void {
    const w = this.stageHost.clientWidth || window.innerWidth;
    const h = this.stageHost.clientHeight || window.innerHeight;
    this.stage.fit(w - 24, h - 24, 5);
    // 把舞台垂直水平居中到 stageHost（grid place-items center 已做），墨迹 SVG 用固定 0..1000 viewBox 跟纸对齐
    this.positionInkOverlay();
  }

  private positionInkOverlay(): void {
    const hostR = this.stageHost.getBoundingClientRect();
    const elR = this.stage.el.getBoundingClientRect();
    const left = (elR.left - hostR.left) / this.scaleUi() || 0;
    const top = (elR.top - hostR.top) / this.scaleUi() || 0;
    const w = elR.width / this.scaleUi();
    const h = elR.height / this.scaleUi();
    this.inkSvg.style.left = `${left}px`;
    this.inkSvg.style.top = `${top}px`;
    this.inkSvg.style.width = `${w}px`;
    this.inkSvg.style.height = `${h}px`;
    this.inkSvg.setAttribute("viewBox", `0 0 ${this.opts.width} ${this.opts.height}`);
  }

  private scaleUi(): number {
    return this.opts.slides.length
      ? Math.max(1, Number(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale")) || 1)
      : 1;
  }

  private current(): SlidesSlide | undefined {
    return this.opts.slides[this.idx];
  }

  private resolveTargetIndex(nextIdx: number): number | null {
    if (!this.opts.slides.length) return null;
    let target = nextIdx;
    // 跳过隐藏幻灯片（正向找，找不到再反向找）
    if (this.opts.slides[target]?.hidden) {
      const dir = nextIdx >= this.idx ? 1 : -1;
      let probe = target;
      while (probe >= 0 && probe < this.opts.slides.length && this.opts.slides[probe].hidden) probe += dir;
      if (probe < 0 || probe >= this.opts.slides.length) {
        if (!this.opts.loop) return null;
        target = probe < 0 ? this.lastVisibleIndex() : this.firstVisibleIndex();
      } else target = probe;
    }
    return Math.max(0, Math.min(this.opts.slides.length - 1, target));
  }

  private showSlide(nextIdx: number, initial = false): void {
    const target = this.resolveTargetIndex(nextIdx);
    if (target === null) return;
    this.idx = target;
    const s = this.current();
    if (!s) return;

    this.setScreenMode("normal");
    this.closeContextMenu();
    this.stage.render(s, { playAnimations: true });
    this.redrawStrokes();
    if (!initial) this.playTransition(s);

    this.updateHud();
    this.scheduleAutoAdvance();
  }

  private playTransition(s: SlidesSlide): void {
    const kind = s.transition?.kind;
    if (!kind || kind === "none" || kind === "cut") return;
    const dur = s.transition.durMs ?? (s.transition.spd === "slow" ? 1000 : s.transition.spd === "fast" ? 350 : 600);
    this.stage.el.style.animationDuration = `${dur}ms`;
    this.stage.el.classList.remove("sls-tr-fade", "sls-tr-push", "sls-tr-wipe");
    void this.stage.el.offsetWidth;
    const cls = kind.includes("push")
      ? "sls-tr-push"
      : kind.includes("wipe") || kind.includes("blinds")
        ? "sls-tr-wipe"
        : "sls-tr-fade";
    this.stage.el.classList.add(cls);
  }

  private firstVisibleIndex(): number {
    const i = this.opts.slides.findIndex((s) => !s.hidden);
    return i >= 0 ? i : 0;
  }

  private lastVisibleIndex(): number {
    for (let i = this.opts.slides.length - 1; i >= 0; i--) if (!this.opts.slides[i].hidden) return i;
    return this.opts.slides.length - 1;
  }

  private scheduleAutoAdvance(): void {
    window.clearTimeout(this.advTimer);
    const s = this.current();
    const ms = s?.transition.advTm;
    if (!ms || ms <= 0) return;
    this.advTimer = window.setTimeout(() => this.next(), ms);
  }

  next(): void {
    this.closeContextMenu();
    if (this.screenMode !== "normal") {
      this.setScreenMode("normal");
      return;
    }
    if (this.stage.advanceAnimation()) {
      this.scheduleAutoAdvance();
      return;
    }
    if (this.idx + 1 >= this.opts.slides.length) {
      if (this.opts.loop) this.showSlide(this.firstVisibleIndex());
      return;
    }
    this.showSlide(this.idx + 1);
  }

  prev(): void {
    this.closeContextMenu();
    if (this.screenMode !== "normal") {
      this.setScreenMode("normal");
      return;
    }
    if (this.stage.retreatAnimation()) return;
    if (this.idx <= 0) return;
    // 退回上一页并停在末尾（PowerPoint 行为：退回上一页且所有动画已播完）
    const target = this.idx - 1;
    this.showSlide(target);
    this.stage.revealAllAnimations();
  }

  private goTo(pos: number): void {
    const idx = pos - (this.opts.firstSlideNumber ?? 1);
    if (idx >= 0 && idx < this.opts.slides.length) this.showSlide(idx);
  }

  private setScreenMode(mode: "normal" | "black" | "white"): void {
    this.screenMode = mode;
    this.root.classList.toggle("sls-mode-black", mode === "black");
    this.root.classList.toggle("sls-mode-white", mode === "white");
  }

  private toggleNotes(): void {
    this.showNotes = !this.showNotes;
    this.notesHud.hidden = !this.showNotes;
    this.updateHud();
  }

  private toggleClock(): void {
    this.showClock = !this.showClock;
    if (this.showClock && !this.clockTimer) {
      this.clockTimer = window.setInterval(() => this.updateHud(), 1000);
    } else if (!this.showClock) {
      window.clearInterval(this.clockTimer);
      this.clockTimer = 0;
    }
    this.updateHud();
  }

  private togglePause(): void {
    if (this.pauseBegan === null) {
      this.pauseBegan = Date.now();
    } else {
      this.pausedMs += Date.now() - this.pauseBegan;
      this.pauseBegan = null;
    }
    this.updateHud();
  }

  private updateHud(): void {
    const pos = this.idx + 1;
    const total = this.opts.slides.length;
    this.counter.textContent = tr("第 {p1} 张 / 共 {p2} 张", { p1: String(pos), p2: String(total) });
    const endAt = this.pauseBegan ?? Date.now();
    const elapsed = Math.max(0, Math.floor((endAt - this.startWall - this.pausedMs) / 1000));
    const mm = String(Math.floor(elapsed / 60)).padStart(2, "0");
    const ss = String(elapsed % 60).padStart(2, "0");
    this.timerLabel.textContent = this.showClock ? `${tr("计时")} ${mm}:${ss}` : "";
    const s = this.current();
    const notesRaw = s?.notes.trim() ?? "";
    this.notesHud.replaceChildren();
    const head = document.createElement("div");
    head.className = "sls-notes-head";
    head.textContent = tr("演讲者备注（{p1}/{p2}）", { p1: String(pos), p2: String(total) });
    const body = document.createElement("div");
    body.className = "sls-notes-body";
    body.textContent = notesRaw.length ? notesRaw : tr("这一页没有备注");
    this.notesHud.append(head, body);
  }

  private setTool(tool: InkTool, color?: string): void {
    this.tool = tool;
    if (color) this.penColor = color;
    this.root.dataset.tool = tool;
    this.root.classList.toggle("sls-tool-cursor", tool !== "none");
    this.scheduleHudHide();
  }

  private clearSlideInk(slideOnly: boolean): void {
    if (slideOnly) this.strokesBySlide.delete(this.idx);
    else this.strokesBySlide.clear();
    this.redrawStrokes();
  }

  // ------------------------------------------------------------------ 事件绑定

  private wire(): void {
    this.root.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      this.openContextMenu(ev.clientX, ev.clientY);
    });

    this.root.addEventListener("pointerdown", (ev) => {
      this.scheduleHudHide();
      if (ev.button === 2 || (ev.button === 0 && (ev.target as HTMLElement).closest(".sls-hud, .sls-ctx"))) return;
      if (ev.button !== 0) return;
      const local = this.pointerToSlide(ev);
      if (this.tool === "laser") {
        this.laserPos = local;
        this.drawLaser();
        return;
      }
      if (this.tool !== "none" && local) {
        if (this.tool === "eraser") {
          this.eraseNear(local);
          this.drawing = { tool: "pen", color: "transparent", points: [] };
          this.root.setPointerCapture?.(ev.pointerId);
          return;
        }
        const st: InkStroke = { tool: this.tool, color: this.penColor, points: [local] };
        this.drawing = st;
        const arr = this.strokesBySlide.get(this.idx) ?? [];
        arr.push(st);
        this.strokesBySlide.set(this.idx, arr);
        this.root.setPointerCapture?.(ev.pointerId);
        this.redrawStrokes();
        return;
      }
      // 普通指针点击：若点在超链接形状上 stage 已处理，这里翻页
      if (sAdvClick(this.current())) this.next();
    });

    this.root.addEventListener("pointermove", (ev) => {
      const local = this.pointerToSlide(ev);
      if (this.tool === "laser") {
        this.laserPos = local;
        this.drawLaser();
        return;
      }
      if (!local || !this.drawing) return;
      if (this.tool === "eraser") {
        this.eraseNear(local);
        return;
      }
      this.drawing.points.push(local);
      this.redrawStrokes();
    });

    const endStroke = (ev: PointerEvent) => {
      if (this.drawing) {
        if (this.tool === "eraser") this.drawing = null;
        else if (this.drawing.points.length === 1)
          this.drawing.points.push({ ...this.drawing.points[0], x: this.drawing.points[0].x + 1 });
        this.drawing = null;
        this.redrawStrokes();
      }
      try {
        this.root.releasePointerCapture?.(ev.pointerId);
      } catch {
        /* ignore */
      }
    };
    this.root.addEventListener("pointerup", endStroke);
    this.root.addEventListener("pointercancel", endStroke);
    window.addEventListener("resize", this.onResize);
    this.root.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).closest(".sls-ctx")) return;
      if (this.ctxMenu.isOpen()) this.closeContextMenu();
    });
  }

  private onResize = (): void => {
    this.applyViewportSize();
    this.fitStage();
    this.redrawStrokes();
  };

  /** 挂进 `#app`（有 zoom）时，固定层的宽高要按布局 px 写，才能铺满视觉视口。 */
  private applyViewportSize(): void {
    const s = this.scaleUi();
    this.root.style.width = `${window.innerWidth / s}px`;
    this.root.style.height = `${window.innerHeight / s}px`;
  }

  private onFsChange = (): void => {
    if (!document.fullscreenElement && !this.closed) {
      // 用户按 Esc 退出了浏览器全屏：不强制结束放映，保留覆盖层（再按 Esc 才结束）
      this.fitStage();
    }
  };

  private pointerToSlide(ev: PointerEvent): { x: number; y: number } | null {
    const r = this.stage.el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const fx = (ev.clientX - r.left) / r.width;
    const fy = (ev.clientY - r.top) / r.height;
    if (fx < -0.02 || fx > 1.02 || fy < -0.02 || fy > 1.02) return null;
    return { x: Math.max(0, Math.min(1, fx)) * this.opts.width, y: Math.max(0, Math.min(1, fy)) * this.opts.height };
  }

  private followLink(t: { href?: string; linkPart?: string; slideIndex?: number; action?: string }): void {
    if (t.action) {
      if (t.action === "next") this.next();
      else if (t.action === "prev") this.prev();
      else if (t.action === "first") this.showSlide(this.firstVisibleIndex());
      else if (t.action === "last") this.showSlide(this.lastVisibleIndex());
      else if (t.action === "end") this.exit();
      return;
    }
    if (t.slideIndex !== undefined) {
      this.showSlide(t.slideIndex);
      return;
    }
    if (t.linkPart) {
      const target = this.opts.slides.findIndex(
        (s) => s.part === t.linkPart || s.part.endsWith(t.linkPart!.split("/").pop() ?? ""),
      );
      if (target >= 0) this.showSlide(target);
      return;
    }
    if (t.href) window.open(t.href, "_blank", "noopener,noreferrer");
  }

  // ------------------------------------------------------------------ 键盘

  private onKeyDown = (ev: KeyboardEvent): void => {
    if (this.closed) return;
    ev.stopPropagation();
    if (ev.key === "Escape") {
      ev.preventDefault();
      this.handleEscape();
      return;
    }
    if (/^[0-9]$/.test(ev.key) && !ev.ctrlKey && !ev.metaKey) {
      this.numBuf = (this.numBuf + ev.key).slice(0, 5);
      this.flashHint(tr("跳到第 {p1} 页（回车确认）", { p1: this.numBuf }));
      return;
    }
    if (ev.key === "Enter" && this.numBuf) {
      ev.preventDefault();
      const n = Number(this.numBuf);
      this.numBuf = "";
      this.goTo(n);
      return;
    }
    if (this.handleNavKey(ev)) return;
    this.handleSpecialKey(ev);
    this.scheduleHudHide();
  };

  private handleEscape(): void {
    if (this.ctxMenu.isOpen()) {
      this.closeContextMenu();
      return;
    }
    if (this.tool !== "none") {
      this.setTool("none");
      return;
    }
    this.exit();
  }

  private handleNavKey(ev: KeyboardEvent): boolean {
    const key = ev.key.toLowerCase();
    if (NAV_NEXT.includes(key)) {
      ev.preventDefault();
      this.next();
      return true;
    }
    if (NAV_PREV.includes(key)) {
      ev.preventDefault();
      this.prev();
      return true;
    }
    if (key === "home") {
      ev.preventDefault();
      this.showSlide(this.firstVisibleIndex());
      return true;
    }
    if (key === "end") {
      ev.preventDefault();
      this.showSlide(this.lastVisibleIndex());
      return true;
    }
    return false;
  }

  private handleSpecialKey(ev: KeyboardEvent): void {
    const key = ev.key.toLowerCase();
    const mode = MODE_KEYS[key];
    if (mode) {
      this.setScreenMode(this.screenMode === mode ? "normal" : mode);
      return;
    }
    const tool = TOOL_KEYS[key];
    if (tool) {
      this.setTool(this.tool === tool ? "none" : tool, this.penColor);
      return;
    }
    if (key === "t") this.toggleClock();
    else if (key === "a" && !ev.ctrlKey && !ev.metaKey) this.toggleNotes();
  }

  private hintTimer = 0;
  private flashHint(text: string): void {
    this.hint.textContent = text;
    this.topHud.classList.add("vis");
    window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => {
      this.hint.textContent = tr("← → 翻页 · B 黑屏 · W 白屏 · L 激光笔 · 右键菜单 · Esc 结束");
    }, 2000);
    this.scheduleHudHide();
  }

  // ------------------------------------------------------------------ 墨迹绘制

  private drawLaser(): void {
    const el = this.inkSvg.querySelector<SVGCircleElement>(".sls-laser-dot");
    if (!this.laserPos || this.tool !== "laser") {
      el?.remove();
      return;
    }
    const dot = el ?? document.createElementNS("http://www.w3.org/2000/svg", "circle");
    dot.setAttribute("class", "sls-laser-dot");
    dot.setAttribute("r", String(this.opts.width * 0.006));
    dot.setAttribute("cx", String(this.laserPos.x));
    dot.setAttribute("cy", String(this.laserPos.y));
    dot.setAttribute("fill", "#ff2a2a");
    if (!el) this.inkSvg.append(dot);
  }

  private redrawStrokes(): void {
    this.inkSvg.querySelectorAll("path[data-ink]").forEach((n) => n.remove());
    const strokes = this.strokesBySlide.get(this.idx) ?? [];
    for (const st of strokes) {
      if (st.points.length < 2) continue;
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      const d = st.points.map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(" ");
      p.setAttribute("d", d);
      p.setAttribute("fill", "none");
      p.setAttribute("stroke", st.color);
      p.setAttribute("stroke-linecap", "round");
      p.setAttribute("stroke-linejoin", "round");
      const wPx =
        st.tool === "highlighter"
          ? this.opts.width * 0.012
          : st.tool === "marker"
            ? this.opts.width * 0.0055
            : this.opts.width * 0.0028;
      p.setAttribute("stroke-width", String(wPx));
      if (st.tool === "highlighter") p.setAttribute("opacity", "0.45");
      p.dataset.ink = "1";
      this.inkSvg.append(p);
    }
    this.drawLaser();
  }

  private eraseNear(pt: { x: number; y: number }): void {
    const arr = this.strokesBySlide.get(this.idx);
    if (!arr) return;
    const threshold = this.opts.width * 0.015;
    const next = arr.filter((st) => !st.points.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < threshold));
    if (next.length !== arr.length) {
      this.strokesBySlide.set(this.idx, next);
      this.redrawStrokes();
    }
  }

  // ------------------------------------------------------------------ 右键菜单（对齐 WPS Slide Show Popup Menu）

  private openContextMenu(x: number, y: number): void {
    this.ctxMenu.open(this.root, x, y, this.scaleUi(), {
      slides: this.opts.slides,
      currentIndex: this.idx,
      screenMode: this.screenMode,
      showClock: this.showClock,
      showNotes: this.showNotes,
      paused: this.pauseBegan !== null,
      tool: this.tool,
      next: () => this.next(),
      prev: () => this.prev(),
      showSlide: (i) => this.showSlide(i),
      setScreenMode: (m) => this.setScreenMode(m),
      togglePause: () => this.togglePause(),
      toggleClock: () => this.toggleClock(),
      toggleNotes: () => this.toggleNotes(),
      setTool: (tool, color) => this.setTool(tool, color),
      clearInk: (slideOnly) => this.clearSlideInk(slideOnly),
      exit: () => this.exit(),
    });
  }

  private closeContextMenu(): void {
    this.ctxMenu.close();
  }
}

function sAdvClick(s: SlidesSlide | undefined): boolean {
  return s?.transition.advClick ?? true;
}
