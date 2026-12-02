/**
 * ＋ 的 shell 菜单（#23 / D68）：本机有几种 shell 就列几个（PowerShell 7 / Windows PowerShell /
 * Git Bash / cmd，或 `$SHELL` / zsh / bash），点一个就在当前会话目录里开一台。
 *
 * 从 `term-dock.ts` 搬出来（D501）：那份文件已经贴着 800 行上限。落位、Esc、点外面关掉这些
 * 都在 `term-menu.ts`，跟卡片右键菜单同一套。
 */
import { closeAnchorMenu, openAnchorMenu } from "./term-menu.ts";

export interface ShellChoice {
  id: string;
  label: string;
}

/**
 * 在 `anchor` 上开 / 关菜单。只有一种 shell 时不开菜单，直接把 `pick()` 叫回去（＝再来一台），
 * 这样常见机器上点一下就够了。
 */
export function openShellMenu(anchor: HTMLElement, shells: ShellChoice[], pick: (shell?: string) => void): void {
  if (closeAnchorMenu("shell")) return;
  if (shells.length < 2) {
    pick();
    return;
  }
  openAnchorMenu({
    anchor,
    kind: "shell",
    cls: "term-menu",
    items: shells.map((sh) => ({ label: sh.label, run: () => pick(sh.id) })),
  });
}
