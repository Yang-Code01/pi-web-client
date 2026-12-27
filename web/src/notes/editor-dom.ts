/** 轻量 DOM 构造 helper：供编辑器独立模块使用，避免引入 `chat.ts` 触发 CSS 副作用（如 esbuild 单包浏览器测试）。 */
export function makeEl<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

/** 事件目标是否在给出的浮层/正文范围之外（菜单、浮动条「点外部收起」共用）。 */
export function isOutsideNodes(
  target: EventTarget | null,
  nodes: readonly (HTMLElement | null | undefined)[],
): boolean {
  if (!(target instanceof Node)) return false;
  return !nodes.some((n) => n?.contains(target));
}
