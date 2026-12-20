/**
 * 左栏导航：智能视图（全部笔记 / 置顶 / 待处理任务）+ 嵌套文件夹树 + 标签云 +
 * 底部系统区（AI 出错记录 / 归档 / 垃圾箱）。支持收成图标导轨。
 */
import { createEl as el } from "../chat.ts";
import { icon, type IconName } from "../icons.ts";
import { tr } from "../i18n/index.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "../modal.ts";
import type { FolderIcon, Note, NoteFolder } from "../types.ts";
import { activeNotesOf, collectTags, folderIconName, folderSubtreeIds, INBOX_ID, type NotesNavKey } from "./model.ts";

export interface NavRenderState {
  notes: Note[];
  folders: NoteFolder[];
  nav: NotesNavKey;
  tagFilter: string | null;
  searching: boolean;
  rail: boolean;
  expanded: Record<string, boolean>;
  ripeFailures: number;
}

export interface NavActions {
  selectNav: (key: NotesNavKey) => void;
  toggleExpand: (folderId: string) => void;
  toggleTag: (tag: string) => void;
  clearTag: () => void;
  toggleRail: () => void;
  saveFolder: (input: { id?: string; parentId?: string | null; name: string; icon?: FolderIcon }) => void;
  deleteFolder: (id: string) => void;
}

interface NavItemOpts {
  key: string;
  glyph: IconName;
  label: string;
  count: number;
  on: boolean;
  child?: boolean;
  warn?: boolean;
  chev?: { open: boolean; onToggle: () => void };
  onClick: () => void;
  onRename?: () => void;
  onDelete?: () => void;
}

function makeNavItem(opts: NavItemOpts): HTMLElement {
  const row = el("div", `nc-nav-row${opts.on ? " on" : ""}${opts.child ? " child" : ""}`);
  row.dataset.key = opts.key;
  const b = el("button", "nc-nav-item");
  b.type = "button";
  b.title = opts.label;
  if (opts.chev) {
    const toggle = opts.chev.onToggle;
    const cv = el("span", `nc-fold-chev${opts.chev.open ? "" : " closed"}`);
    cv.append(icon("chevron", { size: 12 }));
    cv.onclick = (ev) => {
      ev.stopPropagation();
      toggle();
    };
    b.append(cv);
  }
  const g = el("span", "nc-nav-glyph");
  g.append(icon(opts.glyph, { size: 14 }));
  b.append(g, el("span", "nc-nav-label", opts.label));
  if (opts.count > 0) b.append(el("span", `nc-nav-n${opts.warn ? " warn" : ""}`, String(opts.count)));
  b.onclick = opts.onClick;
  row.append(b);
  if (opts.onRename || opts.onDelete) row.append(makeNavActs(opts.onRename, opts.onDelete));
  return row;
}

function makeNavActs(onRename?: () => void, onDelete?: () => void): HTMLElement {
  const acts = el("span", "nc-nav-acts");
  if (onRename) {
    const rn = el("button", "nc-mini-btn");
    rn.type = "button";
    rn.title = tr("重命名文件夹");
    rn.append(icon("pencil", { size: 12 }));
    rn.onclick = (ev) => {
      ev.stopPropagation();
      onRename();
    };
    acts.append(rn);
  }
  if (onDelete) {
    const del = el("button", "nc-mini-btn danger");
    del.type = "button";
    del.title = tr("删除文件夹（笔记移回收件箱）");
    del.append(icon("trash", { size: 12 }));
    del.onclick = (ev) => {
      ev.stopPropagation();
      onDelete();
    };
    acts.append(del);
  }
  return acts;
}

