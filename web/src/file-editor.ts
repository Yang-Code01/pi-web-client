/**
 * 预览里的「编辑」页签（D50）：判定能不能改（md / text 且 ≤ 2 MB）、带行号高亮的编辑框、
 * 离开时问要不要存、保存遇到 409 冲突时的冲突条（覆盖 / 另存副本）。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `FileEditorHost` 里。
 */
import { type Viewer } from "./viewer-state.ts";
import { errText, fmtTime, tr } from "./i18n/index.ts";
import { createEl as el } from "./chat.ts";
import { highlightFragment, HL_MAX_BYTES, langOf } from "./highlight.ts";
import { api } from "./api.ts";

/** 浏览器里能改的上限；桥端 `preview.ts` 的 MAX_EDIT_BYTES 必须与它一致。 */
export const MAX_EDIT_BYTES = 2 * 1024 * 1024;

export interface FileEditorHost {
  choose: (
    title: string,
    buttons: { id: string; label: string; primary?: boolean; danger?: boolean }[],
  ) => Promise<string>;
  openPreview: (path: string, sessionId?: string | null, replace?: boolean) => Promise<boolean>;
  readonly viewer: Viewer | null;
  warn: (text: string) => void;
}

export class FileEditor {
  private readonly host: FileEditorHost;

  constructor(host: FileEditorHost) {
    this.host = host;
  }

  /** md / text 且 ≤ 2 MB（与桥端 rememberEditable 的判定一致）。 */
  editable(v: Viewer): boolean {
    const info = v.info;
    if (!info) return false;
    if (info.kind !== "markdown" && info.kind !== "text") return false;
    return info.size <= MAX_EDIT_BYTES;
  }

  /** 离开编辑态前问一句：保存 / 放弃 / 取消。true = 可以走。 */
  async leaveEditor(v: Viewer): Promise<boolean> {
    if (v.pane !== "edit" || !v.dirty) return true;
    const ta = v.body.querySelector<HTMLTextAreaElement>(".ed-ta");
    if (ta) v.draft = ta.value;
    const name = v.info?.name ?? tr("文件");
    const choice = await this.host.choose(tr("「{p1}」还没保存", { p1: name }), [
      { id: "save", label: tr("保存"), primary: true },
      { id: "drop", label: tr("放弃改动") },
      { id: "cancel", label: tr("取消") },
    ]);
    if (choice === "save") return this.saveViewer();
    if (choice === "drop") {
      v.dirty = false;
      v.draft = v.text;
      return true;
    }
    return false;
  }

  mountEditor(v: Viewer): void {
    const info = v.info;
    if (!info) return;
    const body = v.body;
    // 重绘不重建：重建会丢光标、滚动位置与撤销栈。
    if (body.dataset.editPath === info.abs && body.querySelector(".ed-ta")) return;
    body.replaceChildren();
    body.className = "viewer-body edit";
    body.dataset.editPath = info.abs;
    const wrap = el("div", "ed");
    const gutter = el("div", "ed-gutter");
    // Q-034: 编辑态也上色 —— 底下铺一层同字体、同 padding 的 <pre><code class="hl">，
    // textarea 自己的文字保持透明，只负责光标、选区、输入法；三层（行号 / 高亮 / 输入）一起滚动。
    const code = el("div", "ed-code");
    const pre = el("pre", "ed-hl hl");
    const hl = el("code", "hl");
    pre.append(hl);
    const ta = el("textarea", "ed-ta") as HTMLTextAreaElement;
    ta.value = v.draft ?? v.text ?? "";
    ta.wrap = "off";
    ta.spellcheck = false;
    const useHl = Boolean(langOf(info.name));
    code.classList.toggle("plain", !useHl);
    let hlTimer = 0;
    const paintHl = (): void => {
      if (!useHl) return;
      // 结尾换行时 textarea 会多显示一行空行，这里补一个零宽字符让 <pre> 也占住那一行。
      const text = ta.value.endsWith("\n") ? `${ta.value}\u200b` : ta.value;
      const frag = ta.value.length > HL_MAX_BYTES ? null : highlightFragment(text, info.name);
      hl.replaceChildren();
      if (frag) hl.append(frag);
      else hl.textContent = text;
    };
    const scheduleHl = (): void => {
      if (!useHl) return;
      window.clearTimeout(hlTimer);
      hlTimer = window.setTimeout(paintHl, 60);
    };
    const sync = (): void => {
      const n = ta.value.split("\n").length;
      if (gutter.dataset.n !== String(n)) {
        gutter.dataset.n = String(n);
        let s = "";
        for (let i = 1; i <= n; i++) s += `${i}\n`;
        gutter.textContent = s;
      }
      gutter.scrollTop = ta.scrollTop;
    };
    ta.oninput = () => {
      v.draft = ta.value;
      v.dirty = true;
      v.conflict = null;
      sync();
      scheduleHl();
    };
    ta.onscroll = () => {
      gutter.scrollTop = ta.scrollTop;
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
    };
    // 输入法组字期间没法把透明文字和下层高亮对齐（候选框里的字只有 textarea 自己有），
    // 先把自己的字显出来、把高亮层藏起来，组完字再切回去。
    ta.addEventListener("compositionstart", () => code.classList.add("composing"));
    ta.addEventListener("compositionend", () => {
      code.classList.remove("composing");
      scheduleHl();
    });
    ta.onkeydown = (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        void this.saveViewer();
        return;
      }
      // Esc 只退出输入框，不该把整块面板关掉（未保存的改动会没）。
      if (ev.key === "Escape") {
        ev.stopPropagation();
        ta.blur();
        return;
      }
      if (ev.key === "Tab") {
        ev.preventDefault();
        ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end");
        v.draft = ta.value;
        v.dirty = true;
        sync();
      }
    };
    sync();
    paintHl();
    code.append(pre, ta);
    wrap.append(gutter, code);

