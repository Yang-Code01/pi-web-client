import { tr } from "../i18n/index.ts";
import { h, iconBtn } from "./dom.ts";
import { makeModalMovable, type ModalMove } from "./modal-move.ts";
import { fillPreview, kindOf, typeLabel, type PreviewSrc } from "./preview-fill.ts";

/** 预览弹窗要用的宿主能力：`main.ts` 只交回调，不把整块 DOM 组装留在那里。 */
export interface PreviewModalHost {
  close: () => void;
  sizeOf: (bytes: number) => string;
  copyPath: (path: string) => void;
  /** 「用本机程序打开」；失败时抛错，由这里提示。 */
  openOnMachine: (src: PreviewSrc) => Promise<void>;
  toast: (msg: string) => void;
}

/**
 * 预览弹窗（D302）。**不借主界面的预览面板**：那个要一个打开的会话、还会把内网通弹层
 * 关掉，看一张截图不值当。这里按类型自己画：网页在沙箱 iframe 里跑（只渲染，不给源码）、
 * 图片 `<img>`、PDF `<iframe>`、影音用浏览器自带播放器、Markdown 排成文档、CSV 画成表格，
 * Excel 交给表格浮窗（调用方先分流），其余（Office 之类）一键「用本机程序打开」。
 *
 * 弹窗挂进 `layer`，返回顶栏拖动 / 最大化的句柄。
 */
export function openPreviewModal(layer: HTMLElement, src: PreviewSrc, host: PreviewModalHost): ModalMove {
  const scrim = h("div", "scrim");
  scrim.addEventListener("click", host.close);
  const modal = h("div", "modal preview");
  const head = h("header");
  let move: ModalMove | null = null;
  const maxBtn = iconBtn("maximize", tr("最大化"), () => move?.toggleMax());
  const acts = h("div", "modal-acts");
  acts.append(maxBtn, iconBtn("close", tr("关掉预览"), host.close));
  head.append(h("strong", "nm", src.name), acts);
  const meta = h("div", "meta");
  meta.append(h("span", "", `${host.sizeOf(src.size)} · `), h("span", "", typeLabel(src, kindOf(src))));
  const body = h("div", "body");
  modal.append(head, meta, body);
  layer.append(scrim, modal);
  move = makeModalMovable(modal, head, { maxButton: maxBtn });
  void fillPreview(body, src, {
    sizeOf: host.sizeOf,
    copyPath: host.copyPath,
    fallbackCard: (s, msg) => fallbackCard(s, msg, host),
  });
  return move;
}

/** 「这里看不了」的那张卡：说清楚原因，给出口（本机程序 / 下载）。 */
function fallbackCard(src: PreviewSrc, msg: string, host: PreviewModalHost): HTMLElement {
  const box = h("div", "none");
  box.append(h("div", "", msg));
  const acts = h("div", "acts");
  const open = h("button", "btn", tr("用本机程序打开"));
  open.type = "button";
  open.addEventListener("click", () => {
    open.disabled = true;
    void host
      .openOnMachine(src)
      .catch((err: unknown) => host.toast((err as Error).message))
      .finally(() => {
        open.disabled = false;
      });
  });
  acts.append(open);
  // 选择器里的那份本来就在本机，不需要下载；历史里的那条才给。
  if (src.entryId) {
    const dl = h("a", "btn", tr("下载"));
    dl.href = src.url;
    dl.download = src.name;
    dl.rel = "noopener";
    acts.append(dl);
  }
  box.append(acts);
  return box;
}
