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

export interface CallSummary {
  callId: string;
  mode?: "direct" | "group";
  state: string;
  title?: string;
  participants?: { nodeId: string; nickname?: string }[];
  durationSec?: number;
  reason?: string;
}

export function callCard(
  text: string | undefined,
  call?: CallSummary,
  groupId?: string,
  ui?: CallUi,
  entries?: readonly { at: number; call?: CallSummary }[],
  self?: { at: number },
): HTMLElement {
  const ended = Boolean(
    call &&
    entries?.some((item) => {
      const other = item.call;
      return other?.callId === call.callId && item.at > (self?.at ?? 0) && other.state !== "active";
    }),
  );
  const card = h("div", "call-card");
  card.append(ic("phone"), h("span", "call-card-text", text ?? tr("语音通话")));
  if (call?.reason === "interrupted") card.append(h("span", "call-card-ended", tr("已中断")));
  if (call?.mode === "group" && call.state === "active" && !ended) {
    card.classList.add("live");
    card.append(h("span", "call-card-live", tr("进行中")));
    const enter = h("button", "btn call-card-enter", tr("进入会议"));
    enter.type = "button";
    enter.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (groupId) void ui?.openGroup(groupId);
    });
    card.append(enter);
  }
  return card;
}

export function callButton(
  target: { nodeId?: string; nickname: string; online: boolean; capabilities?: string[] },
  start: () => void,
  online?: readonly { nodeId: string; capabilities?: string[] }[],
): HTMLButtonElement {
  const caps = target.capabilities ?? online?.find((p) => p.nodeId === target.nodeId)?.capabilities;
  const supported = caps?.includes("call-v1") === true;
  const label = !target.online ? tr("对方不在线") : !supported ? tr("对方版本不支持通话") : tr("语音通话");
  const btn = iconBtn("phone", label, () => {
    if (!target.online || !supported) return;
    start();
  });
  if (!target.online || !supported) {
    btn.disabled = true;
    btn.classList.add("off");
  }
  return btn;
}
