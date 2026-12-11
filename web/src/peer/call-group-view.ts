import { h, iconBtn } from "./dom.ts";
import { hangButton, muteButton, shareButton } from "./call-actions.ts";
import { micHint, micWave } from "./call-mic.ts";
import { tr } from "../i18n/index.ts";
import { renderScreenBox, screenAudioButton } from "./call-screen.ts";

export interface GroupPersonView {
  nickname: string;
  state?: string;
}

export interface GroupScreenView {
  nodeId: string;
  nickname: string;
}

export interface GroupViewState {
  title: string;
  people: Map<string, GroupPersonView>;
  speaking: Set<string>;
  myId: string;
  muted: boolean;
  role: "caller" | "callee" | null;
  hostAway: boolean;
  relay: boolean;
  status: string;
  screen: GroupScreenView | null;
  screenStream: MediaStream | null;
  sharing: boolean;
  screenAudio: boolean;
  screenAudioMuted: boolean;
  quality: string;
}

export interface GroupViewActions {
  onMute: () => void;
  onShare: () => void;
  onScreenAudio: () => void;
  onForceStop: () => void;
  onMuteAll: () => void;
  onHangup: () => void;
}

/** 群通话的界面：头像墙，或共享时的「舞台 + 底部头像条」。 */
export function renderGroup(state: GroupViewState, actions: GroupViewActions): HTMLElement {
  const box = h("div", "call-surface group-call");
  const head = h("div", "gc-head");
  const title = h("div", "gc-title", state.title || tr("群通话"));
  const joined = [...state.people.values()].filter((p) => p.state !== "ringing").length;
  const count = h("div", "gc-count", tr("{p1} 人", { p1: String(joined || 1) }));
  head.append(title, count);
  const s = state.screen;
  const stage = s ? renderStage(s, state.screenStream) : null;
  const grid = h("div", `gc-grid${s ? " compact" : ""}`);
  for (const [nodeId, person] of state.people) grid.append(renderPerson(nodeId, person, state));
  const clock = h("div", "call-clock", "00:00");
  const st = h("div", "call-status", state.relay ? tr("已切换到中转") : state.status);
  const quality = h("span", "gc-quality", state.quality ? " · " + state.quality : "");
  quality.dataset.shareQuality = "1";
  st.append(quality);
  const acts = h("div", "call-acts");
  const mute = muteButton(state.muted, actions.onMute);
  acts.append(mute, micWave());
  const share = shareButton(state.sharing, actions.onShare);
  acts.append(share);
  const sound = screenAudioBtn(state, actions);
  if (sound) acts.append(sound);
  appendHostActions(acts, state, actions);
  const hang = hangButton(actions.onHangup);
  acts.append(hang);
  box.append(head);
  if (stage) box.append(stage);
  box.append(grid, clock, st, acts, micHint());
  return box;
}

function appendHostActions(acts: HTMLElement, state: GroupViewState, actions: GroupViewActions): void {
  if (state.role !== "caller") return;
  if (state.screen && state.screen.nodeId !== state.myId) {
    const stop = shareButton(false, actions.onForceStop, true);
    acts.append(stop);
  }
  if (!state.hostAway) {
    const all = iconBtn("mic", tr("全员静音"), actions.onMuteAll);
    all.classList.add("call-muteall");
    acts.append(all);
  }
}

function screenAudioBtn(state: GroupViewState, actions: GroupViewActions): HTMLButtonElement | null {
  if (!state.screenAudio) return null;
  return screenAudioButton(state.screenAudioMuted, actions.onScreenAudio);
}

function renderStage(screen: GroupScreenView, stream: MediaStream | null): HTMLElement {
  return renderScreenBox("gc-screen", screen.nickname, stream);
}

function renderPerson(nodeId: string, person: GroupPersonView, state: GroupViewState): HTMLElement {
  const ringing = person.state === "ringing";
  const tile = h(
    "div",
    `gc-person${ringing ? " ringing" : ""}${state.speaking.has(nodeId) ? " speaking" : ""}${nodeId === state.myId ? " me" : ""}`,
  );
  tile.dataset.nodeId = nodeId;
  tile.append(h("div", "gc-av", person.nickname.slice(0, 1)), h("div", "gc-name", person.nickname));
  if (ringing) tile.append(h("div", "gc-ring", tr("响铃中")));
  if (nodeId === state.myId) tile.append(h("div", "gc-self", tr("我")));
  return tile;
}
