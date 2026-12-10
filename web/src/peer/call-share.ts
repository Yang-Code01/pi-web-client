import { tr } from "../i18n/index.ts";
import { applyShareQuality, constraintsFor, qualityOf } from "./share-quality.ts";

interface ScreenInfo {
  nodeId: string;
  nickname: string;
}

/** 共享屏幕需要的 CallUi 状态；放进独立模块，避免 call-ui 继续长胖。 */
export interface ShareUi {
  active: { callId: string; peer: ScreenInfo } | null;
  mode: "direct" | "group";
  screen: ScreenInfo | null;
  localScreenStream: MediaStream | null;
  sharingScreen: boolean;
  videoSender: RTCRtpSender | null;
  screenAudioTrack: MediaStreamTrack | null;
  screenAudioSender: RTCRtpSender | null;
  screenAudioMuted: boolean;
  screenAudioEl: HTMLAudioElement | null;
  shareTier: string;
  pc: RTCPeerConnection | null;
  post(kind: string, data: Record<string, unknown>): Promise<unknown>;
  toast(message: string): void;
  paintCurrent(status: string): void;
}

async function announceShare(ui: ShareUi, audio: boolean): Promise<void> {
  if (ui.active && ui.mode === "group") {
    await ui.post("group-share", { callId: ui.active.callId, on: true, audio });
    return;
  }
  await ui.post("share", { on: true, audio });
  ui.screen = { nodeId: "", nickname: tr("我") };
}

function videoSender(ui: ShareUi): RTCRtpSender | null {
  return ui.videoSender ?? ui.pc?.getTransceivers().find((t) => t.receiver.track.kind === "video")?.sender ?? null;
}

export function handleDirectShare(on: boolean, ui: ShareUi, self = false): void {
  if (!ui.active) return;
  if (on) {
    // 直连共享者自己也会收到 share 事件；标成「我」，别把刚写好的标签覆盖成对方。
    ui.screen = self ? { nodeId: "", nickname: tr("我") } : ui.active.peer;
  } else {
    // 观看端保留预协商的接收轨：stop 掉它，下一轮共享就没有画面了。
    ui.screen = null;
  }
  ui.paintCurrent(tr("通话中"));
}

export async function startShare(ui: ShareUi): Promise<void> {
  if (!ui.active || ui.screen || ui.sharingScreen) return;
  const stream = await pickDisplay(ui);
  if (!stream) return;
  const track = stream.getVideoTracks()[0];
  const audio = stream.getAudioTracks()[0] ?? null;
  if (!track || !ui.active) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  try {
    await announceShare(ui, Boolean(audio));
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    ui.toast((err as Error).message);
    return;
  }
  if (!ui.active) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  ui.localScreenStream = stream;
  ui.sharingScreen = true;
  ui.screenAudioTrack = audio;
  ui.screenAudioMuted = false;
  const sender = videoSender(ui);
  await sender?.replaceTrack(track).catch(() => undefined);
  await applyShareQuality(stream, sender, ui.shareTier);
  await ui.screenAudioSender?.replaceTrack(audio).catch(() => undefined);
  track.onended = () => void stopShare(ui);
  ui.toast(audio ? tr("建议戴耳机，避免回声") : tr("该来源不支持声音"));
  ui.paintCurrent(tr("通话中"));
}

async function pickDisplay(ui: ShareUi): Promise<MediaStream | null> {
  try {
    // 浏览器不支持/来源没声音时只会回视频轨，下面按实际轨道降级。
    const q = qualityOf(ui.shareTier || "high");
    ui.shareTier = q.tier;
    return await navigator.mediaDevices.getDisplayMedia({ video: constraintsFor(q), audio: true });
  } catch (err) {
    const name = (err as DOMException)?.name;
    if (name !== "NotAllowedError") ui.toast((err as Error).message || tr("无法共享屏幕"));
    return null;
  }
}

export async function stopShare(ui: ShareUi): Promise<void> {
  if (!ui.active) return;
  stopLocalScreen(ui);
  ui.screen = null;
  if (ui.mode === "group") {
    await ui
      .post("group-share", { callId: ui.active.callId, on: false })
      .catch((err) => ui.toast((err as Error).message || tr("停止共享失败")));
  } else {
    await ui.post("share", { on: false }).catch((err) => ui.toast((err as Error).message || tr("停止共享失败")));
  }
  ui.paintCurrent(tr("通话中"));
}

export function stopLocalScreen(ui: ShareUi): void {
  ui.localScreenStream?.getTracks().forEach((t) => t.stop());
  ui.localScreenStream = null;
  ui.sharingScreen = false;
  ui.screenAudioTrack = null;
  ui.screenAudioMuted = false;
  void ui.videoSender?.replaceTrack(null).catch(() => undefined);
  void ui.screenAudioSender?.replaceTrack(null).catch(() => undefined);
}

/** 共享者单独开关共享声：只切音轨，不动麦克风；观看端切自己那条 audio 的静音。 */
export function toggleScreenAudio(ui: ShareUi): void {
  const track = ui.screenAudioTrack;
  ui.screenAudioMuted = !ui.screenAudioMuted;
  if (track) track.enabled = !ui.screenAudioMuted;
  else if (ui.screenAudioEl) ui.screenAudioEl.muted = ui.screenAudioMuted;
  ui.paintCurrent(tr("通话中"));
}

export async function forceStopShare(ui: ShareUi): Promise<void> {
  if (!ui.active) return;
  await ui
    .post("group-share", { callId: ui.active.callId, on: false, force: true })
    .catch((err) => ui.toast((err as Error).message));
}
