/**
 * 记录面板的两张菜单：「状态 ▾」和「交给 agent ▾」。
 *
 * 从 `notesheet.ts` 搬出来的（那个文件已经顶着体积预算）。搬的时候把这层的规矩也定死了：
 * **菜单先挂进 `#app` 再量再摆**（`placePop`），落位交给 `menuplace.ts` —— 贴锚点、下面放不下
 * 就翻上、`maxHeight` 封到该侧剩余空间、左右夹进窗口。以前是「挂之前先算 top = 锚点底 + 6」，
 * 面板底部那排按钮下面根本放不下，菜单整块戳到窗口外面（2026-12-05 的截图）。
 *
 * `anchor.getBoundingClientRect()` 是视觉 px，`#app` 上有 zoom（外观 → 字号），写进
 * `style.left/top` 的是布局 px —— `placePop` 用 `appZoom()` 把这一道换回来。
 */
import { createEl as el } from "../chat.ts";
import { face } from "../icons.ts";
import { appZoom, markSurface, mountOverlay } from "../modal.ts";
import { stickMenu } from "../menuplace.ts";
import { tr } from "../i18n/index.ts";
import type { NoteStatus } from "../types.ts";
import { HANDOFF_SKILL, handoffSkillOn, handoffWithSkill, rememberHandoffSkill } from "./handoff.ts";

export const STATUS_KEY: Record<NoteStatus, string> = { pending: "待处理", done: "已处理", dropped: "已忽略" };
export const STATUS_GLYPH: Record<NoteStatus, string> = { pending: "○", done: "✓", dropped: "−" };

/** 面板交给菜单的那点能力：菜单不碰笔记本体，只把「用户点了什么」转回面板。 */
export interface MenuHost {
  /** 当前正文是哪条（新记录还没 id 时是 undefined）。 */
  editingId(): string | undefined;
  setStatus(status: NoteStatus): void;
  setLife(id: string, life: "archived" | "trashed"): void;
  prefill(text: string, name: string): void;
  newSessionWith(text: string, name: string): void;
  /** 选完去处就收面板（跟以前一样：交出去之后不再占着屏幕）。 */
  close(): void;
}

export function placePop(pop: HTMLElement, anchor: HTMLElement, align: "start" | "end" = "end"): void {
  mountOverlay(pop);
  stickMenu(pop, anchor.getBoundingClientRect(), { gap: 6, scale: appZoom(), align });
}

/** 每张菜单挂着的「点别处就关」监听；关菜单时要一起摘掉，不能靠 `{ once: true }`。 */
const OUTSIDE = new WeakMap<HTMLElement, (ev: MouseEvent) => void>();

/** 关掉这张菜单，连同它那条「点别处就关」的监听。 */
export function shutPop(pop: HTMLElement): void {
  const off = OUTSIDE.get(pop);
  if (off) {
    document.removeEventListener("click", off);
    OUTSIDE.delete(pop);
  }
  pop.remove();
}

/** 关掉所有在开着的记录菜单，返回关没关（Esc 那一层靠它判断这一下该不该吃掉）。 */
export function closeNoteMenus(): boolean {
  const pops = Array.from(document.querySelectorAll<HTMLElement>(".note-handoff"));
  for (const pop of pops) shutPop(pop);
  return pops.length > 0;
}

/**
 * 点别处就关：延后一拍注册，免得「打开菜单」的那一次点击立刻把它关掉。
 *
 * **不能用 `{ once: true }`**：`once` 是被那一次点击消耗的，不论点到哪儿 —— 而菜单里现在有
 * 「点它不关菜单」的控件（交给 agent 那行技能勾选），勾完之后菜单就再也关不掉了（只剩 Esc 或
 * 菜单项）。所以监听一直挂着，`shutPop` 关菜单时负责摘。
 */
export function closeOnOutsideClick(pop: HTMLElement): void {
  const off = (ev: MouseEvent): void => {
    if (!pop.contains(ev.target as Node)) shutPop(pop);
  };
  OUTSIDE.set(pop, off);
  setTimeout(() => document.addEventListener("click", off), 0);
}

/** 状态按钮 → 三个状态 + 归档 / 删除（跟列表行上那两个图标同一个落点）。 */
export function statusMenu(anchor: HTMLElement, host: MenuHost): void {
  closeNoteMenus();
  const pop = markSurface(el("div", "note-handoff"), "menu");
  const id = host.editingId();
  const add = (label: string, hint: string, run: () => void, text?: string): void => {
    const b = el("button");
    const labelBox = el("span", "handoff-label");
    labelBox.append(face(label, 13));
    if (text) labelBox.append(document.createTextNode(` ${text}`));
    b.append(labelBox, el("span", "handoff-hint", hint));
    b.onclick = () => {
      shutPop(pop);
      run();
    };
    pop.append(b);
  };
  for (const status of ["pending", "done", "dropped"] as NoteStatus[]) {
    add(`${STATUS_GLYPH[status]} ${tr(STATUS_KEY[status])}`, tr("点一下就落盘"), () => host.setStatus(status));
  }
  if (id) {
    add("archive", tr("不在列表里，复原才回来"), () => host.setLife(id, "archived"), tr("归档"));
    add("trash", tr("放进垃圾箱，可复原"), () => host.setLife(id, "trashed"), tr("删除"));
  }
  placePop(pop, anchor, "start");
  closeOnOutsideClick(pop);
}

/**
 * 交给 agent：预填当前会话 / 新开一个会话。
 *
 * `title` 只用来预填「新开一个会话」的名字框；不给就从正文首行取（AI 出错记录那条出口）。
 * 顶上那一行勾选是**两个出口共用**的：勾上正文以 `/skill:diagnosing-bugs` 开头，点它不关菜单 ——
 * 先勾、再选去处。
 */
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
