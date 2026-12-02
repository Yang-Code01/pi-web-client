import { escapeHtml, hasRichMarkup, plainText } from "../notes/rich.ts";
import type { RichEditor } from "../notes/editor.ts";
import { tr } from "../i18n/index.ts";
import { h, iconBtn } from "./dom.ts";
import { partsToComposeHtml, splitMixedComposeHtml } from "./mixed-compose.ts";

/**
 * 「编辑一条已发消息」的输入态（D5xx）。
 *
 * 入口在消息菜单里，写的位置是**底部输入框**（不是气泡里就地改）：消息流每 2.5 秒轮询一次、
 * 有变化就整块换 DOM，气泡里的 `contenteditable` 会被下一条来信打断；底部这套有 `composeEl`
 * 复用与组字守卫（D440），重画不会丢字。
 *
 * 混合消息编辑时，附件落成不可编辑的 `[[peer-file:<id>]]` token —— 保存时用
 * `splitMixedComposeHtml` 拆回片段，顺序与附件表自然一致（`peer/src/edits.ts` 会再校验一遍）。
 */

/** 能进编辑态的三种（文件卡 / 记录包走各自的小弹层，不在这里）。 */
export interface EditTarget {
  id: string;
  /** 原消息的种类：`text` 只改正文，`mixed` 还会把附件列成不可编辑的条。 */
  kind: string;
  text?: string;
  parts?: (
    | { kind: "text"; text: string }
    | { kind: "file"; fileId: string; file: { name: string; size: number; mime: string } }
  )[];
}

export interface EditUiHost {
  /** 当前会话 id（没打开会话时是 null）。 */
  threadId(): string | null;
  /** 底部输入框的编辑器（换会话时会被重建）。 */
  editor(): RichEditor | null;
  /** 正在发送中就别再提交一次。 */
  busy(): boolean;
  setBusy(on: boolean): void;
  /** 正文变空 / 非空时同步占位符。 */
  paintEmpty(): void;
  /** 「编辑消息 · 取消」那条挂在哪儿（`composeBox` 里的 `editHost`）。 */
  bar(): HTMLElement | null;
  /** 进编辑态时把待发的引用清掉（一条消息不能既引用又编辑）。 */
  clearReply(): void;
  /** 保存成功后重画（历史 + 会话列表）：带上当时那个会话 id，别刷到刚切过去的人身上。 */
  refresh(threadId: string): Promise<void>;
  toast(text: string): void;
  post<T>(url: string, body: unknown): Promise<T>;
}

interface Editing {
  id: string;
  mixed: boolean;
  origin: EditTarget;
  attachments: { key: string; name: string; size: number }[];
}

export class EditUi {
  private readonly host: EditUiHost;
  private current: Editing | null = null;

  constructor(host: EditUiHost) {
    this.host = host;
  }

  /** 正在编辑一条：`send()` 据此改走保存。 */
  get active(): boolean {
    return this.current !== null;
  }

  /** 进编辑态：把原文填进输入框，并在输入框上方挂那条「编辑消息 · 取消」。 */
  start(target: EditTarget): void {
    const ed = this.host.editor();
    if (!ed) return;
    const attachments = (target.parts ?? []).flatMap((part) =>
      part.kind === "file" ? [{ key: part.fileId, name: part.file.name, size: part.file.size }] : [],
    );
    this.current = { id: target.id, mixed: target.kind === "mixed", origin: target, attachments };
    if (target.kind === "mixed") {
      ed.setHtml(
        partsToComposeHtml(target.parts ?? []),
        (key) => attachments.find((a) => a.key === key)?.name ?? tr("附件"),
      );
    } else {
      // 老消息是纯文本：直接塞进 contenteditable 会把 `<` 当标签解析，先转义。
      ed.setHtml(hasRichMarkup(target.text ?? "") ? (target.text ?? "") : escapeHtml(target.text ?? ""));
    }
    this.host.clearReply();
    this.host.paintEmpty();
    this.paint();
  }

  /** 画（或收起）输入框上方那条：标题 + 不可编辑的附件名 + 取消。 */
  paint(): void {
    const bar = this.host.bar();
    if (!bar) return;
    bar.replaceChildren();
    bar.hidden = !this.current;
    if (!this.current) return;
    const row = h("div", "editbar");
    row.append(h("span", "who", tr("编辑消息")));
    for (const item of this.current.attachments) row.append(h("span", "editatt", item.name));
    row.append(iconBtn("close", tr("取消编辑"), () => this.cancel()));
    bar.append(row);
  }

  /** 取消：清空输入框与编辑态（草稿不落盘 —— 编辑的不是新消息）。 */
  cancel(): void {
    if (!this.current) return;
    this.current = null;
    this.host.editor()?.setHtml("");
    this.host.paintEmpty();
    this.paint();
  }

  /** 换会话 / 重开输入框时把编辑态丢掉（底部编辑器已经是别人的了）。 */
  reset(): void {
    if (!this.current) return;
    this.current = null;
    this.paint();
  }

  /** 保存：按原消息的种类组 patch，只发被改的那一份内容。 */
  async save(): Promise<void> {
    const editing = this.current;
    const ed = this.host.editor();
    const threadId = this.host.threadId();
    if (!editing || !ed || !threadId || this.host.busy()) return;
    const html = ed.html();
    let edit: Record<string, unknown>;
    if (editing.mixed) {
      edit = { parts: this.wireParts(editing, html) };
    } else {
      const text = hasRichMarkup(html) ? html : plainText(html).trim();
      if (!text.trim()) return this.host.toast(tr("不能改成空消息"));
      edit = { text };
    }
    this.host.setBusy(true);
    try {
      const res = await this.host.post<{ local?: boolean }>("/api/peer/edit", { peer: threadId, id: editing.id, edit });
      this.current = null;
      ed.setHtml("");
      this.host.paintEmpty();
      this.paint();
      await this.host.refresh(threadId);
      if (res?.local) this.host.toast(tr("对方不在线或版本旧：这次只在你这边生效"));
    } catch (err) {
      this.host.toast((err as Error).message);
    } finally {
      this.host.setBusy(false);
    }
  }

  /** 把输入框里的内容拆回混合消息的片段：附件整件沿用原来那份元数据（字节不重传）。 */
  private wireParts(editing: Editing, html: string): unknown[] {
    const files = new Map(
      (editing.origin.parts ?? []).flatMap((part) => (part.kind === "file" ? [[part.fileId, part.file] as const] : [])),
    );
    return splitMixedComposeHtml(html, editing.attachments).map((part) => {
      if (part.kind === "text") return { kind: "text", text: part.text };
      const file = files.get(part.key);
      if (!file) throw new Error(tr("附件对不上，先取消再重来"));
      return { kind: "file", fileId: part.key, file: { name: file.name, size: file.size, mime: file.mime } };
    });
  }
}
