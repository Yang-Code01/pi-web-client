/**
 * 路径行的面包屑（Q-014 / D163）：每段可点跳回那一层，长路径横向滚到尾巴。
 *
 * 从 `dirpicker.ts` 拆出来（D498 行数棘轮），并在这里认识 `wsl://`：
 * 「此电脑 / <发行版> / Linux 目录段…」，悬停虚拟路径的每段显示完整的 `wsl://` 地址。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";

const WSL_RE = /^wsl:\/\/([^/]+)(\/.*)?$/i;

export interface DirCrumbs {
  host: HTMLElement;
  paint(path: string): void;
}

export function mountDirCrumbs(onGo: (target: string) => void): DirCrumbs {
  const where = el("div", "dir-path");
  const crumb = (label: string, target: string, root = false, exactTitle = false): HTMLElement => {
    const button = el("button", root ? "crumb root" : "crumb", label);
    button.title = target && !exactTitle ? tr("跳到 {p1}", { p1: target }) : target || tr("此电脑");
    button.onclick = () => onGo(target);
    return button;
  };
  /**
   * 面包屑只占一行：长路径（`此电脑 / var / folders / … / 项目`）以前会折成三行，把工具条顶成三层；
   * 现在横向滚到尾巴（当前目录就在眼前），哪一侧还藏着内容就在那一侧渐隐。
   */
  const fitCrumbs = (): void => {
    const hidden = where.scrollWidth - where.clientWidth;
    // 左边藏了字（滚到尾巴后总有）：一层渐隐，别让人以为路径从「42z4…」开始。
    where.classList.toggle("cut", where.scrollLeft > 2);
    // 右边还藏着：同理再补一层（分页 / 长路径时才有）。
    where.classList.toggle("cut-end", hidden - where.scrollLeft > 2);
  };
  where.onscroll = () => fitCrumbs();
  const paint = (current: string): void => {
    where.replaceChildren();
    where.append(crumb(tr("此电脑"), "", true));
    if (!current) return;
    const wsl = WSL_RE.exec(current);
    if (wsl) {
      paintWsl(wsl[1], (wsl[2] ?? "").split("/").filter(Boolean));
    } else {
      paintPath(current);
    }
    // 画完才知道有没有溢出：滚到尾巴，再决定左边要不要渐隐。
    requestAnimationFrame(() => {
      if (!where.isConnected) return;
      where.scrollLeft = where.scrollWidth;
      fitCrumbs();
    });
  };

  const paintWsl = (encoded: string, segments: string[]): void => {
    let distro = encoded;
    try {
      distro = decodeURIComponent(encoded);
    } catch {
      /* 坏编码按原样显示 */
    }
    // 只有「此电脑」是 root 段；发行版名是 WSL 虚拟路径的第一段，标题直接给完整虚拟路径。
    where.append(el("span", "crumb-sep", "/"), crumb(distro, `wsl://${encoded}/`, false, true));
    let acc = "";
    for (const part of segments) {
      acc += `/${part}`;
      where.append(el("span", "crumb-sep", "/"), crumb(part, `wsl://${encoded}${acc}`, false, true));
    }
  };

  const paintPath = (current: string): void => {
    const sep = current.includes("\\") ? "\\" : "/";
    const parts = current.split(sep).filter((part) => part !== "");
    let acc = "";
    for (const part of parts) {
      const drive = part.endsWith(":");
      if (acc === "") acc = drive ? part : `${sep}${part}`;
      else acc = `${acc}${sep}${part}`;
      // D163: 盘符那一段的目标得带上分隔符。`F:` 是**盘符相对路径**，桥端按它自己的 cwd 解析
      // （盘符正好是 cwd 那个盘时，点一下就落回仓库目录 —— 看着像没反应）。显示仍然只写 `F:`。
      where.append(el("span", "crumb-sep", sep), crumb(part, drive ? `${acc}${sep}` : acc, drive));
    }
  };

  return { host: where, paint };
}
