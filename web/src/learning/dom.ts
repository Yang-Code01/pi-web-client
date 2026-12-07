/**
 * Learning 子页面自己的节点构造器。
 *
 * 为什么不 import 主站的 `chat.ts`：那个文件把半个主包挂在依赖图上，Learning 是独立的第三个入口页
 * （`learning.html`），拉进来等于把主界面整个下载一遍 —— 而「关着开关的人一个字节都不多」正是这个
 * 功能的前提（#864）。所以这里只留最短的那一条。
 */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

/** 普通按钮：一律 `type="button"`，免得被塞进 form 里就变提交。 */
export function button(text: string, cls = "ln-btn"): HTMLButtonElement {
  const node = el("button", cls, text);
  node.type = "button";
  return node;
}

/** 跳过去的那一块闪一下，让人知道「到的是这儿」（只改背景，不位移；样式是 `topic.css` 的 `.flash`）。 */
export function flash(node: HTMLElement): void {
  node.classList.add("flash");
  window.setTimeout(() => node.classList.remove("flash"), 900);
}
