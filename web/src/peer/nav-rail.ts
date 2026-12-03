import { tr } from "../i18n/index.ts";
import { h } from "./dom.ts";
import { ic } from "./icons.ts";

export interface NavItem<T extends string = string> {
  id: T;
  icon: string;
  label: string;
  color: string;
}

/**
 * 左栏 / 底部导航的按钮：两处只有「要不要 title 与文字标签」的差别，
 * 合成一份，页面壳里只剩一行转调（顺带把 `main.ts` 的行数压回预算）。
 */
export function paintNav<T extends string>(
  el: HTMLElement,
  pages: readonly NavItem<T>[],
  current: T,
  go: (id: T) => void,
  mode: "rail" | "mob",
): void {
  el.replaceChildren();
  for (const p of pages) {
    const b = h("button", current === p.id ? "on" : "");
    b.type = "button";
    b.style.setProperty("--c", p.color);
    b.addEventListener("click", () => go(p.id));
    if (mode === "rail") {
      b.title = tr(p.label);
      b.setAttribute("aria-label", tr(p.label));
      b.append(ic(p.icon), h("span", "tag", tr(p.label)));
    } else {
      b.append(ic(p.icon), h("span", "", tr(p.label)));
    }
    el.append(b);
  }
}
