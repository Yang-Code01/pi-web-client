/**
 * 纸张画布组件（D658）：统一渲染一张幻灯片的背景与所有形状（外层固定 base 尺寸、transform 缩放）。
 *
 * 同一个类用在这四个地方，保证「缩略图 / 普通视图 / 浏览网格 / 全屏放映」画面完全一致：
 * - 普通视图舞台（`showPrompts: true`，显示空占位提示）；
 * - 左栏缩略图与浏览视图（只读展示）；
 * - 备注页上半部分的幻灯片缩图；
 * - 全屏放映（`showPrompts: false`，支持点击步推进动画）。
 */
import { fillToCss } from "./stage-style.ts";
import { renderShapeNode } from "./stage-shape.ts";
import type { SlidesAnimGroup, SlidesShape, SlidesSlide, SlidesTheme } from "../../../bridge/src/slides/protocol.ts";

export interface StageSurfaceOpts {
  width: number;
  height: number;
  theme: SlidesTheme;
  mediaUrl: (key: string) => string;
  showPrompts?: boolean;
  onOpenLink?: (target: {
    href?: string;
    linkPart?: string;
    slideIndex?: number;
    action?: SlidesShape["action"];
  }) => void;
  className?: string;
}

export interface AnimationPlan {
  /** 入场效果（presetClass=1）的 spid 按「点击步」分组。 */
  steps: string[][];
  /** 触发步为点击的组序号。 */
  totalClicks: number;
  /** spid → 执行它的组（含 presetClass 与 presetId），用于决定点击后做哪种入场动画。 */
  groupOfSpid: Map<string, SlidesAnimGroup>;
}

/** 由解析出的 p:timing 分组算出「按点击逐步揭示」的顺序。 */
export function buildAnimPlan(anim: SlidesAnimGroup[] | undefined): AnimationPlan {
  const steps: string[][] = [];
  const groupOfSpid = new Map<string, SlidesAnimGroup>();
  let totalClicks = 0;

  for (const group of anim ?? []) {
    const entranceIds = group.targets
      .filter((t) => t.presetClass === undefined || t.presetClass === 1)
      .map((t) => t.spid);
    if (!entranceIds.length) continue;
    for (const id of entranceIds) groupOfSpid.set(id, group);
    if (group.trigger === "withPrev" && steps.length > 0) {
      steps[steps.length - 1].push(...entranceIds);
    } else if (group.trigger === "afterPrev" && steps.length > 0) {
      steps[steps.length - 1].push(...entranceIds);
    } else {
      steps.push([...entranceIds]);
      totalClicks++;
    }
  }
  return { steps, totalClicks, groupOfSpid };
}

export class StageSurface {
  readonly el: HTMLElement;
  private readonly paper: HTMLElement;
  private readonly opts: StageSurfaceOpts;
  private scale = 1;
  private animPlan: AnimationPlan = { steps: [], totalClicks: 0, groupOfSpid: new Map() };
  private revealedSteps = 0;
  private currentSlide: SlidesSlide | null = null;

  constructor(opts: StageSurfaceOpts) {
    this.opts = opts;
    this.el = document.createElement("div");
    this.el.className = `stg-holder${opts.className ? ` ${opts.className}` : ""}`;
    this.paper = document.createElement("div");
    this.paper.className = "stg-paper";
    this.paper.style.width = `${(opts.width / 9525).toFixed(2)}px`;
    this.paper.style.height = `${(opts.height / 9525).toFixed(2)}px`;
    this.paper.style.transformOrigin = "0 0";
    this.el.append(this.paper);
    this.applySize();
  }

  /** 把纸张缩放到能放进 `maxW × maxH`（CSS px），按 `scale`（界面字号倍率）换算成视觉像素。 */
  fit(maxW: number, maxH: number, maxScaleFactor = 2): number {
    const baseW = this.opts.width / 9525;
    const baseH = this.opts.height / 9525;
    if (maxW <= 0 || maxH <= 0 || baseW <= 0 || baseH <= 0) return 1;
    const factor = Math.max(0.05, Math.min(maxW / baseW, maxH / baseH, maxScaleFactor));
    this.scale = factor;
    this.applySize();
    return factor;
  }

  /** 按固定百分比缩放（zoom = 100 表示 base px × 1）。 */
  setZoomPct(zoomPct: number): void {
    this.scale = Math.max(0.05, zoomPct / 100);
    this.applySize();
  }

  getScale(): number {
    return this.scale;
  }

  getBaseSize(): { w: number; h: number } {
    return { w: this.opts.width / 9525, h: this.opts.height / 9525 };
  }

  private applySize(): void {
    const baseW = this.opts.width / 9525;
    const baseH = this.opts.height / 9525;
    this.paper.style.transform = `scale(${this.scale.toFixed(4)})`;
    this.el.style.width = `${(baseW * this.scale).toFixed(2)}px`;
    this.el.style.height = `${(baseH * this.scale).toFixed(2)}px`;
  }

