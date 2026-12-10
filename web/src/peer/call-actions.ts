import { iconBtn } from "./dom.ts";
import { tr } from "../i18n/index.ts";

/** 1:1 与群通话共用的三颗圆形按钮，避免两套视图各抄一份。 */
export function muteButton(muted: boolean, onClick: () => void): HTMLButtonElement {
  const btn = iconBtn("mic", muted ? tr("取消静音") : tr("静音"), onClick);
  btn.classList.add("call-mic");
  btn.classList.toggle("off", muted);
  return btn;
}

export function shareButton(sharing: boolean, onClick: () => void, force = false): HTMLButtonElement {
  const btn = iconBtn("monitor", force || sharing ? tr("停止共享") : tr("共享屏幕"), onClick);
  btn.classList.add("call-share");
  btn.classList.toggle("on", sharing);
  btn.classList.toggle("force", force);
  return btn;
}

export function hangButton(onClick: () => void): HTMLButtonElement {
  const btn = iconBtn("phone", tr("挂断"), onClick);
  btn.classList.add("call-hang");
  return btn;
}
