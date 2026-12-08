import { tr } from "../i18n/index.ts";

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
  pc: RTCPeerConnection | null;
  post(kind: string, data: Record<string, unknown>): Promise<unknown>;
  toast(message: string): void;
  paintCurrent(status: string): void;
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
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch {
    return;
  }
  const track = stream.getVideoTracks()[0];
  if (!track) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  try {
    if (ui.mode === "group") {
      await postJson("/api/peer/call/group-share", { callId: ui.active.callId, on: true });
    } else {
      await ui.post("share", { on: true });
      ui.screen = { nodeId: "", nickname: tr("我") };
    }
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    ui.toast((err as Error).message);
    return;
  }
  ui.screenStream = stream;
  ui.sharingScreen = true;
  const sender = ui.videoSender ?? ui.pc?.getTransceivers().find((t) => t.receiver.track.kind === "video")?.sender;
  await sender?.replaceTrack(track).catch(() => undefined);
  track.onended = () => void stopShare(ui);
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
  void ui.videoSender?.replaceTrack(null).catch(() => undefined);
}

export async function forceStopShare(ui: ShareUi): Promise<void> {
  if (!ui.active) return;
  await postJson("/api/peer/call/group-share", { callId: ui.active.callId, on: false, force: true }).catch((err) =>
    ui.toast((err as Error).message),
  );
}
