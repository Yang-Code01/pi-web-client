/**
 * Learning 的弹窗外壳（#864）：顶栏那颗按钮点开的这一扇。
 *
 * 跟内网通那扇同一副骨架（`.sheet-back.center` + `.sheet` + iframe + 最大化 + 窗口尺寸记忆），
 * 但代码留在本模块里 —— `app.ts` 已经 15886 行、在体积名单上，新功能只许在旁边长。
 * 最大化与 `peer-sheet.ts` 共用 `styles.css` 里同一组选择器（两扇各加一层类名，规则不复制）。
 *
 * **关着开关时这个模块一个字节都不加载**：`app.ts` 里是 `import()` 动态拉的（见那里的注释），
 * 所以「零痕迹」不是靠条件渲染装出来的，而是这个文件根本没进页面。
 *
 * 为什么 iframe、为什么不是主 bundle 里的面板：见 `docs/PLAN-learning.md` §3。
 */
import { createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { initMessage, parseFrame, NO_WORKSPACE } from "./learning/frame.ts";
import { normalizeWsPath } from "./nowchip.ts";
import { getLang, tr } from "./i18n/index.ts";
import type { SheetHost } from "./sheet-host.ts";

/** 最大化记在哪儿：与内网通那扇同一套 localStorage 口径（`pi-web.peer.max`）。 */
const MAX_KEY = "pi-web.learning.max";

/** 子应用地址：每次打开都带一个新 query，免得浏览器拿上次构建的 HTML（peer 踩过的坑）。 */
function frameSrc(): string {
  return `/learning?v=${Date.now()}`;
}

/**
 * 打开 Learning。
 *
 * `cwd` 是当前会话的工作目录：学习台按工作区分开存，所以子页面必须知道这一份 #865）。归一化在这里
 * 做一次（与主站 `wsOf()` 同一口径），没开会话就给它 `NO_WORKSPACE`。
 *
 * `host` 是 App 的面板接口（`sheet-host.ts`）：这里只管建 DOM 与接线，关窗、Esc 栈、层级让位
 * 都交给宿主。焦点在 iframe 里时主文档收不到 keydown —— 子页面按 Esc 会 postMessage 回来
 * （内网通那扇同款），这里接住并关窗。
 */
export function openLearningSheet(host: SheetHost, cwd = ""): void {
  const wsKey = normalizeWsPath(cwd) || NO_WORKSPACE;
  const restoreTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  host.begin("learning");
  const back = el("div", "sheet-back center learning-back");
  const sheet = el("div", "sheet learning-sheet");
  const head = el("div", "sheet-head");
  const title = el("div", "sheet-title", tr("Learning"));

  const acts = el("div", "peer-head-acts");
  const maxBtn = el("button", "btn ghost sheet-max");
  maxBtn.type = "button";
  const close = el("button", "btn ghost", tr("关闭"));
  close.type = "button";
  close.onclick = () => host.close();
  acts.append(maxBtn, close);
  head.append(title, acts);

  const frame = document.createElement("iframe");
  frame.className = "learning-frame";
  frame.title = tr("Learning");
  frame.src = frameSrc();

  let geom: ReturnType<typeof attachWindowGeom> = null;
  const paintMax = (on: boolean): void => {
    back.classList.toggle("sheet-max-on", on);
    sheet.classList.toggle("max", on);
    // 最大化靠 CSS 的 100% 撑开，抓手留下的 inline 尺寸会盖住它 —— 让几何先退场。
    geom?.suspend(on);
    maxBtn.textContent = on ? tr("还原") : tr("最大化");
    maxBtn.title = on ? tr("还原成弹框") : tr("铺满整个窗口（双击标题栏也行）");
  };
  const toggleMax = (): void => {
    const on = !sheet.classList.contains("max");
    try {
      localStorage.setItem(MAX_KEY, on ? "1" : "0");
    } catch {
      /* 隐私模式：只是记不住 */
    }
    paintMax(on);
  };
  maxBtn.onclick = toggleMax;
  head.ondblclick = (ev) => {
    if ((ev.target as HTMLElement).closest("button")) return;
    toggleMax();
  };
  let saved = false;
  try {
    saved = localStorage.getItem(MAX_KEY) === "1";
  } catch {
    /* ignore */
  }

  // iframe 起来之后把主站现在的偏好推给它（语言 + 当前工作区；主题与字号倍率走同源 `localStorage`
  // 与父窗口的 `zoom`，多送一份就是第二个真相）。这扇窗是模态的，开着的时候用户换不了会话，
  // 所以只发一次就够。
  const onLoad = (): void => {
    frame.contentWindow?.postMessage(initMessage(getLang(), wsKey), location.origin);
  };
  frame.addEventListener("load", onLoad);

  // 子页面里按 Esc：主文档的 Esc 栈收不到跨文档的 keydown，由它 postMessage 回来（内网通同款）。
  const onMessage = (ev: MessageEvent): void => {
    if (ev.origin !== location.origin || ev.source !== frame.contentWindow) return;
    if (parseFrame(ev.data)?.type === "learning:esc") host.close();
  };
  window.addEventListener("message", onMessage);

  sheet.append(head, frame);
  back.append(sheet);
  geom = attachWindowGeom("learning", { back, panel: sheet, min: [560, 420] });
  paintMax(saved);
  host.overlay(back);
  host.mount(back, () => {
    window.removeEventListener("message", onMessage);
    frame.removeEventListener("load", onLoad);
    geom?.dispose();
    geom = null;
    // 关窗把焦点还回开门前那颗（按钮被摘掉时它已经不在文档里，那就交给浏览器）。
    if (restoreTo?.isConnected) restoreTo.focus();
  });
}
