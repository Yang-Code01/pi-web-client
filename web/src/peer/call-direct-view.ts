import { h } from "./dom.ts";
import { hangButton, muteButton, shareButton } from "./call-actions.ts";
import { renderScreenBox, screenAudioButton } from "./call-screen.ts";
import { micHint, micWave } from "./call-mic.ts";
import { tr } from "../i18n/index.ts";

export interface DirectViewState {
  nickname: string;
  relay: boolean;
  status: string;
  muted: boolean;
  quality: string;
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
  const screen = state.screen ? renderScreenBox("call-screen", state.screen.nickname, state.screenStream) : null;
  const av = h("div", "call-av", state.nickname.slice(0, 1));
  const nm = h("div", "call-name", state.nickname);
  const st = h("div", "call-status", state.relay ? tr("已切换到中转") : state.status);
  const quality = h("span", "gc-quality", state.quality ? " · " + state.quality : "");
  quality.dataset.shareQuality = "1";
  st.append(quality);
  const clock = h("div", "call-clock", "00:00");
  const acts = h("div", "call-acts");
  const mute = muteButton(state.muted, actions.onMute);
  const share = shareButton(state.sharing, actions.onShare);
  // 对方正在共享时本地共享没有空位：禁用而不是让点击静默落空。
  if (state.screen && !state.sharing) {
    share.disabled = true;
    share.title = tr("对方正在共享");
  }
  const hang = hangButton(actions.onHangup);
  // 音浪紧跟麦克风：它就是那颗按钮的「到底采到没有」的解释。
  acts.append(mute, micWave(), share, hang);
  if (state.screenAudio) {
    acts.insertBefore(screenAudioButton(state.screenAudioMuted, actions.onScreenAudio), hang);
  }
  if (screen) box.classList.add("screen");
  box.append(...(screen ? [screen, av, nm] : [av, nm]), clock, st, acts, micHint());
  return box;
}
