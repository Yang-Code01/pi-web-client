import { iconBtn, h } from "./dom.ts";
import { ic } from "./icons.ts";
import { tr } from "../i18n/index.ts";
import { CALL_CAPABILITY } from "./capabilities.ts";
import { durationText } from "./call-time.ts";
import { CallUi } from "./call-ui.ts";
import type { CallUiHost } from "./call-types.ts";

/** 把通话 UI 的装配留在这一层：main.ts 只留「按钮放哪、卡片怎么画」两处接线。 */
export function initCallHost(host: CallUiHost): CallUi {
  const ui = new CallUi(host);
  window.addEventListener("message", (ev: MessageEvent) => {
    if (ev.source !== window.parent || ev.origin !== window.location.origin) return;
    const data = ev.data as { type?: string; cmd?: string; visible?: boolean; action?: string } | null;
    if (data?.type !== "peer-call-cmd") return;
    // visible 只由 peer-polls 管：它要同时暂停消息/线程/联系人轮询。
    if (data.cmd === "visible") return;
    ui.command(data);
  });
  return ui;
}

export interface CallSummary {
  callId: string;
  mode?: "direct" | "group";
  state: string;
  startedAt?: number;
  endedAt?: number;
  reason?: string;
}

export function callLabel(call: CallSummary, text?: string): string {
  if (call.state === "missed") return tr("未接来电");
  if (call.state === "declined") return tr("已拒绝");
  if (call.state === "busy") return tr("对方正在通话中");
  if (call.state === "dnd") return tr("对方勿扰");
  if (call.state === "failed") return tr("通话失败");
  if (call.state === "active" || call.state === "ended") {
    const noun = call.mode === "group" ? tr("群通话") : tr("语音通话");
    const seconds = call.startedAt
      ? Math.max(0, Math.floor(((call.endedAt ?? Date.now()) - call.startedAt) / 1000))
      : undefined;
    return seconds === undefined ? noun : `${noun} ${durationText(seconds)}`;
  }
  return text ?? (call.mode === "group" ? tr("群通话") : tr("语音通话"));
}

export function callCard(text: string | undefined, call?: CallSummary, groupId?: string, ui?: CallUi): HTMLElement {
  const card = h("div", "call-card");
  card.append(ic("phone"), h("span", "call-card-text", call ? callLabel(call, text) : (text ?? tr("语音通话"))));
  if (call?.reason === "interrupted") card.append(h("span", "call-card-ended", tr("已中断")));
  // 群通话的「进行中」以服务端 state 为准：主持人挂断后历史里可能已有 ended 记录，
  // 但会议还在，卡片仍要能点回去。
  if (call?.mode === "group" && call.state === "active") {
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
  // 能力未知 ≠ 不支持：刚进页面时 view 还没回来，按钮先按可用画，服务端会再拒。
  const supported = caps ? caps.includes(CALL_CAPABILITY) : true;
  let label = tr("语音通话");
  if (!target.online) label = tr("对方不在线");
  else if (!supported) label = tr("对方版本不支持通话");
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
