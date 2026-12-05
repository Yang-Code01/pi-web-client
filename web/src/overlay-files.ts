import { pastedFilesFrom } from "./images.ts";

export interface ScratchFileSink {
  readonly isOpen: boolean;
  paste(ev: ClipboardEvent): void;
  attachFiles(files: readonly File[]): void;
}

export interface NotesFileSink {
  attachFiles(files: File[]): void;
}

function filesOf(ev: ClipboardEvent | DragEvent): File[] {
  return ev instanceof DragEvent ? Array.from(ev.dataTransfer?.files ?? []) : pastedFilesFrom(ev.clipboardData);
}

/** 面板自己收过的不重收；其余文件交给记录面板，并拦下浏览器默认的「贴进背后会话」。 */
function takeForNotes(ev: ClipboardEvent | DragEvent, files: File[], notes: NotesFileSink): void {
  if (ev.defaultPrevented || !files.length) return;
  const text = ev instanceof ClipboardEvent ? (ev.clipboardData?.getData("text/plain") ?? "") : "";
  if (!text.trim()) ev.preventDefault();
  notes.attachFiles(files);
}

/**
 * 弹层开着时，粘 / 拖进来的文件归弹层，不落进背后主会话的待发图片。
 *
 * 随手问先接管（眼前只有它一个输入框）；记录面板其次 —— 焦点被点到标题、工具栏、列表或
 * 面板空白处时 target 是 body，浏览器会把图交给页面级 handler，那就会跑到看不见的会话里。
 *
 * 返回 true = 本次事件由弹层接管，调用方直接 return。
 */
export function overlayTakesFiles(
  ev: ClipboardEvent | DragEvent,
  target: HTMLElement | null,
  scratch: ScratchFileSink,
  notes: NotesFileSink | null,
): boolean {
  const isDrop = ev instanceof DragEvent;
  const files = filesOf(ev);
  // 拖放没有文件时不该被弹层吞掉：页面级 handler 原本也在这就 return。
  if (isDrop && !files.length) return false;
  if (scratch.isOpen) {
    if (isDrop) {
      ev.preventDefault();
      void scratch.attachFiles(files);
    } else if (!target?.closest(".scratch-sheet")) {
      scratch.paste(ev);
    }
    return true;
  }
  if (!notes) return false;
  takeForNotes(ev, files, notes);
  return true;
}
