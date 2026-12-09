import { h } from "./dom.ts";

export const SCREEN_AUDIO_SLOT = { direct: 2, group: 8 } as const;

interface AudioUi {
  mode: "direct" | "group";
  screenAudioEl: HTMLAudioElement | null;
  audioCtx: AudioContext | null;
  sources: Map<string, MediaStreamAudioSourceNode>;
  remoteAudio: HTMLAudioElement | null;
}

/** 共享声与麦克风分开接：屏幕声走独立 audio 元素，不覆盖通话的远端麦克风。 */
export function attachScreenAudio(ui: AudioUi, track: MediaStreamTrack): void {
  if (!ui.screenAudioEl) {
    const audio = h("audio", "call-screen-audio");
    audio.autoplay = true;
    document.body.append(audio);
    ui.screenAudioEl = audio;
  }
  ui.screenAudioEl.srcObject = new MediaStream([track]);
}

/** 远端麦克风：群通话走 WebAudio 混音，1:1 用单个 audio 元素。 */
export function attachMicAudio(ui: AudioUi, track: MediaStreamTrack): void {
  if (track.kind !== "audio") return;
  if (ui.mode === "group") {
    if (!ui.audioCtx) {
      ui.audioCtx = new AudioContext();
      void ui.audioCtx.resume();
    }
    if (ui.sources.has(track.id)) return;
    const source = ui.audioCtx.createMediaStreamSource(new MediaStream([track]));
    source.connect(ui.audioCtx.destination);
    ui.sources.set(track.id, source);
    track.addEventListener("ended", () => {
      source.disconnect();
      if (ui.sources.get(track.id) === source) ui.sources.delete(track.id);
    });
    return;
  }
  if (!ui.remoteAudio) {
    const audio = h("audio", "call-audio");
    audio.autoplay = true;
    document.body.append(audio);
    ui.remoteAudio = audio;
  }
  ui.remoteAudio.srcObject = new MediaStream([track]);
}

/** 接听方补齐所有已存在的音轨，跳过预协商的共享声槽位。 */
export function attachReceiverAudio(
  ui: AudioUi,
  pc: RTCPeerConnection | null,
  screenAudio?: RTCRtpTransceiver | null,
): void {
  const txs = pc?.getTransceivers() ?? [];
  txs.forEach((tx, i) => {
    const screen = screenAudio ? tx === screenAudio : i === SCREEN_AUDIO_SLOT[ui.mode];
    if (!screen && tx.receiver.track?.kind === "audio") attachMicAudio(ui, tx.receiver.track);
  });
}

export function clearScreenAudio(ui: AudioUi): void {
  ui.screenAudioEl?.remove();
  ui.screenAudioEl = null;
}
