/**
 * 随手问输入框旁的「提示词」模板命令面板（#1123，原型方案 C「搜索式命令面板」）。
 *
 * - 入口按钮挂在随手问输入框下方 📎 右边，点开 dialog（挂在 `#app` 内，跟随外观字号缩放）；
 * - 一个搜索框同时搜模板名称与正文；↑↓ 选择，Enter / 单击把正文填入输入框光标处（不自动发送）；
 * - 搜索词非空且未完全命中已有名称/正文时，列表底部出现「＋ 新建模板并填入」，Enter 即存进桥侧列表并填入；
 * - 每行可删除，底部可「恢复默认模板」；模板列表存桥侧 `scratch-prompts.json`，公网隧道连接写操作被拒后给出提示。
 */
import "./scratch-prompts.css";
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { markSurface, mountOverlay, trapEscape } from "./modal.ts";
import { tr } from "./i18n/index.ts";
import {
  MAX_TEMPLATE_TEXT,
  parsePromptTemplatesFile,
  type PromptTemplate,
} from "../../bridge/src/scratch-prompts-protocol.ts";
import { createEntryLabel, templateEntries, templateErrorText, type TemplateEntry } from "./prompt-templates.ts";

export interface ScratchPromptsHost {
  send(msg: unknown): void;
  /** 把模板正文插进输入框光标处（已有文字与正文之间空一行），聚焦并交给用户按 Enter 发送。 */
  insertText(text: string): void;
  /** 弹窗已关闭时收到的写错误，在随手问输入区闪一条提示。 */
  notify(text: string): void;
}

export class ScratchPrompts {
  readonly button: HTMLButtonElement;
  private templates: PromptTemplate[] = [];
  private pendingCreate = false;
  private modal: HTMLDivElement | null = null;
  private listEl: HTMLElement | null = null;
  private renderedSig = "";
  private noticeEl: HTMLElement | null = null;
  private untrap: (() => void) | null = null;
  private query = "";
  private cursor = 0;
  private readonly host: ScratchPromptsHost;

  constructor(host: ScratchPromptsHost) {
    this.host = host;
    this.button = el("button", "btn ghost sc-prompts-btn");
    this.button.type = "button";
    this.button.title = tr("提示词模板");
    this.button.setAttribute("aria-label", tr("提示词模板"));
    this.button.append(icon("sparkle", { size: 14 }));
    this.button.onclick = () => this.toggle();
  }

  refreshLang(): void {
    this.button.title = tr("提示词模板");
    this.button.setAttribute("aria-label", this.button.title);
  }

  handle(msg: unknown): boolean {
    if (!msg || typeof msg !== "object") return false;
    const rec = msg as Record<string, unknown>;
    if (rec.type === "scratch.prompts") {
      this.templates = parsePromptTemplatesFile(rec.items) ?? [];
      this.pendingCreate = false;
      this.paintList();
      return true;
    }
    if (rec.type === "scratch.prompts.error") {
      const code = typeof rec.code === "string" ? rec.code : "error";
      const failedCreate = this.pendingCreate;
      this.pendingCreate = false;
      const text = templateErrorText(code, failedCreate);
      if (!this.modal) this.host.notify(text);
      else this.showNotice(text);
      return true;
    }
    return false;
  }

  toggle(): void {
    if (this.modal) this.close();
    else this.open();
  }

  open(): void {
    if (this.modal) return;
    // 每次打开都拉最新列表：桥重启/热部署或他端改动后不留旧缓存。
    this.host.send({ type: "scratch.prompts.get" });
    this.query = "";
    this.cursor = 0;
    // dialog-geom: 不装抓手 —— 命令面板居中固定宽（min(520px, 92vw)），与搜索/命令菜单形制一致
    const back = markSurface(el("div", "modal hi scp-back"), "window");
    const panel = el("div", "scp-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", tr("提示词模板"));

    const head = el("div", "scp-head");
    const title = el("span", "scp-title", tr("提示词模板"));
    const grow = el("span", "grow");
    const closeBtn = el("button", "scp-close", "×");
    closeBtn.type = "button";
    closeBtn.title = tr("关闭");
    closeBtn.setAttribute("aria-label", tr("关闭"));
    closeBtn.onclick = () => this.close();
    head.append(title, grow, closeBtn);

    const searchWrap = el("div", "scp-search");
    searchWrap.append(icon("search", { size: 16 }));
    const input = el("input", "scp-input");
    input.type = "text";
    input.maxLength = MAX_TEMPLATE_TEXT;
    input.placeholder = tr("搜模板名称或正文；输入新内容按 Enter 新建并填入…");
    input.autocomplete = "off";
    input.oninput = () => {
      this.query = input.value;
      this.cursor = 0;
      this.paintList();
    };
    input.onkeydown = (ev) => this.onInputKey(ev);
    searchWrap.append(input);

    const listEl = el("div", "scp-list");
    const noticeEl = el("div", "scp-notice");
    noticeEl.hidden = true;

    const foot = el("div", "scp-foot");
    const hint = el("span", "scp-foot-hint", tr("↑↓ 选择 · Enter 填入（不发送）"));
    const resetBtn = el("button", "btn small ghost", tr("恢复默认模板"));
    resetBtn.type = "button";
    resetBtn.onclick = () => this.host.send({ type: "scratch.prompts.reset" });
    foot.append(hint, resetBtn);

    panel.append(head, searchWrap, listEl, noticeEl, foot);
    back.append(panel);
    mountOverlay(back);
    this.modal = back;
    this.listEl = listEl;
    this.renderedSig = "";
    this.noticeEl = noticeEl;
    this.untrap = trapEscape(() => this.close());
    this.paintList();
    window.setTimeout(() => input.focus(), 0);
  }

