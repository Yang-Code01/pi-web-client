/** 笔记正文区的轻量 helper：标签输入联想、单篇净化 HTML 导出与文件转 data URL。 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import type { Note } from "../types.ts";
import { collectTags } from "./model.ts";
import { escapeHtml, sanitizeRich } from "./rich.ts";

export function buildTagInput(tags: string[], allNotes: Note[], onChange: (next: string[]) => void): DocumentFragment {
  const frag = document.createDocumentFragment();
  const dlId = "nc-tags-suggest";
  const dl = el("datalist");
  dl.id = dlId;
  for (const { tag } of collectTags(allNotes)) {
    if (tags.includes(tag)) continue;
    const opt = el("option");
    opt.value = tag;
    dl.append(opt);
  }
  const inp = el("input", "nc-doc-tag-input");
  inp.setAttribute("list", dlId);
  inp.placeholder = tr("+ 添加标签");
  inp.onkeydown = (ev) => {
    if (ev.key === "Enter" || ev.key === ",") {
      ev.preventDefault();
      const v = inp.value.trim().replace(/^#+/, "");
      if (v && !tags.includes(v)) onChange([...tags, v]);
      inp.value = "";
    } else if (ev.key === "Backspace" && !inp.value && tags.length) {
      ev.preventDefault();
      onChange(tags.slice(0, -1));
    }
  };
  frag.append(inp, dl);
  return frag;
}

export function downloadNoteHtml(note: Note): void {
  const safeTitle = escapeHtml(note.title || tr("未命名笔记"));
  const safeBody = sanitizeRich(note.body);
  const blob = new Blob(
    [`<!doctype html><meta charset="utf-8"><title>${safeTitle}</title><h1>${safeTitle}</h1>${safeBody}`],
    { type: "text/html;charset=utf-8" },
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${(note.title || "note").replace(/[\\/:*?"<>|]/g, "_")}.html`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(file);
  });
}
