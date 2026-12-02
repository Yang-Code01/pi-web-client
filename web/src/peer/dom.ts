import { ic } from "./icons.ts";

/**
 * 页面里最常用的三颗 DOM 小工具。
 *
 * 从 `main.ts` 搬出来的（D498 的行数棘轮）：编辑态、消息操作那几块新模块都要用它们，
 * 而 `main.ts` 只能变小 —— 搬出来比在那边复制一份更省事，也不会有两份不同步的 `h`。
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

export function iconBtn(name: string, title: string, act: (ev: MouseEvent) => void): HTMLButtonElement {
  const b = h("button", "icon-btn");
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.append(ic(name));
  b.addEventListener("click", act);
  return b;
}

/** 卡片里那一排小号文字动作（预览 / 下载 / 打开所在位置…）：不冒泡给卡片本身。 */
export function actBtn(label: string, run: () => void): HTMLButtonElement {
  const b = h("button", "act", label);
  b.type = "button";
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    run();
  });
  return b;
}
