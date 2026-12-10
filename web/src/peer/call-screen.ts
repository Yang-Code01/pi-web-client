import { h, iconBtn } from "./dom.ts";
import { tr } from "../i18n/index.ts";

/** 1:1 与群通话共用的共享舞台：深色底上的 video + 「正在共享」标签。 */
export function renderScreenBox(className: string, nickname: string, stream: MediaStream | null): HTMLElement {
  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;
  if (stream) video.srcObject = stream;
  const box = h("div", className);
  box.append(video, h("div", "gc-screen-name", tr("正在共享：{p1}", { p1: nickname })));
  return box;
}

export function screenAudioButton(muted: boolean, action: () => void): HTMLButtonElement {
  const b = iconBtn("speaker", muted ? tr("共享声已静音") : tr("静音共享声"), action);
  b.classList.add("call-share-audio");
  b.classList.toggle("off", muted);
  return b;
}
