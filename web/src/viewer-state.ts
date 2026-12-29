/**
 * 预览浮窗（查看器）的状态形状：App 持有当前那一份 `Viewer`，拆出去的预览子模块（翻译…）按这个类型读写它。
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段），只搬类型不改字段。
 */
import { type PreviewInfo } from "./types.ts";
import { type TrView } from "./translateview.ts";
import { type CodeView } from "./code-view.ts";

/** 查看器的媒体 body 挂类：`media` 给音视频，`audio` 只给音频（CSS 只写 `.viewer-body.media.audio`）。 */
export function markMediaBody(body: HTMLElement, kind: "video" | "audio"): void {
  body.classList.add("media");
  body.classList.toggle("audio", kind === "audio");
}

export type ViewerPane = "browse" | "preview" | "edit" | "translate";

export interface Viewer {
  root: HTMLElement;
  head: HTMLElement;
  body: HTMLElement;
  sessionId: string;
  path: string;
  info: PreviewInfo | null;
  error: string;
  text: string | null;
  mode: "render" | "source";
  full: boolean;
  /** 浏览（走目录）/ 预览（现有五种 kind）/ 编辑（文本写回，D50）。 */
  pane: ViewerPane;
  /** 编辑中的草稿；重绘时用它而不用磁盘上那份。 */
  draft: string | null;
  dirty: boolean;
  /** 浏览态停在哪；下次打开接着来。 */
  lastDir: string;
  /** 409 冲突说明，有值就显示冲突条。 */
  conflict: string | null;
  /** 大文件代码预览的虚拟滚动句柄；换 pane / 重画 / 关闭时要 destroy。 */
  codeView?: CodeView | null;
  /** 当前挂着的 html iframe；只看它发来的 postMessage（D63）。 */
  frame: HTMLIFrameElement | null;
  /** iframe 里**实际显示**的文件与它当初用哪个 token 取的。导航后两者都会变，
   *  所以不能拿 v.info 现算（D63）。 */
  framePath: string;
  frameToken: string;
  /** html 预览出画前盖的「正在渲染页面…」占位（D597）与它的计时器；不在加载时是 null / 未设。 */
  frameLoad?: HTMLElement | null;
  frameLoadTimer?: number | null;
  /** 外链 / 越界占位：这一格没法在应用里预览，只给个出口。 */
  ext: { url: string; label: string } | null;
  /** 回到一步 html 预览时要回放的滚动位置，等 iframe load 再发（D63）。 */
  pendingScroll: number;
  /** 这一份的翻译状态（D245）；没翻过是 null，换文件就丢。 */
  tr: TrView | null;
  /** 轮询翻译进度的定时器。 */
  trTimer: number | null;
  /** 从父弹层（Everything / 附件 / 产物 / 设置 / Jira 等）新打开浮窗时，历史栈里的入口下标；-1 表示非父层打开。 */
  parentFloor: number;
}
