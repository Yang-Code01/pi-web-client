/**
 * D481（复审第 3 条）：模态窗的外壳只写一份。
 *
 * 「遮罩 + 面板 + 背景 inert + 捕获阶段截 Esc + Tab 里打转 + 关窗还焦点 + 记忆窗口尺寸」这一套
 * 原来在 `app.ts` 的 `openArgsDialog()` 与 `thinkdialog.ts` 里各写了一遍 —— 而这里每一行都是
 * 无障碍关键逻辑：给抓手补一个 Tab 停靠点，当时就得在两个文件里各改一次；漏一处，其中一扇窗的
 * 键盘 / 读屏行为就悄悄退化（第 1 条复审就是这么发现的）。
 *
 * 这里只管**壳**：窗里面长什么样（工具栏 / 正文 / 底栏）由调用方自己拼好传进来。
 *
 * 与 `app.overlay()` 的分工：那一个是「挂哪儿 + 哪一档材质」的收口，这里调用同样两个帮手
 * （`markSurface` + `mountOverlay`）。`.st-console` 那种自己管缩放的外壳不会走这扇窗。
 */
import { attachWindowGeom, type DialogId } from "./dialoggeom.ts";
import { markSurface, mountOverlay, alertOnTop, retireOverlay, sourceZoomSettingOn } from "./modal.ts";

function retireScrim(scrim: HTMLElement): void {
  if (sourceZoomSettingOn()) retireOverlay(scrim);
  else scrim.remove();
}

export interface ModalShellOpts {
  /** 遮罩上的附加类（`.argdialog` / `.thinkdialog`）：探针按它认是哪一扇窗。 */
  className: string;
  /** 读屏念的那句话，一般就是窗口标题。 */
  label: string;
  /** 窗里面的面板（调用方拼好：抬头 / 正文 / 底栏都随它）。 */
  panel: HTMLElement;
  /** 窗口尺寸记在哪个键上（D463）。 */
  geomId: DialogId;
  /** 面板的最小宽高。 */
  min?: [number, number];
  /**
   * Tab 循环里**当下真的能按**的控件。每次按 Tab 现算 —— 隐藏的、已经摘掉的别放进来
   * （「跳到底部」流式时才长出来，抓手窄屏没有）。
   */
  stops: (grip: HTMLElement | null) => HTMLElement[];
  /** 开窗后先给焦点谁；默认取 `stops()` 的第一个。 */
  initialFocus?: (grip: HTMLElement | null) => HTMLElement | null;
  /**
   * 关窗时焦点还给谁。默认还回开窗时那个元素 —— 但它可能已经不在了：执行面板每秒重画，
   * 刚点的那一行早被换成新的节点。调用方知道自己那扇窗的入口长什么样，这时由它给一个「现在那颗」。
   */
  restoreFocus?: () => HTMLElement | null;
  /** 窗关掉了（✕ / Esc）：调用方借此清掉自己手里那把 handle。 */
  onClose?: () => void;
}

export interface ModalShell {
  scrim: HTMLElement;
  panel: HTMLElement;
  /** 右下角那只缩放抓手；窄屏 / 不需要装的时候是 null。 */
  grip: HTMLElement | null;
  /** 已经关掉了？关掉的壳再调 `close()` 是空操作。 */
  readonly closed: boolean;
  close(): void;
}

export function openModalShell(opts: ModalShellOpts): ModalShell {
  const scrim = document.createElement("div");
  scrim.className = `modal ${opts.className}`;
  scrim.setAttribute("role", "dialog");
  scrim.setAttribute("aria-modal", "true");
  scrim.setAttribute("aria-label", opts.label);
  scrim.append(opts.panel);

  /** 关掉之后焦点还给谁：开窗时正拿着焦点的那个。 */
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const inerted: Element[] = [];
  let shut = false;
  // id 是变量（每一扇窗自己报上来）：按 D463 的约定用标记行声明这一处动态接线覆盖了谁。
  // dialog-geom-ids: args thinking lan-guide
  const geom = attachWindowGeom(opts.geomId, { back: scrim, panel: opts.panel, min: opts.min });
  const grip = geom?.grip ?? null;

  const close = () => {
    if (shut) return;
    shut = true;
    window.removeEventListener("keydown", onKey, true);
    geom?.dispose();
    for (const node of inerted) node.removeAttribute("inert");
    retireScrim(scrim);
    // 原来的那颗还在就还给它；已经被重画掉了就问调用方要「现在那颗」，别把焦点丢给 body
    //（面板每秒重画，「思考中」那一行正是这种情况）。
    const ret = back?.isConnected ? back : (opts.restoreFocus?.() ?? null);
    ret?.focus();
    opts.onClose?.();
  };

  const onKey = (ev: KeyboardEvent) => {
    // 上面还压着一颗 alert 形小框（`confirm.ts`）：Tab / Esc 都归它，别把下面的窗关掉（D532）。
    if (alertOnTop()) return;
    if (ev.key === "Tab") {
      // 只留**当下真能按**的：摘掉的不算，`hidden` 的也不算 —— 窄屏那只抓手是 hidden 的，
      // 把焦点手动 `.focus()` 到一个看不见的控件上，键盘用户会觉得焦点停住了（复审第 3 条）。
      const stops = opts
        .stops(grip)
        .filter((node) => node.isConnected && !node.hidden && node.getClientRects().length > 0);
      if (!stops.length) return;
      ev.preventDefault();
      const at = stops.indexOf(document.activeElement as HTMLElement);
      // 焦点在表外（刚摘掉一颗、或者掉在 body 上）：正向走第一颗，反向走**最后**一颗。
      if (at < 0) return void stops[ev.shiftKey ? stops.length - 1 : 0].focus();
      stops[(at + (ev.shiftKey ? stops.length - 1 : 1)) % stops.length].focus();
      return;
    }
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    // 捕获阶段截住：底下的 Esc 归 sheet / 面板管，别关完对话框又顺手关掉一层（D437）。
    ev.stopImmediatePropagation();
    close();
  };

  markSurface(scrim, "window");
  mountOverlay(scrim);
  // 背景整个 inert：不然读屏 / Tab 还能走到遮罩后面的面板上。要等遮罩挂进 DOM 才知道兄弟是谁。
  for (const node of [...(scrim.parentElement?.children ?? [])]) {
    if (node === scrim) continue;
    node.setAttribute("inert", "");
    inerted.push(node);
  }
  window.addEventListener("keydown", onKey, true);
  const first = opts.initialFocus?.(grip) ?? opts.stops(grip).find((node) => node.isConnected) ?? null;
  first?.focus();

  return {
    scrim,
    panel: opts.panel,
    grip,
    get closed() {
      return shut;
    },
    close,
  };
}
