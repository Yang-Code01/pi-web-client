/**
 * 左右栏折叠开关：图标、`aria-pressed` 与 `title` 一起跟着折叠状态走。
 * 放在这里集中处理两条侧栏开关，避免与界面形状类的观察器混在 `view-shape.ts`。
 */
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";

/** 侧栏开关：一颗「带侧栏的窗口」，折叠与否看 aria-pressed 与 title。 */
export function setToggle(btn: HTMLElement, collapsed: boolean, label: string): void {
  // 一颗「带侧栏的窗口」：右栏那颗由 CSS 镜像（`.side-toggle[data-side="right"] .ico`），
  // 于是两边各指着自己要收的那一侧。折叠与否看 aria-pressed 与 title，不再靠箭头翻方向。
  if (!btn.firstElementChild) btn.append(icon("sidebar", { size: 15 }));
  btn.title = collapsed ? tr("展开{p1}", { p1: label }) : tr("收起{p1}", { p1: label });
  btn.setAttribute("aria-pressed", String(collapsed));
}

/** 顶栏左右两颗侧栏开关：会话栏折叠状态 + 待办队列折叠状态。 */
export function syncSideToggles(
  left: HTMLElement,
  right: HTMLElement,
  collapsed: { sessions: boolean; queue: boolean },
): void {
  setToggle(left, collapsed.sessions, tr("会话列表"));
  setToggle(right, collapsed.queue, tr("待办队列"));
}
