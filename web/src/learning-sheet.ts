/**
 * Learning 的弹窗外壳（#864）：顶栏那颗按钮点开的这一扇。
 *
 * 跟内网通那扇同一副骨架（`.sheet-back.center` + `.sheet` + iframe + 最大化 + 窗口尺寸记忆），
 * 代码留在本模块里 —— `app.ts` 顶在体积名单上，新功能只许在旁边长。最大化与内网通那扇（`app.ts` 的 `openPeerSheet`）
 * 共用 `styles.css` 里同一组选择器（两扇各加一层类名，规则不复制）。
 *
 * **挂的是浮层，不是面板**（`host.overlay`，不用 `begin` / `mount`）。理由是学习页里那颗模型按钮：
 * 它要开的是主站那扇**真的**模型窗（`learning/frame.ts` 的三条消息），而那一扇走的是面板槽
 * （`begin("model")` 会把当前面板拆掉）。面板一拆，iframe 连同正在流式画的回答一起没了，答复也没处可回。
 * 浮层不进那个单槽，所以模型窗压在它上面时这一页还活着，选完把答复回给同一个 `reqId`。
 *
 * **关着开关时这个模块一个字节都不加载**：`learning-button.ts` 里是 `import()` 动态拉的，
 * 所以「零痕迹」不是靠条件渲染装出来的，而是这个文件根本没进页面。
 *
 * 为什么 iframe、为什么不是主 bundle 里的面板：见 `docs/PLAN-learning.md` §3。
 */
import { createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import {
  closingMessage,
  initMessage,
  modelCancelledMessage,
  modelPickedMessage,
  parseFrame,
  NO_WORKSPACE,
  type FrameMessage,
  type LearningOpenModelSheet,
} from "./learning/frame.ts";
import { getLang, tr } from "./i18n/index.ts";
import type { ModelPick } from "./model-sheet.ts";
import { pushEscLayer, retireOverlay } from "./modal.ts";
import { normalizeWsPath } from "./nowchip.ts";
import type { SheetHost } from "./sheet-host.ts";

/** 叫主站开那扇真的模型窗；学习页只是「点了一下」，弹出什么、长什么样都归主站。 */
export type OpenModelPick = (pick: ModelPick) => void;

/** 最大化记在哪儿：与内网通那扇同一套 localStorage 口径（`pi-web.peer.max`）。 */
const MAX_KEY = "pi-web.learning.max";

/** 子应用地址：每次打开都带一个新 query，免得浏览器拿上次构建的 HTML（peer 踩过的坑）。 */
function frameSrc(): string {
  return `/learning?v=${Date.now()}`;
}

function storedMax(): boolean {
  try {
    return localStorage.getItem(MAX_KEY) === "1";
  } catch {
    return false; // 隐私模式：只是记不住
  }
}

interface Shell {
  back: HTMLElement;
  /** 标题栏那一行（双击 = 最大化 / 还原）。 */
  head: HTMLElement;
  sheet: HTMLElement;
  maxBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  frame: HTMLIFrameElement;
}

/** 建 DOM：标题栏（最大化 / 关闭）+ iframe。关闭按钮的回调由调用方装（它要先有 `close`）。 */
function buildShell(label: string): Shell {
  const back = el("div", "sheet-back center learning-back");
  const sheet = el("div", "sheet learning-sheet");
  const head = el("div", "sheet-head");
  // 右上角两颗粒子：绿的铺满、红的关掉 —— macOS 交通灯那套颜色，但留在这一侧（这一扇的标题栏
  // 是「标题在左、动作在右」，把红绿灯挪到左边会和另外几扇窗打架）。
  const maxBtn = el("button", "sheet-dot sheet-dot-max sheet-max");
  maxBtn.type = "button";
  const closeBtn = el("button", "sheet-dot sheet-dot-close");
  closeBtn.type = "button";
  closeBtn.title = tr("关闭");
  closeBtn.setAttribute("aria-label", tr("关闭"));
  const acts = el("div", "peer-head-acts sheet-dots");
  acts.append(maxBtn, closeBtn);
  head.append(el("div", "sheet-title", label), acts);

  const frame = document.createElement("iframe");
  frame.className = "learning-frame";
  frame.title = label;
  frame.src = frameSrc();
  sheet.append(head, frame);
  back.append(sheet);
  return { back, head, sheet, maxBtn, closeBtn, frame };
}

/**
 * 最大化 / 还原：按钮 + 双击标题栏，状态记在 localStorage。
 *
 * 几何（`attachWindowGeom`）得跟着让位 —— 最大化靠 CSS 的 100% 撑开，抓手留下的 inline 尺寸会盖住它。
 * 几何是在 `openLearningSheet` 里晚一步建的，所以这里要的是「取现在那一份」的函数，不是值。
 */
function wireMaximize(shell: Shell, geom: () => ReturnType<typeof attachWindowGeom>) {
  const { back, sheet, maxBtn } = shell;
  const paint = (on: boolean): void => {
    back.classList.toggle("sheet-max-on", on);
    sheet.classList.toggle("max", on);
    geom()?.suspend(on);
    maxBtn.setAttribute("aria-pressed", on ? "true" : "false");
    maxBtn.title = on ? tr("还原成弹框") : tr("铺满整个窗口（双击标题栏也行）");
  };
  const toggle = (): void => {
    const on = !sheet.classList.contains("max");
    try {
      localStorage.setItem(MAX_KEY, on ? "1" : "0");
    } catch {
      /* 隐私模式：只是记不住 */
    }
    paint(on);
  };
  maxBtn.onclick = toggle;
  shell.head.addEventListener("dblclick", (ev) => {
    if ((ev.target as HTMLElement).closest("button")) return;
    toggle();
  });
  return { paint };
}

/**
 * 模型窗那一问一答（`learning/frame.ts`）。
 *
 * `reqId` 是一次性凭据：一次只等一单，上一单还没回又点了一下就当上一单取消了。回完把焦点交回
 * iframe —— 模型窗关掉之后用户下一句还在学习页里。
 */
function modelBridge(
  frame: HTMLIFrameElement,
  openModelPick: OpenModelPick,
): {
  ask: (msg: LearningOpenModelSheet) => void;
  settle: () => void;
} {
  /** 还欠着答复的那一单；空串＝没有。 */
  let pending = "";
  const post = (message: FrameMessage): void => void frame.contentWindow?.postMessage(message, location.origin);
  const answer = (reqId: string, message: FrameMessage): void => {
    if (pending !== reqId) return;
    pending = "";
    post(message);
    // 模型窗是在 onPick / 关窗那一步同步拆掉的：晚一拍再交焦点，别抢在关窗之前。
    window.setTimeout(() => {
      if (frame.isConnected) frame.focus();
    }, 0);
  };
  const ask = (msg: LearningOpenModelSheet): void => {
    if (pending) post(modelCancelledMessage(pending));
    const reqId = msg.reqId;
    pending = reqId;
    openModelPick({
      start: msg.model?.id ?? "",
      provider: msg.model?.provider ?? "",
      level: msg.model?.level ?? "",
      onPick: (model, level) =>
        answer(reqId, modelPickedMessage(reqId, { provider: model.provider, id: model.id, level })),
      onCancel: () => answer(reqId, modelCancelledMessage(reqId)),
    });
  };
  return {
    ask,
    // 关窗时还欠着的答复不回了：那一页跟着这扇窗一起走，回过去也没人接。
    settle: () => {
      pending = "";
    },
  };
}

/**
 * 打开 Learning。
 *
 * `cwd` 是当前会话的工作目录：学习台按工作区分开存，所以子页面必须知道这一份（#865）。归一化在这里
 * 做一次（与主站 `wsOf()` 同一口径），没开会话就给它 `NO_WORKSPACE`。
 *
 * `host` 是 App 的面板接口（`sheet-host.ts`）：这里只用它挂浮层与材质 —— 关窗、Esc 栈、退场动画
 * 都自己管（见文件头：这扇不能是面板）。焦点在 iframe 里时主文档收不到 keydown，子页面按 Esc 会
 * postMessage 回来（内网通那扇同款），这里接住并关窗。
 */
export function openLearningSheet(host: SheetHost, cwd = "", openModelPick: OpenModelPick): void {
  const wsKey = normalizeWsPath(cwd) || NO_WORKSPACE;
  const restoreTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const shell = buildShell(tr("Learning"));
  const { back, sheet, closeBtn, frame } = shell;
  let geom: ReturnType<typeof attachWindowGeom> = null;
  const max = wireMaximize(shell, () => geom);
  const bridge = modelBridge(frame, openModelPick);
  /** 已经关掉了：再点一次「关闭」、再按一次 Esc 都不该重来一遍。 */
  let closed = false;
  let escPop: (() => void) | null = null;

  const close = (): void => {
    if (closed) return;
    closed = true;
    // 先告诉子页面「这扇要关了」：它会把在途那一句停掉并冻结流，比只靠连接断开可靠。
    frame.contentWindow?.postMessage(closingMessage(), location.origin);
    escPop?.();
    escPop = null;
    window.removeEventListener("message", onMessage);
    frame.removeEventListener("load", onLoad);
    geom?.dispose();
    geom = null;
    bridge.settle();
    retireOverlay(back);
    // 关窗把焦点还回开门前那颗（按钮被摘掉时它已经不在文档里，那就交给浏览器）。
    if (restoreTo?.isConnected) restoreTo.focus();
  };
  closeBtn.onclick = close;

  // iframe 起来之后把主站现在的偏好推给它（语言 + 当前工作区；主题与字号倍率走同源 `localStorage`
  // 与父窗口的 `zoom`，多送一份就是第二个真相）。这扇窗是模态的，开着的时候用户换不了会话，
  // 所以只发一次就够。
  const onLoad = (): void => {
    frame.contentWindow?.postMessage(initMessage(getLang(), wsKey), location.origin);
  };

  const onMessage = (ev: MessageEvent): void => {
    if (ev.origin !== location.origin || ev.source !== frame.contentWindow) return;
    const msg = parseFrame(ev.data);
    if (msg?.type === "learning:esc") close();
    else if (msg?.type === "learning:open-model-sheet") bridge.ask(msg);
  };

  window.addEventListener("message", onMessage);
  frame.addEventListener("load", onLoad);
  geom = attachWindowGeom("learning", { back, panel: sheet, min: [560, 420] });
  max.paint(storedMax());
  host.overlay(back);
  escPop = pushEscLayer({ el: back, onEsc: close });
}
