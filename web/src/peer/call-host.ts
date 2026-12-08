import { iconBtn, h } from "./dom.ts";
import { ic } from "./icons.ts";
import { tr } from "../i18n/index.ts";
import { CallUi, type CallUiHost } from "./call-ui.ts";

/** 把通话 UI 的装配留在这一层：main.ts 只留「按钮放哪、卡片怎么画」两处接线。 */
export function initCallHost(host: CallUiHost): CallUi {
  const ui = new CallUi(host);
  window.addEventListener("message", (ev: MessageEvent) => {
    if (ev.source !== window.parent) return;
    const data = ev.data as { type?: string; action?: string } | null;
    if (data?.type === "peer-call-cmd") ui.command(data);
  });
  return ui;
}

export function callCard(text: string | undefined): HTMLElement {
  const card = h("div", "call-card");
  card.append(ic("phone"), h("span", "call-card-text", text ?? tr("语音通话")));
  return card;
}

export function callButton(target: { nickname: string; online: boolean }, start: () => void): HTMLButtonElement {
  const btn = iconBtn("phone", target.online ? tr("语音通话") : tr("对方不在线"), () => {
    if (!target.online) return;
    start();
  });
  if (!target.online) {
    btn.disabled = true;
    btn.classList.add("off");
  }
  return btn;
}
