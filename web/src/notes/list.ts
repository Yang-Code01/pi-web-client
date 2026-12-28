/**
 * 中栏笔记列表：标题与篇数、排序/密度开关、状态分段筛选（全部 / 待办 / 已完成 / 无状态）、
 * 置顶分组与普通分组、关键词高亮及悬停快捷操作。
 */
import { createEl as el } from "../chat.ts";
import { icon } from "../icons.ts";
import { tr } from "../i18n/index.ts";
import type { Note, NoteFolder } from "../types.ts";
import {
  findFolder,
  findTermRanges,
  formatShortTime,
  noteFolderId,
  noteSearchExcerpt,
  noteTodoCount,
  parseNoteQuery,
  statusLabel,
  type NotesDensity,
  type NotesNavKey,
  type NotesSeg,
  type NotesSort,
} from "./model.ts";

export interface ListRenderState {
  notes: Note[];
  folders: NoteFolder[];
  nav: NotesNavKey;
  seg: NotesSeg;
  sort: NotesSort;
  density: NotesDensity;
  query: string;
  tag: string | null;
  selectedId: string | null;
}

export interface ListActions {
  select(id: string): void;
  setSeg(seg: NotesSeg): void;
  togglePin(id: string, pinned: boolean): void;
  setLife(id: string, life: "active" | "archived" | "trashed"): void;
  purge(id: string): void;
}

function appendHighlighted(target: HTMLElement, text: string, query: string): void {
  const q = parseNoteQuery(query);
  if (q.kind !== "terms") {
    target.textContent = text;
    return;
  }
  const spans = findTermRanges(text, q.terms);
  if (!spans.length) {
    target.textContent = text;
    return;
  }
  let at = 0;
  for (const span of spans) {
    if (span.start > at) target.append(document.createTextNode(text.slice(at, span.start)));
    target.append(el("mark", "nc-hl", text.slice(span.start, span.end)));
    at = span.end;
  }
  if (at < text.length) target.append(document.createTextNode(text.slice(at)));
}

export function listViewTitle(state: Pick<ListRenderState, "nav" | "query" | "tag" | "folders">): string {
  const q = state.query.trim();
  if (q) return tr("搜索「{p1}」", { p1: q });
  let base = tr("全部笔记");
  if (state.nav === "pinned") base = tr("置顶");
  else if (state.nav === "pending") base = tr("待处理任务");
  else if (state.nav === "archived") base = tr("归档");
  else if (state.nav === "trash") base = tr("垃圾箱");
  else if (state.nav.startsWith("folder:")) base = findFolder(state.folders, state.nav.slice(7)).name;
  return state.tag ? `${base} · #${state.tag}` : base;
}

export function renderSegBar(segEl: HTMLElement, state: ListRenderState, actions: ListActions): void {
  const hide = Boolean(state.query.trim()) || state.nav === "archived" || state.nav === "trash";
  segEl.hidden = hide;
  if (hide) return;
  const items: [NotesSeg, string][] = [
    ["all", tr("全部")],
    ["pending", tr("待办")],
    ["done", tr("已完成")],
    ["none", tr("无状态")],
  ];
  segEl.replaceChildren();
  for (const [id, label] of items) {
    const b = el("button", `nc-seg-btn${state.seg === id ? " on" : ""}`, label);
    b.type = "button";
    b.setAttribute("aria-selected", String(state.seg === id));
    b.onclick = () => actions.setSeg(id);
    segEl.append(b);
  }
}

function makeRowActs(n: Note, actions: ListActions): HTMLElement {
  const box = el("div", "nc-row-acts");
  const add = (ic: "pin" | "archive" | "unarchive" | "trash", title: string, run: () => void, danger = false): void => {
    const b = el("button", `nc-row-act${danger ? " danger" : ""}`);
    b.type = "button";
    b.title = title;
    b.append(icon(ic, { size: 12 }));
    b.onclick = (ev) => {
      ev.stopPropagation();
      run();
    };
    box.append(b);
  };
  if (n.archivedAt || n.deletedAt) {
    add("unarchive", tr("恢复"), () => actions.setLife(n.id, "active"));
    if (n.deletedAt) add("trash", tr("彻底删除"), () => actions.purge(n.id), true);
  } else {
    add("pin", n.pinned ? tr("取消置顶") : tr("置顶"), () => actions.togglePin(n.id, !n.pinned));
    add("archive", tr("归档"), () => actions.setLife(n.id, "archived"));
    add("trash", tr("移入垃圾箱"), () => actions.setLife(n.id, "trashed"), true);
  }
  return box;
}

