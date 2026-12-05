/**
 * 顶栏那颗 Learning 按钮（#864），连着它开出来的那扇窗。
 *
 * 从 `app.ts` 搬出来（那个文件顶在体积名单上，只许变小）。这里放的是一个功能的入口三件事：
 * ① 按钮按可见性出现、关掉就真的从 DOM 里摘掉；② 点它才 **动态 import** 弹窗外壳（关着开关的机器
 * 上 `learning-sheet.ts` 与 iframe 一个字节都不加载）；③ 学习页里点模型按钮要开的是主站那扇真模型窗，
 * 所以把它一并交给外壳 —— 子页面自己画一个下拉，两份 UI 一定会漂（`learning/frame.ts` 的注释）。
 */
import { tr } from "./i18n/index.ts";
import type { IconName } from "./icons.ts";
import type { ModelPick } from "./model-sheet.ts";
import type { SheetHost } from "./sheet-host.ts";
import { TOPBAR_ICON } from "./topbar-icon.ts";

/** App 那侧要给的东西：就这几样，按钮不必知道主界面的其它任何事。 */
export interface LearningButtonHost {
  /** 设置里那颗按钮这会儿该不该在（判据在 `chrome.ts` 的 `isChromeVisible`，App 那边算）。 */
  visible(): boolean;
  wideBtn(icon: IconName, label: string): HTMLButtonElement;
  setWideLabel(btn: HTMLButtonElement, icon: IconName, label: string): void;
  sheetHost(): SheetHost;
  /** 学习台按工作区分开存，没开会话就是空串。 */
  cwd(): string;
  /** 开主站那扇真的模型窗（学习页里的模型按钮用）。 */
  pickModel(pick: ModelPick): void;
  /** 一条过会儿自己消失的提示（分块加载失败时得让用户知道点了没反应不是卡了）。 */
  toast(text: string, bad?: boolean): void;
}

/**
 * #864：只有「开关打开」时它才存在。
 *
 * 与其它八颗顶栏按钮的区别是「关着时 DOM 里真的没有它」：节点按需造，关掉就 `remove()`。
 * 状态（这一颗按钮）跟着这个类走，`App` 不需要再为它留一个字段。
 */
export class LearningButton {
  private btn: HTMLButtonElement | null = null;
  private readonly host: LearningButtonHost;

  constructor(host: LearningButtonHost) {
    this.host = host;
  }

  /** `renderTop()` / 语言切换 / 收到 `ui` 之后调；判据只有 `host.visible()` 这一条。 */
  paint(peer: HTMLElement): void {
    if (!this.host.visible()) {
      this.btn?.remove();
      return;
    }
    const btn = this.btn ?? this.create();
    this.host.setWideLabel(btn, TOPBAR_ICON.learning, tr("Learning"));
    btn.title = tr("Learning：问一句，AI 边讲边画一张图讲给你听");
    // 被别人重画过 DOM 就重新挂回原位（切壳、换语言都会重建顶栏）。
    if (!btn.isConnected) peer.after(btn);
    btn.hidden = false;
  }

  private create(): HTMLButtonElement {
    const btn = this.host.wideBtn(TOPBAR_ICON.learning, tr("Learning"));
    btn.title = tr("Learning：问一句，AI 边讲边画一张图讲给你听");
    btn.dataset.act = "learning";
    btn.onclick = () => {
      // 开窗的那一刻才把外壳拉进来；模型窗那一路由主站提供（学习页只是叫它）。
      // 分块加载失败（发版后旧 chunk 404 / 离线 / 代理拦）以前是未处理的 rejection：按钮点了什么都不发生。
      void import("./learning-sheet.ts")
        .then((m) => m.openLearningSheet(this.host.sheetHost(), this.host.cwd(), (pick) => this.host.pickModel(pick)))
        .catch(() => this.host.toast(tr("Learning 没加载出来（可能刚发新版本）：刷新一下再试"), true));
    };
    this.btn = btn;
    return btn;
  }
}
