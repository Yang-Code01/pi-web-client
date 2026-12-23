/**
 * 台前调度右上角「⋯」展开的顶栏工具横幅（`.stage-banner`）：把主页面顶栏里的可见功能按钮镜像成一条
 * 浮在页面上的横条，点镜像等于点原按钮，状态跟原按钮同步。
 *
 * 镜像按源按钮缓存、原地更新（#1110 / D617）：以前顶栏 / ★行一有 DOM 变动就 `banner.replaceChildren(...)`
 * 全量重建，而 `renderTop()` 每轮都会重写 title / sub 文本节点、now-chip 也常改 title / class —— 横幅每几秒
 * 重建一次：按钮节点被换掉（按下到松开之间被换掉 click 就丢），且横幅右对齐、宽度一变左边几颗
 * （产物 / 终端 / 内网通…）整体平移，点起来就像「识别范围不对、得挪到特别准的位置」。现在没变就不碰 DOM，
 * 真变了也只更新那一颗。
 */
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";

/** 横幅用到的宿主能力：由 StageView 提供。 */
export interface StageBannerHost {
  /** 主页面 `.app`（顶栏 / ★行可能在 StageView 构造之后才挂进来）。 */
  app(): HTMLElement | null;
  /** 右侧面板现在是否展开：右侧面板开关那颗镜像的文案跟它走。 */
  rightOpen(): boolean;
  toggleRight(): void;
}

interface MirrorEntry {
  el: HTMLButtonElement;
  sig: string;
}

export class StageBanner {
  private readonly host: StageBannerHost;
  private readonly edgeBtn: HTMLButtonElement;
  private readonly banner: HTMLElement;
  private open = false;
  private topbar: HTMLElement | null = null;
  private topbarObs: MutationObserver | null = null;
  /** 镜像按钮按源按钮缓存：顶栏反复重画时只原地更新变了的镜像，不整条重建。 */
  private readonly mirrors = new Map<HTMLButtonElement, MirrorEntry>();

  constructor(root: HTMLElement, host: StageBannerHost) {
    this.host = host;
    this.banner = el("div", "stage-banner");
    this.banner.setAttribute("aria-hidden", "true");
    this.edgeBtn = el("button", "stage-edge-btn");
    this.edgeBtn.type = "button";
    this.edgeBtn.append(icon("dots", { size: 16 }));
    this.edgeBtn.onclick = () => this.setOpen(!this.open);
    root.append(this.banner, this.edgeBtn);
    this.paintEdge();
  }

  get isOpen(): boolean {
    return this.open;
  }

  /** 展开 / 收起横幅：打开时挂观察器并同步镜像，收起时断开观察器（镜像节点留着，再展开复用）。 */
  setOpen(open: boolean): void {
    this.open = open;
    this.banner.classList.toggle("open", open);
    this.banner.setAttribute("aria-hidden", String(!open));
    this.paintEdge();
    if (open) this.sync();
    else this.observe(null);
  }

  /** 退出台前调度 / 窄栏：收起横幅并断开观察器（镜像节点留着，再进来复用）。 */
  teardown(): void {
    if (this.open) this.setOpen(false);
    else this.observe(null);
  }

  /** 把主页面顶栏右侧的功能按钮镜像成一条横幅：顶栏 / ★行变动后由 StageView 或观察器调这里刷新。 */
  sync(): void {
    if (!this.open) return;
    const tb = this.ensureTopbar();
    if (!tb) return;
    const sources = this.bannerSources(tb);
    const want = sources.map((src) => {
      const entry = this.ensureMirror(src);
      const sig = this.mirrorSig(src);
      if (entry.sig !== sig) {
        entry.sig = sig;
        this.paintMirror(entry.el, src);
      }
      return entry.el;
    });
    this.pruneMirrors(sources);
    want.forEach((el, i) => {
      if (this.banner.children[i] !== el) this.banner.insertBefore(el, this.banner.children[i] ?? null);
    });
  }

  private paintEdge(): void {
    const title = this.open ? tr("收起顶栏工具") : tr("顶栏工具：主页面右上角的全部按钮");
    this.edgeBtn.classList.toggle("on", this.open);
    this.edgeBtn.setAttribute("aria-expanded", String(this.open));
    this.edgeBtn.title = title;
    this.edgeBtn.setAttribute("aria-label", title);
  }

  /** 横幅要镜像的源按钮：顶栏里可见的按钮（排除左栏折叠那颗）+ ★ 行右端的提醒铃。 */
  private bannerSources(tb: HTMLElement): HTMLButtonElement[] {
    const sources = [...tb.children].filter(
      (n): n is HTMLButtonElement =>
        n instanceof HTMLButtonElement && !n.hidden && !n.matches('.side-toggle[data-side="left"]'),
    );
    // 提醒铃在默认壳里挂在 ★ 行右端而不是顶栏里（app.ts ReminderCenter 的 mount），一样要进横幅。
    const row = this.host.app()?.querySelector<HTMLElement>(".ws-session-row") ?? null;
    const bell = row?.querySelector<HTMLButtonElement>(".remind-bell") ?? null;
    if (bell && !bell.hidden && !sources.includes(bell)) sources.push(bell);
    return sources;
  }

