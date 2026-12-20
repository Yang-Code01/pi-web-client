/**
 * 笔记面板的玻璃浮层菜单集合：状态、移动文件夹、排序、新建模板、更多与交给 Agent。
 * 统一走 `placePop`（挂 `#app` + `stickMenu` + `appZoom()` 换算）和 `markSurface(..., "menu")`。
 */
import { createEl as el } from "../chat.ts";
import { face, icon } from "../icons.ts";
import { appZoom, markSurface, mountOverlay } from "../modal.ts";
import { stickMenu } from "../menuplace.ts";
import { tr } from "../i18n/index.ts";
import type { NoteFolder, NoteStatus } from "../types.ts";
import { HANDOFF_SKILL, handoffSkillOn, handoffWithSkill, rememberHandoffSkill } from "./handoff.ts";
import { folderIconName, type NotesSort } from "./model.ts";
import { noteTemplates, type NoteTemplate } from "./templates.ts";

export const STATUS_KEY: Record<NoteStatus, string> = {
  none: "无状态",
  pending: "待处理",
  done: "已处理",
  dropped: "已忽略",
};
export const STATUS_GLYPH: Record<NoteStatus, string> = { none: "·", pending: "○", done: "✓", dropped: "−" };

export interface MenuHost {
  editingId(): string | undefined;
  setStatus(status: NoteStatus): void;
  setLife(id: string, life: "archived" | "trashed"): void;
  prefill(text: string, name: string): void;
  newSessionWith(text: string, name: string): void;
  close(): void;
}

export function placePop(pop: HTMLElement, anchor: HTMLElement, align: "start" | "end" = "end"): void {
  mountOverlay(pop);
  stickMenu(pop, anchor.getBoundingClientRect(), { gap: 6, scale: appZoom(), align });
}

const OUTSIDE = new WeakMap<HTMLElement, (ev: MouseEvent) => void>();

export function shutPop(pop: HTMLElement): void {
  const off = OUTSIDE.get(pop);
  if (off) {
    document.removeEventListener("click", off);
    OUTSIDE.delete(pop);
  }
  pop.remove();
}

export function closeNoteMenus(): boolean {
  const pops = Array.from(document.querySelectorAll<HTMLElement>(".note-handoff"));
  for (const pop of pops) shutPop(pop);
  return pops.length > 0;
}

export function closeOnOutsideClick(pop: HTMLElement): void {
  const off = (ev: MouseEvent): void => {
    if (!pop.contains(ev.target as Node)) shutPop(pop);
  };
  OUTSIDE.set(pop, off);
  setTimeout(() => document.addEventListener("click", off), 0);
}

function menuItem(
  pop: HTMLElement,
  label: string,
  hint: string,
  run: () => void,
  opts?: { active?: boolean; glyph?: Node },
): void {
  const b = el("button", opts?.active ? "on" : "");
  const labelBox = el("span", "handoff-label");
  if (opts?.glyph) labelBox.append(opts.glyph, document.createTextNode(" "));
  labelBox.append(document.createTextNode(label));
  b.append(labelBox);
  if (hint) b.append(el("span", "handoff-hint", hint));
  b.onclick = () => {
    shutPop(pop);
    run();
  };
  pop.append(b);
}

/** 状态按钮 → 无状态 / 待处理 / 已处理 / 已忽略 + 归档 / 删除。 */
export function statusMenu(anchor: HTMLElement, host: MenuHost, current: NoteStatus = "none"): void {
  closeNoteMenus();
  const pop = markSurface(el("div", "note-handoff"), "menu");
  const id = host.editingId();
  const hints: Record<NoteStatus, string> = {
    none: tr("普通笔记，不计入待办红点"),
    pending: tr("计入顶栏红点与待处理任务"),
    done: tr("标记为已完成"),
    dropped: tr("留档但不再跟进"),
  };
  for (const status of ["none", "pending", "done", "dropped"] as NoteStatus[]) {
    menuItem(pop, tr(STATUS_KEY[status]), hints[status], () => host.setStatus(status), {
      active: current === status,
      glyph: face(STATUS_GLYPH[status], 13),
    });
  }
  if (id) {
    pop.append(el("div", "note-menu-sep"));
    menuItem(pop, tr("归档"), tr("不在列表里，可从归档恢复"), () => host.setLife(id, "archived"), {
      glyph: face("archive", 13),
    });
    menuItem(pop, tr("移入垃圾箱"), tr("可从垃圾箱恢复"), () => host.setLife(id, "trashed"), {
      glyph: face("trash", 13),
    });
  }
  placePop(pop, anchor, "end");
  closeOnOutsideClick(pop);
}

