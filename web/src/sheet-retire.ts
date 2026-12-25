import { LEAVE_MS, startLeaving } from "./modal.ts";
import type { SheetKind } from "./sheet-host.ts";

/**
 * 关掉面板层（`this.sheet`）并放退场动画。同一轮同步代码里又开了新面板时：
 * 同一种面板（重画）当场移除旧的并给新面板挂 `mac-instant` 跳过入场；
 * 换到别的面板（设置 → 展示等）旧的那份自己演完退场、新的正常演入场，不能把新面板的入场动画一并掐掉。
 */
export function retireSheetNode(
  node: HTMLElement | null,
  kind: SheetKind | null,
  live: () => { sheet: HTMLElement | null; sheetKind: SheetKind | null },
): void {
  if (!node) return;
  if (!startLeaving(node)) {
    node.remove();
    return;
  }
  queueMicrotask(() => {
    const current = live();
    if (current.sheet && current.sheet !== node && current.sheetKind === kind) {
      node.remove();
      current.sheet.classList.add("mac-instant");
      return;
    }
    window.setTimeout(() => node.remove(), LEAVE_MS);
  });
}
