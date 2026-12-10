/**
 * 「当前会话不存在」横幅的文案（从 `app.ts` 搬出来，D498 的行数棘轮）。
 *
 * 横幅本身在 `build()` 里画好，这里只负责按当前语言把字与提示重写一遍：切语言、重新接管之后
 * 都会再叫一次。一个按钮 + 一句说明，没有状态。
 */
import { tr } from "./i18n/index.ts";

export function paintReclaimBanner(box: HTMLElement | null, textEl: HTMLElement | null): void {
  if (!box || !textEl) return;
  textEl.textContent = tr("当前会话不存在。重新接管后可以继续使用。");
  const action = box.querySelector("button:not(.session-reclaim-close)");
  if (action) action.textContent = tr("重新接管");
  const close = box.querySelector<HTMLButtonElement>(".session-reclaim-close");
  if (close) {
    close.title = tr("关闭提示");
    close.setAttribute("aria-label", close.title);
  }
}
