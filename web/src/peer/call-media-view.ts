import { tr } from "../i18n/index.ts";

export function paintSpeaking(layer: HTMLElement | null, speaking: Set<string>): void {
  for (const tile of layer?.querySelectorAll<HTMLElement>(".gc-person") ?? []) {
    tile.classList.toggle("speaking", speaking.has(tile.dataset.nodeId ?? ""));
  }
}

export function paintMic(layer: HTMLElement | null, muted: boolean): void {
  const btn = layer?.querySelector<HTMLElement>(".call-mic");
  if (!btn) return;
  btn.classList.toggle("off", muted);
  btn.title = muted ? tr("取消静音") : tr("静音");
  btn.setAttribute("aria-label", btn.title);
}
