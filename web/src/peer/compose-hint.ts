import { tr } from "../i18n/index.ts";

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
