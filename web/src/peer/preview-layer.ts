import { tr } from "../i18n/index.ts";
import { h, iconBtn } from "./dom.ts";
import { makeModalMovable, type ModalMove } from "./modal-move.ts";
import { fillPreview, kindOf, typeLabel, type PreviewSrc } from "./preview-fill.ts";

/**
 * 内网通的「预览」层（`#layer` 里那扇弹窗）：D539 从 `main.ts` 拆出来，那里只留转调。
 *
 * 面板本身按 `preview-fill.ts` 的 `PreviewHost` 那套画；这一层只管外壳 —— 遮罩、
 * 标题栏（最大化 / 关闭）、层带抬落、以及关掉时摘干净拖窗监听。
 */
export interface PreviewLayerHost {
  layer: HTMLElement;
  /** 关掉整层（`#layer` 清空 + 层带落回去）；本层会在里面先 `dispose()` 自己。 */
  closeLayer: () => void;
  band: { sync: () => void; bindLayerEsc: (close: () => void) => void };
  /** 表格走本工程那扇浮窗，不开预览层。 */
  openSheet: (src: PreviewSrc) => void;
  sizeOf: (bytes: number) => string;
  copyPath: (path: string) => void;
  toast: (msg: string) => void;
  /** 历史里的那条才需要 `/api/peer/open`；选择器里的本来就在本机。 */
  postOpen: (body: { id?: string; path?: string }) => Promise<unknown>;
}

export class PreviewLayer {
  /** 当前开着的那扇：关层时要摘掉它的 pointer / resize 监听。 */
  private move: ModalMove | null = null;

  private host: PreviewLayerHost;

  constructor(host: PreviewLayerHost) {
    this.host = host;
  }

  show(src: PreviewSrc): void {
    if (/\.(xlsx|xlsm)$/i.test(src.name)) {
      this.host.openSheet(src);
      return;
    }
    this.host.closeLayer();
    const scrim = h("div", "scrim");
    scrim.addEventListener("click", this.host.closeLayer);
    const modal = h("div", "modal preview");
    const head = h("header");
    let move: ModalMove | null = null;
    const maxBtn = iconBtn("maximize", tr("最大化"), () => move?.toggleMax());
    const acts = h("div", "modal-acts");
    acts.append(maxBtn, iconBtn("close", tr("关掉预览"), this.host.closeLayer));
    head.append(h("strong", "nm", src.name), acts);
    const meta = h("div", "meta");
    meta.append(h("span", "", `${this.host.sizeOf(src.size)} · `), h("span", "", typeLabel(src, kindOf(src))));
    const body = h("div", "body");
    modal.append(head, meta, body);
    this.host.layer.append(scrim, modal);
    // 最大化 = 真·全屏（用户 2026-12-07）：内网通常是 iframe 弹框，只铺满 iframe 不够。
    move = makeModalMovable(modal, head, { maxButton: maxBtn, fullscreen: true });
    this.move = move;
    // 挂上去之后再算层带：`sync()` 看的是 `#layer` 里有没有东西，早于 append 抬不起来。
    this.host.band.sync();
    this.host.band.bindLayerEsc(this.host.closeLayer);
    void fillPreview(body, src, {
      sizeOf: this.host.sizeOf,
      copyPath: this.host.copyPath,
      fallbackCard: (s, msg) => this.fallbackCard(s, msg),
    });
  }

  /** 关层（或换一个）之前先把监听摘掉再置空，不然旧弹窗的 pointer 监听还挂在 document 上。 */
  dispose(): void {
    this.move?.dispose();
    this.move = null;
  }

  /** 「用本机程序打开」：走 bridge 的 `/api/peer/open`，按钮在请求期间置灰。 */
  private async openInLocal(btn: HTMLButtonElement, src: PreviewSrc): Promise<void> {
    btn.disabled = true;
    try {
      await this.host.postOpen(src.entryId ? { id: src.entryId } : { path: src.path });
    } catch (err) {
      this.host.toast((err as Error).message);
    } finally {
      btn.disabled = false;
    }
  }

  /** 「这里看不了」的那张卡：说清楚原因，给出口（本机程序 / 下载）。 */
  private fallbackCard(src: PreviewSrc, msg: string): HTMLElement {
    const box = h("div", "none");
    box.append(h("div", "", msg));
    const acts = h("div", "acts");
    const open = h("button", "btn", tr("用本机程序打开"));
    open.type = "button";
    open.addEventListener("click", () => void this.openInLocal(open, src));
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
}
