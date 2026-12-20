/** 轻量 DOM 构造 helper：供编辑器独立模块使用，避免引入 `chat.ts` 触发 CSS 副作用（如 esbuild 单包浏览器测试）。 */
export function makeEl<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}
