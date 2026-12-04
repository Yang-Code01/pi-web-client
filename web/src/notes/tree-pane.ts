/**
 * 记录面板第一栏：文件夹树（D529）。
 *
 * 这一栏原来画的是四个固定分区（bug / 变更 / 想法 / 杂事）。类型不是人找东西的维度 ——
 * 一多就乱，所以导航换成人自己建的树：收件箱在最上面，下面是照着记录路径推出来的项目/子组。
 * 「待处理」「AI 出错记录」「归档」「垃圾箱」是几个固定入口，跟树分开放。
 *
 * 只画 DOM，不碰状态：选中谁、点了谁都在外面（notesheet.ts），这里只负责把它摆对。
 */
import { createEl as el } from "../chat.ts";
import { face } from "../icons.ts";
import { tr } from "../i18n/index.ts";
import { inFolder, treeRows, type FolderNode } from "./folders.ts";
import type { Note } from "../types.ts";

/** 面板除了文件夹之外还能看向哪儿。 */
export type TreeView = "active" | "archived" | "trash" | "failures";

export interface TreeHost {
  /** 全部记录：树自己筛掉归档 / 垃圾箱。 */
  notes: Note[];
  /** 现在选中的文件夹路径；`""` = 收件箱。 */
  folder: string;
  view: TreeView;
  /** 「待处理」这个智能视图亮着（跟文件夹二选一）。 */
  pendingOnly: boolean;
  /** 正在全局检索：树上哪一项都不该亮（结果不属于任何一个文件夹）。 */
  searching: boolean;
  /** 第一栏收成了 44px 导轨。 */
  rail: boolean;
  archived: number;
  trash: number;
  ripe: number;
  onPick: (path: string) => void;
  onPending: () => void;
  onView: (view: "archived" | "trash" | "failures") => void;
  onFold: () => void;
}

interface NodeOpts {
  glyph: string;
  label: string;
  count?: number;
  on: boolean;
  depth?: number;
  caret?: boolean;
  run: () => void;
}

function node(opts: NodeOpts): HTMLElement {
  const b = el("button", `nc-nav-item${opts.on ? " on" : ""}`);
  b.type = "button";
  b.title = opts.label;
  b.style.setProperty("--depth", String(opts.depth ?? 0));
  b.append(el("span", "nc-nav-caret", opts.caret ? "▾" : ""));
  const glyph = el("span", "nc-nav-glyph");
  glyph.append(face(opts.glyph, 14));
  b.append(glyph, el("span", "nc-nav-label", opts.label));
  if (opts.count) b.append(el("span", "nc-nav-n", String(opts.count)));
  b.onclick = opts.run;
  return b;
}

/** 收件箱 + 每个项目的每一层。`atRoot` = 没有在搜索、也没停在归档 / 垃圾箱里。 */
function folderNodes(p: TreeHost, rows: FolderNode[], atRoot: boolean): HTMLElement[] {
  const inbox = rows.find((r) => r.path === "");
  const out: HTMLElement[] = [
    node({
      glyph: "inbox",
      label: tr("收件箱"),
      count: inbox?.total ?? 0,
      on: atRoot && !p.pendingOnly && p.folder === "",
      run: () => p.onPick(""),
    }),
  ];
  for (const row of rows.filter((r) => r.path)) {
    out.push(
      node({
        glyph: "folder",
        label: row.name,
        count: row.total,
        on: atRoot && !p.pendingOnly && p.folder === row.path,
        depth: row.depth + 1,
        caret: row.hasChildren,
        run: () => p.onPick(row.path),
      }),
    );
  }
  return out;
}

export function paintTree(host: HTMLElement, p: TreeHost): void {
  const inner = el("div", "nc-nav-inner");
  const head = el("div", "nc-nav-head");
  head.append(el("span", "nc-nav-title", tr("记录")));
  const fold = el("button", "nc-nav-fold", p.rail ? "»" : "«");
  fold.title = p.rail ? tr("展开文件夹") : tr("收成图标条");
  fold.setAttribute("aria-label", fold.title);
  fold.onclick = p.onFold;
  head.append(fold);
  inner.append(head);

  const live = p.notes.filter((n) => !n.deletedAt && !n.archivedAt);
  // 搜索期间谁都不亮：结果不属于任何一个文件夹，也不属于「待处理」。
  const atRoot = !p.searching && p.view === "active";
  inner.append(
    node({
      glyph: "○",
      label: tr("待处理"),
      count: live.filter((n) => n.status === "pending").length,
      on: atRoot && p.pendingOnly,
      run: p.onPending,
    }),
  );
  inner.append(el("div", "nc-nav-sep"));

  const rows = treeRows(p.notes);
  inner.append(...folderNodes(p, rows, atRoot));
  // 一条记录都没归过类时，树只剩收件箱：说一句「怎么才能长出文件夹」，别让人对着空树发呆。
  if (!rows.some((r) => r.path)) {
    inner.append(el("div", "nc-nav-hint", tr("在正文下面点「移到…」，把它放进一个项目，这一栏就会长出文件夹。")));
  }

  inner.append(el("div", "nc-nav-sep"));
  for (const [view, glyph, label, count] of [
    ["failures", "bolt", tr("AI 出错记录"), p.ripe],
    ["archived", "archive", tr("归档"), p.archived],
    ["trash", "trash", tr("垃圾箱"), p.trash],
  ] as const) {
    inner.append(
      node({
        glyph,
        label,
        count,
        on: p.view === view && !p.searching,
        run: () => p.onView(view),
      }),
    );
  }
  inner.append(
    el(
      "div",
      "nc-nav-hint",
      tr("收件箱还有 {p1} 条没归类。", { p1: String(live.filter((n) => inFolder(n, "")).length) }),
    ),
  );
  host.replaceChildren(inner);
}
