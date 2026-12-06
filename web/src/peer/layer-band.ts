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
 * 预览挂上 DOM 之后才调 `sync()`（早于 append 抬不起来），所以不需要另一份「先抬再抬」的判据。
 *
 * 表格浮窗只在**它是从选择器里点开的**时候才抬到 `.hi`（`adoptSheet()` 记下这一扇）：从聊天卡片
 * 里先开着浮窗、再点「发文件」时，选择器（60）该压在浮窗（46/47）上面，Esc 也该先关选择器 —— 不能
 * 因为选择器开了就把一扇不相干的浮窗突然抬到它上面去（PR #898 第三轮评审）。
 */
import type { SheetDialog } from "../sheet/dialog.ts";
import { exitFullscreenQuietly } from "./modal-move.ts";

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
  /** `#layer` 里那几层自己挂的 Esc 监听：关层时要一并摘掉，不然下一次按 Esc 会重复触发。 */
  private readonly escHandlers = new Set<(ev: KeyboardEvent) => void>();
  /** 从选择器里点开的那扇表格浮窗（只有它该抬到选择器之上）；换一扇 / 关掉就没了。 */
  private raisedSheet: SheetDialog | null = null;

  constructor(host: LayerBandHost) {
    this.host = host;
  }

  /**
   * 按**当前真实状态**重算层带，而不是「谁关了就把自己那一档摘掉」。
   *
   * 预览弹窗与表格浮窗可以同时开着（选择器里先点 xlsx、再点另一个文件的「预览」）：此时
   * 关掉其中一层，另一层必须留在选择器之上。早先那种无条件 `drop()` 会把另一层一起落回去
   * （PR #898 评审）。
   *
   * 判据：`#layer` 里有东西 + 选择器开着 → `.over-picker`；表格浮窗在 + 选择器开着 + **它是从
   * 选择器里点开的** → `.hi`。每次开 / 关一层都调它（挂在 DOM 之后），不再另写一份抬升分支。
   */
  sync(): void {
    const over = !this.host.picker.hidden;
    this.host.layer.classList.toggle("over-picker", over && this.host.layer.childElementCount > 0);
    const sheet = this.host.sheet();
    if (!sheet) this.raisedSheet = null;
    sheet?.root.classList.toggle("hi", over && sheet === this.raisedSheet);
  }

  /**
   * 表格浮窗挂上 `body` 之后认领一次：选择器开着时点开的才记成「选择器的预览」。
   * 从聊天卡片里点开的那扇（选择器没开）不记，所以后面选择器开了也不会把它抬上来。
   */
  adoptSheet(): void {
    this.raisedSheet = this.host.picker.hidden ? null : this.host.sheet();
    this.sync();
  }

  /**
   * 现在「谁在最上面」由浮窗说了算 —— 判据直接读它**实际**的 `.hi`，不另猜一遍
   * （「有浮窗 + 选择器开着」与真实层带可能不一致，PR #898 第三轮评审）。
   */
  sheetOnTop(): boolean {
    return this.host.sheet()?.root.classList.contains("hi") === true;
  }

  /**
   * `#layer` 里那一层的 Esc 收尾（捕获阶段）。两层同开时表格浮窗（83）压在弹窗（65）之上，用户
   * 看到最上面是浮窗，这一按就该归浮窗：所以浮窗在的时候**不截断**，留给浮窗自己（查找栏收起、
   * 取消单元格编辑）和那条全局监听（`sheetOnTop()` 优先）。早先无条件 `stopPropagation()` 会让
   * 浮窗按一次 Esc 只关掉被盖住的弹窗、浮窗自己的 Esc 也被吃掉（PR #898 评审）。
   */
  bindLayerEsc(close: () => void): void {
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape" || this.sheetOnTop()) return;
      // 预览开着真·全屏时，这一按 Esc 归浏览器（退出全屏）：先吃掉，别顺手把预览也关了。
      const doc = this.host.layer.ownerDocument;
      if (doc.fullscreenElement) {
        ev.stopPropagation();
        exitFullscreenQuietly(doc);
        return;
      }
      // 捕获阶段就把这一下吃掉：不冒泡到「Esc 关选择器」那条全局监听
      // （否则在预览里按 Esc，预览关了、下面的选择器也一起关了）。
      ev.stopPropagation();
      close();
    };
    this.escHandlers.add(onKey);
    document.addEventListener("keydown", onKey, true);
  }

  /** 关掉 `#layer` 里最上面那层：预览弹窗 / 菜单 / 看图器。 */
  closeLayer(): void {
    for (const onKey of this.escHandlers) document.removeEventListener("keydown", onKey, true);
    this.escHandlers.clear();
    this.host.onClearLayer();
    this.host.layer.replaceChildren();
    this.sync();
  }

  /** 关掉文件选择器。 */
  closePicker(): void {
    this.host.picker.hidden = true;
    this.raisedSheet = null;
    this.sync();
    this.host.onPickerClosed();
  }
}