function appendSmartViews(scroll: HTMLElement, state: NavRenderState, actions: NavActions, act: Note[]): void {
  const head = el("div", "nc-nav-head");
  const fold = el("button", "nc-nav-fold", state.rail ? "»" : "«");
  fold.type = "button";
  fold.title = state.rail ? tr("展开导航") : tr("收成图标条");
  fold.setAttribute("aria-label", fold.title);
  fold.onclick = () => actions.toggleRail();
  head.append(el("span", "nc-sec-label", tr("智能视图")), fold);
  scroll.append(
    head,
    makeNavItem({
      key: "all",
      glyph: "fileText",
      label: tr("全部笔记"),
      count: act.length,
      on: !state.searching && state.nav === "all",
      onClick: () => actions.selectNav("all"),
    }),
    makeNavItem({
      key: "pinned",
      glyph: "pin",
      label: tr("置顶"),
      count: act.filter((n) => Boolean(n.pinned)).length,
      on: !state.searching && state.nav === "pinned",
      onClick: () => actions.selectNav("pinned"),
    }),
    makeNavItem({
      key: "pending",
      glyph: "checklist",
      label: tr("待处理任务"),
      count: act.filter((n) => n.status === "pending").length,
      warn: true,
      on: !state.searching && state.nav === "pending",
      onClick: () => actions.selectNav("pending"),
    }),
  );
}

function appendFolderSection(scroll: HTMLElement, state: NavRenderState, actions: NavActions, act: Note[]): void {
  const fHead = el("div", "nc-sec-head");
  const addBtn = el("button", "nc-sec-add");
  addBtn.type = "button";
  addBtn.title = tr("新建文件夹");
  addBtn.append(icon("plus", { size: 13 }));
  addBtn.onclick = () => openFolderDialog(state.folders, null, actions);
  fHead.append(el("span", "nc-sec-label", tr("文件夹")), addBtn);
  scroll.append(fHead);

  const appendFolder = (f: NoteFolder, depth: number): void => {
    const children = state.folders.filter((c) => c.parentId === f.id);
    const open = state.expanded[f.id] !== false;
    const ids = folderSubtreeIds(state.folders, f.id);
    const count = act.filter((n) => ids.has(n.folderId ?? n.kind ?? INBOX_ID)).length;
    const key: NotesNavKey = `folder:${f.id}`;
    scroll.append(
      makeNavItem({
        key,
        glyph: folderIconName(f.icon),
        label: f.name,
        count,
        child: depth > 0,
        on: !state.searching && state.nav === key,
        chev: children.length ? { open, onToggle: () => actions.toggleExpand(f.id) } : undefined,
        onClick: () => actions.selectNav(key),
        onRename: f.id === INBOX_ID ? undefined : () => openFolderDialog(state.folders, f, actions),
        onDelete: f.id === INBOX_ID ? undefined : () => actions.deleteFolder(f.id),
      }),
    );
    if (children.length && open) {
      for (const c of children) appendFolder(c, depth + 1);
    }
  };
  for (const root of state.folders.filter((f) => !f.parentId)) appendFolder(root, 0);
}

function appendTagSection(scroll: HTMLElement, state: NavRenderState, actions: NavActions): void {
  const tHead = el("div", "nc-sec-head");
  tHead.append(el("span", "nc-sec-label", tr("标签")));
  if (state.tagFilter) {
    const clr = el("button", "nc-sec-add");
    clr.type = "button";
    clr.title = tr("清除标签筛选");
    clr.append(icon("close", { size: 12 }));
    clr.onclick = () => actions.clearTag();
    tHead.append(clr);
  }
  const cloud = el("div", "nc-tag-cloud");
  const tags = collectTags(state.notes);
  if (!tags.length) cloud.append(el("span", "nc-tag-empty", tr("暂无标签")));
  for (const { tag, count } of tags) {
    const pill = el("button", `nc-tag-pill${state.tagFilter === tag ? " on" : ""}`, `#${tag} ${count}`);
    pill.type = "button";
    pill.onclick = () => actions.toggleTag(tag);
    cloud.append(pill);
  }
  scroll.append(tHead, cloud);
}

function buildNavFoot(state: NavRenderState, actions: NavActions): HTMLElement {
  const foot = el("div", "nc-nav-foot");
  foot.append(
    makeNavItem({
      key: "failures",
      glyph: "bolt",
      label: tr("AI 出错记录"),
      count: state.ripeFailures,
      on: !state.searching && state.nav === "failures",
      onClick: () => actions.selectNav("failures"),
    }),
    el("div", "nc-nav-sep"),
    makeNavItem({
      key: "archived",
      glyph: "archive",
      label: tr("归档"),
      count: state.notes.filter((n) => n.archivedAt && !n.deletedAt).length,
      on: !state.searching && state.nav === "archived",
      onClick: () => actions.selectNav("archived"),
    }),
    makeNavItem({
      key: "trash",
      glyph: "trash",
      label: tr("垃圾箱"),
      count: state.notes.filter((n) => n.deletedAt).length,
      on: !state.searching && state.nav === "trash",
      onClick: () => actions.selectNav("trash"),
    }),
  );
  return foot;
}

