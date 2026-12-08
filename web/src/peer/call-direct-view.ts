import { h, iconBtn } from "./dom.ts";
import { tr } from "../i18n/index.ts";

export interface DirectViewState {
  nickname: string;
  relay: boolean;
  status: string;
  muted: boolean;
  screen: { nickname: string } | null;
  screenStream: MediaStream | null;
  sharing: boolean;
  screenAudio: boolean;
  screenAudioMuted: boolean;
}

export interface DirectViewActions {
  onMute: () => void;
  onShare: () => void;
  onScreenAudio: () => void;
  onHangup: () => void;
}

/** 1:1 通话面板。 */
export function renderDirect(state: DirectViewState, actions: DirectViewActions): HTMLElement {
  const box = h("div", "call-surface");
  const screen = state.screen ? renderScreen(state.screen, state.screenStream) : null;
  const av = h("div", "call-av", state.nickname.slice(0, 1));
  const nm = h("div", "call-name", state.nickname);
  const st = h("div", "call-status", state.relay ? tr("已切换到中转") : state.status);
  const clock = h("div", "call-clock", "00:00");
  const acts = h("div", "call-acts");
  const mute = iconBtn("mic", state.muted ? tr("取消静音") : tr("静音"), actions.onMute);
  mute.classList.add("call-mic");
  mute.classList.toggle("off", state.muted);
  const share = iconBtn("monitor", state.sharing ? tr("停止共享") : tr("共享屏幕"), actions.onShare);
  share.classList.add("call-share");
  share.classList.toggle("on", state.sharing);
  const hang = iconBtn("phone", tr("挂断"), actions.onHangup);
  hang.classList.add("call-hang");
  acts.append(mute, share, hang);
  if (state.sharing && state.screenAudio) {
    const sound = iconBtn(
      "speaker",
      state.screenAudioMuted ? tr("共享声已静音") : tr("静音共享声"),
      actions.onScreenAudio,
    );
    sound.classList.add("call-share-audio");
    sound.classList.toggle("off", state.screenAudioMuted);
    acts.insertBefore(sound, hang);
  }
  if (screen) box.classList.add("screen");
  box.append(...(screen ? [screen, av, nm] : [av, nm]), clock, st, acts);
  return box;
}

function renderScreen(screen: { nickname: string }, stream: MediaStream | null): HTMLElement {
  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;
  if (stream) video.srcObject = stream;
  const box = h("div", "call-screen");
  box.append(video, h("div", "gc-screen-name", tr("正在共享：{p1}", { p1: screen.nickname })));
  return box;
}