  close(): void {
    if (!this.modal) return;
    this.untrap?.();
    this.untrap = null;
    this.modal.remove();
    this.modal = null;
    this.listEl = null;
    this.noticeEl = null;
  }

  private onInputKey(ev: KeyboardEvent): void {
    if (ev.isComposing || ev.keyCode === 229) return;
    const entries = templateEntries(this.templates, this.query);
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      if (entries.length) this.cursor = (this.cursor + 1) % entries.length;
      this.paintList();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      if (entries.length) this.cursor = (this.cursor - 1 + entries.length) % entries.length;
      this.paintList();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      this.pick(entries[this.cursor]);
    }
  }

  private pick(entry: TemplateEntry | undefined): void {
    if (!entry) {
      if (this.query.trim()) {
        this.showNotice(tr("模板内容不能为空"));
      }
      return;
    }
    if (entry.kind === "create") {
      // 立即填入输入框（不等网络回包卡顿打字），若桥保存失败会回 error 帧明确提示“未存进模板库”。
      this.pendingCreate = true;
      this.host.send({ type: "scratch.prompts.add", title: "", text: entry.text });
      this.host.insertText(entry.text);
      this.close();
      return;
    }
    this.host.insertText(entry.text);
    this.close();
  }

  private showNotice(text: string): void {
    if (!this.noticeEl) return;
    this.noticeEl.textContent = text;
    this.noticeEl.hidden = false;
  }

  private paintList(): void {
    const listEl = this.listEl;
    if (!listEl) return;
    const entries = templateEntries(this.templates, this.query);
    if (this.cursor >= entries.length) this.cursor = Math.max(0, entries.length - 1);
    // 列表项完全相同时只切选中类，避免鼠标扫过行间或纯上下键时全量重建 DOM。
    const sig = JSON.stringify(entries);
    const existing = listEl.querySelectorAll(".scp-row");
    if (entries.length > 0 && sig === this.renderedSig && existing.length === entries.length) {
      this.markCursor(existing);
      return;
    }
    this.renderedSig = sig;
    listEl.replaceChildren();
    if (!entries.length) {
      listEl.append(el("div", "scp-empty", tr("没有匹配的模板，直接输入内容回车即可新建。")));
      return;
    }
    entries.forEach((entry, idx) => {
      const rowEl = el("div", `scp-row${idx === this.cursor ? " sel" : ""}`);
      rowEl.setAttribute("role", "button");
      if (entry.kind === "create") {
        rowEl.classList.add("create");
        rowEl.textContent = createEntryLabel(entry.title);
      } else {
        const left = el("div", "scp-row-main");
        left.append(el("div", "scp-row-title", entry.title), el("div", "scp-row-text", entry.text));
        const del = el("button", "scp-row-del", "×");
        del.type = "button";
        del.title = tr("删除模板");
        del.setAttribute("aria-label", tr("删除模板"));
        del.onclick = (ev) => {
          ev.stopPropagation();
          if (entry.id) this.host.send({ type: "scratch.prompts.delete", id: entry.id });
        };
        rowEl.append(left, del);
      }
      rowEl.onmouseenter = () => {
        if (this.cursor !== idx) {
          this.cursor = idx;
          this.markCursor(listEl.querySelectorAll(".scp-row"));
        }
      };
      rowEl.onclick = (ev) => {
        if ((ev.target as HTMLElement | null)?.closest(".scp-row-del")) return;
        this.pick(entry);
      };
      listEl.append(rowEl);
    });
  }

  private markCursor(rows: NodeListOf<Element>): void {
    rows.forEach((row, i) => row.classList.toggle("sel", i === this.cursor));
  }
}
