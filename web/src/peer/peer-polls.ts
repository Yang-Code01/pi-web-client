import { PollGate } from "./poll-gate.ts";

/**
 * 内网通页面自己的轮询闸门（#971）。
 *
 * 父页通过 iframe 的 postMessage 控制这一页：`visible` 暂停 / 恢复轮询；
 * `toggle-mute` / `hangup` / `show` 转发成页面内事件，通话模块接上后直接用。
 */
export const polls = new PollGate();

window.addEventListener("message", (ev) => {
  if (ev.origin !== window.location.origin || ev.source !== window.parent) return;
  const data = ev.data as { type?: string; cmd?: string; visible?: boolean } | null;
  if (data?.type !== "peer-call-cmd") return;
  if (data.cmd === "visible") {
    if (data.visible === false) polls.pause();
    else polls.resume();
    return;
  }
  window.dispatchEvent(new CustomEvent("peer-call-cmd", { detail: data.cmd }));
});
