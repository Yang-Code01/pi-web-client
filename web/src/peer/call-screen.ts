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
  // 全屏按钮挂在舞台自己身上：它只换 `.call-layer` 的全屏状态，重画面板不会把全屏弄掉。
  const fs = iconBtn("expand", tr("全屏"), (ev) => {
    ev.stopPropagation();
    void toggleStageFullscreen(box);
  });
  fs.classList.add("call-screen-fs");
  box.append(fs);
  return box;
}

/** 全屏的是通话层（`.call-layer`），不是那张会被 `mount()` 换掉的对话框：换掉全屏元素会直接退出全屏。 */
async function toggleStageFullscreen(box: HTMLElement): Promise<void> {
  const layer = box.closest<HTMLElement>(".call-layer");
  if (!layer) return;
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await layer.requestFullscreen();
  } catch {
    // 内嵌页面 / 浏览器策略不让全屏：按钮不假装成功，状态由 fullscreenchange 统一刷。
  }
}

/** 挂在通话页初始化时一次：全屏进出只改一个类，CSS 据此把舞台放大。 */
export function watchStageFullscreen(): void {
  document.addEventListener("fullscreenchange", () => {
    const layer = document.querySelector<HTMLElement>(".call-layer");
    const on = Boolean(document.fullscreenElement) && document.fullscreenElement === layer;
    layer?.classList.toggle("fs-stage", on);
    for (const btn of document.querySelectorAll<HTMLElement>(".call-screen-fs")) {
      btn.title = on ? tr("退出全屏") : tr("全屏");
      btn.setAttribute("aria-label", btn.title);
    }
  });
}

export function screenAudioButton(muted: boolean, action: () => void): HTMLButtonElement {
  const b = iconBtn("speaker", muted ? tr("共享声已静音") : tr("静音共享声"), action);
  b.classList.add("call-share-audio");
  b.classList.toggle("off", muted);
  return b;
}
