/**
 * 浮窗拖拽的共用骨架（终端与表格浮窗共用）：按住 → 捕获指针 → 按指针位移算几何 → 松手存盘。
 *
 * 坐标全是「布局 px」：`#app` 上的 zoom 会同时缩放指针位移和 rect，所以统一除以 scale。
 */

export interface FloatBox {
  l: number;
  t: number;
  w: number;
  h: number;
}

export interface FloatView {
  vw: number;
  vh: number;
}

export interface FloatDragOpts {
  scale: () => number;
  /** 可用高度要扣掉的东西（终端下方那条 tab）；表格浮窗传 0。 */
  inset: () => number;
  save: (dock: HTMLElement) => void;
  /**
   * 拖动开始时要不要把「CSS 居中」改成 left/top 钉住。浮窗（终端 / 表格 / 幻灯片）要：它们能拖走，
   * `measureFloat` 量到的值就是之后要写回去的值。窗口不要（`false`）：位置由 `dialoggeom.ts` 自己
   * 按遮罩换算后写（D536）。
   */
  pin?: boolean;
  /**
   * `kind: "move"` 时，按在这些东西上**不算拖走**（按钮永远算）。窗口的顶栏要传：
   * 搜索框 / 页签 / 链接按下去是它们自己的事。
   */
  ignore?: string;
}

export function clampNum(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(Math.max(n, min), max);
}

export function measureFloat(dock: HTMLElement, scale: number): FloatBox {
  const r = dock.getBoundingClientRect();
  return { l: r.left / scale, t: r.top / scale, w: r.width / scale, h: r.height / scale };
}

/** 把「CSS 居中」改成 left/top 钉住，并 clamp 在可视区内。 */
export function pinFloat(dock: HTMLElement, box: FloatBox, scale: number, inset: number): FloatBox {
  const vw = window.innerWidth / scale;
  const vh = window.innerHeight / scale - inset;
  const l = clampNum(box.l, 0, Math.max(0, vw - box.w));
  const t = clampNum(box.t, 0, Math.max(0, vh - box.h));
  dock.classList.add("pinned");
  dock.style.left = `${l}px`;
  dock.style.top = `${t}px`;
  dock.style.bottom = "auto";
  dock.style.transform = "none";
  return { l, t, w: box.w, h: box.h };
}

/**
 * 按在按钮 / 顶栏里那些「自己的控件」上时，这一下是它们的，不是拖走。
 *
 * 判据用 `Element` 而不是 `HTMLElement`：按钮里那颗图标是手绘 SVG，按在笔画上 `ev.target`
 * 是 `<path>`（SVGElement）—— 判成「不是控件」就会走拖动分支，`preventDefault()` 把随后的
 * click 一起吃掉（内网通选文件浮层的 × 因此关不掉，D530 回归）。
 */
function pressIsControl(target: EventTarget | null, ignore?: string): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(ignore === undefined ? "button" : `button, ${ignore}`) !== null;
}

export function dragFloat(
  handle: HTMLElement,
  dock: HTMLElement,
  kind: "move" | "size" | "grip",
  step: (box: FloatBox, dx: number, dy: number, view: FloatView) => void,
  opts: FloatDragOpts,
): void {
  handle.onpointerdown = (ev) => {
    if (ev.button !== 0) return;
    // 标题栏里的按钮要能点，只有空白处才是「拖走」。
    if (kind === "move" && pressIsControl(ev.target, opts.ignore)) return;
    ev.preventDefault();
    // 入场动画（mac-window-in：`translate 0 -26px` + `scale .94`、`.sheet` 的 sheet-up）没演完时，rect 的
    // 宽高和位置都被 transform 改过；拿它当起点，松手后动画一结束窗口就会跳一下。按在抓手上的第一件事
    // 就是把它演完，之后 rect 与布局尺寸一致，位置也不用再猜。
    // 只收拾「演得完的入场动画」：
    // - 无限循环的没有终点，`finish()` 抛 InvalidStateError（playbackRate 归零也一样，见下）；
    // - 主题切换那类过渡（CSSTransition）一路跑到终态会闪，跳过 —— 它们动的是颜色，不影响 rect。
    // 剩下的一旦抛（`finish()` 在无限循环、playbackRate === 0 时都会抛 InvalidStateError），
    // 吞掉继续拖：宁可起点差几个 px，也别把整次拖拽断在 pointerdown 里。
    for (const anim of dock.getAnimations()) {
      if (anim instanceof CSSTransition) continue;
      const end = anim.effect?.getComputedTiming().endTime;
      if (typeof end !== "number" || !Number.isFinite(end)) continue;
      try {
        anim.finish();
      } catch {
        /* 演不完（playbackRate 归零 / 外部暂停）就让它继续跑 */
      }
    }
    const s = opts.scale();
    const start: FloatBox = measureFloat(dock, s);
    const box = opts.pin === false ? start : pinFloat(dock, start, s, opts.inset());
    const x0 = ev.clientX;
    const y0 = ev.clientY;
    const view = { vw: window.innerWidth / s, vh: window.innerHeight / s - opts.inset() };
    handle.setPointerCapture(ev.pointerId);
    handle.classList.add("dragging");
    const cls = kind === "move" ? "win-dragging" : "win-resizing";
    // D465：抽屉的抓手只能左右拉，拖的全程（包括指针滑出那 12px 之后）都得是左右箭头。
    const xCls = kind === "size" && handle.classList.contains("win-grip-x") ? "win-resizing-x" : "";
    document.body.classList.add(cls);
    if (xCls) document.body.classList.add(xCls);
    const move = (e: PointerEvent) => step(box, (e.clientX - x0) / s, (e.clientY - y0) / s, view);
    const done = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", done);
      handle.removeEventListener("pointercancel", done);
      handle.classList.remove("dragging");
      document.body.classList.remove(cls);
      if (xCls) document.body.classList.remove(xCls);
      opts.save(dock);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", done);
    handle.addEventListener("pointercancel", done);
  };
}
