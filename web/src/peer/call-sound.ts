import { tr } from "../i18n/index.ts";

/**
 * 浏览器把 `AudioContext` 挂起时（最常见：内网通面板是 iframe，用户在**父页面**点了「接听」，
 * iframe 自己没拿到用户手势），`new AudioContext()` 建出来是 `suspended`，`connect(destination)`
 * 接了也不出声 —— 表现就是「通话中，但两边都听不见」。麦克风电平表在挂起的上下文里只会读到 0，
 * 于是又会误报「没收到你的声音」。
 *
 * 这里的做法：把挂起的上下文登记起来，等这个文档的下一次点击 / 按键就 `resume()`。
 * `audioBlocked()` 只统计**播放在用的**上下文：真被拦住了就说清楚「点一下面板继续」，
 * 别让人盯着静音干猜。
 */
const pending = new Set<AudioContext>();
let bound = false;

function wake(): void {
  for (const ctx of [...pending]) {
    void ctx
      .resume()
      .then(() => {
        if (ctx.state === "running") pending.delete(ctx);
      })
      .catch(() => undefined);
  }
}

function bind(): void {
  if (bound) return;
  bound = true;
  document.addEventListener("pointerdown", wake, true);
  document.addEventListener("keydown", wake, true);
}

function watch(ctx: AudioContext, register: boolean): void {
  void ctx
    .resume()
    .then(() => {
      if (ctx.state === "running") pending.delete(ctx);
    })
    .catch(() => undefined);
  if (register) pending.add(ctx);
  bind();
}

/** 麦克风电平表这类「只用来分析」的上下文：挂起就等手势，不参与播放提示。 */
export function resumeAudio(ctx: AudioContext): void {
  if (ctx.state === "running") return;
  watch(ctx, false);
}

/** 真正出声的混音上下文：挂起时界面要提示「点一下继续」，而不是装作在播。 */
export function resumePlayback(ctx: AudioContext): void {
  if (ctx.state === "running") return;
  watch(ctx, true);
}

/** 还有播放上下文被挂起：界面要提示，而不是让人盯着静音干猜。 */
export function audioBlocked(): boolean {
  for (const ctx of [...pending]) if (ctx.state !== "running") return true;
  return false;
}

export function audioBlockedHint(): string {
  return audioBlocked() ? tr("对方的声音被浏览器拦住了：点一下通话面板继续") : "";
}
