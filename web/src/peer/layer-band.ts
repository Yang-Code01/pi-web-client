/**
 * 浮层的层带（用户 2026-12-05：内网通「在文件选择器里点预览，预览画面没压在选择器之上」）。
 *
 * 这一页的层带是：`#layer`（预览弹窗 / 菜单 / 看图器，z-index 40，自成层叠上下文）<
 * `#picker`（文件选择器，60）< `.toast`（70）；表格浮窗 `.sd` 挂在 body 上，是 46 / front 47。
 * 所以从选择器里点开的预览（弹窗与表格浮窗都一样）默认画在选择器**底下**。
 *
 * 修法不在各处改 z-index，而是只在「选择器开着时开预览」那一刻抬一层、关掉时落回来：
 * `#layer` 加 `.over-picker`（65，见 peer.css），表格浮窗加 `.hi`（83，sheet.css 本来就有这一档）。
 */
import type { SheetDialog } from "../sheet/dialog.ts";

export interface LayerBandHost {
  /** `#layer`：预览弹窗 / 菜单 / 看图器都挂在这里。 */
  layer: HTMLElement;
  /** `#picker`：文件选择器。 */
  picker: HTMLElement;
  /** 清空 `#layer` 之前的收尾：看图器要自己拆（`viewerDestroy`）。 */
  onClearLayer: () => void;
  /** 选择器关掉之后：把已选清单清空。 */
  onPickerClosed: () => void;
  /** 当前那扇表格浮窗（没有就是 null）。 */
  sheet: () => SheetDialog | null;
}

export class LayerBand {
  private readonly host: LayerBandHost;

  constructor(host: LayerBandHost) {
    this.host = host;
  }

  /** 选择器开着时把刚开出来的预览 / 表格浮窗抬到它之上；没开就什么都不做。 */
  lift(): void {
    if (this.host.picker.hidden) return;
    this.host.layer.classList.add("over-picker");
    this.host.sheet()?.root.classList.add("hi");
  }

  /** 最上面那层关了（或选择器关了）：回到平时的层带。 */
  drop(): void {
    this.host.layer.classList.remove("over-picker");
    this.host.sheet()?.root.classList.remove("hi");
  }

  /** 关掉 `#layer` 里最上面那层：预览弹窗 / 菜单 / 看图器。 */
  closeLayer(): void {
    this.host.onClearLayer();
    this.host.layer.replaceChildren();
    this.drop();
  }

  /** 关掉文件选择器。 */
  closePicker(): void {
    this.host.picker.hidden = true;
    this.drop();
    this.host.onPickerClosed();
  }
}
