/**
 * 内网通这一页所有弹层（`.modal`）的**唯一入口**（用户 2026-12-08：「新开发的内容又出现了这个问题」）。
 *
 * 起因：预览弹窗那套「顶栏拖动 + 最大化」是 2026-12-06 单独接在 `preview-layer.ts` 里的，谁新开一扇
 * 弹窗谁就得自己抄一遍 —— 三个月里抄漏了不止一次（2026-12-08 的 PR 卡片 `.modal.ghdetail` 就是
 * 直接 `h("div", "modal ghdetail")`，拖不动、没有最大化、拉不了大小）。所以外壳收进这里：
 *
 * - 遮罩 + 标题栏（最大化 / 关闭）+ 正文 + 底栏，一次建好；
 * - 顶栏拖动、最大化（可选真·全屏）、右下角抓手改大小，全由 `modal-move.ts` 接；
 * - 开着的那几扇登记在 `live` 里，`disposePeerDialogs()` 一次摘干净 —— 页面换层（菜单、看图器、
 *   表格浮窗）走的都是 `closeLayer()`，那里只需要调这一声。
 *
 * 新写弹层时**只调 `openPeerDialog()`，别再自己 `h("div", "modal")`**：`web/tests/peer-dialog-unit.mjs`
 * 会扫源码，除本文件外再出现「造 `.modal`」或「自己调 `makeModalMovable`」就直接红。
 */
import { tr } from "../i18n/index.ts";
import { prepareInlineModalZoom } from "../win-motion.ts";
import { h, iconBtn } from "./dom.ts";
import { makeModalMovable, type ModalMove } from "./modal-move.ts";

export interface PeerDialogOpts {
  /** 挂弹层的容器（`#layer`）。 */
  layer: HTMLElement;
  /** 关掉整层（页面那套 `closeLayer`，里面会调 `disposePeerDialogs()`）。 */
  close: () => void;
  title: string;
  /** 附加类名（`ghdetail` / `preview` / `group-modal`…）；老的 `"modal xxx"` 写法也认，`modal` 会被去掉。 */
  cls?: string;
  /** 标题栏与正文之间的一行（预览的「大小 · 类型」）。 */
  meta?: HTMLElement;
  /** 最大化 = 真·全屏（Fullscreen API）；拿不到权限时自动退回铺满视口。默认铺满视口。 */
  fullscreen?: boolean;
  /** 右下角那只改宽高的抓手，默认装。 */
  resizable?: boolean;
  /** 标题栏里的最大化按钮，默认有。 */
  maximizable?: boolean;
  /** 抓手的地板（再小就只剩标题栏了），默认交给 `modal-move.ts`。 */
  min?: readonly [number, number];
  /** 关层时额外要摘的东西（挂在 `document` 上的 Esc 监听之类）。 */
  onDispose?: () => void;
}

export interface PeerDialog {
  modal: HTMLElement;
  head: HTMLElement;
  body: HTMLElement;
  foot: HTMLElement;
  /** 填完正文 / 底栏之后调一声：挂进 `#layer` 并接上拖动 / 最大化 / 抓手。 */
  mount: () => void;
  /** 关掉整层（页面那套 `closeLayer`）。 */
  close: () => void;
  dispose: () => void;
}

/** 开着的弹层：关层时一次摘干净（拖动的 pointer 监听、全屏、抓手）。 */
const live = new Set<PeerDialog>();

/** 页面关层（换菜单、开看图器、点遮罩、Esc）时调：所有弹层的外壳监听都摘掉。 */
export function disposePeerDialogs(): void {
  for (const dialog of [...live]) dialog.dispose();
  live.clear();
}

/** 老调用点传的是整串 `"modal group-modal"`：`modal` 由本文件统一加，别加两遍。 */
function extraClasses(cls: string | undefined): string {
  return (cls ?? "")
    .split(/\s+/)
    .filter((name) => name && name !== "modal")
    .join(" ");
}

export function openPeerDialog(opts: PeerDialogOpts): PeerDialog {
  const scrim = h("div", "scrim");
  scrim.addEventListener("click", opts.close);

  const modal = h("div", ["modal", extraClasses(opts.cls)].filter(Boolean).join(" "));
  const head = h("header");
  const acts = h("div", "modal-acts");
  let move: ModalMove | null = null;
  const maxBtn = opts.maximizable === false ? null : iconBtn("maximize", tr("最大化"), () => move?.toggleMax());
  const closeBtn = iconBtn("close", tr("关掉"), opts.close);
  acts.append(...[maxBtn, closeBtn].filter((b): b is HTMLButtonElement => b !== null));
  head.append(h("strong", "nm", opts.title), acts);

  const body = h("div", "body");
  const foot = h("footer");

  let mounted = false;
  const dialog: PeerDialog = {
    modal,
    head,
    body,
    foot,
    mount: () => {
      if (mounted) return;
      mounted = true;
      // 底栏**一律挂**：只在 mount 那一刻看 `childElementCount` 的话，之后往 foot 里加按钮就
      // 静默不见了（这扇是全页弹层的唯一入口，后来的人照接口塞底栏就是这么踩）。空底栏由
      // peer.css 的 `.modal > footer:empty { display: none }` 收起来，不多出空白与分隔线。
      modal.append(head, ...(opts.meta ? [opts.meta] : []), body, foot);
      opts.layer.append(scrim, modal);
      move = makeModalMovable(modal, head, {
        maxButton: maxBtn ?? undefined,
        fullscreen: opts.fullscreen === true,
        resizable: opts.resizable !== false,
        // 撤掉最大化按钮的同时也要撤掉「双击顶栏最大化」：否则双击还能铺满，且没有按钮还原。
        dblclickMax: opts.maximizable !== false,
        min: opts.min,
      });
      live.add(dialog);
      prepareInlineModalZoom(modal);
    },
    close: opts.close,
    dispose: () => {
      move?.dispose();
      move = null;
      live.delete(dialog);
      opts.onDispose?.();
    },
  };
  return dialog;
}
