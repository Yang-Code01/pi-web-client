import { h } from "./dom.ts";
import { tr } from "../i18n/index.ts";
import type { PeerCallState, PeerFrameHost } from "./peer-frame-host.ts";

/**
 * #974：内网通面板收起、通话继续时，主页面底部的通话浮条。
 *
 * 它只读 `PeerFrameHost` 报上来的状态；按钮反过来给 iframe 发命令，不自己碰 WebRTC。
 */
export class PeerCallBar {
  private bar: HTMLElement | null = null;
  private readonly openPanel: () => void;

  constructor(openPanel: () => void) {
    this.openPanel = openPanel;
  }

  sync(frame: PeerFrameHost, state: PeerCallState, parked: boolean): void {
    if (!parked || !state.active) {
      this.hide();
      return;
    }
    const bar = this.bar ?? this.build(frame);
    bar.hidden = false;
    const title = bar.querySelector<HTMLElement>(".peer-call-bar-title");
    if (title) title.textContent = state.title || tr("语音通话");
    const clock = bar.querySelector<HTMLElement>(".peer-call-bar-clock");
    if (clock) clock.textContent = callClock(state.durationSec);
    const mute = bar.querySelector<HTMLButtonElement>(".peer-call-bar-mute");
    if (mute) {
      mute.textContent = state.muted ? tr("开麦") : tr("静音");
      mute.setAttribute("aria-pressed", String(state.muted));
    }
  }

  hide(): void {
    if (this.bar) this.bar.hidden = true;
  }

  destroy(): void {
    this.bar?.remove();
    this.bar = null;
  }

  private build(frame: PeerFrameHost): HTMLElement {
    const bar = h("div", "peer-call-bar");
    bar.setAttribute("role", "status");
    const dot = h("span", "peer-call-bar-dot");
    const title = h("span", "peer-call-bar-title", tr("语音通话"));
    const clock = h("span", "peer-call-bar-clock", "00:00");
    const mute = h("button", "peer-call-bar-mute", tr("静音"));
    mute.setAttribute("type", "button");
    mute.title = tr("静音 / 开麦");
    mute.onclick = () => frame.send("toggle-mute");
    const hang = h("button", "peer-call-bar-hang", tr("挂断"));
    hang.setAttribute("type", "button");
    hang.onclick = () => frame.send("hangup");
    const open = h("button", "peer-call-bar-open", tr("展开"));
    open.setAttribute("type", "button");
    open.title = tr("回到内网通面板");
    open.onclick = () => this.openPanel();
    bar.append(dot, title, clock, mute, hang, open);
    (document.getElementById("app") ?? document.body).append(bar);
    this.bar = bar;
    return bar;
  }
}

function callClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(r).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
