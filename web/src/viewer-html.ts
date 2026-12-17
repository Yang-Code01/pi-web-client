/**
 * HTML 预览的沙箱 iframe 与它的加载占位（D596）。
 *
 * 为什么要占位：html 是 `/raw` 里的一份文档，先跑脚本、排版、栅格，再出画 —— 147 KB 的原型
 * 冷启就要 ~0.5 s，机器忙时 1–3 s。这段时间面板只有一片白（`.viewer-body.frame` 衬的是
 * `--media-paper`），看起来像卡死。
 *
 * 占位（`.viewer-frame-load`）在 iframe 上面盖一层 `--bg` 底色，转圈 +「正在渲染页面…」延迟
 * 200 ms 才淡入：本地小页面在这之前就画完、占位被摘掉，不会闪一下；慢的页面看到的是加载提示。
 *
 * 何时算画完：桥给每份 html 注入的脚本（bridge/src/preview.ts 的 navScript）在 `load` 之后
 * 两帧 rAF 往父页面 post `{t:"pi-painted", tk}`，用 token 认人（D63 同一套）。收不到它的页面
 * （≥4 MB 的 html 桥不注入脚本 / 页面始终没 load）走两条兜底：iframe `load` 之后再等一小段，
 * 以及总上限 12 s。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { type PreviewInfo } from "./types.ts";
import { type Viewer } from "./viewer-state.ts";

/** 总上限：不管有没有等到 pi-painted，这么久之后都把占位摘掉，别让「正在渲染」一直挂着。 */
const FRAME_LOAD_CAP_MS = 12_000;
/** 收不到 pi-painted 的页面（≥4 MB 的 html 桥不注入脚本）：iframe load 之后再给的宽限。 */
const FRAME_LOAD_GRACE_MS = 600;

/** 挂上 html 预览的 iframe（含加载占位）；原先散在 paintViewer 里，和占位收在一处。 */
export function mountHtmlFrame(v: Viewer, info: PreviewInfo, url: string, body: HTMLElement): void {
  const f = el("iframe", "viewer-frame");
  // No allow-same-origin: the page runs in an opaque origin and cannot reach this app.
  f.setAttribute("sandbox", "allow-scripts allow-forms allow-popups allow-modals allow-downloads");
  f.referrerPolicy = "no-referrer";
  f.src = url;
  f.dataset.src = url;
  v.frame = f;
  v.framePath = info.abs;
  v.frameToken = info.token;
  f.addEventListener("load", () => {
    // 没收到 pi-painted 的页面（桥不给 ≥4 MB 的 html 注入脚本）：load 之后再等一小段就摘占位。
    if (v.frameLoad) setLoadTimer(v, FRAME_LOAD_GRACE_MS);
    if (!v.pendingScroll) return;
    try {
      f.contentWindow?.postMessage({ t: "pi-scroll", y: v.pendingScroll }, "*");
    } catch {
      /* frame went away */
    }
    v.pendingScroll = 0;
  });
  body.classList.add("frame");
  body.append(f);
  showHtmlFrameLoad(v);
}

/** 在 iframe 上面挂出「正在渲染页面…」占位（新建 iframe 与 iframe 内跳页时都走它）。 */
export function showHtmlFrameLoad(v: Viewer): void {
  releaseHtmlFrameLoad(v);
  const box = el("div", "viewer-frame-load");
  const tip = el("div", "viewer-msg");
  tip.append(el("span", "act-spin"), el("span", "", tr("正在渲染页面…")));
  box.append(tip);
  v.body.append(box);
  v.frameLoad = box;
  setLoadTimer(v, FRAME_LOAD_CAP_MS);
}

/** 收到页面的 pi-painted：等父页面下一帧再摘 —— 消息在页面的 rAF 里发出，那一帧还没落屏。 */
export function settleHtmlFrameLoad(v: Viewer): void {
  const box = v.frameLoad;
  if (!box) return;
  requestAnimationFrame(() => {
    if (v.frameLoad === box) releaseHtmlFrameLoad(v);
  });
}

/** 摘占位并清掉计时器（换文件、换 pane、关面板、超时都走这里）。 */
export function releaseHtmlFrameLoad(v: Viewer): void {
  if (v.frameLoadTimer != null) {
    window.clearTimeout(v.frameLoadTimer);
    v.frameLoadTimer = null;
  }
  if (!v.frameLoad) return;
  v.frameLoad.remove();
  v.frameLoad = null;
}

function setLoadTimer(v: Viewer, ms: number): void {
  if (v.frameLoadTimer != null) window.clearTimeout(v.frameLoadTimer);
  v.frameLoadTimer = window.setTimeout(() => releaseHtmlFrameLoad(v), ms);
}
