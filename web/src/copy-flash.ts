/**
 * 复制成功 / 失败的就地反馈：按钮变 ✓（失败变 ✕）一秒多再变回 ⧉。
 *
 * 代码块角标与消息头那颗 ⧉ 共用这一份 —— 两处各写一遍的话，总有一处忘了连点时清掉上一个定时器：
 * 连点两次，第一个 timeout 会把第二个 ✓ 提前抹掉。
 */
import { tr } from "./i18n/index.ts";

/** 每颗按钮自己的恢复定时器。 */
const timers = new WeakMap<HTMLButtonElement, number>();

export function flashCopy(btn: HTMLButtonElement, ok: boolean): void {
  window.clearTimeout(timers.get(btn));
  btn.dataset.state = ok ? "ok" : "fail";
  btn.textContent = ok ? "✓" : "✕";
  btn.title = ok ? tr("已复制") : tr("复制失败：这个地址拿不到剪贴板");
  const restore = window.setTimeout(
    () => {
      btn.dataset.state = "";
      btn.textContent = "⧉";
      btn.title = btn.dataset.label ?? btn.title;
    },
    ok ? 900 : 1600,
  );
  timers.set(btn, restore);
}

/** 跑一次复制再把结果画到按钮上（调用方只管 `void` 出去）。 */
export async function copyAndFlash(btn: HTMLButtonElement, run: () => Promise<boolean>): Promise<void> {
  flashCopy(btn, await run());
}
