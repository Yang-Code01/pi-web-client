/**
 * HTML 预览的沙箱 iframe 与它的加载占位（D596）。
 *
 * 为什么要占位：html 是 `/raw` 里的一份文档，先跑脚本、排版、栅格，再出画 —— 147 KB 的原型
 * 冷启就要 ~0.5 s，机器忙时 1–3 s。这段时间面板只有一片白（`.viewer-body.frame` 衬的是
 * `--media-paper`），看起来像卡死。
 *
 * 占位（`.viewer-frame-load`）在 iframe 上面盖一层 `--bg` 底色，转圈 +「正在渲染页面…」延迟
 * 200 ms 才淡入：本地小页面在这之前就画完、占位被摘掉，不会闪出加载提示；慢的页面看到的是
 * 加载提示（底色比页面先到，深色主题下不再是白屏）。
 *
 * 何时算画完：桥给每份 html 注入的脚本（bridge/src/preview.ts 的 navScript）在 `load` 之后
 * 两帧 rAF 往父页面 post `{t:"pi-painted", tk}`，用 token 认人（D63 同一套）。收不到它的页面
 * 走兜底，**按桥说的算**：
 *   - 注入过脚本的（`info.navScript`）：等 `pi-painted`；页面自己的 load 脚本 / 长任务会把那两帧
 *     rAF 往后推，所以 `load` 之后只留 4 s 兜底（rAF / postMessage 被页面弄坏时不至于挂满 12 s），
 *     不能给 600 ms —— 主线程一忙它就会**早于** pi-painted 摘掉占位，白屏又回来（D596 评审）。
 *   - 桥不注入脚本的（≥4 MB 的 html）：`load` 之后 600 ms 摘掉。
 *   - 总上限 12 s：不管哪种，别让「正在渲染」一直挂着。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { type PreviewInfo } from "./types.ts";
import { type Viewer } from "./viewer-state.ts";

/** `/api/preview` 的 PreviewInfo 上带的可选字段（桥按注入阈值算的，bridge/src/preview.ts）。 */
type HtmlPreviewInfo = PreviewInfo & { navScript?: boolean };

/** 总上限：不管有没有等到 pi-painted，这么久之后都把占位摘掉，别让「正在渲染」一直挂着。 */
const FRAME_LOAD_CAP_MS = 12_000;
/** 注入过脚本的页面：`load` 之后等 pi-painted 的兜底（页面自己的 load 回调 / 长任务会拖慢那两帧 rAF）。 */
const FRAME_LOAD_GRACE_MS = 4_000;
/** 桥不注入脚本的页面（≥4 MB 的 html）：iframe `load` 之后再给的宽限。 */
const FRAME_LOAD_GRACE_BIG_MS = 600;

/** 这份 html 会不会由 `/raw` 注入 navScript（桥在 /api/preview 里算好的，D596）。 */
function hasPaintReporter(info: HtmlPreviewInfo | null): boolean {
  return info?.navScript === true;
}

/** 挂上 html 预览的 iframe（含加载占位）；原先散在 paintViewer 里，和占位收在一处。 */
export function mountHtmlFrame(v: Viewer, info: HtmlPreviewInfo, url: string): void {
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
    // 注入过脚本的页面等 pi-painted（留 4 s 兜底）；桥不注入的（≥4 MB）只给 600 ms 宽限。
    // 按 v.info 算而不是闭包里的 info：iframe 内跳页后 v.info 换成了新文档那一份。
    if (v.frameLoad) setLoadTimer(v, hasPaintReporter(v.info) ? FRAME_LOAD_GRACE_MS : FRAME_LOAD_GRACE_BIG_MS);
    if (!v.pendingScroll) return;
    try {
      f.contentWindow?.postMessage({ t: "pi-scroll", y: v.pendingScroll }, "*");
    } catch {
      /* frame went away */
    }
    v.pendingScroll = 0;
  });
  v.body.classList.add("frame");
  v.body.append(f);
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