  /** 取（没有就建）源按钮对应的镜像节点：节点只建一次，之后一直复用。 */
  private ensureMirror(src: HTMLButtonElement): MirrorEntry {
    const hit = this.mirrors.get(src);
    if (hit) return hit;
    const mirror = src.cloneNode(true) as HTMLButtonElement;
    mirror.classList.add("stage-banner-btn");
    mirror.hidden = false;
    mirror.removeAttribute("id");
    mirror.type = "button";
    const rightToggle = src.matches('.side-toggle[data-side="right"]');
    mirror.onclick = rightToggle ? () => this.host.toggleRight() : () => src.click();
    const entry: MirrorEntry = { el: mirror, sig: "" };
    this.mirrors.set(src, entry);
    return entry;
  }

  /** 源按钮已不在横幅里（隐藏 / 被移除）：把它的镜像摘掉。 */
  private pruneMirrors(sources: readonly HTMLButtonElement[]): void {
    const live = new Set(sources);
    for (const [src, entry] of this.mirrors) {
      if (live.has(src)) continue;
      entry.el.remove();
      this.mirrors.delete(src);
    }
  }

  /** 镜像按钮的标题：右侧面板开关那颗跟着 rightOpen 换文案，其余照抄源按钮。 */
  private mirrorTitle(src: HTMLButtonElement): string {
    if (!src.matches('.side-toggle[data-side="right"]')) return src.title;
    return this.host.rightOpen() ? tr("收起右侧面板") : tr("展开右侧面板");
  }

  /** 源按钮「镜像出来长什么样」的签名：禁用 / 标题 / aria-label / aria-pressed / 子节点（图标、徽标、文案）/ class（term-live 等状态类）。 */
  private mirrorSig(src: HTMLButtonElement): string {
    const rightToggle = src.matches('.side-toggle[data-side="right"]');
    const title = this.mirrorTitle(src);
    const aria = rightToggle ? title : (src.getAttribute("aria-label") ?? "");
    const pressed = src.getAttribute("aria-pressed") ?? "";
    return [src.disabled ? "1" : "0", title, aria, pressed, src.className, src.innerHTML].join("\u0001");
  }

  /** 原地刷新一颗镜像：节点不换（保住 hover / 按下中的 click），只同步属性与子节点。 */
  private paintMirror(mirror: HTMLButtonElement, src: HTMLButtonElement): void {
    const rightToggle = src.matches('.side-toggle[data-side="right"]');
    const title = this.mirrorTitle(src);
    mirror.className = `${src.className} stage-banner-btn`;
    mirror.hidden = false;
    mirror.disabled = src.disabled;
    mirror.title = title;
    if (rightToggle) mirror.setAttribute("aria-label", title);
    else if (src.hasAttribute("aria-label")) mirror.setAttribute("aria-label", src.getAttribute("aria-label") ?? "");
    else mirror.removeAttribute("aria-label");
    if (src.hasAttribute("aria-pressed")) mirror.setAttribute("aria-pressed", src.getAttribute("aria-pressed") ?? "");
    else mirror.removeAttribute("aria-pressed");
    if (mirror.innerHTML !== src.innerHTML)
      mirror.replaceChildren(...[...src.childNodes].map((n) => n.cloneNode(true)));
  }

  /** 盯住顶栏与 ★行：按钮可见性 / 标题 / 禁用一变就刷新镜像；顶栏节点没换就复用观察器。 */
  private ensureTopbar(): HTMLElement | null {
    const app = this.host.app();
    const tb = app?.querySelector<HTMLElement>(".topbar") ?? null;
    if (tb === this.topbar && this.topbarObs) return tb;
    this.observe(tb);
    return tb;
  }

  /** 断开旧观察器，换成盯住 `tb`（与 ★行）的新观察器；`tb` 为空就只断开。 */
  private observe(tb: HTMLElement | null): void {
    this.topbarObs?.disconnect();
    this.topbarObs = null;
    this.topbar = tb;
    if (!tb) return;
    const obs = new MutationObserver(() => this.sync());
    const options: MutationObserverInit = {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "disabled", "title", "class", "aria-label", "aria-pressed"],
    };
    obs.observe(tb, options);
    const row = this.host.app()?.querySelector<HTMLElement>(".ws-session-row") ?? null;
    if (row) obs.observe(row, options);
    this.topbarObs = obs;
  }
}
