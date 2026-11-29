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
   * `measureFloat` 量到的值就是之后要写回去的值。窗口不要（`false`）：窗口不记位置，位置继续交给
   * 样式表（居中窗居中、抽屉贴底）—— 钉住会把它们冻在第一次拖动时的位置上。
   */
  pin?: boolean;
  /**
   * 起点尺寸（布局 px）。不给就取 rect（`measureFloat`）—— 带 `scale` 的入场动画还在跑时 rect 会量小
   * 一截（mac-window-in 是 `translate 0 -26px` + `scale .94`）。窗口的抓手传不吃 transform 的
   * `offsetWidth/Height`（`dialoggeom.ts` 的 `measureBox`），开场 460ms 内按下也是对的尺寸。
   * 只对 `pin: false`（不钉位置、位置交给样式表）的窗口有意义：钉住的浮窗位置也从 rect 来，
   * 再掺一份 offset 尺寸就变成两个坐标系混用，动画中途会差出那 26px。
   */
  size?: () => { w: number; h: number };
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
    if (kind === "move" && (ev.target as HTMLElement).closest("button")) return;
    ev.preventDefault();
    const s = opts.scale();
    const measured = measureFloat(dock, s);
    // 入场动画（mac-window-in）同时动 `translate 0 -26px` 和 `scale .94`：没演完时 rect 的宽高、位置都不准。
    // 宽高只有 `pin === false` 的窗口才换成不吃 transform 的 offsetWidth/Height；位置仍旧量 rect ——
    // 窗口不钉位置，rect 就是抓手此刻贴着的地方，等动画落地它自己会归位。钉住的浮窗别传 `size`
    // （见 FloatDragOpts.size）：位置来自 rect、尺寸来自 offset，是两个坐标系。
    const size = opts.pin === false ? opts.size?.() : undefined;
    const start: FloatBox = size ? { ...measured, w: size.w, h: size.h } : measured;
    const box = opts.pin === false ? start : pinFloat(dock, start, s, opts.inset());
    const x0 = ev.clientX;
    const y0 = ev.clientY;
    const view = { vw: window.innerWidth / s, vh: window.innerHeight / s - opts.inset() };
    handle.setPointerCapture(ev.pointerId);
    handle.classList.add("dragging");
    const cls = kind === "move" ? "win-dragging" : "win-resizing";
    document.body.classList.add(cls);
    const move = (e: PointerEvent) => step(box, (e.clientX - x0) / s, (e.clientY - y0) / s, view);
    const done = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", done);
      handle.removeEventListener("pointercancel", done);
      handle.classList.remove("dragging");
      document.body.classList.remove(cls);
      opts.save(dock);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", done);
    handle.addEventListener("pointercancel", done);
  };
}