function makeRowMeta(n: Note, state: ListRenderState): HTMLElement {
  const meta = el("div", "nc-row-meta");
  meta.append(el("span", "", formatShortTime(n.updatedAt)));
  const showFolder =
    Boolean(state.query.trim()) || state.nav === "all" || state.nav === "pinned" || state.nav === "pending";
  if (showFolder) meta.append(el("span", "nc-mini-chip", findFolder(state.folders, noteFolderId(n)).name));
  const todos = noteTodoCount(n);
  if (todos.total > 0) {
    const td = el("span", "nc-row-stat");
    td.append(icon("checklist", { size: 11 }), document.createTextNode(`${todos.done}/${todos.total}`));
    meta.append(td);
  }
  const imgCount = n.assets ? n.assets.filter((a) => a.kind === "image").length : n.shots.length;
  if (imgCount > 0) {
    const im = el("span", "nc-row-stat");
    im.append(icon("image", { size: 11 }), document.createTextNode(String(imgCount)));
    meta.append(im);
  }
  if (state.density !== "compact") {
    const tags = n.tags ?? [];
    for (const t of tags.slice(0, 2)) meta.append(el("span", "nc-row-tag", `#${t}`));
    if (tags.length > 2) meta.append(el("span", "", `+${tags.length - 2}`));
  }
  return meta;
}

function makeRow(n: Note, state: ListRenderState, actions: ListActions): HTMLElement {
  const row = el("div", `nc-row${n.id === state.selectedId ? " on" : ""}`);
  row.dataset.id = n.id;

  const top = el("div", "nc-row-top");
  if (n.status !== "none") {
    const dot = el("span", `nc-status-dot ${n.status}`);
    dot.title = statusLabel(n.status);
    top.append(dot);
  }
  const titleEl = el("span", "nc-row-title");
  appendHighlighted(titleEl, n.title || tr("未命名笔记"), state.query);
  top.append(titleEl);
  row.append(top);

  if (state.density !== "compact") {
    const ex = el("div", "nc-row-excerpt");
    appendHighlighted(ex, noteSearchExcerpt(n, state.query) || tr("（空白笔记）"), state.query);
    row.append(ex);
  }
  row.append(makeRowMeta(n, state), makeRowActs(n, actions));
  row.onclick = () => actions.select(n.id);
  return row;
}

export function renderNoteList(container: HTMLElement, state: ListRenderState, actions: ListActions): void {
  container.classList.toggle("compact", state.density === "compact");
  container.replaceChildren();
  if (!state.notes.length) {
    let msg = tr("这里还没有笔记，点右上角「新建」开始记录");
    if (state.query.trim()) msg = tr("没有匹配的笔记，按 Esc 清空搜索");
    else if (state.nav === "trash") msg = tr("垃圾箱是空的");
    else if (state.nav === "archived") msg = tr("还没有归档笔记");
    container.append(el("div", "nc-list-empty", msg));
    return;
  }
  const showPinGroup = !state.query.trim() && state.nav !== "trash" && state.nav !== "archived";
  const pinned = showPinGroup ? state.notes.filter((n) => Boolean(n.pinned)) : [];
  const rest = pinned.length ? state.notes.filter((n) => !n.pinned) : state.notes;
  if (pinned.length) {
    const lbl = el("div", "nc-group-label");
    lbl.append(icon("pin", { size: 11 }), document.createTextNode(tr("置顶")));
    container.append(lbl, ...pinned.map((n) => makeRow(n, state, actions)));
    if (rest.length) {
      let sortLbl = tr("最近更新");
      if (state.sort === "title") sortLbl = tr("按标题");
      else if (state.sort === "created") sortLbl = tr("最近创建");
      container.append(el("div", "nc-group-label", sortLbl));
    }
  }
  container.append(...rest.map((n) => makeRow(n, state, actions)));
}
