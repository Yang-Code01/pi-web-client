/**
 * 顶栏 Jira / 邮箱两扇面板的懒建与语言刷新（从 app.ts 搬出，给快捷键与顶栏按钮共用同一处接线）。
 */
import { JiraPanel } from "./jira.ts";
import { MailPanel } from "./mail.ts";

export interface JiraMailHost {
  settings(tab: "ext"): void;
  prefill(text: string, name?: string): void;
  newSessionWith(text: string, name?: string): void;
  openFile(path: string): void;
  onClose(): void;
}

export class JiraMailPanels {
  private readonly host: JiraMailHost;
  private jira: JiraPanel | null = null;
  private mail: MailPanel | null = null;

  constructor(host: JiraMailHost) {
    this.host = host;
  }

  /** #248：顶栏 🔷。第一次打开才建面板；每次 `open()` 都会重新问桥，不信内存里的旧状态。 */
  openJira(): void {
    this.jira ??= new JiraPanel({
      settings: (tab) => this.host.settings(tab),
      // #252 / #487：交给 agent 的两个出口（预填只填、新会话不自动发）。
      handoff: {
        prefill: (text, name) => this.host.prefill(text, name),
        newSessionWith: (text, name) => this.host.newSessionWith(text, name),
      },
      // D209：附件下载到本机后，点一行就在这次的预览里打开。
      openFile: (path) => this.host.openFile(path),
      onClose: () => this.host.onClose(),
    });
    this.jira.open();
  }

  /** 邮箱：与 Jira 同一套懒建 + 每次重问桥。 */
  openMail(): void {
    this.mail ??= new MailPanel({
      handoff: {
        prefill: (text) => this.host.prefill(text),
        newSessionWith: (text) => this.host.newSessionWith(text),
      },
    });
    this.mail.open();
  }

  /** 关掉开着的那扇（没开就是 no-op）：快捷键开 ↔ 关与「先关掉压住它的层」用。 */
  closeJira(): void {
    this.jira?.close();
  }

  closeMail(): void {
    this.mail?.close();
  }

  refreshLang(): void {
    this.jira?.refreshLang();
    this.mail?.refreshLang();
  }
}
