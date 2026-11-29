/**
 * 手机上的根高度（D460）。
 *
 * 软键盘**不改布局视口**：iOS Safari 只把 visual viewport 缩小，`height: 100%` 的壳照旧按整屏排，
 * 输入框被压在键盘下面 —— 聊天页最致命的那次错位。Android Chrome 默认 `resizes-visual` 也一样。
 *
 * 做法：把 visual viewport 的高度写进 `--app-h`，CSS 里 `body { height: var(--app-h, 100%) }`，
 * `#app { height: 100% }` 跟着它缩，消息区自己滚、输入框停在键盘上沿。
 *
 * 写的是**视觉 px**、不除 `--ui-scale`：`body` 在 `#app` 的 `zoom` 之外，而 `#app` 的百分比高度
 * 本来就是按缩放算的（D123 是同一族坑的另一头 —— 那里是 `vh` 不认 zoom，这里我们根本不用 `vh`）。
 *
 * 捏合放大时 `visualViewport.height` 也会变小，但那是用户想看细节、不是键盘：`scale > 1` 时退回
 * 布局视口高度，别跟着把整个页面缩没。`data-keyboard` 只在这两种情况下都为假时才置 true，
 * 给 CSS 一个「键盘开着，把底栏让出来」的信号（`styles.css` 的 compact 段）。
 */

/** 键盘判定阈值：iOS 最矮的键盘也高过 200px，折叠工具栏只有 40–90px，150 够分。 */
const KEYBOARD_MIN_PX = 150;

export function installAppHeight(): void {
  const root = document.documentElement;
  const vv = window.visualViewport;
  if (!vv) return;
  let frame = 0;
  const apply = (): void => {
    frame = 0;
    // 捏合放大时 vv 变小但布局视口没变 —— 那不是键盘，保持整屏。
    const pinched = vv.scale > 1.01;
    const h = pinched ? window.innerHeight : vv.height;
    root.style.setProperty("--app-h", `${Math.round(h)}px`);
    const keyboard = !pinched && window.innerHeight - vv.height > KEYBOARD_MIN_PX;
    if (root.dataset.keyboard !== String(keyboard)) root.dataset.keyboard = String(keyboard);
  };
  const queue = (): void => {
    if (!frame) frame = requestAnimationFrame(apply);
  };
  // resize 是键盘起来 / 收起与旋转；scroll 是键盘弹出时 iOS 顺手把可视区往上推的那次平移。
  vv.addEventListener("resize", queue);
  vv.addEventListener("scroll", queue);
  window.addEventListener("orientationchange", queue);
  apply();
}
