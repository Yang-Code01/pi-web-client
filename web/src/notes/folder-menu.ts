/**
 * 记录面板的「移到…」菜单（D529）。
 *
 * 文件夹没有单独的一张表（见 `folders.ts` 的文件头），所以这里不摆「新建 / 重命名 / 删除」三件事，
 * 只有：已有的路径 + 一条输入框。敲 `构建与部署/热部署` 回车，这条记录就成了那个路径 —— 树跟着长出来。
 *
 * 抽成模块是因为 notesheet.ts 已经贴着行数棘轮（D498），菜单这种东西挪出来最省事；
 * 状态仍然留在面板里，这里只负责画 + 选完把人叫回来。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import { appZoom, markSurface, mountOverlay } from "../modal.ts";
import { folderChoices, noteFolder, normFolder } from "./folders.ts";
import type { Note } from "../types.ts";

export interface FolderMenuHost {
  notes: () => Note[];
  /** 现在编辑着的那条（草稿也能挪，只是等存下来才落盘）。 */
  editing: () => { id: string | null; note: Partial<Note> } | null;
  /** 面板现在停在哪个文件夹。 */
  folder: () => string;
  /** 挪过去：面板负责发帧、刷新树。 */
  move: (path: string) => void;
  say: (text: string) => void;
}

export function openFolderMenu(anchor: HTMLElement, note: Partial<Note>, host: FolderMenuHost): void {
  // 同一时刻只开一个：菜单是浮层，叠两个会互相盖住。
  document.querySelector(".note-handoff")?.remove();
  const r = anchor.getBoundingClientRect();
  const pop = markSurface(el("div", "note-handoff note-folder-menu"), "menu");

  const move = (path: string): void => {
    const id = host.editing()?.id;
    if (host.editing()) host.editing()!.note.folder = path;
    if (id) host.move(path);
    else host.say(tr("存下这条之后它就在「{p1}」里了", { p1: path || tr("收件箱") }));
  };

  const add = (label: string, hint: string, on: boolean, run: () => void): void => {
    const b = el("button", on ? "on" : "");
    b.append(el("span", "handoff-label", label), el("span", "handoff-hint", hint));
    b.onclick = () => {
      pop.remove();
      run();
    };
    pop.append(b);
  };

  const here = noteFolder(note) || host.folder();
  add(tr("收件箱"), tr("还没归类"), here === "", () => move(""));
  for (const path of folderChoices(host.notes()).filter(Boolean)) add(path, "", here === path, () => move(path));

  const form = el("div", "note-folder-new");
  const input = el("input", "ns-input");
  input.type = "text";
  input.placeholder = tr("新建：项目 / 子组");
  input.setAttribute("aria-label", tr("新建文件夹"));
  const ok = el("button", "btn primary", tr("移过去"));
  ok.type = "button";
  const submit = (): void => {
    const path = normFolder(input.value);
    pop.remove();
    move(path);
  };
  ok.onclick = submit;
  input.onkeydown = (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    submit();
  };
  form.append(input, ok);
  pop.append(form);

  // 位置要等装完再算：菜单高度取决于有几个文件夹，算早了会掉到窗口外面去。
  // 坐标是布局 px（#app 上有 zoom），量到的视觉 px 先除一次缩放。
  const zoom = appZoom();
  const width = pop.offsetWidth || 260;
  const height = pop.offsetHeight || 160;
  const left = Math.max(8, Math.min(r.left / zoom, window.innerWidth / zoom - width - 8));
  const below = (r.bottom + 6) / zoom;
  const top = below + height > window.innerHeight / zoom - 8 ? Math.max(8, r.top / zoom - height - 6) : below;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;

  mountOverlay(pop);
  setTimeout(
    () =>
      document.addEventListener(
        "click",
        (ev) => {
          if (!pop.contains(ev.target as Node)) pop.remove();
        },
        { once: true },
      ),
    0,
  );
}
