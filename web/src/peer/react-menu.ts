/**
 * 回应菜单那一条：快捷回应 8 格 + 末尾的「更多」，以及点「更多」弹出来的整块表情面板（D549）。
 *
 * 从 `main.ts` 搬出来的（D498 的行数棘轮：那个文件只许变小）。这里只管画与落位：
 * 谁是我、我回应过什么、切换回应怎么发，都由宿主（`main.ts`）给。
 *
 * 类型参数 `E` / `T` 就是那边的 `Entry` / `Thread` —— 模块不 import 页面的状态类型，
 * 只认「能从一条消息里读出我已回应的表情」与「切换回应」两件事。
 */
import { tr } from "../i18n/index.ts";
import { placeMenu } from "../menuplace.ts";
import { h } from "./dom.ts";
import { emojiPanel } from "./emoji.ts";
import { ic } from "./icons.ts";
import { readReactRecent } from "./react-recent.ts";

export interface ReactMenuHost<E, T> {
  /** `#layer`：整块表情面板挂这里（它在 `#app` 之外，没有 zoom，坐标直接用视觉 px）。 */
  layer: HTMLElement;
  /** 我在这条消息上已经加了的回应。 */
  mine: (e: E) => string[];
  /** 固定那 8 个（`QUICK_REACTIONS`）：快捷条永远是这个顺序，不跟使用习惯变。 */
  defaults: string[];
  /** 关掉最上面那层：菜单、表情面板。 */
  closeLayer: () => void;
  /** 切换一条回应（同一颗再点一次就是取消）。 */
  react: (e: E, t: T, emoji: string) => void;
}

/**
 * 菜单最上面那一排：**固定的 8 个**（`host.defaults`），末尾一颗「更多」。
 *
 * 为什么不按「最近用过的」排：展开的面板里本来就有「常用」那一组，快捷条再跟习惯变，顺序就一天一个样；
 * 固定下来才能「闭着眼点第三颗」。已回应的那几颗带底色，再点就是取消。
 *
 * 点「更多」时**先量锚点再关菜单**：关掉之后那颗按钮已经不在 DOM 里了，量不到位置。
 */
export function reactStrip<E, T>(e: E, t: T, host: ReactMenuHost<E, T>): HTMLElement {
  const strip = h("div", "rstrip");
  const mine = host.mine(e);
  for (const emoji of host.defaults) {
    const b = h("button", "", emoji);
    b.type = "button";
    b.title = tr("回应 {p1}", { p1: emoji });
    if (mine.includes(emoji)) b.classList.add("on");
    b.addEventListener("click", () => {
      host.closeLayer();
      host.react(e, t, emoji);
    });
    strip.append(b);
  }
  const more = h("button", "rstrip-more");
  more.type = "button";
  more.title = tr("更多表情");
  more.setAttribute("aria-label", tr("更多表情"));
  more.append(ic("smile"));
  more.addEventListener("click", () => {
    const anchor = more.getBoundingClientRect();
    host.closeLayer();
    openReactPanel(anchor, e, t, host);
  });
  strip.append(h("span", "rstrip-sep"), more);
  return strip;
}

/**
 * 整块表情面板：复用输入区那块（`emojiPanel` 的回应模式），挂在 `#layer` 上按 `placeMenu`
 * 贴着「更多」那颗按钮落位。回应模式没有「我的表情」页签、已回应的格子带底色；
 * 选完就关面板并立刻切换回应。
 */
export function openReactPanel<E, T>(anchor: DOMRect, e: E, t: T, host: ReactMenuHost<E, T>): void {
  const scrim = h("div", "scrim");
  scrim.addEventListener("click", host.closeLayer);
  const panel = emojiPanel({
    onEmoji: (emoji) => {
      host.closeLayer();
      host.react(e, t, emoji);
    },
    close: host.closeLayer,
    react: { mine: host.mine(e), recent: readReactRecent(window.localStorage) },
  });
  panel.classList.add("ep-layer");
  host.layer.append(scrim, panel);
  const size = { w: panel.offsetWidth, h: panel.offsetHeight };
  const at = placeMenu(anchor, size, { w: window.innerWidth, h: window.innerHeight }, { gap: 8 });
  panel.style.left = `${at.left}px`;
  panel.style.top = `${at.top}px`;
  // 矮窗口 / 字号拉大时面板会比一侧空间高：封顶到那一侧，体内自己滚，底栏不许被挤掉。
  if (at.maxHeight < size.h) panel.style.height = `${at.maxHeight}px`;
}
