/**
 * 消息列（`.stream`）的「贴底」判定与守卫。
 *
 * 整段重画会把 `.stream` 换成新节点，所以「是否贴底」不能只看上一轮渲染留下的旧值：
 * 用户滚上去之后，懒加载图片的 `load` 回调如果还读到旧的 `true`，就会把 `scrollTop`
 * 设回 `scrollHeight` —— 人正翻着历史被直接弹回最底下。
 */

/** 贴底判定的容差（px）：离底比这更远就算在翻历史。 */
const STICK_SLACK = 32;

/** 消息列是不是还贴着底。 */
export function atStreamBottom(el: HTMLElement): boolean {
  return el.scrollTop + el.clientHeight >= el.scrollHeight - STICK_SLACK;
}

/**
 * 跟着 `.stream` 的滚动通知状态：滚上去了给 `false`，回到底部给 `true`。
 * 只认还在文档里的节点（被换下来的旧节点布局塌缩时也会发 scrollTop=0 的 scroll）。
 */
export function watchStreamBottom(el: HTMLElement, onChange: (atBottom: boolean) => void): void {
  el.addEventListener(
    "scroll",
    () => {
      if (el.isConnected) onChange(atStreamBottom(el));
    },
    { passive: true },
  );
}

/** 图片加载完会把列表顶高：只要人还贴着底就重新钉住（翻历史时不打扰）。 */
export function repinStreamBottom(mainEl: HTMLElement, stickBottom: boolean): void {
  if (!stickBottom) return;
  const stream = mainEl.querySelector<HTMLElement>(".stream");
  if (stream) stream.scrollTop = stream.scrollHeight;
}
