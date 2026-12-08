import { tr } from "../i18n/index.ts";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * 内网通弹层的标题栏（#971 从 app.ts 拆出来，避免巨石继续长）。
 * 最大化：铺满整个浏览器窗口，再点还原；记住上一次的状态，下次打开照旧。
 */
export interface PeerHeadHost {
  back: HTMLElement;
  panel: HTMLElement;
  suspend(on: boolean): void;
  onTab(): void;
  onClose(): void;
}

export function buildPeerHead(host: PeerHeadHost): HTMLElement {
  const { back, panel } = host;
  const MAX_KEY = "pi-web.peer.max";
  const head = el("div", "sheet-head");
  const title = el("div", "sheet-title", tr("内网通"));
  const maxBtn = el("button", "btn ghost peer-max");
  const paintMax = (on: boolean): void => {
    back.classList.toggle("peer-max-on", on);
    panel.classList.toggle("max", on);
    // 最大化靠 CSS 的 `width/height: 100%`，抓手伸出的 inline 尺寸会盖住它 —— 让几何先退场。
    host.suspend(on);
    maxBtn.textContent = on ? tr("还原") : tr("最大化");
    maxBtn.title = on ? tr("还原成弹框") : tr("铺满整个窗口（双击标题栏也行）");
  };
  const toggleMax = (): void => {
    const on = !panel.classList.contains("max");
    try {
      localStorage.setItem(MAX_KEY, on ? "1" : "0");
    } catch {
      /* 隐私模式：只是记不住 */
    }
    paintMax(on);
  };
  let saved = false;
  try {
    saved = localStorage.getItem(MAX_KEY) === "1";
  } catch {
    /* ignore */
  }
  paintMax(saved);
  maxBtn.onclick = toggleMax;
  head.ondblclick = (ev: MouseEvent) => {
    if ((ev.target as HTMLElement).closest("button")) return;
    toggleMax();
  };

  const tab = el("button", "btn ghost", tr("新标签页"));
  tab.title = tr("在新标签页里单独打开内网通");
  tab.onclick = () => host.onTab();
  const close = el("button", "btn ghost", tr("关闭"));
  close.onclick = () => host.onClose();
  const acts = el("div", "peer-head-acts");
  acts.append(tab, maxBtn, close);
  head.append(title, acts);
  return head;
}
