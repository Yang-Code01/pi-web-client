/**
 * 「重用幻灯片」对话框（D658）：输入本机另一份 .pptx 的绝对路径，列出它的页，勾选后插入到当前页之后。
 * 插入由桥端 `importSlidesFromPptx` 立即落盘（保留源格式时会把母版/版式/主题一起拷进来并注册）。
 */
import { errText, tr } from "../i18n/index.ts";
import { slidesApi } from "./api.ts";
import type { SlidesStore } from "./store.ts";

export interface ReuseDialogOpts {
  store: SlidesStore;
  host: HTMLElement;
  onDone: (message: string) => void;
}

interface SourcePage {
  part: string;
  title: string;
  index: number;
}

export class ReuseDialog {
  readonly el: HTMLElement;
  private readonly opts: ReuseDialogOpts;
  private readonly pathInput: HTMLInputElement;
  private readonly list: HTMLElement;
  private readonly note: HTMLElement;
  private readonly insertBtn: HTMLButtonElement;
  private readonly keep: HTMLInputElement;
  private pages: SourcePage[] = [];
  private checked = new Set<string>();
  private busy = false;

  constructor(opts: ReuseDialogOpts) {
    this.opts = opts;
    this.el = document.createElement("div");
    this.el.className = "sls-ruse";

    const panel = document.createElement("div");
    panel.className = "sls-ruse-panel";
    panel.onclick = (ev) => ev.stopPropagation();

    const head = document.createElement("div");
    head.className = "sls-ruse-head";
    head.textContent = tr("重用幻灯片");

    const row = document.createElement("div");
    row.className = "sls-ruse-row";
    this.pathInput = document.createElement("input");
    this.pathInput.className = "sls-ruse-input";
    this.pathInput.type = "text";
    this.pathInput.placeholder = tr("另一份 .pptx 的绝对路径（例如 /Users/you/demo.pptx）");
    this.pathInput.setAttribute("aria-label", tr("源演示文稿路径"));
    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "sls-btn";
    loadBtn.textContent = tr("读取");
    loadBtn.onclick = () => void this.load();
    this.pathInput.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") void this.load();
    });
    row.append(this.pathInput, loadBtn);

    const hint = document.createElement("div");
    hint.className = "sls-ruse-note";
    hint.textContent = tr(
      "会插入到当前幻灯片之后。本机有未保存改动时会先保存再插入；首次写入会在旁边留一份 .bak 原稿。",
    );

    this.list = document.createElement("div");
    this.list.className = "sls-ruse-list";

    this.note = document.createElement("div");
    this.note.className = "sls-ruse-note";

    const foot = document.createElement("div");
    foot.className = "sls-ruse-foot";
    const keepLabel = document.createElement("label");
    keepLabel.className = "sls-rb-check";
    this.keep = document.createElement("input");
    this.keep.type = "checkbox";
    this.keep.checked = true;
    const keepText = document.createElement("span");
    keepText.textContent = tr("保留源格式");
    keepLabel.append(this.keep, keepText);

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "sls-btn";
    cancel.textContent = tr("取消");
    cancel.onclick = () => this.close();

    this.insertBtn = document.createElement("button");
    this.insertBtn.type = "button";
    this.insertBtn.className = "sls-btn primary";
    this.insertBtn.disabled = true;
    this.insertBtn.textContent = tr("插入所选幻灯片");
    this.insertBtn.onclick = () => void this.insert();

    foot.append(keepLabel, cancel, this.insertBtn);
    panel.append(head, row, hint, this.list, this.note, foot);
    this.el.append(panel);
    this.el.onclick = () => this.close();
  }

  open(): void {
    this.opts.host.append(this.el);
    this.pathInput.focus();
  }

  close(): void {
    this.el.remove();
  }

  private setNote(text: string, isError = false): void {
    this.note.textContent = text;
    this.note.style.color = isError ? "var(--sls-accent)" : "";
  }

  private async load(): Promise<void> {
    const path = this.pathInput.value.trim();
    if (!path) return;
    this.pages = [];
    this.checked.clear();
    this.list.replaceChildren();
    this.insertBtn.disabled = true;
    this.setNote(tr("正在读取源演示文稿…"));
    try {
      const res = await slidesApi.reuseList(this.opts.store.token, path);
      this.pages = res.pages;
      if (!res.pages.length) {
        this.setNote(tr("源演示文稿里没有幻灯片"), true);
        return;
      }
      this.setNote(tr("共 {p1} 张，勾选要插入的页", { p1: String(res.pages.length) }));
      this.renderList();
    } catch (err) {
      this.setNote(errText(err), true);
    }
  }

  private renderList(): void {
    this.list.replaceChildren();
    for (const p of this.pages) {
      const row = document.createElement("label");
      row.className = "sls-ruse-item";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.onchange = () => {
        if (box.checked) this.checked.add(p.part);
        else this.checked.delete(p.part);
        this.syncButton();
      };
      const name = document.createElement("span");
      name.textContent = `${p.index + 1}. ${p.title || tr("未命名幻灯片")}`;
      row.append(box, name);
      this.list.append(row);
    }
    this.syncButton();
  }

  private syncButton(): void {
    this.insertBtn.disabled = this.busy || this.checked.size === 0;
    this.insertBtn.textContent = this.checked.size
      ? tr("插入所选（{p1} 张）", { p1: String(this.checked.size) })
      : tr("插入所选幻灯片");
  }

  private async insert(): Promise<void> {
    if (this.busy || !this.checked.size) return;
    const store = this.opts.store;
    const srcAbs = this.pathInput.value.trim();
    const srcParts = this.pages.map((p) => p.part).filter((p) => this.checked.has(p));
    this.busy = true;
    this.syncButton();
    this.setNote(tr("正在插入…"));
    try {
      if (store.isDirty()) await store.save();
      const active = store.current();
      const afterPart = active?.kind === "orig" ? active.part : null;
      const res = await slidesApi.reuse(store.token, store.deckMtime, srcAbs, srcParts, afterPart, this.keep.checked);
      const afterIdx = afterPart ? res.meta.slides.findIndex((s) => s.part === afterPart) : -1;
      const firstIdx = afterIdx >= 0 ? afterIdx + 1 : 0;
      store.applyReuseResult(res.meta, res.mtime, firstIdx);
      this.close();
      const warn = res.warnings?.length ? tr("（{p1}）", { p1: res.warnings.join(tr("；")) }) : "";
      this.opts.onDone(tr("已插入 {p1} 张幻灯片{warn}", { p1: String(srcParts.length), warn }));
    } catch (err) {
      this.busy = false;
      this.syncButton();
      this.setNote(errText(err), true);
    }
  }
}