export function renderNav(container: HTMLElement, state: NavRenderState, actions: NavActions): void {
  const act = activeNotesOf(state.notes);
  const scroll = el("div", "nc-nav-scroll");
  appendSmartViews(scroll, state, actions, act);
  appendFolderSection(scroll, state, actions, act);
  appendTagSection(scroll, state, actions);
  container.replaceChildren(scroll, buildNavFoot(state, actions));
}

const FOLDER_ICON_CHOICES: FolderIcon[] = ["folder", "book", "bug", "sparkle", "code", "change", "checklist"];

function folderDepth(folders: NoteFolder[], id: string): number {
  let depth = 0;
  let cur = folders.find((x) => x.id === id);
  while (cur?.parentId && depth < 10) {
    depth += 1;
    cur = folders.find((x) => x.id === cur?.parentId);
  }
  return depth;
}

function appendParentOptions(sel: HTMLSelectElement, folders: NoteFolder[], editing: NoteFolder | null): void {
  const excluded = editing ? folderSubtreeIds(folders, editing.id) : new Set<string>();
  const noneOpt = el("option", "", tr("（顶层文件夹）"));
  noneOpt.value = "";
  sel.append(noneOpt);
  for (const f of folders) {
    const depth = folderDepth(folders, f.id);
    if (excluded.has(f.id) || depth >= 2) continue;
    const o = el("option", "", `${"  ".repeat(depth)}${f.name}`);
    o.value = f.id;
    sel.append(o);
  }
  sel.value = editing?.parentId ?? "";
}

function openFolderDialog(folders: NoteFolder[], editing: NoteFolder | null, actions: NavActions): void {
  const back = el("div", "nc-modal-back");
  const card = markSurface(el("div", "nc-modal-card"), "window"); // dialog-geom: 小型单表单弹窗，尺寸固定无需拖动记忆
  const head = el("div", "nc-modal-head", editing ? tr("重命名文件夹") : tr("新建文件夹"));
  const body = el("div", "nc-modal-body");

  const nameInput = el("input", "nc-field");
  nameInput.placeholder = tr("例如：项目管理、读书笔记");
  nameInput.value = editing?.name ?? "";

  const parentSel = el("select", "nc-field");
  appendParentOptions(parentSel, folders, editing);

  let chosenIcon: FolderIcon = editing?.icon ?? "folder";
  const iconRow = el("div", "nc-icon-row");
  for (const ic of FOLDER_ICON_CHOICES) {
    const b = el("button", `nc-icon-pick${ic === chosenIcon ? " on" : ""}`);
    b.type = "button";
    b.append(icon(folderIconName(ic), { size: 15 }));
    b.onclick = () => {
      chosenIcon = ic;
      for (const child of iconRow.children) child.classList.toggle("on", child === b);
    };
    iconRow.append(b);
  }

  body.append(
    el("label", "nc-field-label", tr("名称")),
    nameInput,
    el("label", "nc-field-label", tr("上级文件夹")),
    parentSel,
    el("label", "nc-field-label", tr("图标")),
    iconRow,
  );

  const foot = el("div", "nc-modal-foot");
  const cancel = el("button", "btn", tr("取消"));
  cancel.type = "button";
  const ok = el("button", "btn primary", editing ? tr("保存") : tr("创建"));
  ok.type = "button";
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    dropEsc();
    retireOverlay(back);
  };
  const dropEsc = pushEscLayer({ el: back, onEsc: close });
  cancel.onclick = close;
  ok.onclick = () => {
    const name = nameInput.value.trim();
    if (!name) return;
    actions.saveFolder({ id: editing?.id, parentId: parentSel.value || null, name, icon: chosenIcon });
    close();
  };
  nameInput.onkeydown = (ev) => {
    if (ev.key === "Enter") ok.click();
    else if (ev.key === "Escape") close();
  };
  foot.append(cancel, ok);
  card.append(head, body, foot);
  back.append(card);
  mountOverlay(back);
  setTimeout(() => nameInput.focus(), 0);
}
