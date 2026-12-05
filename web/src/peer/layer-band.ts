/**
 * 浮层的层带（用户 2026-12-05：内网通「在文件选择器里点预览，预览画面没压在选择器之上」）。
 *
 * 这一页的层带是：`#layer`（预览弹窗 / 菜单 / 看图器，z-index 40，自成层叠上下文）<
 * `#picker`（文件选择器，60）< `.toast`（70）；表格浮窗 `.sd` 挂在 body 上，是 46 / front 47。
 * 所以从选择器里点开的预览（弹窗与表格浮窗都一样）默认画在选择器**底下**。
 *
 * 修法不在各处改 z-index，而是只在「选择器开着时开着预览」时抬一层、关掉时落回来：
 * `#layer` 加 `.over-picker`（65，见 peer.css），表格浮窗加 `.hi`（83，sheet.css 本来就有这一档）。
 * 抬落都走 `sync()`：按当前真实状态重算，两层同时开着时关掉一层不会把另一层带下去。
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

  /** 刚开出一层预览（弹窗已挂进 `#layer` / 浮窗已挂上 `body`）：选择器开着就把它抬上去。 */
  lift(): void {
    if (this.host.picker.hidden) return;
    this.host.layer.classList.add("over-picker");
    this.host.sheet()?.root.classList.add("hi");
  }

  /**
   * 按**当前真实状态**重算层带，而不是「谁关了就把自己那一档摘掉」。
   *
   * 预览弹窗与表格浮窗可以同时开着（选择器里先点 xlsx、再点另一个文件的「预览」）：此时
   * 关掉其中一层，另一层必须留在选择器之上。早先那种无条件 `drop()` 会把另一层一起落回去
   * （PR #898 评审）。
   *
   * 判据：`#layer` 里有东西 + 选择器开着 → `.over-picker`；表格浮窗在 + 选择器开着 → `.hi`。
   */
  sync(): void {
    const over = !this.host.picker.hidden;
    this.host.layer.classList.toggle("over-picker", over && this.host.layer.childElementCount > 0);
    this.host.sheet()?.root.classList.toggle("hi", over);
  }

  /** 关掉 `#layer` 里最上面那层：预览弹窗 / 菜单 / 看图器。 */
  closeLayer(): void {
    this.host.onClearLayer();
    this.host.layer.replaceChildren();
    this.sync();
  }

  /** 关掉文件选择器。 */
  closePicker(): void {
    this.host.picker.hidden = true;
    this.sync();
    this.host.onPickerClosed();
  }
}
