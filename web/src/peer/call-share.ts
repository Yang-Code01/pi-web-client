import { tr } from "../i18n/index.ts";
import { applyShareQuality, constraintsFor, qualityFor } from "./share-quality.ts";

interface ScreenInfo {
  nodeId: string;
  nickname: string;
}

/** 共享屏幕需要的 CallUi 状态；放进独立模块，避免 call-ui 继续长胖。 */
export interface ShareUi {
  active: { callId: string; peer: ScreenInfo } | null;
  mode: "direct" | "group";
  screen: ScreenInfo | null;
  screenStream: MediaStream | null;
  sharingScreen: boolean;
  videoSender: RTCRtpSender | null;
  screenAudioTrack: MediaStreamTrack | null;
  screenAudioSender: RTCRtpSender | null;
  screenAudioMuted: boolean;
  shareTier: string;
  people: ReadonlyMap<string, unknown>;
  pc: RTCPeerConnection | null;
  post(kind: string, data: Record<string, unknown>): Promise<unknown>;
  toast(message: string): void;
  paintCurrent(status: string): void;
}

async function announceShare(ui: ShareUi, audio: boolean): Promise<void> {
  if (ui.active && ui.mode === "group") {
    await postJson("/api/peer/call/group-share", { callId: ui.active.callId, on: true, audio });
    return;
  }
  await ui.post("share", { on: true, audio });
  ui.screen = { nodeId: "", nickname: tr("我") };
}

function videoSender(ui: ShareUi): RTCRtpSender | null {
  return ui.videoSender ?? ui.pc?.getTransceivers().find((t) => t.receiver.track.kind === "video")?.sender ?? null;
}

async function postJson(url: string, body: unknown): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
}

export function handleDirectShare(on: boolean, ui: ShareUi): void {
  if (!ui.active) return;
  if (on) {
    ui.screen = ui.active.peer;
  } else {
    ui.screen = null;
    ui.screenStream = null;
  }
  ui.paintCurrent(tr("通话中"));
}

export async function startShare(ui: ShareUi): Promise<void> {
  if (!ui.active || ui.screen || ui.sharingScreen) return;
  let stream: MediaStream;
  try {
    // 浏览器不支持/来源没声音时只会回视频轨，下面按实际轨道降级。
    const q = qualityFor(ui.people.size || 1);
    ui.shareTier = q.tier;
    stream = await navigator.mediaDevices.getDisplayMedia({ video: constraintsFor(q), audio: true });
  } catch {
    return;
  }
  const track = stream.getVideoTracks()[0];
  const audio = stream.getAudioTracks()[0] ?? null;
  if (!track) {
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
  ui.screenStream = stream;
  ui.sharingScreen = true;
  ui.screenAudioTrack = audio;
  ui.screenAudioMuted = false;
  const sender = videoSender(ui);
  await sender?.replaceTrack(track).catch(() => undefined);
  await applyShareQuality(stream, sender, ui.shareTier);
  await ui.screenAudioSender?.replaceTrack(audio).catch(() => undefined);
  track.onended = () => void stopShare(ui);
  if (audio) ui.toast(tr("建议戴耳机，避免回声"));
  else ui.toast(tr("该来源不支持声音"));
  ui.paintCurrent(tr("通话中"));
}

export async function stopShare(ui: ShareUi): Promise<void> {
  if (!ui.active) return;
  stopLocalScreen(ui);
  if (ui.mode === "group") {
    await postJson("/api/peer/call/group-share", { callId: ui.active.callId, on: false }).catch(() => undefined);
  } else {
    ui.screen = null;
    await ui.post("share", { on: false }).catch(() => undefined);
  }
  ui.paintCurrent(tr("通话中"));
}

export function stopLocalScreen(ui: ShareUi): void {
  ui.screenStream?.getTracks().forEach((t) => t.stop());
  ui.screenStream = null;
  ui.sharingScreen = false;
  ui.screenAudioTrack = null;
  ui.screenAudioMuted = false;
  void ui.videoSender?.replaceTrack(null).catch(() => undefined);
  void ui.screenAudioSender?.replaceTrack(null).catch(() => undefined);
}

/** 共享者单独开关共享声：只切音轨，不动麦克风。 */
export function toggleScreenAudio(ui: ShareUi): void {
  const track = ui.screenAudioTrack;
  if (!track) return;
  ui.screenAudioMuted = !ui.screenAudioMuted;
  track.enabled = !ui.screenAudioMuted;
  ui.paintCurrent(tr("通话中"));
}

export async function forceStopShare(ui: ShareUi): Promise<void> {
  if (!ui.active) return;
  await postJson("/api/peer/call/group-share", { callId: ui.active.callId, on: false, force: true }).catch((err) =>
    ui.toast((err as Error).message),
  );
}