    const path = el("div", "ed-path", info.abs);
    path.title = info.abs;
    const msg = el("div", "ed-msg", "");
    const foot = el("div", "ed-foot");
    const drop = el("button", "btn ghost", tr("放弃"));
    drop.onclick = async () => {
      if (!v.dirty) return;
      const ok = await this.host.choose(tr("放弃「{p1}」的改动？", { p1: info.name }), [
        { id: "yes", label: tr("放弃"), danger: true },
        { id: "cancel", label: tr("取消"), primary: true },
      ]);
      if (ok !== "yes") return;
      v.dirty = false;
      v.draft = null;
      await this.host.openPreview(info.abs, v.sessionId);
    };
    const save = el("button", "btn primary", tr("保存"));
    save.title = "Ctrl / ⌘ + S";
    save.onclick = () => void this.saveViewer();
    foot.append(path, msg, drop, save);
    body.append(wrap, foot);
    if (v.conflict) this.paintConflict(v, info.abs);
  }

  /** 磁盘上的文件被 pi 改过了：覆盖 / 另存副本 / 放弃（重新读取）。 */
  private paintConflict(v: Viewer, abs: string): void {
    const body = v.body;
    body.querySelector(".ed-conflict")?.remove();
    const bar = el("div", "ed-conflict");
    bar.append(el("div", "ed-conflict-txt", tr("这个文件在你编辑期间被改过了（可能是 pi 写的）")));
    const row = el("div", "ed-conflict-row");
    const overwrite = el("button", "btn ghost", tr("覆盖磁盘上的版本"));
    overwrite.onclick = () => void this.overwriteFile(v, abs);
    const copy = el("button", "btn ghost", tr("另存副本"));
    copy.onclick = () => void this.saveAsCopy(v, abs);
    const reload = el("button", "btn ghost", tr("放弃我的改动"));
    reload.onclick = () => {
      v.dirty = false;
      v.draft = null;
      v.conflict = null;
      void this.host.openPreview(abs, v.sessionId);
    };
    row.append(overwrite, copy, reload);
    bar.append(row);
    body.append(bar);
  }

  private async overwriteFile(v: Viewer, abs: string): Promise<void> {
    const ta = v.body.querySelector<HTMLTextAreaElement>(".ed-ta");
    if (!ta) return;
    v.draft = ta.value;
    // 重新拿一份 mtime/size，保存就不会再撞 409（用户明确选了「覆盖」）。
    try {
      v.info = await api.preview(v.sessionId, abs);
    } catch (err: any) {
      this.toastInEditor(v, errText(err));
      return;
    }
    v.conflict = null;
    if (v.info.kind !== "markdown" && v.info.kind !== "text") {
      this.toastInEditor(v, tr("文件已经不是文本了，没法再编辑"));
      return;
    }
    await this.saveViewer();
  }

  private async saveAsCopy(v: Viewer, abs: string): Promise<void> {
    const ta = v.body.querySelector<HTMLTextAreaElement>(".ed-ta");
    if (!ta || !v.info) return;
    try {
      const r = await api.save(v.sessionId, {
        path: abs,
        text: ta.value,
        mtime: v.info.mtime,
        size: v.info.size,
        copy: true,
      });
      v.dirty = false;
      v.draft = null;
      v.conflict = null;
      await this.host.openPreview(r.path, v.sessionId);
      this.host.warn(tr("已另存为 {p1}", { p1: r.path }));
    } catch (err: any) {
      this.toastInEditor(v, errText(err));
    }
  }

  private toastInEditor(v: Viewer, text: string): void {
    const msg = v.body.querySelector<HTMLElement>(".ed-msg");
    if (!msg) return;
    msg.textContent = text;
    msg.className = "ed-msg err";
  }

  /** 写回：带乐观锁（mtime + size），409 就换成冲突条。 */
  private async saveViewer(): Promise<boolean> {
    const v = this.host.viewer;
    const ta = v?.body.querySelector<HTMLTextAreaElement>(".ed-ta");
    if (!v?.info || !ta) return false;
    const text = ta.value;
    v.draft = text;
    const msg = v.body.querySelector<HTMLElement>(".ed-msg");
    try {
      const r = await api.save(v.sessionId, { path: v.info.abs, text, mtime: v.info.mtime, size: v.info.size });
      v.text = text;
      v.info = { ...v.info, mtime: r.mtime, size: r.size };
      v.dirty = false;
      v.conflict = null;
      if (msg) {
        msg.textContent = tr("已保存 · {p1}", { p1: fmtTime() });
        msg.className = "ed-msg ok";
      }
      return true;
    } catch (err: any) {
      if (err?.status === 409) {
        v.conflict = errText(err);
        // 上一条「已保存」此刻已经过时，别让它和冲突条并排站着。
        if (msg) {
          msg.textContent = "";
          msg.className = "ed-msg";
        }
        this.paintConflict(v, v.info.abs);
        return false;
      }
      this.toastInEditor(v, errText(err));
      return false;
    }
  }
}
