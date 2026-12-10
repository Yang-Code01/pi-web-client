/**
 * #994 会话分享在宿主里的那一半：顶栏按钮、`/sent-chat-to-someone`、内网通卡片回来的「基于它新建」。
 *
 * 放在 `app.ts` 之外，是因为 `app.ts` 已在 size-budget 里贴着上限（D498）：App 只留一个字段和几次转调，
 * 发送弹层与接受接口都在这里。接收方挑目录仍然复用 NewSessionSheet。
 */
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr, errText } from "./i18n/index.ts";
import type { NewSessionHost, NewSessionSheet } from "./new-session-sheet.ts";
import { SessionShareSheet, type SessionShareHost } from "./session-share.ts";

export class SessionShareController {
  private readonly sheet: SessionShareSheet;
  private readonly host: NewSessionHost;
  private readonly newSheet: NewSessionSheet;
  private readonly openSession: (id: string) => void;
  private button: HTMLButtonElement | null = null;

  constructor(host: NewSessionHost, newSheet: NewSessionSheet, openSession: (id: string) => void) {
    this.host = host;
    this.newSheet = newSheet;
    this.openSession = openSession;
    const sheetHost: SessionShareHost = {
      sheet: host.sheet,
      act: (run) => host.act(run),
      flashToast: (...a) => host.flashToast(...a),
      session: null,
    };
    Object.defineProperty(sheetHost, "session", { get: () => host.session });
    this.sheet = new SessionShareSheet(sheetHost);
  }

  /** 顶栏那颗只在有会话时出现的分享按钮。 */
  buttonEl(): HTMLButtonElement {
    const button = el("button", "icon-btn share-btn");
    button.append(icon("share", { size: 16 }));
    button.dataset.act = "session-share";
    button.onclick = () => this.open();
    this.button = button;
    this.sync();
    return button;
  }

  /** 会话开关、标题跟着当前会话走。 */
  sync(): void {
    if (!this.button) return;
    this.button.hidden = !this.host.session;
    this.button.title = this.host.session ? tr("把这个会话发给内网通好友") : tr("没开会话，先不显示");
    this.button.setAttribute("aria-label", this.button.title);
  }

  open(): void {
    this.sheet.open();
  }

  /** 输入框里的斜杠命令：是这条就吃掉，不是就交回 App 的 switch。 */
  command(name: string): boolean {
    if (name !== "sent-chat-to-someone") return false;
    this.open();
    return true;
  }

  /** 内网通卡片里的「基于它新建」：挑目录 → 接受 → 直接打开新会话。 */
  openFromCard(peer: string, id: string, title: string, cwd: string): void {
    const name = title.trim() || tr("分享的会话");
    this.newSheet.open({
      name,
      source: {
        title: name,
        note: cwd ? tr("原目录：{p1}。本机没有这个目录时，换成你选的目录即可。", { p1: cwd }) : "",
        cwd: cwd || "",
        accept: (target, newName, done) => {
          this.host.act(() => {
            void (async () => {
              try {
                const res = await fetch("/api/peer/session-share/accept", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ peer, id, cwd: target, name: newName }),
                });
                const data = (await res.json().catch(() => ({}))) as {
                  sessionId?: string;
                  dup?: boolean;
                  error?: string;
                };
                if (!res.ok || !data.sessionId) throw new Error(data.error ?? `HTTP ${res.status}`);
                done();
                this.openSession(data.sessionId);
                if (data.dup) this.host.flashToast(tr("这段分享已经接受过，打开的是原来的新会话"), false, 4200);
              } catch (err) {
                done(errText(err));
              }
            })();
          });
        },
      },
    });
  }
}
