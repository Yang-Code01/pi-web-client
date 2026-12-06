import { tr } from "../i18n/index.ts";
import { isRichEmpty } from "../notes/rich.ts";

/** 已经挂过占位符监听的输入框：换会话会重建节点，同一节点重复 bind 时不要重复挂。 */
const watched = new WeakSet<HTMLElement>();

/**
 * 底部输入区那套文案：平时「发给 xxx · 发送」，编辑一条已发消息时换成「编辑这条消息 · 保存」。
 *
 * 单独成模块是因为 `peer/main.ts` 在体积预算里、只许变小（`docs/CODING-STANDARDS.md` 的
 * size-budget）。编辑态共用同一个输入框，占位符 / 按钮 / Enter 提示不换口径的话，用户会以为
 * 自己是在发一条新消息。
 */
class ComposeHint {
  private body: HTMLElement | null = null;
  private send: HTMLButtonElement | null = null;
  private hint: HTMLElement | null = null;
  /** 平时的占位符（「发给 xxx」）：退出编辑态时按它还原。 */
  private base = "";

  /** 换会话会重建输入框：把新的一套节点交给这里管，占位符按对方昵称重算（自己是「写给自己」）。 */
  bind(body: HTMLElement, send: HTMLButtonElement, hint: HTMLElement, nickname: string, self = false): void {
    this.body = body;
    this.send = send;
    this.hint = hint;
    this.base = self ? tr("写给自己") : tr("发给 {p1}", { p1: nickname });
    this.paint(false);
    this.watchEmpty(body);
  }

  /**
   * 组字期间自己重算 `data-empty`。
   *
   * 编辑器的 `onInput` 在组字中直接 return（`web/src/notes/editor.ts`），`data-empty` 要等上屏才更新，
   * 于是占位符（`.peer-rich[data-empty="1"]::before`）在整个拼音打字的几秒里压在预编辑文字上——
   * 两层字叠在一起，用户看到的就是灰字盖着拼音。这里只改属性、不碰 DOM：组字中换 DOM 会让浏览器
   * 静默结束组字（D440）。
   */
  private watchEmpty(body: HTMLElement): void {
    if (watched.has(body)) return;
    watched.add(body);
    const sync = (): void => this.syncEmpty();
    body.addEventListener("compositionstart", sync);
    body.addEventListener("compositionupdate", sync);
    body.addEventListener("compositionend", sync);
    // 组字中有的浏览器只派 input（isComposing=true）不派 compositionupdate；上屏后的 input 不归这里管。
    body.addEventListener("input", (ev) => {
      if ((ev as InputEvent).isComposing) sync();
    });
  }

  private syncEmpty(): void {
    if (!this.body) return;
    this.body.dataset.empty = isRichEmpty(this.body.innerHTML) ? "1" : "0";
  }

  /** 两个口径来回切；重画输入框后也要再钉一次，否则会退回创建时那套。 */
  paint(editing: boolean): void {
    if (this.body) this.body.dataset.placeholder = editing ? tr("编辑这条消息") : this.base;
    if (this.send) this.send.textContent = editing ? tr("保存") : tr("发送");
    if (this.hint) {
      this.hint.textContent = editing
        ? tr("Enter 保存，Shift+Enter 换行")
        : tr("Enter 发送，Shift+Enter 换行；拖文件或粘贴截图会先放进输入框");
    }
  }
}

/** 全页只有一套底部输入框：单例省得在 `main.ts` 里再存一份引用。 */
export const composeHint = new ComposeHint();
