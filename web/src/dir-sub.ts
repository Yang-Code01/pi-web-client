/**
 * 「包含子目录」递归检索开关（#499 / #1166）。
 *
 * WSL 目录（`wsl://`）下整棵 Linux 目录树经 9P 递归太贵：前端隐藏并禁用这颗复选框、请求里也不带
 * `sub=1`；桥端对 `wsl://` 路径同样忽略 `sub`。记忆本身（`pi.web.dirs.sub`）不动，回到普通目录照旧。
 */
import { createEl as el } from "./chat.ts";
import { isWslPath } from "./paths.ts";
import { loadSubSearch, saveSubSearch } from "./dirsort.ts";
import { tr } from "./i18n/index.ts";

export interface DirSubToggle {
  /** 挂进筛选行的 `<label>`。 */
  node: HTMLElement;
  /** 这次请求该不该带 `sub=1`：勾着，且目标不是 WSL 目录。 */
  wants(path: string): boolean;
  /** 每次列完目录同步可用性：只挑目录的入口 / 旧桥不分页 / WSL 目录都不显示。 */
  sync(path: string, paged: boolean, listFiles: boolean): void;
}

export function mountDirSub(onChange: () => void, listFiles: boolean): DirSubToggle {
  let on = loadSubSearch();
  const box = el("input");
  box.type = "checkbox";
  box.checked = on;
  const wrap = el("label", "dir-sub");
  wrap.title = tr("连子目录一起找（跳过 node_modules、dist 这类目录）");
  wrap.append(box, el("span", "", tr("包含子目录")));
  // 只挑目录的入口（新会话弹层）里递归没有意义：桥端 sub 只找文件，勾上也不会多出一行。
  wrap.hidden = !listFiles;
  box.onchange = () => {
    on = box.checked;
    saveSubSearch(on);
    onChange();
  };
  return {
    node: wrap,
    wants: (path) => listFiles && on && !isWslPath(path),
    sync: (path, paged, files) => {
      const usable = files && paged && !isWslPath(path);
      wrap.hidden = !usable;
      box.disabled = !usable;
      // 不可用时不勾着；回到普通目录按原来的记忆恢复。
      box.checked = usable && on;
    },
  };
}
