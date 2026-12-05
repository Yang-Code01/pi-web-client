import { escapeHtml, hasRichMarkup, plainText } from "../notes/rich.ts";
import type { RichEditor } from "../notes/editor.ts";
import { tr } from "../i18n/index.ts";
import { h, iconBtn } from "./dom.ts";
import { partsToComposeHtml, splitMixedComposeHtml } from "./mixed-compose.ts";
import { composeHint } from "./compose-hint.ts";

/**
 * 「编辑一条已发消息」的输入态（D499）。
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

/** 编辑器里的暂存 key（`s1` / `s2`…）↔ 真附件 id：胶囊只认前者，协议只认后者。 */
interface EditingAttachment {
  key: string;
  fileId: string;
  name: string;
  size: number;
}

interface Editing {
  id: string;
  mixed: boolean;
  origin: EditTarget;
  attachments: EditingAttachment[];
  /** 进编辑态之前输入框里的内容：取消 / 保存完之后原样还回去，别把没发出去的草稿吃掉。 */
  stash: string;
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
    const attachments = (target.parts ?? []).flatMap((part, index) =>
      part.kind === "file"
        ? [{ key: `s${index + 1}`, fileId: part.fileId, name: part.file.name, size: part.file.size }]
        : [],
    );
    // 进编辑态要覆盖输入框：先把用户还没发出去的那份存下来（取消 / 保存完 restore()）。
    const stash = ed.html();
    this.current = { id: target.id, mixed: target.kind === "mixed", origin: target, attachments, stash };
    if (target.kind === "mixed") {
      const keys = new Map(attachments.map((item) => [item.fileId, item.key]));
      ed.setHtml(
        partsToComposeHtml(target.parts ?? [], (fileId) => keys.get(fileId) ?? ""),
        (key) => attachments.find((item) => item.key === key)?.name ?? tr("附件"),
      );
    } else {
      // 老消息是纯文本：先按行转义再包成段落——裸文本进 contenteditable 既会被当 HTML 解析，
      // 也会被编辑器的块级规则当成空内容收编（换行随之丢掉）。
      ed.setHtml(hasRichMarkup(target.text ?? "") ? (target.text ?? "") : plainLinesHtml(target.text ?? ""));
    }
    this.host.clearReply();
    this.host.paintEmpty();
    this.paint();
    composeHint.paint(true);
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

  /** 取消：退出编辑态并把进编辑之前那份草稿还回去（不是清空输入框）。 */
  cancel(): void {
    if (!this.current) return;
    const stash = this.current.stash;
    this.current = null;
    this.restore(stash);
    this.paint();
    composeHint.paint(false);
  }

  /** 换会话 / 重开输入框时只丢编辑态：编辑器马上就是别人的了，不该往新会话里恢复草稿。 */
  reset(): void {
    const wasActive = this.current !== null;
    this.current = null;
    this.paint();
    if (wasActive) composeHint.paint(false);
  }

  /** 把进编辑态之前那份内容还回输入框（`setHtml` 不会触发 onChange，草稿仍是原来那份）。 */
  private restore(stash: string): void {
    this.host.editor()?.setHtml(stash);
    this.host.paintEmpty();
  }

  /** 保存：按原消息的种类组 patch，只发被改的那一份内容。 */
  async save(): Promise<void> {
    const editing = this.current;
    const ed = this.host.editor();
    const threadId = this.host.threadId();
    if (!editing || !ed || !threadId || this.host.busy()) return;
    const stash = editing.stash;
    const html = ed.html();
    const text = hasRichMarkup(html) ? html : plainText(html).trim();
    if (!editing.mixed && !text.trim()) return this.host.toast(tr("不能改成空消息"));
    this.host.setBusy(true);
    try {
      // 组 patch 也放在 try 里：混合消息的附件对不上时 `wireParts` 会抛，落成未处理的
      // rejection 时用户既看不到提示、也退不出编辑态（评审 #847）。
      const edit = editing.mixed ? { parts: this.wireParts(editing, html) } : { text };
      const res = await this.host.post<{ local?: boolean }>("/api/peer/edit", { peer: threadId, id: editing.id, edit });
      this.current = null;
      this.restore(stash);
      this.paint();
      composeHint.paint(false);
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
    const byKey = new Map(editing.attachments.map((item) => [item.key, item]));
    const files = new Map(
      (editing.origin.parts ?? []).flatMap((part) => (part.kind === "file" ? [[part.fileId, part.file] as const] : [])),
    );
    return splitMixedComposeHtml(html, editing.attachments).map((part) => {
      if (part.kind === "text") return { kind: "text", text: part.text };
      const item = byKey.get(part.key);
      const file = item ? files.get(item.fileId) : undefined;
      if (!item || !file) throw new Error(tr("附件对不上，先取消再重来"));
      return { kind: "file", fileId: item.fileId, file: { name: file.name, size: file.size, mime: file.mime } };
    });
  }
}

/** 纯文本做成段落：按行转义后 `<br>` 分隔（保留换行；不 trim，别吃掉缩进）。 */
function plainLinesHtml(text: string): string {
  if (!text) return "<p><br></p>";
  return `<p>${text
    .split(/\r\n|\r|\n/)
    .map(escapeHtml)
    .join("<br>")}</p>`;
}
