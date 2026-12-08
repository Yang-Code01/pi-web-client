import { h, iconBtn } from "./dom.ts";
import { tr } from "../i18n/index.ts";

export interface DirectViewState {
  nickname: string;
  relay: boolean;
  status: string;
  muted: boolean;
}

export interface DirectViewActions {
  onMute: () => void;
  onHangup: () => void;
}

/** 1:1 通话面板。 */
export function renderDirect(state: DirectViewState, actions: DirectViewActions): HTMLElement {
  const box = h("div", "call-surface");
  const av = h("div", "call-av", state.nickname.slice(0, 1));
  const nm = h("div", "call-name", state.nickname);
  const st = h("div", "call-status", state.relay ? tr("已切换到中转") : state.status);
  const clock = h("div", "call-clock", "00:00");
  const acts = h("div", "call-acts");
  const mute = iconBtn("mic", state.muted ? tr("取消静音") : tr("静音"), actions.onMute);
  mute.classList.add("call-mic");
  mute.classList.toggle("off", state.muted);
  const hang = iconBtn("phone", tr("挂断"), actions.onHangup);
  hang.classList.add("call-hang");
  acts.append(mute, hang);
  box.append(av, nm, clock, st, acts);
  return box;
}