export function folderMenu(
  anchor: HTMLElement,
  folders: NoteFolder[],
  currentId: string,
  onPick: (folderId: string) => void,
): void {
  closeNoteMenus();
  const pop = markSurface(el("div", "note-handoff"), "menu");
  const roots = folders.filter((f) => !f.parentId);
  const addTree = (f: NoteFolder, depth: number): void => {
    const label = depth > 0 ? `└ ${f.name}` : f.name;
    menuItem(pop, label, "", () => onPick(f.id), {
      active: f.id === currentId,
      glyph: icon(folderIconName(f.icon), { size: 13 }),
    });
    for (const child of folders.filter((c) => c.parentId === f.id)) addTree(child, depth + 1);
  };
  for (const r of roots) addTree(r, 0);
  placePop(pop, anchor, "start");
  closeOnOutsideClick(pop);
}

export function sortMenu(anchor: HTMLElement, current: NotesSort, onPick: (s: NotesSort) => void): void {
  closeNoteMenus();
  const pop = markSurface(el("div", "note-handoff"), "menu");
  const items: [NotesSort, string][] = [
    ["updated", tr("按最近更新")],
    ["created", tr("按创建时间")],
    ["title", tr("按标题排序")],
  ];
  for (const [id, label] of items) {
    menuItem(pop, label, "", () => onPick(id), { active: current === id });
  }
  placePop(pop, anchor, "end");
  closeOnOutsideClick(pop);
}

export function templateMenu(anchor: HTMLElement, onPick: (tpl: NoteTemplate) => void): void {
  closeNoteMenus();
  const pop = markSurface(el("div", "note-handoff"), "menu");
  for (const tpl of noteTemplates()) {
    menuItem(pop, tpl.label, tpl.hint, () => onPick(tpl), { glyph: icon(tpl.icon, { size: 13 }) });
  }
  placePop(pop, anchor, "end");
  closeOnOutsideClick(pop);
}

export function moreMenu(
  anchor: HTMLElement,
  opts: { onCopyMd: () => void; onExportHtml?: () => void; onArchive?: () => void; onTrash?: () => void },
): void {
  closeNoteMenus();
  const pop = markSurface(el("div", "note-handoff"), "menu");
  menuItem(pop, tr("复制 Markdown"), tr("含待办、提示块与附件路径"), opts.onCopyMd, {
    glyph: icon("fileText", { size: 13 }),
  });
  if (opts.onExportHtml) {
    menuItem(pop, tr("导出 HTML"), tr("生成净化后的单篇网页文档"), opts.onExportHtml, {
      glyph: icon("file", { size: 13 }),
    });
  }
  if (opts.onArchive || opts.onTrash) pop.append(el("div", "note-menu-sep"));
  if (opts.onArchive) menuItem(pop, tr("归档笔记"), "", opts.onArchive, { glyph: icon("archive", { size: 13 }) });
  if (opts.onTrash) menuItem(pop, tr("移入垃圾箱"), "", opts.onTrash, { glyph: icon("trash", { size: 13 }) });
  placePop(pop, anchor, "end");
  closeOnOutsideClick(pop);
}

export function handoffMenu(
  anchor: HTMLElement,
  text: string,
  title: string | undefined,
  host: MenuHost,
  name: (title: string | undefined, text: string) => string,
): void {
  closeNoteMenus();
  const pop = markSurface(el("div", "note-handoff"), "menu");
  const skill = el("label", "handoff-skill");
  const box = el("input");
  box.type = "checkbox";
  box.checked = handoffSkillOn();
  box.onchange = () => rememberHandoffSkill(box.checked);
  skill.append(
    box,
    el("span", "handoff-label", tr("用 /skill:{p1} 开头", { p1: HANDOFF_SKILL })),
    el("span", "handoff-hint", tr("让 agent 先按诊断流程走，再动手")),
  );
  pop.append(skill);
  const add = (label: string, hint: string, run: (body: string) => void): void => {
    const b = el("button");
    b.append(el("span", "handoff-label", label), el("span", "handoff-hint", hint));
    b.onclick = () => {
      const body = handoffWithSkill(text, box.checked);
      shutPop(pop);
      run(body);
    };
    pop.append(b);
  };
  const tip = name(title, text);
  add(tr("预填到当前会话"), tr("写进输入框，Enter 才发"), (body) => {
    host.prefill(body, tip);
    host.close();
  });
  add(tr("新开一个会话"), tr("建好后填进那个会话的输入框，不自动发送"), (body) => {
    host.newSessionWith(body, tip);
    host.close();
  });
  placePop(pop, anchor);
  closeOnOutsideClick(pop);
}
