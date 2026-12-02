/**
 * ＋ 的 shell 菜单（#23 / D68）：本机有几种 shell 就列几个（PowerShell 7 / Windows PowerShell /
 * Git Bash / cmd，或 `$SHELL` / zsh / bash），点一个就在当前会话目录里开一台。
 *
 * 从 `term-dock.ts` 搬出来（D499）：那份文件已经贴着 800 行上限，菜单的落位与关掉逻辑又是
 * 自成一体的（`menuplace` + `pushEscLayer` + 点外面关掉），单独一层更好读。
 */
import { createEl as el } from "./chat.ts";
import { markSurface, pushEscLayer } from "./modal.ts";
import { stickMenu } from "./menuplace.ts";

export interface ShellChoice {
  id: string;
  label: string;
}

/**
 * 在 `anchor` 上开 / 关菜单。只有一种 shell 时不开菜单，直接把 `pick()` 叫回去（＝再来一台），
 * 这样常见机器上点一下就够了。
 */
export function openShellMenu(anchor: HTMLElement, shells: ShellChoice[], pick: (shell?: string) => void): void {
  const existing = document.querySelector(".term-menu");
  if (existing) {
    existing.remove();
    return;
  }
  if (shells.length < 2) {
    pick();
    return;
  }
  const menu = markSurface(el("div", "term-menu"), "menu");
  for (const sh of shells) {
    const item = el("button", "term-menu-item", sh.label);
    item.type = "button";
    item.onclick = () => {
      menu.remove();
      pick(sh.id);
    };
    menu.append(item);
  }
  document.body.append(menu);
  // 挂上 body 之后才量得准；落位交给全站那一份规矩（#756）：下方放得下就往下开，放不下才翻上去，
  // 两头都只剩一条缝就封顶自己滚。以前这里写死「贴着锚点往上弹」，dock 拉高一点菜单就顶出窗口，
  // 压住顶栏、上沿还被屏幕切掉。
  stickMenu(menu, anchor.getBoundingClientRect(), { gap: 6 });
  pushEscLayer({ el: menu, onEsc: () => menu.remove() });
  const away = (ev: MouseEvent) => {
    if (menu.contains(ev.target as Node) || ev.target === anchor) return;
    menu.remove();
    document.removeEventListener("mousedown", away, true);
  };
  document.addEventListener("mousedown", away, true);
}
