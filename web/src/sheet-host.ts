/**
 * 底部面板（sheet）的生命周期接口（docs/PLAN-app-split.md 第 0 阶段）。
 *
 * 从 app.ts 拆出去的弹层模块只通过这几个方法开关面板，不碰 App 的 `sheet` / `sheetKind` 字段。
 * 一扇面板的标准写法：
 *
 * ```ts
 * host.begin("model");                    // 关掉当前面板（含子层），登记新面板的种类
 * const back = el("div", "sheet-back");   // …建 DOM…
 * host.mount(back, () => { this.x = null }); // 挂上去 + 注册 Esc 层；面板被关时回调清理模块自己的状态
 * ```
 *
 * 异步回来的结果先问 `host.isCurrent(back)`：用户可能已经关掉或换了面板。
 */
import type { SurfaceKind, SurfaceOpts } from "./modal.ts";

/** 当前面板是哪一种：App 的几处逻辑按它决定要不要重画（例如模型目录到了只重画 "model"）。 */
export type SheetKind =
  | "model"
  | "display"
  | "new"
  | "manage"
  | "keys"
  | "tree"
  | "settings"
  | "share"
  | "ext"
  | "skillstore"
  | "peer"
  | "intro"
  | "theme-intro"
  | "bg"
  | "wsnew"
  | "wsdelete"
  | "context"
  | "session-stats"
  | "context-insights"
  | "filesearch"
  | "weather";

/** 盖在面板上的子弹窗种类（上下文那两扇 + 差分 + 设置→默认模型的模型窗）；只关子层，底下面板不动。 */
export type SubSheetKind = "policy" | "handoff" | "diff" | "model-pick";

export interface SheetHost {
  /** 关掉当前面板（连同子层与各面板的句柄），再把种类登记为 `kind`。开新面板前先调它。 */
  begin(kind: SheetKind | null): void;
  /**
   * 把建好的遮罩 `back` 挂上去，登记成当前面板（Esc 关闭、预览层带跟着让位）。
   * `onClose` 在这扇面板被关掉或被下一扇替换时调用一次，用来清理模块自己的状态。
   */
  mount(back: HTMLElement, onClose?: () => void): void;
  /** 关掉当前面板。 */
  close(): void;
  /** `back` 还是不是当前面板（异步回调里先问它）。 */
  isCurrent(back: HTMLElement): boolean;
  /** 当前面板的种类；没有面板时是 `null`。 */
  kind(): SheetKind | null;
  /** 挂不登记成面板的浮层（小菜单、alert 形弹窗），跟面板走同一套材质与缩放规则。 */
  overlay(node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts): void;
  /**
   * 把已挂上去（overlay）的 `back` 登记成**当前面板之上**的子层：Esc 先关它，底下面板原样留着。
   * 面板需要再开一扇窗、又不想被拆掉时用（设置 → 默认模型的模型窗）；
   * 登记前先收掉已有子层（与 openSubSheet 同一套替换语义）；关子层走 closeSubLayer，
   * 父面板被拆时 closeSheet 也会顺手收掉它。
   */
  mountSubLayer(back: HTMLElement): void;
  /** 关掉当前子层（没有就什么都不做）。 */
  closeSubLayer(): void;
}
