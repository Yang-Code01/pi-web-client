/**
 * 界面形状类维护：更新条、队列空态、会话区横幅等不用 CSS `:has()` 判，改由这里的 MutationObserver
 * 按 DOM 变动挂常驻类（见 docs/UI-STYLE.md §7 与 styles.css 的 `.chat-pane.has-*`）。
 * 根元素由 app.ts 传入，不在这里重新猜模板选择器；组件内部随状态增减的节点才在各自容器里查。
 */

function syncTopbar(topbar: HTMLElement): void {
  const chip = topbar.querySelector<HTMLElement>(".now-chip");
  topbar.classList.toggle("has-now-chip", Boolean(chip && !chip.hidden));
}

function syncChat(pane: HTMLElement, composer: HTMLElement): void {
  const empty = Boolean(composer.querySelector(":scope > .chat-empty"));
  const reclaim = Boolean(pane.querySelector(":scope > .session-reclaim:not([hidden])"));
  const handoff = Boolean(pane.querySelector(":scope > .handoff-banner:not([hidden])"));
  pane.classList.toggle("has-empty", empty);
  pane.classList.toggle("has-reclaim", reclaim);
  pane.classList.toggle("has-handoff", handoff);
  composer.classList.toggle("has-chat-empty", empty);
}

export function installViewShapeSync(
  topbar: HTMLElement,
  pane: HTMLElement,
  composer: HTMLElement,
  queue: HTMLElement,
): void {
  const syncTop = () => syncTopbar(topbar);
  syncTop();
  new MutationObserver(syncTop).observe(topbar, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["hidden"],
  });
  const syncChatPane = () => syncChat(pane, composer);
  syncChatPane();
  new MutationObserver(syncChatPane).observe(pane, { childList: true });
  new MutationObserver(syncChatPane).observe(pane, {
    attributes: true,
    attributeFilter: ["hidden"],
    subtree: true,
  });
  new MutationObserver(syncChatPane).observe(composer, { childList: true });
  const syncBody = () =>
    document.body.classList.toggle("has-update-bar", Boolean(document.body.querySelector(":scope > .update-bar")));
  syncBody();
  new MutationObserver(syncBody).observe(document.body, { childList: true });
  const syncQueue = () => queue.classList.toggle("has-wx-dock", Boolean(queue.querySelector(":scope > .wx-dock-btn")));
  syncQueue();
  new MutationObserver(syncQueue).observe(queue, { childList: true });
}
