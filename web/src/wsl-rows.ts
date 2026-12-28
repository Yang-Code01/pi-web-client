/**
 * 「此电脑」页盘符下方的「WSL 发行版」分组（#1165）：一组标题行 + 每个发行版一行。
 *
 * 发行版行只有名字（不画容量条：经 UNC 的 statfs 返回的是宿主磁盘大小，显示出来是假数）。
 * 点一行进入该发行版的根目录（虚拟路径 `wsl://<发行版>/`）。
 */
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import { formatWslPath } from "../../bridge/src/wsl-path.ts";

export interface WslGroupOpts {
  table: boolean;
  cols: number;
  distros: string[];
  onOpen: (target: string) => void;
}

/** 把分组标题与发行版行追加到列表（表格版包成整行 tr>td，列表版直接追加）。 */
export function appendWslGroup(host: HTMLElement, opts: WslGroupOpts): void {
  const head = el("div", "grp-head");
  head.append(el("span", "", tr("WSL 发行版")), el("span", "grp-hint", tr("已过滤 docker-*")));
  appendLine(host, opts, head);
  for (const distro of opts.distros) {
    const target = formatWslPath(distro, "/");
    const row = el("button", "model-row wsl-row");
    row.type = "button";
    row.title = target;
    const badge = el("span", "ico wsl");
    badge.append(icon("wsl", { size: 16 }));
    row.append(badge, el("span", "nm", distro), el("span", "sub", tr("Linux 文件系统")));
    row.onclick = () => opts.onOpen(target);
    appendLine(host, opts, row);
  }
}

function appendLine(host: HTMLElement, opts: WslGroupOpts, node: HTMLElement): void {
  if (!opts.table) {
    host.append(node);
    return;
  }
  const line = el("tr", "wsl-tr");
  const cell = el("td", "fc-volcell");
  cell.colSpan = opts.cols;
  cell.append(node);
  line.append(cell);
  host.append(line);
}
