import { h, iconBtn } from "./dom.ts";
import { tr } from "../i18n/index.ts";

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
}

export interface GroupViewActions {
  onMute: () => void;
  onShare: () => void;
  onForceStop: () => void;
  onMuteAll: () => void;
  onHangup: () => void;
}

/** 群通话的界面：头像墙，或共享时的「舞台 + 底部头像条」。 */
export function renderGroup(state: GroupViewState, actions: GroupViewActions): HTMLElement {
  const box = h("div", "call-surface group-call");
  const head = h("div", "gc-head");
  const title = h("div", "gc-title", state.title || tr("群通话"));
  const count = h("div", "gc-count", tr("{p1} 人", { p1: String(state.people.size || 1) }));
  head.append(title, count);
  const s = state.screen;
  const stage = s ? renderStage(s, state.screenStream) : null;
  const grid = h("div", `gc-grid${s ? " compact" : ""}`);
  for (const [nodeId, person] of state.people) grid.append(renderPerson(nodeId, person, state));
  const clock = h("div", "call-clock", "00:00");
  const st = h("div", "call-status", state.relay ? tr("已切换到中转") : state.status);
  const acts = h("div", "call-acts");
  const mute = iconBtn("mic", state.muted ? tr("取消静音") : tr("静音"), actions.onMute);
  mute.classList.add("call-mic");
  mute.classList.toggle("off", state.muted);
  acts.append(mute);
  const share = iconBtn("monitor", state.sharing ? tr("停止共享") : tr("共享屏幕"), actions.onShare);
  share.classList.add("call-share");
  share.classList.toggle("on", state.sharing);
  acts.append(share);
  if (state.role === "caller" && s && s.nodeId !== state.myId) {
    const stop = iconBtn("monitor", tr("停止共享"), actions.onForceStop);
    stop.classList.add("call-share", "force");
    acts.append(stop);
  }
  if (state.role === "caller" && !state.hostAway) {
    const all = iconBtn("mic", tr("全员静音"), actions.onMuteAll);
    all.classList.add("call-muteall");
    acts.append(all);
  }
  const hang = iconBtn("phone", tr("挂断"), actions.onHangup);
  hang.classList.add("call-hang");
  acts.append(hang);
  box.append(head);
  if (stage) box.append(stage);
  box.append(grid, clock, st, acts);
  return box;
}

function renderStage(screen: GroupScreenView, stream: MediaStream | null): HTMLElement {
  const stage = h("div", "gc-screen");
  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;
  if (stream) video.srcObject = stream;
  stage.append(video, h("div", "gc-screen-name", tr("正在共享：{p1}", { p1: screen.nickname })));
  return stage;
}

function renderPerson(nodeId: string, person: GroupPersonView, state: GroupViewState): HTMLElement {
  const tile = h(
    "div",
    `gc-person${state.speaking.has(nodeId) ? " speaking" : ""}${nodeId === state.myId ? " me" : ""}`,
  );
  tile.dataset.nodeId = nodeId;
  tile.append(h("div", "gc-av", person.nickname.slice(0, 1)), h("div", "gc-name", person.nickname));
  if (nodeId === state.myId) tile.append(h("div", "gc-self", tr("我")));
  return tile;
}
