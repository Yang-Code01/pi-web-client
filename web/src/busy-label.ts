/**
 * 市场里忙碌按钮的统一画法：文字前放 `.act-spin`（styles.css 的 `.ext-host .act-spin`），
 * 再带上 `aria-busy`。md 按钮与原生 `.btn` 都能用同一套。
 */
import { createEl as el } from "./chat.ts";

/** 按钮内容：忙碌时是「转圈 + 文字」，空闲时只有文字。 */
export function busyNodes(label: string, busy: boolean): (Node | string)[] {
  return busy ? [el("span", "act-spin"), el("span", "", label)] : [label];
}

/** 重写按钮内容并切换 aria-busy（原生按钮与 md 按钮通用）。 */
export function paintBusyButton(btn: HTMLElement, label: string, busy: boolean): void {
  btn.replaceChildren(...busyNodes(label, busy));
  if (busy) btn.setAttribute("aria-busy", "true");
  else btn.removeAttribute("aria-busy");
}
