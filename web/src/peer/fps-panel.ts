/**
 * 内网通「铁幕黄昏」面板：游戏页的第三个页签。
 *
 * 游戏本体是 `web/fps/` 的源码在构建期打成的一张离线单文件页（`web/public/fps/iron-dusk.html`，
 * 见 `web/scripts/fps-build.mjs`）。这里用**同源 iframe** 装它：
 * - 游戏自带的 `:root` / 通配样式不会漏进内网通（反之亦然），键鼠与指针锁定也被隔离；
 * - iframe 挂在 `document.body` 的固定定位层上、位置跟随页签内容区（`mount(host)` 量的那块）：
 *   游戏页切页签时 `tabBody.replaceChildren()` 会把别的页签整块摘掉再挂回，iframe 若在 `tabBody` 里
 *   会被摘下即销毁、回来就从主菜单重载 —— 留在 body 上只切 `hidden`，切走时发消息暂停、回来接着打；
 * - 构造完先不建 iframe，第一次切到这个页签才加载（没点进来不下载也不起 WebGL）。
 */
import { tr } from "../i18n/index.ts";

const SRC = "/fps/iron-dusk.html";
const MSG_PAUSE = "iron-dusk:pause";

export class FpsPanel {
  private readonly el = document.createElement("div");
  private frame: HTMLIFrameElement | null = null;
  private host: HTMLElement | null = null;
  private ro: ResizeObserver | null = null;
  private active = false;

  constructor() {
    this.el.className = "fps-root";
    this.el.hidden = true;
    window.addEventListener("resize", () => {
      if (this.active) this.syncRect();
    });
    document.addEventListener(
      "scroll",
      () => {
        if (this.active) this.syncRect();
      },
      true,
    );
  }

  /** 记下要覆盖的区域（游戏页的 tabBody），并把固定层贴到它上面。 */
  mount(host: HTMLElement): void {
    this.host = host;
    if (this.el.parentElement !== document.body) document.body.append(this.el);
    this.ro ??= new ResizeObserver(() => {
      if (this.active) this.syncRect();
    });
    this.ro.observe(host);
    if (this.active) this.syncRect();
  }

  setActive(on: boolean): void {
    if (this.active === on) return;
    this.active = on;
    if (on) {
      this.ensureFrame();
      this.syncRect();
      this.el.hidden = false;
      return;
    }
    // 切走时让游戏暂停：iframe 即将 display:none，而自由瞄准回退模式没有 pointerlockchange 可依赖
    this.frame?.contentWindow?.postMessage(MSG_PAUSE, window.location.origin);
    this.el.hidden = true;
  }

  private ensureFrame(): void {
    if (this.frame) return;
    const f = document.createElement("iframe");
    f.className = "fps-frame";
    f.src = SRC;
    f.title = tr("铁幕黄昏");
    // 指针锁定 / 全屏 / 音频自动播放都要显式委托给同源 iframe
    f.allow = "pointer-lock; fullscreen; autoplay";
    f.setAttribute("allowfullscreen", "");
    this.frame = f;
    this.el.append(f);
  }

  /** 固定层对齐到 host 当前在视口里的矩形（侧栏展开/折叠、窗口缩放都会走这里）。 */
  private syncRect(): void {
    const h = this.host;
    if (!h) return;
    const r = h.getBoundingClientRect();
    this.el.style.left = `${Math.max(0, Math.round(r.left))}px`;
    this.el.style.top = `${Math.max(0, Math.round(r.top))}px`;
    this.el.style.width = `${Math.max(0, Math.round(r.width))}px`;
    this.el.style.height = `${Math.max(0, Math.round(r.height))}px`;
  }
}
