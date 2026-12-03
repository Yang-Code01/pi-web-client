/**
 * 内网通那扇弹窗（#45）：顶栏那颗按钮点开的整块。
 *
 * 从 `app.ts` 里搬出来（#864 顺手做的邻接重构）：它跟 Learning 那扇是同一种东西 —— 居中弹层 +
 * iframe 子页面 + 最大化 + 窗口尺寸记忆，两边各写一份迟早会分叉。搬出来之后 `app.ts` 只留转调，
 * 而 `app.ts` 在体积名单上、只许变小（D498）。
 *
 * `peer/` 目录是另一个进程（局域网服务）；这里只管页面这层。
 */
import { createEl as el } from "./chat.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { escapeTopLayer } from "./modal.ts";
import { tr } from "./i18n/index.ts";
import type { SheetHost } from "./sheet-host.ts";

/** 最大化记在哪儿：与 Learning 那扇同一套 localStorage 口径（那边是 `pi-web.learning.max`）。 */
const MAX_KEY = "pi-web.peer.max";

/**
 * 打开内网通。
 *
 * 它是一扇压在页面上的弹窗而不是新标签页：你看着它的时候会话还在原地。正文是独立
 * `/peer` 文档的 iframe —— 那页自己也能直接打开，不用第二份实现；关掉弹层即卸载 iframe，
 * 它自己的轮询也跟着停。
 */
export function openPeerSheet(host: SheetHost): void {
  host.begin("peer");
  const back = el("div", "sheet-back center");
  const sheet = el("div", "sheet peer-sheet");
  const head = el("div", "sheet-head");
  const title = el("div", "sheet-title", tr("内网通"));

  let geom: ReturnType<typeof attachWindowGeom> = null;
  const maxBtn = el("button", "btn ghost peer-max");
  const paintMax = (on: boolean): void => {
    back.classList.toggle("peer-max-on", on);
    sheet.classList.toggle("max", on);
    // 最大化靠 CSS 的 `width/height: 100%`，抓手伸出的 inline 尺寸会盖住它 —— 让几何先退场。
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
  let saved = false;
  try {
    saved = localStorage.getItem(MAX_KEY) === "1";
  } catch {
    /* ignore */
  }
  maxBtn.onclick = toggleMax;
  head.ondblclick = (ev) => {
    if ((ev.target as HTMLElement).closest("button")) return;
    toggleMax();
  };

  const tab = el("button", "btn ghost", tr("新标签页"));
  tab.title = tr("在新标签页里单独打开内网通");
  tab.onclick = () => {
    // 用链接点击而不是 window.open：地址是**写死的同源路径** + 一个时间戳（防止拿到缓存的旧 HTML），
    // 不含任何用户输入；换成 <a> 之后这条也更好过「外部跳转」类静态检查。
    const url = new URL("/peer", location.origin);
    url.searchParams.set("v", String(Date.now()));
    const link = document.createElement("a");
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener";
    link.click();
    host.close();
  };
  const close = el("button", "btn ghost", tr("关闭"));
  close.onclick = () => host.close();
  const acts = el("div", "peer-head-acts");
  acts.append(tab, maxBtn, close);
  head.append(title, acts);

  const frame = document.createElement("iframe");
  frame.className = "peer-frame";
  frame.title = tr("内网通");
  // 带一个每次打开都变的 query：`peer.html` 里引的 bundle 文件名是构建哈希，
  // 但 HTML 自己会被浏览器缓存 —— 不换 query 的话，弹框会一直加载上一次构建的页面
  // （第 2 片上线时，用户看到的「在线」里就没有「发消息」按钮）。
  frame.src = `/peer?v=${Date.now()}`;

  // 内网通页面里没人接的 Esc 会 postMessage 回来（peer/main.ts）：交给外层 Esc 栈，关的是这个面板。
  const onPeerEsc = (ev: MessageEvent): void => {
    if (!frame.isConnected) {
      window.removeEventListener("message", onPeerEsc);
      return;
    }
    const data = ev.data as { type?: unknown } | null;
    if (ev.source !== frame.contentWindow || data?.type !== "peer-esc") return;
    escapeTopLayer();
  };
  window.addEventListener("message", onPeerEsc);

  sheet.append(head, frame);
  back.append(sheet);
  geom = attachWindowGeom("peer", { back, panel: sheet, min: [560, 420] });
  // `paintMax` 要读到手柄，所以先接线再画；「上次是最大化」的那一开就退场。
  paintMax(saved);
  host.overlay(back);
  host.mount(back, () => {
    window.removeEventListener("message", onPeerEsc);
    geom?.dispose();
    geom = null;
  });
}