  /** 渲染一页；传 `keepTransitionFrom` 的旧页面节点可以在切换时叠加淡出做翻页动画。 */
  render(slide: SlidesSlide, opts?: { animateFrom?: SlidesSlide | null; playAnimations?: boolean }): void {
    this.currentSlide = slide;
    const p = this.paper;
    p.replaceChildren();

    const bgCss =
      fillToCss(slide.bg?.fill, this.opts.mediaUrl) ??
      fillToCss({ kind: "solid", color: this.opts.theme.colors.lt1 ?? "#ffffff" });
    p.style.background = bgCss ?? "#ffffff";
    p.style.backgroundSize = "100% 100%";

    this.animPlan =
      this.opts.showPrompts || opts?.playAnimations === false
        ? { steps: [], totalClicks: 0, groupOfSpid: new Map() }
        : buildAnimPlan(slide.anim);
    this.revealedSteps = 0;

    const hiddenSpids = new Set<string>(this.animPlan.steps.flat());
    // withPrev / afterPrev 在第一组里的目标，如果第一组还没播也不该提前出现
    for (const step of this.animPlan.steps) for (const id of step) hiddenSpids.add(id);

    const env = {
      showPrompts: Boolean(this.opts.showPrompts),
      mediaUrl: this.opts.mediaUrl,
      onOpenLink: this.opts.onOpenLink,
      hiddenSpids,
    };

    for (const sh of slide.shapes) {
      const node = renderShapeNode(sh, env);
      if (node) p.append(node);
    }
    // 在播放态下把入场对象先藏起来（否则只加 display:none 不保留原始 DOM 也行：首次 step 时直接 renderShapesLayer）
    this.applyAnimVisibility();
  }

  /** 播放态点击推进：有未播完的动画步时先推进动画并返回 true；没有了返回 false（调用方翻页）。 */
  advanceAnimation(): boolean {
    if (this.revealedSteps >= this.animPlan.steps.length) return false;
    this.revealedSteps++;
    this.revealCurrentStep();
    return true;
  }

  /** 回退到上一动画步（或返回 false 让调用方退回上一页末尾）。 */
  retreatAnimation(): boolean {
    if (this.revealedSteps <= 0) return false;
    this.revealedSteps--;
    this.applyAnimVisibility();
    return true;
  }

  hasPendingAnimation(): boolean {
    return this.revealedSteps < this.animPlan.steps.length;
  }

  revealAllAnimations(): void {
    this.revealedSteps = this.animPlan.steps.length;
    this.applyAnimVisibility();
  }

  resetAnimations(): void {
    this.revealedSteps = 0;
    this.applyAnimVisibility();
  }

  getAnimationInfo(): { current: number; total: number } {
    return { current: this.revealedSteps, total: this.animPlan.steps.length };
  }

  private revealCurrentStep(): void {
    const newlyShown = new Set<string>();
    for (let i = 0; i < this.revealedSteps; i++) for (const id of this.animPlan.steps[i] ?? []) newlyShown.add(id);
    for (const spid of newlyShown) {
      const nodes = this.paper.querySelectorAll(`[data-sid="${CSS.escape(spid)}"]`);
      nodes.forEach((n) => {
        const el = n as HTMLElement;
        const wasHidden = el.dataset.animHidden === "1";
        el.dataset.animHidden = "0";
        el.style.display = "";
        if (wasHidden) playEntranceAnim(el, this.animPlan.groupOfSpid.get(spid));
      });
    }
    this.applyAnimVisibility();
  }

  private applyAnimVisibility(): void {
    const shown = new Set<string>();
    for (let i = 0; i < this.revealedSteps; i++) for (const id of this.animPlan.steps[i] ?? []) shown.add(id);
    const allEntrance = new Set<string>();
    for (const s of this.animPlan.steps) for (const id of s) allEntrance.add(id);

    for (const el of Array.from(this.paper.children) as HTMLElement[]) {
      const sid = el.dataset.sid;
      if (!sid || !allEntrance.has(sid)) continue;
      // 只要匹配到任意一个 sid（注意组内合并形状 id 可能重复，只精确匹配 DOM 自身 sid）
      if (shown.has(sid)) {
        el.dataset.animHidden = "0";
        el.style.display = "";
      } else {
        el.dataset.animHidden = "1";
        el.style.display = "none";
      }
    }
  }

  destroy(): void {
    this.paper.replaceChildren();
    this.el.remove();
    void this.currentSlide;
  }
}

/** 入场动画近似（presetClass=1，按 presetId 常见区间映射淡入 / 飞入 / 擦除 / 缩放）。 */
function playEntranceAnim(el: HTMLElement, group?: SlidesAnimGroup): void {
  el.classList.remove("stg-anim-fade", "stg-anim-fly", "stg-anim-zoom", "stg-anim-wipe");
  void el.offsetWidth;
  const presetId = group?.targets.find((t) => t.presetClass === 1 || t.presetClass === undefined)?.presetId ?? 10;
  if (presetId === 1) return; // 出现：直接显示
  if (presetId === 2 || (presetId >= 4 && presetId <= 9)) el.classList.add("stg-anim-fly");
  else if (presetId === 23 || presetId === 24 || presetId === 53) el.classList.add("stg-anim-zoom");
  else if (presetId === 3 || presetId === 21 || presetId === 22) el.classList.add("stg-anim-wipe");
  else el.classList.add("stg-anim-fade");
}
