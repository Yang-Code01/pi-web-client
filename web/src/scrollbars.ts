/**
 * 滚动条「正在滚动」标记（D529，配方在 `mac-base.css` 第 3 节 / `docs/UI-STYLE.md` §8.7）。
 *
 * 为什么需要 JS：`::-webkit-scrollbar-thumb` 只有 `:hover` / `:active` 两个状态，
 * 既没有「元素正在滚」的伪类，也不吃 `transition`。macOS 的「滚起来浮出、停手就沉下去」
 * 在这一套伪元素里只能由 JS 打一个属性标记来实现 —— 属性一变，那 8px 的滑块当场换色，
 * 顺带也是它唯一能做的动效（伪元素不能过渡，别在这上面浪费时间去调 duration）。
 *
 * 全站只挂一个监听：`scroll` 不冒泡，所以挂捕获阶段。容器的增删不用管，
 * 定时器存在 `WeakMap` 里，元素被移除后自然回收。
 */

/** 停手多久收回静止态。短了像在闪，长了滚动条会赖在内容上。 */
export const SCROLL_IDLE_MS = 1000;

/**
 * 装上「滚动时亮起」的标记，返回卸载函数。
 * 在 `main.ts`（主界面）与 `peer/main.ts`（内网通）各调一次 —— 两份文档都加载 `mac-base.css`。
 */
export function installScrollbars(): () => void {
  const timers = new WeakMap<Element, number>();

  const settle = (el: Element): void => {
    timers.delete(el);
    el.removeAttribute("data-scrolling");
  };

  const onScroll = (ev: Event): void => {
    // 视口自己滚的时候 `ev.target` 是 `document`，不是元素。
    const el = ev.target instanceof Element ? ev.target : document.scrollingElement;
    if (!el) return;
    // 已经在滚动中：只把收尾时间往后推，不重复写属性（避免每帧一次样式失效）。
    const pending = timers.get(el);
    if (pending === undefined) el.setAttribute("data-scrolling", "");
    else clearTimeout(pending);
    timers.set(
      el,
      window.setTimeout(() => settle(el), SCROLL_IDLE_MS),
    );
  };

  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => document.removeEventListener("scroll", onScroll, { capture: true });
}
