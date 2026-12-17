/**
 * 台前调度缩略条的 FLIP 过渡（D593）：切会话时卡片的尺寸 / 位置变化不再用 CSS 过渡 width/height/padding
 * （每帧重排整条、还和对话窗重画抢主线程），而是布局一步到位，再用 WAAPI 只动 `translate` / `scale`
 * 两个独立变换属性 —— 它们在合成线程上跑，主线程忙着渲染新会话时动效也不掉帧。
 */

/** 记下来的「变化之前」：卡片的视觉外框（含正在跑的动画，打断时能接着走）。 */
export type FlipFirst = Map<HTMLElement, DOMRect>;

const running = new WeakMap<HTMLElement, Animation>();

function reducedMotion(): boolean {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/** 改 DOM 之前调用：量一遍现有卡片的外框。 */
export function flipFirst(els: Iterable<HTMLElement>): FlipFirst {
  const first: FlipFirst = new Map();
  if (reducedMotion()) return first;
  for (const e of els) {
    if (!e.isConnected) continue;
    const r = e.getBoundingClientRect();
    if (r.width && r.height) first.set(e, r);
  }
  return first;
}

/** 视觉 px → 布局 px：`#app` 上有 zoom，量到的是视觉 px，写进 translate 的是布局 px。 */
function zoomOf(ref: HTMLElement): number {
  const w = ref.offsetWidth;
  return w > 0 ? ref.getBoundingClientRect().width / w || 1 : 1;
}

/** 时长与曲线跟主题 token 走（`--dur-spring` / `--mac-ease`），不在脚本里另挑一条。 */
function timing(): KeyframeAnimationOptions {
  const cs = getComputedStyle(document.documentElement);
  const dur = parseFloat(cs.getPropertyValue("--dur-spring")) || 250;
  const ease = cs.getPropertyValue("--mac-ease").trim();
  return { duration: dur, easing: ease || "ease-out" };
}

/** 改完 DOM 之后调用：把每张还在的卡片从旧外框补间到新外框（变换原点是左侧中点，与 CSS 一致）。 */
export function flipPlay(first: FlipFirst, ref: HTMLElement): void {
  if (!first.size) return;
  // 先停掉上一轮还没走完的补间，再量新外框；旧外框已经在 flipFirst 里带着动画量过了，打断时从当前位置接着走。
  for (const e of first.keys()) running.get(e)?.cancel();
  const zoom = zoomOf(ref);
  const moves: [HTMLElement, Keyframe[]][] = [];
  for (const [e, f] of first) {
    if (!e.isConnected) continue;
    const l = e.getBoundingClientRect();
    if (!l.width || !l.height) continue;
    const sx = f.width / l.width;
    const sy = f.height / l.height;
    const dx = (f.left - l.left) / zoom;
    const dy = (f.top + f.height / 2 - (l.top + l.height / 2)) / zoom;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.005 && Math.abs(sy - 1) < 0.005) continue;
    moves.push([
      e,
      [
        { translate: `${dx}px ${dy}px`, scale: `${sx} ${sy}` },
        { translate: "0px 0px", scale: "1 1" },
      ],
    ]);
  }
  // 先全部量完再统一起动画：量与写交错会让每张卡都强制一次重排。
  const opts = moves.length ? timing() : null;
  for (const [e, frames] of moves) {
    const a = e.animate(frames, opts ?? undefined);
    running.set(e, a);
    a.onfinish = a.oncancel = () => {
      if (running.get(e) === a) running.delete(e);
    };
  }
}
