/**
 * 界面形状类维护：窗口/侧栏形状、更新条、队列空态等不用 CSS `:has()` 判，改由这里的 MutationObserver
 * 按 DOM 变动挂常驻类（见 docs/UI-STYLE.md §7 与 styles.css 的 `.chat-pane.has-*`）。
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

function syncTopbar(topbar: HTMLElement): void {
  const chip = topbar.querySelector<HTMLElement>(".now-chip");
  topbar.classList.toggle("has-now-chip", Boolean(chip && !chip.hidden));
}

function syncChat(pane: HTMLElement, composer: HTMLElement | null): void {
  const empty = Boolean(composer?.querySelector(":scope > .chat-empty"));
  const reclaim = Boolean(pane.querySelector(":scope > .session-reclaim:not([hidden])"));
  const handoff = Boolean(pane.querySelector(":scope > .handoff-banner:not([hidden])"));
  pane.classList.toggle("has-empty", empty);
  pane.classList.toggle("has-reclaim", reclaim);
  pane.classList.toggle("has-handoff", handoff);
  composer?.classList.toggle("has-chat-empty", empty);
}

export function installViewShapeSync(): void {
  const topbar = document.querySelector<HTMLElement>(".topbar");
  if (topbar) {
    const sync = () => syncTopbar(topbar);
    sync();
    new MutationObserver(sync).observe(topbar, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
  }
  const pane = document.querySelector<HTMLElement>(".chat-pane");
  if (pane) {
    const composer = pane.querySelector<HTMLElement>(":scope > .composer");
    const sync = () => syncChat(pane, composer);
    sync();
    new MutationObserver(sync).observe(pane, { childList: true });
    new MutationObserver(sync).observe(pane, { attributes: true, attributeFilter: ["hidden"], subtree: true });
    if (composer) new MutationObserver(sync).observe(composer, { childList: true });
  }
  const syncBody = () =>
    document.body.classList.toggle("has-update-bar", Boolean(document.body.querySelector(":scope > .update-bar")));
  syncBody();
  new MutationObserver(syncBody).observe(document.body, { childList: true });
  const queue = document.querySelector<HTMLElement>('.pane[data-region="queue"] > .queue');
  if (queue) {
    const sync = () => queue.classList.toggle("has-wx-dock", Boolean(queue.querySelector(":scope > .wx-dock-btn")));
    sync();
    new MutationObserver(sync).observe(queue, { childList: true });
  }
}
