import {
  type FixContext as ReviewFixContext,
  fixPrompt as reviewFixPrompt,
  fixPromptMany as reviewFixManyPrompt,
  type Mark as ReviewMark,
  modeLabel,
  type OcrStatus as ReviewOcr,
  type PullRequest as ReviewPr,
  renderReview,
  repoFromUrl as reviewRepoFromUrl,
  type ReviewActions,
  type ReviewFinding,
  type ReviewMode,
  type ReviewPanelInput,
  type ReviewProgress,
  type ReviewRun,
  type ReviewState,
  reviewView,
  runTarget,
} from "./review.ts";
import { ReviewSheet } from "./review-sheet.ts";
import { type PrInfo, PrSheet } from "./pr-sheet.ts";
import { api, githubApi } from "./api.ts";
import {
  type AutoConventionsView,
  type AutoModelRef,
  AutoRoundSheet,
  type AutoRoundView,
  AutoSettingsSheet,
  type AutoSettingsValues,
  type AutoStateView,
  CONV_EMPTY,
  convClean,
  convFromJson,
  convStoreKey,
  mergeTwinFindings,
} from "./reviewauto.ts";
import { RepoPicker } from "./repopicker.ts";
import { refreshGithubCards } from "./github-cards.ts";
import { errText, getLang, tr } from "./i18n/index.ts";
import { type GitInfo, type ModelInfo, type SessionState } from "./types.ts";
import { ModelSheet, sameModel } from "./model-sheet.ts";
import { ghAccountPair } from "./github-shared.ts";
import { HandoffSheet } from "./handoff-sheet.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { createEl as el } from "./chat.ts";
import { pushEscLayer, type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { rememberReviewModel } from "./modelgroups.ts";
import { BranchSheet } from "./branchsheet.ts";
import { type GhCardActions, GhSetupStore } from "./gh-setup.ts";
import { GithubPanel } from "./github-panel.ts";
import { type QueueTab } from "./ask-tab.ts";
import { type ServerFrameType } from "./frames.ts";

/**
 * 代码评审（#651）：评审面板（模式 / 对照分支 / 提交 / PR / 模型 / 账号）、自动评审（轮次、设置、接管）、
 * 评审结果弹窗与「交给 agent 修」，以及桥的 `review.*` 回包（由这里的 `handleMsg` 认领）。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `ReviewHost` 里。
 */

/**
 * 评审模型按会话记的条数上限（D409）：切回某个会话还记得自己那个模型，一次页面见过的会话就那么多；
 * 会话删了没人来回收这条 Map，所以留个上限，超了丢最早挑的那条（那一次会话回落到默认模型）。
 */
export const REVIEW_MODEL_MEMORY = 200;

export interface ReviewHost {
  send(msg: unknown): void;
  branchSheet: BranchSheet | null;
  closeModal: () => void;
  readonly collapsed: { sessions: boolean; queue: boolean };
  readonly currentId: string | null;
  readonly els: Record<string, HTMLElement>;
  flashToast: (text: string, bad: boolean, ms: number, token?: string, onUndo?: () => void) => void;
  ghCardActions: () => GhCardActions;
  readonly ghSetup: GhSetupStore;
  readonly git: GitInfo | null;
  readonly githubPanel: GithubPanel | null;
  readonly githubRepoAsked: Set<string>;
  readonly githubRepos: Map<string, string>;
  readonly models: ModelInfo[];
  readonly modelSheet: ModelSheet;
  newSessionWith: (text: string, name?: string) => void;
  openFromList: (id: string) => void;
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  prefill: (text: string, name?: string) => void;
  readonly queueTab: "needs" | "exec" | "browser" | "review" | "workflow";
  refreshGit: (fresh?: boolean) => Promise<void>;
  renderQueue: () => void;
  selectQueueTab: (tab: QueueTab) => void;
  readonly session: SessionState | null;
  togglePane: (side: "sessions" | "queue") => void;
}

export class ReviewPanel {
  private readonly host: ReviewHost;

  constructor(host: ReviewHost) {
    this.host = host;
  }

  // #651 代码评审：桥发来的状态 + 面板自己的那点选择（模式 / 对照分支 / 提交 / 模型）。
  private reviewState: ReviewState | null = null;

  /** 在跑的那几条，一条一份（D420：按 runId 认，不再「一个会话只有一份进度」）。 */
  reviewProgresses: ReviewProgress[] = [];

  /**
   * 这些 ref 现在各指向哪个提交（#741）：key 是记录里的 `to`。
   *
   * 桥在 `review.state` 帧里当**兄弟字段**发（不在 `state` 里 —— 那是盘上的形状）。
   * 帧不带它的时候（标一条意见、清理历史这些）**保留上一次的**：那些帧只改 records，
   * 不该把标弄消失。
   */
  private reviewTips: Record<string, string> = {};

  /** 上面那张快照是什么时候拍的（桥的 `tipsAt`）：比某条记录还旧的快照不能拿来判过时。 */
  private reviewTipsAt = 0;

  /**
   * 点「重新评审」之前「评什么」是什么样（#741）。
   *
   * 那个动作会先把这一格换成记录自己的范围再开跑；桥**异步**拒掉（`dup_pr` / `busy` 竞态、
   * 断线）时，要把它恢复回来 —— 不然面板上那一格被一条旧记录静默改掉并落了盘。
   * 开跑被接受（`review.started`）或已经恢复过就清掉。
   */
  private reviewRerunRestore: { mode: ReviewMode; pr: string; base: string; target: string } | null = null;

  /** 那张快照拍摄时 HEAD 在哪条分支（桥的 `tipsBranch`）：`HEAD` 记录只跟同一条分支的 tip 比。 */
  private reviewTipsBranch = "";

  /**
   * 桥说的「主检出」路径（`review.state.mainCheckout`）：`reviewRepoDir()` 可能是某条分支的
   * worktree，而 `checkoutPathFor()` 判布局内外用的基准是主检出。面板要用同一个基准。
   */
  private reviewMainCheckout = "";

  /** 「重新核对」等着结果：那颗钮先灰着（每点一下都是一次绕开缓存的 `ls-remote`）。 */
  private reviewTipsBusy = false;

  private reviewTipsTimer: number | null = null;

  /** 一个会话同时最多几条（桥发来的上限）；缺省 2，跟桥上的 MAX_RUNS_PER_SESSION 对齐。 */
  private reviewCap = 2;

  reviewOcr: ReviewOcr | null = null;

  private reviewInstalling = false;

  private reviewInstallLog: string[] = [];

  private reviewError = "";

  private reviewNotGit = false;

  /** 默认「GitHub PR」：从 PR 里挑一个来评是主要用法。 */
  private reviewMode: ReviewMode = "pr";

  private reviewBase = "main";

  private reviewTarget = "HEAD";

  private reviewCommit = "";

  private reviewPr = "";

  private reviewPrQuery = "";

  private reviewPrMenu = false;

  private reviewSheet: ReviewSheet | null = null;

  private reviewPrSheet: PrSheet | null = null;

  /** 「PR 信息」dialog 的数据（按号缓存一次；点开时才拉）。 */
  private reviewPrInfo: { number: number; info: PrInfo | null; error: string } = { number: 0, info: null, error: "" };

  private reviewPrs: ReviewPr[] = [];

  private reviewPrsLoading = false;

  private reviewPrError = "";

  private reviewPrsAsked = "";

  private reviewPrsAt = 0;

  /**
   * 评审按哪个 gh 账号查 PR：多账号机器上「机器 gh 登的是谁」与「这个会话该用谁」常常不是
   * 一个人，私有仓换个号就是 `Could not resolve to a Repository`（#17545）。
   *
   * 存的是**人显式选的那个**（`accounts.json` 的会话映射，空 = 跟随工作区）。实际查询用的是哪个
   * 号在 `reviewAccountUsed` 里 —— 两者混用的话，下拉会永远停在具体账号上，「跟随工作区」选不中。
   */
  private reviewAccount = "";

  /** 按当前设置**实际**用的号（会话 → 工作区 → 全局 → gh active）：只用来把号写给人看。 */
  reviewAccountUsed = "";

  /** 能切到的账号（`githubApi.state()` 那份，带「有没有存 PAT」）。 */
  reviewAccounts: { login: string; pat: boolean }[] = [];

  /** 上面那份是按哪个会话/目录问的：面板重画很频繁，不能每次都打一遍桥。 */
  reviewAccountsFor = "";

  /** 本仓库在 GitHub 上的 `owner/name`（桥从 origin 认出来的），用来比对粘贴的链接。 */
  private reviewRemoteRepo = "";

  /**
   * #666：这一次的 PR 号是从**哪张链接卡**来的（`owner/name`）。桥拿它拒掉别仓的号。
   * 手输、从 PR 列表里选、切范围都算「人自己决定的号」，当场清掉（`clearReviewExpectRepo()`）。
   */
  private reviewExpectRepo = "";

  /**
   * 这一次**我们**点的「开始评审」各自换来的 runId（D420：一次可能开两条，所以是一个集合）。
   * 只有这里面的跑完才弹提示 —— 别的页签发起的别来抢话。
   */
  private reviewPendingRuns = new Set<string>();

  /**
   * 「完整详情」浮层现在看的是哪一次评审（`ReviewRun.id`，空串 = 没开浮层，按最新那一次算）。
   * 记录卡不再是入口（D429）：点卡底那颗「完整详情」把它设成那张卡的那一次，关掉浮层就清空。
   */
  private reviewFocus = "";

  /** 本会话的「评什么」已经从盘上恢复过没有（每个会话只恢复一次）。 */
  private reviewPickRestored = "";

  /** 上一次真发出去的「评什么」（JSON）：一样的就不再发，敲字/重画不会把状态文件反复重写。 */
  private reviewPickSent = "";

  private reviewToasted = new Set<string>();

  /** `会话id|cwd`：变了就把面板状态清空（评审按会话分开）。 */
  private reviewSessionKey = "";

  /** 当前会话的自动评审（D462）。桥按会话存一份，切会话时重新问一次。 */
  reviewAuto: AutoStateView | null = null;

  /** 每个会话的自动评审状态：切会话时面板按它换卡片（「评审中 / 评审通过」徽标那一版没做，见 D462 第 20 条）。 */
  reviewAutoStates = new Map<string, AutoStateView>();

  private autoSettings: AutoSettingsSheet | null = null;

  /** 同一个会话里再打开设置时接着上次填的值（刷新页面就没了，与 D409 的模型口径一致）。 */
  private autoSettingsLast: AutoSettingsValues | null = null;

  private autoRoundSheet: AutoRoundSheet | null = null;

  private autoRoundNo = 0;

  /** 用户在自动评审跑着时按了发送、并在确认框里选了「接管」：这一下不再弹第二次。 */
  autoTakeover = false;

  /** 编辑自动评审后等桥回一帧：回执到了才说「已更新」，别抢在保存前报成功。 */
  autoUpdatePending: { sessionId: string; id: string } | null = null;

  /** 保存回执的超时定时器：回执到了要清掉，别留一个 10 秒后才跑的空回调。 */
  private autoUpdateTimer: number | null = null;

  /** 定时补问一次：页面重连后没人触发重画时，光靠 render 里的自愈等不到下一次重画。 */
  private reviewRetryTimer: number | null = null;

  /**
   * 评审用的模型，**按会话记**（`会话id → provider/id`）。它是「这个会话拿什么去评」，跟号、范围、
   * 分支一样属于会话：A 里挑过的模型不许被 B 挑的顶掉，切回 A 还是 A 自己那个（D404 第 2 条据此改）。
   * 只活在这一次页面里 —— 刷新后回「默认模型」，不落 localStorage（那是「这台机器」的偏好，不是会话的）。
   * 条数有上限，见 `REVIEW_MODEL_MEMORY`。
   */
  private reviewModels = new Map<string, string>();

  private get reviewModel(): string {
    return this.reviewModels.get(this.host.currentId ?? "") ?? "";
  }

  private set reviewModel(model: string) {
    const key = this.host.currentId;
    if (!key) return; // 没会话就没有「这个会话的模型」，别落到空 key 上
    // 先删再塞：重新插入 = 记成最近用过的那条（Map 保留插入顺序，下面按它丢最早的）。
    this.reviewModels.delete(key);
    if (!model) return;
    this.reviewModels.set(key, model);
    while (this.reviewModels.size > REVIEW_MODEL_MEMORY) {
      const oldest = this.reviewModels.keys().next().value;
      if (oldest === undefined) break;
      this.reviewModels.delete(oldest);
    }
  }

  private reviewRefs: string[] = [];

  reviewAsked = "";

  /** 上一次向桥要过自动评审状态的会话（按会话判重，见 `askAuto`）。 */
  private autoAsked = "";

  /** 桥算出来的仓库根（页面只给 cwd）；帧用它做过滤。 */
  private reviewRepo = "";

  /**
   * 「评审仓库」：人从子目录里挑的那个仓库根（`review.pinned` 帧的 `dir`）。空串 = 跟着会话目录走。
   * 它在**桥上**按会话落盘（`review/pins/<session>.json`），所以刷新、换页签、重启桥都还在；
   * 页面这边只跟着帧走，别自己猜。
   */
  private reviewPin = "";

  /** 仓库选择器：同时只开一扇。 */
  private reviewPicker: RepoPicker | null = null;

  /** `reviewRefs` 是按哪个目录拉回来的：换了仓库要重拉（不然那几格留着上一个仓库的分支）。 */
  private reviewRefsFor = "";

  /**
   * D453：「评审中」那枚徽标点开 —— 切到那个会话 + 右栏切到代码评审页签。
   *
   * 顺序不能反：`selectQueueTab("review")` 会 `loadReview()`，它拿的是**当前会话**的目录，
   * 先换页签再换会话就等于去上一个会话的仓库里找进度。先 `openSession`（已经是当前会话就是空转），
   * 再结算一次会话键，最后才换页签。
   */
  openReviewForSession(id: string): void {
    if (this.host.currentId !== id) this.host.openFromList(id);
    if (this.host.collapsed.queue) this.host.togglePane("queue");
    this.syncReviewSession();
    this.host.selectQueueTab("review");
  }

  /**
   * 链接卡右缘那颗「代码评审」（#666）。只做「把号交过去」：关掉挡着的 GitHub 面板、右栏收着就
   * 展开、范围选 GitHub PR、号填好，然后切到评审页签 —— **不**自动开跑（一次几分钟、烧额度，
   * 误点的代价是钱和时间；而且同一仓库同时只允许一次评审）。
   */
  openReviewForPull(repo: string, number: number): void {
    const n = Number(number) || 0;
    if (n <= 0) return;
    this.host.githubPanel?.close();
    if (this.host.collapsed.queue) this.host.togglePane("queue");
    // 先把「当前会话」结算掉：首次画评审面板时 `reviewSessionKey` 还是空的，`syncReviewSession()`
    // 会把这一组状态当成上一个会话的残留清掉 —— 包括下面刚设的号（#674）。
    this.syncReviewSession();
    this.reviewMode = "pr";
    this.reviewPr = String(n);
    this.reviewPrQuery = "";
    this.reviewPrMenu = false;
    this.host.selectQueueTab("review");
    // 一定要在切页签**之后**：首次画评审面板会走 `syncReviewSession()`，那里会把「期望仓库」清掉
    // （它属于上一个会话）。先设再切 = 刚设完就被清，桥上就再也拒不了别仓的号。
    this.reviewExpectRepo = repo.trim();
  }

  /** 人自己换了号 / 换了范围：那张卡的「期望仓库」不再适用。 */
  private clearReviewExpectRepo(): void {
    this.reviewExpectRepo = "";
  }

  // ---------------------------------------------------------------- 代码评审（#651）

  /** 会话所在的目录（`review.get` 等帧一律带它；实际评哪个仓库由桥按钉子解析）。 */
  reviewDir(): string {
    return (this.host.session?.cwd ?? "").trim();
  }

  /** 面板真正评的那**一个目录**：钉住的仓库优先，没有钉子才是会话目录。 */
  reviewRepoDir(): string {
    return this.reviewPin || this.reviewDir();
  }

  /**
   * 桥上钉住的仓库变了（人选的、或者失效被桥清掉的）：这一份状态全归零，重新问一次。
   * 不清就等于把上一个仓库的记录 / PR 号画在新仓库上 —— 那是最像「结论正常、其实全是别人的」的错。
   */
  private applyReviewPin(pin: string): void {
    const next = pin.trim();
    if (next === this.reviewPin) return;
    this.reviewPin = next;
    this.reviewState = null;
    this.reviewProgresses = [];
    this.reviewTips = {};
    this.reviewTipsAt = 0;
    this.reviewTipsBranch = "";
    this.reviewMainCheckout = "";
    this.reviewPendingRuns.clear();
    this.reviewError = "";
    this.reviewNotGit = false;
    this.reviewAsked = "";
    this.reviewRepo = "";
    this.reviewRemoteRepo = "";
    this.reviewRefs = [];
    this.reviewRefsFor = "";
    this.reviewPrs = [];
    this.reviewPrsAsked = "";
    this.reviewPrsLoading = false;
    this.reviewPrError = "";
    this.reviewPrInfo = { number: 0, info: null, error: "" };
    this.reviewFocus = "";
    this.reviewPickRestored = "";
    this.reviewPickSent = "";
    this.reviewPrMenu = false;
    this.reviewSheet?.close();
    this.reviewPrSheet?.close();
    // #666 那颗钮的判据跟着评审目录走：换了仓库就得重新认一次（旧的期望仓库也作废）。
    this.reviewExpectRepo = "";
    this.host.githubRepos.clear();
    this.host.githubRepoAsked.clear();
    refreshGithubCards();
  }

  /**
   * 会话或目录变了：把面板状态清干净，否则会把上一个会话的评审画在这一次上面。
   *
   * 「评什么」——PR 号、范围、分支、提交、拉回来的 PR 列表 —— **都属于这一次会话**（#674）。
   * 留着它们，换会话后点「开始评审」就会拿上一个会话的号去评这个目录的仓库：号碰巧存在，
   * 就会得到一份**看起来正常**的别人的结论（用户报的就是「新会话还挂着上一个会话的 PR 号」）。
   * 所以这里不是「顺便清一下」，而是这条面板的硬规矩：进新会话 = 从默认值开始。
   * 模型也跟着会话走，但它不是清成默认值，而是**每个会话各记一份**（`reviewModels`）：
   * 切回原来那个会话时还是它自己挑的那个；没挑过的会话从「默认模型」开始。
   * 剩下的偏好（ocr 装没装）不在此列，它们在下面继续活着。
   */
  private syncReviewSession(): void {
    const key = `${this.host.currentId ?? ""}|${this.reviewDir()}`;
    if (key === this.reviewSessionKey) return;
    this.reviewSessionKey = key;
    this.reviewState = null;
    // D462：自动评审按会话各一条 —— 切会话时换成那个会话的那份（没跑过就是 null，卡片不出现）。
    this.reviewAuto = this.reviewAutoStates.get(this.host.currentId ?? "") ?? null;
    this.autoTakeover = false;
    this.autoRoundSheet?.close();
    this.autoRoundSheet = null;
    this.reviewProgresses = [];
    this.reviewTips = {};
    this.reviewTipsAt = 0;
    this.reviewTipsBranch = "";
    this.reviewMainCheckout = "";
    this.reviewPendingRuns.clear();
    this.reviewError = "";
    this.reviewNotGit = false;
    this.reviewAsked = "";
    this.reviewPrMenu = false;
    this.reviewExpectRepo = "";
    // —— 记录列表：回到列表页；「评什么」等 state 到了再从盘上恢复（只恢复一次）。
    this.reviewFocus = "";
    this.reviewPickRestored = "";
    // 新会话的「评什么」要重新发一次（去重表里的那份是上一个会话的）。
    this.reviewPickSent = "";
    // —— 「评什么」：一律回到默认值（默认值见字段声明处）。
    this.reviewMode = "pr";
    this.reviewBase = "main";
    this.reviewTarget = "HEAD";
    this.reviewCommit = "";
    this.reviewPr = "";
    this.reviewPrQuery = "";
    this.reviewPrInfo = { number: 0, info: null, error: "" };
    // —— 上一个目录拉回来的东西：列表、仓库名、分支名册，全部作废（页签一打开会重新拉）。
    this.reviewPrs = [];
    this.reviewPrsLoading = false;
    this.reviewPrError = "";
    this.reviewPrsAsked = "";
    this.reviewPrsAt = 0;
    this.reviewAccounts = [];
    this.reviewAccount = "";
    this.reviewAccountUsed = "";
    this.reviewAccountsFor = "";
    this.reviewRepo = "";
    this.reviewPin = "";
    this.reviewRemoteRepo = "";
    this.reviewRefs = [];
    this.reviewRefsFor = "";
    this.reviewSheet?.close();
    this.reviewPrSheet?.close();
    this.reviewPicker?.close();
  }

  /** 把「评什么」还给「重新评审」点之前的样子（没真开出去时必须做，别静默改掉人选的格）。 */
  private restoreRerunPick(): void {
    const before = this.reviewRerunRestore;
    if (!before) return;
    this.reviewRerunRestore = null;
    this.reviewMode = before.mode;
    this.reviewPr = before.pr;
    this.reviewBase = before.base;
    this.reviewTarget = before.target;
    this.saveReviewPick();
    if (this.host.queueTab === "review") this.host.renderQueue();
  }

  /** 「重新核对」的冷却时间到了：那颗刷新钮恢复可点。 */
  private clearReviewTipsBusy(): void {
    if (this.reviewTipsTimer !== null) {
      window.clearTimeout(this.reviewTipsTimer);
      this.reviewTipsTimer = null;
    }
    if (!this.reviewTipsBusy) return;
    this.reviewTipsBusy = false;
    if (this.host.queueTab === "review") this.host.renderQueue();
  }

  /**
   * 问一次桥的评审状态。默认按目录去重；`force` 用于重连 / 插件变更 / 重新进页签 ——
   * 那些路径面对的是新连接或新状态，同一目录也必须重发。只在这里维护 `reviewAsked`，
   * 别让调用方各自拼这份状态。
   *
   * `fresh` 交给桥（#741）：绕开「有没有新提交」那次核对的 60 秒缓存 —— 人都点了「再看一眼」，
   * 撞缓存等于白点。
   */
  askReview(dir: string, force = false, fresh = false): boolean {
    // 自动评审的「问过了」按**会话**判：评审记录按目录去重，同一个仓库下从 A 切到 B 时
    // 它不会再问 —— 而 B 的自动评审是另一条（`syncReviewSession` 把 `reviewAuto` 换成了
    // B 的缓存，多半是 null），不补问一句，B 的卡片就缺、接管拦截也按 null 放行。
    this.askAuto(force);
    if (!force && this.reviewAsked === dir) return false;
    this.reviewAsked = dir;
    this.host.send({ type: "review.get", dir, sessionId: this.host.currentId, fresh });
    return true;
  }

  /** 向桥要这个会话的自动评审状态；同一个会话只问一次（`force` 给重连 / 换脑）。 */
  private askAuto(force = false): boolean {
    const session = this.host.currentId ?? "";
    if (!session) return false;
    if (!force && this.autoAsked === session) return false;
    this.autoAsked = session;
    this.host.send({ type: "review.auto.get", sessionId: session });
    return true;
  }

  loadReview(fresh = false): void {
    const dir = this.reviewDir();
    if (!dir) {
      this.reviewError = tr("先打开一个会话：评审评的是它的目录。");
      this.reviewState = null;
      this.reviewProgresses = [];
      this.reviewTips = {};
      this.reviewTipsAt = 0;
      this.reviewTipsBranch = "";
      return;
    }
    // `fresh` 只影响「有没有新提交」那一次核对（绕开桥里的 60 秒缓存）。
    this.askReview(dir, true, fresh);
    // PR 列表按**评的那个仓库**排队（钉了子仓库时它与会话目录不是一回事）。
    const ask = this.reviewPin || dir;
    if (this.reviewPrsAsked !== ask) this.loadPullRequests(ask);
    // 分支名册按**评的那个仓库**拉（钉住的子仓库和会话目录不是一套分支）。
    const repo = this.reviewRepo || this.reviewPin || dir;
    if (this.reviewRefsFor === repo) return;
    this.reviewRefsFor = repo;
    void api
      .gitRefs(repo)
      .then((refs) => {
        // 换仓库 / 换会话之后回来的旧响应不能再写：它会把新仓库的分支名册盖成上一个仓库的。
        if (this.reviewRefsFor !== repo) return;
        const all = refs.groups.flatMap((g) => g.refs.map((r) => r.name)).filter(Boolean);
        this.reviewRefs = all.slice(0, 60);
        if (!this.reviewBase || this.reviewBase === "main") {
          const base = (refs.defaultBase || "").trim();
          if (base) this.reviewBase = base;
        }
        if (this.host.queueTab === "review") this.host.renderQueue();
      })
      .catch(() => {
        // 没拉到就当没问过：换仓库 / 换会话时还要能重试。
        if (this.reviewRefsFor === repo) this.reviewRefsFor = "";
      });
  }

  /** 「选一个仓库」：从会话目录往下挑（也可以直接交一个路径），选中的那个钉在桥上。 */
  private openRepoPicker(): void {
    if (this.reviewPicker) return;
    // 从「现在评的那个仓库」起手（没钉过就是会话目录）：换仓库时人在原地，不用再一路点回来。
    const start = this.reviewPin || this.reviewDir();
    if (!start) {
      this.host.flashToast(tr("先打开一个会话：评审评的是它的目录。"), true, 6000);
      return;
    }
    const picker = new RepoPicker({
      start,
      current: this.reviewPin,
      onPick: (dir) => {
        // 交给桥去归一（`gitRoot`）与落盘：认不出仓库就退回来一句话，窗口留着让人改路径。
        this.host.send({ type: "review.pin", sessionId: this.host.currentId, dir });
      },
    });
    picker.onClose = () => {
      if (this.reviewPicker === picker) this.reviewPicker = null;
    };
    picker.mount();
    this.reviewPicker = picker;
  }

  /** 回到「评会话目录」：桥那边把钉子删掉（删完会回一帧 `review.pinned`，`dir` 是空串）。 */
  private clearReviewRepo(): void {
    this.host.send({ type: "review.pin", sessionId: this.host.currentId, dir: "" });
  }

  /**
   * `reviewModel` 存的是 `provider/id`；弹层与目录用 `id`，这里来回换。
   *
   * 老记录 / 老版本只存了 id（没有 `/`）：这时候不能直接 `find((m) => m.id === want)` ——
   * 它稳定命中目录里第一个同 id 的来源（本机是 wb2api），等于把 D454 的问题从另一条路绕回来。
   * 先按会话自己的 provider 认，再退回目录第一个。
   */
  private reviewModelInfo(): ModelInfo | null {
    const want = this.reviewModel.trim();
    if (!want) return null;
    const byKey = this.host.models.find((m) => `${m.provider}/${m.id}` === want);
    if (byKey) return byKey;
    return this.host.models.find((m) => sameModel(m, { provider: this.host.session?.provider, id: want })) ?? null;
  }

  /** 这一轮真正会用的模型：面板上挑过的优先，没挑就用会话当前那个（两处都读它，别各拼一份）。 */
  private reviewEffectiveModel(): ModelInfo | null {
    return this.reviewModelInfo() ?? this.reviewDefaultModel();
  }

  /**
   * 面板没单独挑模型时，评审真正会用的那个：跟着会话当前的模型走。
   *
   * 不显示 / 不记录它的话，记录卡上只能写「没记模型」—— 用户点开详情问的第一件事就是「用的什么模型」。
   * **按 provider/id 认，不只按 id**：两个 provider 可以卖同一个 id（本机 wb2api 与 wb2_mac 都卖
   * `cn:glm-5.4`），只按 id `find()` 会把评审派到另一个来源上——那次就是掉线的远端网关（D454）。
   */
  private reviewDefaultModel(): ModelInfo | null {
    const id = (this.host.session?.model ?? "").trim();
    if (!id) return null;
    const provider = (this.host.session?.provider ?? "").trim();
    return this.host.models.find((m) => sameModel(m, { provider, id })) ?? null;
  }

  /**
   * 记录卡上的模型名字（按 `run.id` 索引）。
   *
   * 视图不做目录查询（不然它的单测就得养一份假目录），所以在这里把 `provider/id` 换成目录里的
   * 模型名；查不到（模型下架了、老记录没记 provider）就不给，界面回退显示 id 本身。
   */
  private reviewModelLabels(): Record<string, string> {
    // 先把目录建成两张表：`reviewPanelInput()` 是高频调用（`renderQueue()` / 重画浮层都走它），
    // 每条记录再双遍 `find()` 太浪费了。
    const byFull = new Map(this.host.models.map((m) => [`${m.provider}/${m.id}`, m.name]));
    const byId = new Map(this.host.models.map((m) => [m.id, m.name]));
    const out: Record<string, string> = {};
    for (const run of this.reviewState?.runs ?? []) {
      const id = (run.model ?? "").trim();
      if (!id) continue;
      const full = (run.provider ?? "").trim() ? `${run.provider}/${id}` : id;
      const hit = byFull.get(full) ?? byId.get(id);
      if (hit) out[run.id] = hit;
    }
    return out;
  }

  /** 面板现在该看哪一次（空 = 没开浮层，就取最新那一次；两者都没就 null）。 */
  private reviewActiveRun(): ReviewRun | null {
    const runs = this.reviewState?.runs ?? [];
    if (!runs.length) return null;
    if (this.reviewFocus) return runs.find((r) => r.id === this.reviewFocus) ?? runs[runs.length - 1];
    return runs[runs.length - 1];
  }

  /** 「评什么」（mode / PR 号 / 分支 / 提交）落盘：切会话再回来、刷新页面都不该丢。 */
  private saveReviewPick(): void {
    const dir = this.reviewDir();
    if (!dir || !this.host.currentId) return;
    const pick = {
      mode: this.reviewMode,
      pr: Number(this.reviewPr) || 0,
      base: this.reviewBase,
      target: this.reviewTarget,
      commit: this.reviewCommit.trim(),
    };
    // 去重比防抖重要：`input` 事件里每敲一个字符都发一帧，桥那边要把整份状态文件读一遍写一遍（同步 IO）。
    // 只发「真的变了」的那几次 —— 粘一条 PR 链接本来就是一个事件，手敲号也就几次小写。
    // （用过防抖：停手 400ms 才发，结果「填完号立刻刷新」就丢了那一格，正是不该丢的那种。）
    const payload = JSON.stringify(pick);
    if (payload === this.reviewPickSent) return;
    this.reviewPickSent = payload;
    this.host.send({
      type: "review.pick",
      dir,
      sessionId: this.host.currentId,
      ...pick,
    });
  }

  /** 从盘上恢复本会话的「评什么」——每个会话只恢复一次，之后以界面为准。 */
  private applyReviewPick(): void {
    const dir = this.reviewDir();
    const key = `${this.host.currentId ?? ""}|${dir}`;
    if (!dir || !this.host.currentId || this.reviewPickRestored === key) return;
    this.reviewPickRestored = key;
    const pick = this.reviewState?.pick;
    if (!pick) return;
    // 一律照盘上那份填，不判空：用户把 target / commit 清空过，盘上就是空串，
    // 恢复时再「空则跳过」就等于拿同步默认值偷偷改掉他离开时的界面。
    this.reviewMode = pick.mode;
    this.reviewPr = pick.pr ? String(pick.pr) : "";
    this.reviewBase = pick.base;
    this.reviewTarget = pick.target;
    this.reviewCommit = pick.commit;
    // 恢复出来的 PR 号要能看到标题、也要能带出「评什么」，所以顺手把列表拉一次。
    const repo = this.reviewRepoDir();
    if (this.reviewMode === "pr" && !this.reviewPrs.length && this.reviewPrsAsked !== repo) this.loadPullRequests(repo);
  }

  /**
   * 跑完了说一句。以前评审结束只换一下面板内容：跑失败的、一条意见都没有的，看上去都像「没反应」。
   * 只announce自己点的那一次，别人的页签发起的不要抢话。
   */
  private announceReviewDone(): void {
    if (!this.reviewPendingRuns.size) return;
    const runs = this.reviewState?.runs ?? [];
    // 边遍历边删（Set 允许），所以不用先拷一份名单。
    for (const id of this.reviewPendingRuns) {
      const run = runs.find((item) => item.id === id);
      // 这一帧里还没有它 / 它还在跑：等下一份状态。
      if (!run || run.status === "running") continue;
      this.reviewPendingRuns.delete(id);
      if (this.reviewToasted.has(run.id)) continue;
      this.reviewToasted.add(run.id);
      // 一次开两条时，两句都要能分清是哪一条（D420：带上 PR 号 / 范围）。
      const target = runTarget(run);
      const count = run.findings?.length ?? 0;
      if (run.status === "done") {
        if (!count) {
          this.host.flashToast(tr("评审完成：{p1} 没有发现意见", { p1: target }), false, 6000);
          continue;
        }
        let critical = 0;
        let high = 0;
        for (const f of run.findings) {
          if (f.severity === "critical") critical += 1;
          else if (f.severity === "high") high += 1;
        }
        const detail = [critical ? tr("严重 {p1}", { p1: critical }) : "", high ? tr("高 {p1}", { p1: high }) : ""]
          .filter(Boolean)
          .join(tr(" · "));
        this.host.flashToast(
          tr("评审完成：{p1}，{p2} 条意见（{p3}）", { p1: target, p2: count, p3: detail || tr("都能点开看") }),
          false,
          7000,
        );
      } else if (run.status === "failed") {
        this.host.flashToast(
          tr("评审失败：{p1}，{p2}", { p1: target, p2: run.error || run.errorCode || "" }),
          true,
          9000,
        );
      } else if (run.status === "stopped") {
        this.host.flashToast(tr("评审已停止：{p1}，已收到的意见还在", { p1: target }), false, 5000);
      }
    }
  }

  private loadPullRequests(dir: string): void {
    this.reviewPrsAsked = dir;
    this.reviewPrsAt = Date.now();
    this.reviewPrsLoading = true;
    this.reviewPrError = "";
    // 带 sessionId：桥上按会话解析有效的评审目录（钉住的仓库可能有，也可能没有）。
    this.host.send({ type: "review.prs.get", dir, sessionId: this.host.currentId });
  }

  /**
   * 读一会话能用的 gh 账号（评审面板的「账号」下拉）。
   *
   * 只在会话 / 目录换了之后问一次：面板重画频繁，每次都发请求会打满桥；而且请求回来时
   * 人可能已经换回上一个会话了，所以回来先核对 `reviewAccountsFor` 再落盘。
   */
  loadReviewAccounts(): void {
    const sessionId = this.host.currentId ?? "";
    const cwd = this.reviewDir();
    const key = `${sessionId}|${cwd}`;
    if (!sessionId || !cwd || key === this.reviewAccountsFor) return;
    this.reviewAccountsFor = key;
    void githubApi
      .state(sessionId, cwd)
      .then((state) => {
        if (this.reviewAccountsFor !== key) return;
        const pats = state.pats ?? [];
        this.reviewAccounts = (state.accounts ?? []).map((a) => ({ login: a.login, pat: pats.includes(a.login) }));
        // `state.session` 是**解析结果**（会话 → 工作区 → 全局 → gh active）：拆成「人选的」与「实际用的」。
        const pair = ghAccountPair(state.session ?? null);
        this.reviewAccount = pair.account;
        this.reviewAccountUsed = pair.accountUsed;
        if (this.host.queueTab === "review") this.host.renderQueue();
      })
      .catch(() => {
        // 问不到就当没问过：下拉不画，下次重画还能再试。
        if (this.reviewAccountsFor === key) this.reviewAccountsFor = "";
      });
  }

  renderReviewPanel(): HTMLElement {
    this.syncReviewSession();
    // 装 gh / 登录 gh 的状态只问一次；之后靠 gh.setup.status 帧（桥在装完 / 登录完会广播）。
    this.host.ghSetup.ensure();
    const dir = this.reviewDir();
    // 账号下拉要用它：评审按会话账号查 PR，不把号摆出来又只能猜（#17545）。
    this.loadReviewAccounts();
    // 换过会话 / 第一次进这一页：问一次桥。放在这里是因为面板可能是「记住上次页签」直接打开的，
    // 那一路不会走 selectQueueTab()。
    if (dir && !this.askReview(dir) && !this.reviewOcr && this.reviewRetryTimer === null) {
      // ocr 那一帧丢了（桥重启、页面重连、连接刚建就被打断）：面板会永远停在「正在读评审状态」。
      // 页面重连后不会有人再触发重画，所以这里挂一次定时补问，而不是等下一次 render。
      this.reviewRetryTimer = window.setTimeout(() => {
        this.reviewRetryTimer = null;
        if (!this.reviewOcr) this.loadReview();
      }, 2500);
    }
    return renderReview(this.reviewPanelInput());
  }

  /**
   * 「自动评审这颗按钮为什么开不了」：按优先级挑一句话（已有一条在跑 > 缺前提）。
   *
   * 两分支写成方法而不是叠三元：再加一种不可开跑的理由时只加一行。
   *
   * 这里**不再**比「本地当前分支 = PR head」（D462 第 16 条，已废）：会话开在主检出上、修改一直在
   * worktree 里做是本仓库的常态，那道闸让 PR 模式在主检出上永远开不了。改成桥那边去找（没有就建）
   * 那条 head 分支的检出 —— 以前页面拿「分支还没读到」当「对得上」放行，也是同一个漏洞。
   */
  private autoWhy(view: { missingWhy: string }): string {
    const st = this.reviewAuto;
    if (st?.status === "running" && st.stopping) return tr("正在等这一轮改完再停，暂时不能再开一条");
    if (st?.status === "running" && st.wait === "merge") return tr("正在合并 PR，等合并结束再改");
    if (st?.status === "running") return tr("这个会话已经有一条自动评审在跑了");
    return view.missingWhy || "";
  }

  /**
   * 「自动评审现在能不能开跑、不能是为什么」：面板上那颗按钮与设置 dialog 的「开始」**同一份**。
   *
   * dialog 开着的时候状态帧 / PR info 还会回来：已经有一条在跑了，按钮那头灰了，dialog 这头却
   * 还能把请求发出去 —— 桥会拒，但那是把判定留给了报错。
   */
  private autoGate(): { canStart: boolean; why: string } {
    const view = this.reviewViewNow();
    const running = this.reviewAuto?.status === "running";
    return { canStart: view.canRun && !running, why: this.autoWhy({ missingWhy: view.missingWhy }) };
  }

  /**
   * 「现在能不能改后续轮次」：跑着（且没在合并 / 收尾）或暂停着都行；终态只能重新开一条。
   * 与桥端 `AutoRunner.update()` 的闸保持同一套判据 —— 页面先拦一次，桥再兜底。
   */
  private autoCanEdit(): boolean {
    const state = this.reviewAuto;
    if (!state) return false;
    if (state.stopping || state.wait === "merge") return false;
    return state.status === "running" || state.status === "paused";
  }

  /** 收掉「等保存回执」那点状态，连同 10 秒兜底定时器。 */
  private clearAutoUpdate(): void {
    this.autoUpdatePending = null;
    if (this.autoUpdateTimer !== null) {
      window.clearTimeout(this.autoUpdateTimer);
      this.autoUpdateTimer = null;
    }
  }

  /** 只算评审面板那份「现在能不能开跑」的视图（`reviewView` 的其余字段这里用不上）。 */
  private reviewViewNow(): ReturnType<typeof reviewView> {
    return reviewView({
      state: this.reviewState,
      progresses: this.reviewProgresses,
      cap: this.reviewCap,
      ocr: this.reviewOcr,
      installing: this.reviewInstalling,
      error: this.reviewDir() ? this.reviewError : tr("先打开一个会话：评审评的是它的目录。"),
      notGit: this.reviewNotGit,
      mode: this.reviewMode,
      base: this.reviewBase,
      target: this.reviewTarget,
      commit: this.reviewCommit,
      pr: this.reviewPr,
      prQuery: this.reviewPrQuery,
      prMenuOpen: this.reviewPrMenu,
      prs: this.reviewPrs,
      prsLoading: this.reviewPrsLoading,
      prError: this.reviewPrError,
      account: this.reviewAccount,
      accountUsed: this.reviewAccountUsed,
      accounts: this.reviewAccounts,
      gh: this.host.ghSetup.card(Boolean(this.reviewAccountUsed) || this.reviewAccounts.some((a) => a.pat)),
      model: this.reviewModel,
      focus: this.reviewFocus,
      repo: this.reviewRepo || this.reviewPin,
      repoPinned: Boolean(this.reviewPin),
      modelLabels: this.reviewModelLabels(),
      tips: this.reviewTips,
      tipsAt: this.reviewTipsAt,
      tipsBusy: this.reviewTipsBusy,
      tipsBranch: this.reviewTipsBranch,
    });
  }

  /** 面板与「评审详情」dialog 共用同一份输入。 */
  private reviewPanelInput(): ReviewPanelInput {
    const view = this.reviewViewNow();
    const effective = this.reviewEffectiveModel();
    return {
      view,
      modelName: effective?.name ?? "",
      modelId: this.reviewModel || (effective ? `${effective.provider}/${effective.id}` : ""),
      refs: this.reviewRefs,
      installLog: this.reviewInstallLog,
      markLabels: { accept: tr("接受"), ignore: tr("忽略"), "false-positive": tr("误报") },
      severityLabels: { critical: tr("严重"), high: tr("高"), medium: tr("中"), low: tr("低") },
      // 同一组动作直接给面板：不再在 ReviewActions 里再抄一份（评审 #33）。
      ghActions: this.host.ghCardActions(),
      auto: {
        panel: {
          state: this.reviewAuto,
          ...this.autoGate(),
          canEdit: this.autoCanEdit(),
          modeName: modeLabel(this.reviewAuto?.config.mode || this.reviewMode),
        },
        actions: {
          onSettings: () => this.openAutoSettings(),
          onStop: () => this.host.send({ type: "review.auto.stop", sessionId: this.host.currentId }),
          onContinue: () => this.host.send({ type: "review.auto.continue", sessionId: this.host.currentId }),
          onSkip: () => this.host.send({ type: "review.auto.skip", sessionId: this.host.currentId }),
          onOpenRound: (n: number) => this.openAutoRound(n),
        },
      },
      actions: this.reviewActions(),
    };
  }

  private reviewActions(): ReviewActions {
    return {
      onMode: (mode) => {
        this.reviewMode = mode;
        this.saveReviewPick();
        // #666：范围是人自己换的，那张链接卡带来的「期望仓库」不再适用。
        this.clearReviewExpectRepo();
        // 去重键和请求参数都用**评的那个仓库**：钉了子仓库时它才是桥真正会用的目录。
        const dir = this.reviewRepoDir();
        if (mode === "pr" && dir && !this.reviewPrs.length && this.reviewPrsAsked !== dir) this.loadPullRequests(dir);
        this.host.renderQueue();
      },
      onBase: (value) => {
        this.reviewBase = value;
        this.saveReviewPick();
      },
      onTarget: (value) => {
        this.reviewTarget = value;
        this.saveReviewPick();
      },
      onPr: (value) => {
        this.reviewPr = value;
        this.saveReviewPick();
        this.clearReviewExpectRepo();
        // 选完把检索词清掉：下次展开看到的是完整列表，而不是被「#658」筛成一条。
        this.reviewPrQuery = "";
        this.reviewPrMenu = false;
        this.host.renderQueue();
      },
      onPrInput: (value) => {
        this.reviewPr = value;
        // 落盘带「值没变就不发」的去重（见 `saveReviewPick`），所以每敲一下调它也不会反复写盘。
        this.saveReviewPick();
        this.clearReviewExpectRepo();
        const raw = this.reviewPrQuery;
        const fromUrl = reviewRepoFromUrl(raw);
        if (fromUrl && this.reviewRemoteRepo && fromUrl !== this.reviewRemoteRepo) {
          // 粘了别的仓库的 PR 链接：号能认出来，但那是**另一个仓库**的同一个号，不能默默当成本仓库的。
          this.host.flashToast(
            tr("这个链接属于 {p1}，不是本仓库（{p2}）；要评请换本仓库的 PR 链接或直接填号", {
              p1: fromUrl,
              p2: this.reviewRemoteRepo,
            }),
            true,
            9000,
          );
        }
      },
      onPrQuery: (value) => {
        // 只记值、不重画：每敲一个字就重画会把输入框换成新节点、光标乱跳。
        this.reviewPrQuery = value;
      },
      onPrMenu: (open) => {
        // 只在开关那一刻重画（有焦点要留住，所以打开时把焦点还给输入框）。
        if (this.reviewPrMenu === open) return;
        this.reviewPrMenu = open;
        const dir = this.reviewRepoDir();
        const stale = Date.now() - this.reviewPrsAt > 60_000;
        if (open && dir && (!this.reviewPrs.length || stale || this.reviewPrError)) this.loadPullRequests(dir);
        this.host.renderQueue();
        if (open) {
          requestAnimationFrame(() => this.host.els.queueInner?.querySelector<HTMLInputElement>(".rv-prq")?.focus());
        }
      },
      onRefreshPrs: () => {
        const dir = this.reviewRepoDir();
        if (dir) this.loadPullRequests(dir);
      },
      onAccount: (login) => {
        const sessionId = this.host.currentId ?? "";
        if (!sessionId) return;
        // 存的是**会话级**映射（与 GitHub 面板同一份）：评审那边按它取令牌（`sessionGhAccount`）。
        void githubApi
          .setAccount(sessionId, login)
          .then(async () => {
            this.reviewAccount = login;
            // 换了号，旧列表与详情属于上一个账号：全部作废，按新号重拉一次。
            this.reviewPrs = [];
            this.reviewPrsAsked = "";
            this.reviewPrsAt = 0;
            this.reviewPrError = "";
            this.reviewPrInfo = { number: 0, info: null, error: "" };
            this.reviewAccountsFor = "";
            this.loadReviewAccounts();
            const dir = this.reviewRepoDir();
            if (dir) this.loadPullRequests(dir);
            this.host.renderQueue();
          })
          .catch((err) => this.host.flashToast(errText(err), true, 8000));
      },
      onCommit: (value) => {
        this.reviewCommit = value;
        this.saveReviewPick();
      },
      onPickModel: () => {
        // 复用输入框那颗 chip 背后的同一个弹层（模型与思考），只是「确认」把模型交回面板。
        const cur = this.reviewModelInfo() ?? this.reviewDefaultModel();
        this.host.modelSheet.open(false, {
          start: cur?.id ?? "",
          // provider 一并交进去：目录里另一个来源可能卖同一个 id，只给 id 的话开场就预选错那一行。
          provider: cur?.provider ?? "",
          onPick: (m) => {
            this.reviewModel = `${m.provider}/${m.id}`;
            this.host.renderQueue();
            this.syncReviewSheet();
          },
        });
      },
      onRun: () => this.startReview(),
      onStopRun: (runId: string) =>
        this.host.send({ type: "review.cancel", dir: this.reviewDir(), sessionId: this.host.currentId, runId }),
      onMark: (key, mark: ReviewMark | "") =>
        this.host.send({ type: "review.mark", dir: this.reviewDir(), sessionId: this.host.currentId, key, mark }),
      onOpen: (path, line) => this.openReviewFinding(path, line),
      onFix: (f: ReviewFinding) => {
        this.reviewHandoff(reviewFixPrompt(f, this.reviewFixContext()));
      },
      onFixMany: (list) => {
        if (!list.length) return;
        this.reviewHandoff(reviewFixManyPrompt(list, this.reviewFixContext()), list.length);
      },
      onPrInfo: () => this.openPrInfo(),
      onInstall: () => {
        this.reviewInstalling = true;
        this.reviewInstallLog = [];
        this.reviewError = "";
        this.host.send({ type: "review.install" });
        this.host.renderQueue();
      },
      // 装 gh / 登录 gh（D428）：卡片的动作由 `reviewPanelInput()` 直接传 `ghCardActions()`。
      // 记录卡不再是入口（D429）：点卡底那颗「完整详情」打开那一次。
      onDetails: (runId) => this.openReviewSheet(runId),
      onRerun: (runId) => this.rerunReview(runId),
      onRefreshTips: () => {
        // 连点几下就是几次 `ls-remote`（`fresh` 绕开 60 秒缓存）：点下去先灰一小会儿。
        // 用固定时长而不是「等某一帧」——面板平常就一直在收 `review.state`（标意见、跑完、
        // 别的页签），拿帧当解除信号的话这颗钮几乎立刻就会恢复，等于没拦。
        this.reviewTipsBusy = true;
        if (this.reviewTipsTimer !== null) window.clearTimeout(this.reviewTipsTimer);
        this.reviewTipsTimer = window.setTimeout(() => this.clearReviewTipsBusy(), 1500);
        this.host.renderQueue();
        this.loadReview(true);
      },
      onPickRepo: () => this.openRepoPicker(),
      onClearRepo: () => this.clearReviewRepo(),
    };
  }

  /** 「交给 agent」那段话的上下文：哪个仓库、哪个 PR / 分支（认的是**展开的那一次**，不是面板现在选着的范围）。 */
  private reviewFixContext(): ReviewFixContext {
    const run = this.reviewActiveRun();
    return {
      repo: this.reviewRemoteRepo || this.reviewRepo || this.reviewDir(),
      pr: run?.pr || Number(this.reviewPr) || 0,
      prTitle: run?.prTitle ?? "",
      prHead: run?.prHead ?? "",
      prBase: run?.prBase ?? "",
      mode: run?.mode ?? this.reviewMode,
      from: run?.from ?? this.reviewBase,
      to: run?.to ?? this.reviewTarget,
    };
  }

  /** 新开会话的默认名字：PR 就用 tag（`#636`），其余用分支名 / 「代码评审」。 */
  private reviewHandoffName(): string {
    if (this.reviewMode === "pr") return `#${Number(this.reviewPr) || 0}`;
    const run = this.reviewActiveRun();
    const branch = (this.host.git?.branch ?? "").trim() || (run?.prHead ?? "").trim();
    return branch ? tr("评审 {p1}", { p1: branch }) : tr("代码评审");
  }

  /**
   * 「交给 agent」先问去处：当前会话 / 新开会话。
   * 多个 PR 的评审全塞进同一个会话会把上下文搅在一起，所以新开会话是常用那条路。
   */
  private reviewHandoff(text: string, count = 1): void {
    const name = this.reviewHandoffName();
    const sheet = new HandoffSheet({
      text,
      name,
      onPick: (target, body) => {
        if (target === "new") {
          this.host.newSessionWith(body, name);
          return;
        }
        this.host.prefill(body);
        this.host.flashToast(
          count > 1 ? tr("已把 {p1} 条意见放进输入框（还没发）", { p1: count }) : tr("已放进输入框（还没发）"),
          false,
          count > 1 ? 3500 : 3000,
        );
      },
    });
    sheet.mount();
  }

  /** 「PR 信息」dialog：标题 / 描述 / 统计 / 文件清单 / 提交时间线（不显示 diff）。 */
  private openPrInfo(): void {
    const dir = this.reviewDir();
    const number = Number(this.reviewPr) || 0;
    if (!dir || !number) return;
    if (this.reviewPrInfo.number !== number && this.reviewPrSheet) {
      this.reviewPrSheet.close();
      this.reviewPrSheet = null;
    }
    if (!this.reviewPrSheet) {
      const sheet = new PrSheet(number);
      sheet.onClose = () => {
        if (this.reviewPrSheet === sheet) this.reviewPrSheet = null;
      };
      sheet.mount();
      this.reviewPrSheet = sheet;
    }
    const cached = this.reviewPrInfo.number === number ? this.reviewPrInfo : null;
    if (cached) this.reviewPrSheet.set(number, cached.info, cached.error);
    else this.reviewPrSheet.setLoading();
    this.host.send({ type: "review.prinfo.get", dir, sessionId: this.host.currentId, pr: number });
  }

  /** 「评审详情」dialog：看**点开的那一张卡**（跑着看时间线，跑完看结果）；同一个会话只开一扇。 */
  private openReviewSheet(runId: string): void {
    // D429：浮层看的是这张卡对应的那一次，不是「最新那一次」；焦点只活到浮层关掉为止。
    this.reviewFocus = runId;
    if (this.reviewSheet) {
      this.reviewSheet.update(this.reviewPanelInput());
      return;
    }
    const sheet = new ReviewSheet(this.reviewPanelInput());
    sheet.onClose = () => {
      // 只收尾「现在这一扇」：窗被人关掉又重开过时，`reviewSheet` 已经不是它，状态归新那扇管。
      if (this.reviewSheet !== sheet) return;
      this.reviewSheet = null;
      // 焦点只活到浮层关掉为止。中途从这张卡换看另一张（reviewFocus 换了 runId、窗还是这扇）
      // 也要清掉 —— 否则关窗后 reviewActiveRun() 一直按旧那一次算，直到换会话。
      this.reviewFocus = "";
      if (this.host.queueTab === "review") this.host.renderQueue();
    };
    sheet.mount();
    this.reviewSheet = sheet;
  }

  /** 帧到了就同步 dialog（没开着就什么都不做）。 */
  private syncReviewSheet(): void {
    this.reviewSheet?.update(this.reviewPanelInput());
  }

  // ---------------------------------------------------------------- 自动评审（D462）

  /**
   * 「模型 A 该从哪个模型起手」：`provider/id`；没有就空串（B 一直从空开始，要人另选一个）。
   *
   * 可选链不能写成 `last?.models.a.provider`：`last` 在、`models` 不在时那一下会抛。
   */
  private autoSlotStart(slot: "a" | "b"): string {
    const live = this.autoCanEdit() ? this.reviewAuto?.config.models[slot] : null;
    const pick = live ?? (slot === "a" ? this.autoSettingsLast?.models?.a : null);
    if (!pick?.model) return "";
    return pick.provider ? `${pick.provider}/${pick.model}` : pick.model;
  }

  /** 设置 dialog（原型选的 B：上半设置、下半预演）。 */
  private openAutoSettings(): void {
    if (!this.host.currentId) return;
    const effective = this.reviewEffectiveModel();
    const canMerge = this.reviewMode === "pr" && Number(this.reviewPr) > 0;
    const live = this.reviewAuto;
    const editing = live !== null && this.autoCanEdit();
    // 编辑模式从**当前这条**自动评审起手：别拿 `autoSettingsLast` 覆盖掉跑着的那套，
    // 否则打开窗的一瞬间就显示成另一次用的模型 / 上限。
    const prev = this.autoSettingsLast;
    const blank: AutoModelRef = { provider: "", model: "", label: "" };
    const last: AutoSettingsValues | null =
      editing && live
        ? {
            models: { a: { ...live.config.models.a }, b: { ...live.config.models.b } },
            maxRounds: live.config.maxRounds,
            autoMerge: live.config.autoMerge,
            // 编辑模式跟的是这条自己的约定（跑起来之后不能再改，这里只是把它显示成灰的）。
            conv: convClean(live.config.conv),
          }
        : {
            // 模型与轮数接着上一次用过的（同一个会话里再打开就填好），
            // 但约定只按**这个仓库**取：换一个目录开，就不该带上一套项目的检查命令与布局。
            models: prev?.models ?? { a: blank, b: blank },
            maxRounds: prev?.maxRounds ?? 0,
            autoMerge: Boolean(prev?.autoMerge),
            conv: this.reviewConvSaved(this.reviewRepoDir()),
          };
    const where = canMerge
      ? tr("PR #{p1} · {p2}", { p1: String(Number(this.reviewPr) || 0), p2: this.reviewBranchHint() })
      : tr("{p1} · {p2}", { p1: tr("自动评审"), p2: this.reviewScopeHint() });
    const sheet = new AutoSettingsSheet({
      defaultModel: effective ? { provider: effective.provider, model: effective.id, label: effective.name } : null,
      last,
      where,
      canMerge,
      // 绝对路径的布局模板要靠它判「是不是建在主检出里面」：基准与桥端 `checkoutPathFor()` 同一个
      // （桥给的主检出；老桥没有这一格才退回评审目录）。
      repoRoot: this.reviewConvRoot(),
      mode: editing ? "edit" : "start",
      // 新建一条时不要继承旧轮号：设置窗会拿 cur 算「从第几轮起」，
      // 而新的一条是从第 1 轮开始的。
      cur: editing && live ? live.cur : 0,
      onPick: (slot) => {
        // 复用输入框那颗 chip 背后的同一个「模型与思考」弹层：挑完回到这张 dialog。
        this.host.modelSheet.open(false, {
          start: this.autoSlotStart(slot),
          onPick: (m) => sheet.setModel(slot, { provider: m.provider, model: m.id, label: m.name }),
        });
      },
      onStart: (values) => {
        if (editing) {
          // 只发桥端接受的字段：模式 / 范围 / 自动合并都不在这张窗里改。
          sheet.close();
          const pending = this.host.currentId
            ? { sessionId: this.host.currentId, id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }
            : null;
          this.autoUpdatePending = pending;
          this.host.send({
            type: "review.auto.update",
            sessionId: this.host.currentId,
            updateId: pending?.id ?? "",
            models: values.models,
            maxRounds: values.maxRounds,
          });
          // 帧丢了 / 断线时不能永远挂着：超时就当没保存成功，下一次广播不再误报。
          if (pending) {
            if (this.autoUpdateTimer !== null) window.clearTimeout(this.autoUpdateTimer);
            this.autoUpdateTimer = window.setTimeout(() => {
              if (this.autoUpdatePending === pending) this.autoUpdatePending = null;
              this.autoUpdateTimer = null;
            }, 10_000);
          }
          return;
        }
        // 与面板那颗按钮同一份判定（dialog 开着的时候状态帧还会回来）
        const gate = this.autoGate();
        if (!gate.canStart) {
          this.host.flashToast(gate.why || tr("现在不能开自动评审"), true, 6000);
          return;
        }
        sheet.close();
        this.startAutoReview(values);
      },
    });
    sheet.onClose = () => {
      if (this.autoSettings === sheet) this.autoSettings = null;
    };
    // #755：窗口几何在这里接（`reviewauto.ts` 要能在 node 下加载，顶层不 import DOM 模块）。
    sheet.mount(document.getElementById("app") ?? document.body, (back, panel) =>
      attachWindowGeom("auto-review", { back, panel, min: [560, 420] }),
    );
    this.autoSettings = sheet;
  }

  /** 「PR #747 · feat/x → main」那一行（只有 PR 模式才有两条分支）。 */
  private reviewBranchHint(): string {
    const info = this.reviewPrInfo.number === Number(this.reviewPr) ? this.reviewPrInfo.info : null;
    if (!info) return tr("按当前分支");
    return `${info.headRefName || "?"} → ${info.baseRefName || "?"}`;
  }

  private reviewScopeHint(): string {
    if (this.reviewMode === "range") return `${this.reviewTarget || "HEAD"} ← ${this.reviewBase || "main"}`;
    if (this.reviewMode === "commit") return this.reviewCommit || tr("一个提交");
    return tr("HEAD 之前未提交的改动");
  }

  private startAutoReview(values: AutoSettingsValues): void {
    const sessionId = this.host.currentId;
    const dir = this.reviewDir();
    if (!sessionId || !dir) return;
    this.autoSettingsLast = values;
    // 按**真正被评的那个仓库**（钉住的优先）记住这套约定：桥上钉了别的仓库时，
    // 会话目录与评审仓库不是同一个，按会话目录存会把 A 仓库的约定套到 B 仓库上。
    this.saveReviewConv(this.reviewRepoDir(), values.conv);
    this.autoTakeover = false;
    this.host.send({
      type: "review.auto.start",
      sessionId,
      dir,
      mode: this.reviewMode,
      base: this.reviewBase,
      target: this.reviewTarget,
      commit: this.reviewCommit.trim(),
      pr: Number(this.reviewPr) || 0,
      models: values.models,
      maxRounds: values.maxRounds,
      autoMerge: values.autoMerge,
      conv: convClean(values.conv),
      lang: getLang(),
    });
    this.host.renderQueue();
  }

  /** 判布局内外用的基准：桥说的主检出，拿不到才退回评审目录。 */
  private reviewConvRoot(): string {
    return this.reviewMainCheckout || this.reviewRepoDir();
  }

  /** 这个评审仓库上次用的约定；没存过 / 读坏了就是空（= 全默认）。 */
  private reviewConvSaved(dir: string): AutoConventionsView {
    if (!dir) return { ...CONV_EMPTY };
    try {
      return convFromJson(window.localStorage.getItem(convStoreKey(dir)));
    } catch {
      return { ...CONV_EMPTY };
    }
  }

  private saveReviewConv(dir: string, conv: AutoConventionsView): void {
    if (!dir) return;
    try {
      const clean = convClean(conv);
      const key = convStoreKey(dir);
      // 全默认就不写：省得每个点过一次的仓库都留一行空的。
      const isDefault =
        clean.check === "" && clean.remote === "" && clean.worktree === "" && clean.mergeMethod === "merge";
      if (isDefault) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, JSON.stringify(clean));
    } catch {
      /* localStorage 满了 / 被禁用：约定没记住不影响这一条怎么跑 */
    }
  }

  /** 这条自动评审现有的轮号（升序）。轮号不保证连续：跳过 / 旧记录被裁都会留空档。 */
  private autoRoundNos(): number[] {
    return (this.reviewAuto?.rounds ?? []).map((r) => r.n).sort((a, b) => a - b);
  }

  /**
   * 这一轮的评审记录：两家同评时把两条合起来（D477）。
   *
   * 轮次里存的 `runId` 只是主评审那条；第二家单独起了一条 run，它的意见得按 key 并进来，
   * 否则轮次详细窗里永远只看得见一家挑的问题。
   */
  private autoRoundRun(round: AutoRoundView | null): ReviewRun | null {
    if (!round) return null;
    const runs = this.reviewState?.runs ?? [];
    const one = (id: string): ReviewRun | null => (id ? (runs.find((r) => r.id === id) ?? null) : null);
    const main = one(round.runId);
    const twin = one(round.twin?.runId ?? "");
    if (!main || !twin) return main ?? twin;
    // 两家各一条 run：并意见的口径跟桥端 `findingsFor()` 一样（同文件同类别、行号差 ≤ 2 也并）。
    const findings = mergeTwinFindings(main.findings ?? [], twin.findings ?? []);
    return { ...main, findings, tokens: (main.tokens ?? 0) + (twin.tokens ?? 0) };
  }

  /** 轮次专用窗：点时间线上的某一轮打开（上一轮 / 下一轮也在同一扇窗里翻）。 */
  private openAutoRound(n: number): void {
    const state = this.reviewAuto;
    if (!state) return;
    // 按**存在的那几个号**夹：以前拿 `rounds.length` 当上界，轮号一旦不连续就会切到不存在的轮。
    const nos = this.autoRoundNos();
    this.autoRoundNo = nos.length ? (nos.find((x) => x >= n) ?? nos[nos.length - 1]) : n;
    const round = state.rounds.find((r) => r.n === this.autoRoundNo) ?? null;
    const run = this.autoRoundRun(round);
    if (!this.autoRoundSheet) {
      const sheet = new AutoRoundSheet({ state, round, run });
      sheet.onClose = () => {
        if (this.autoRoundSheet === sheet) this.autoRoundSheet = null;
      };
      sheet.onStep = (delta) => {
        const nos = this.autoRoundNos();
        const at = nos.indexOf(this.autoRoundNo);
        const go = at < 0 ? undefined : nos[at + delta];
        if (go !== undefined) this.openAutoRound(go);
      };
      sheet.mount(document.getElementById("app") ?? document.body, (back, panel) =>
        attachWindowGeom("auto-round", { back, panel, min: [520, 380] }),
      );
      this.autoRoundSheet = sheet;
    } else {
      this.autoRoundSheet.update({ state, round, run });
    }
  }

  /** 帧来了：浮层开着就跟着刷（意见要等评审记录回来才有，那时也会再刷一次）。 */
  private syncAutoRoundSheet(): void {
    if (!this.autoRoundSheet) return;
    const state = this.reviewAuto;
    if (!state) {
      this.autoRoundSheet.close();
      this.autoRoundSheet = null;
      return;
    }
    const round = state.rounds.find((r) => r.n === this.autoRoundNo) ?? null;
    this.autoRoundSheet.update({ state, round, run: this.autoRoundRun(round) });
  }

  /**
   * 自动评审跑着时你按发送（D462 第 14 条）：先问一次「接管并发送 / 取消」——
   * 接管就把那条自动评审停在原地，进度不丢，回来还能【继续】。
   */
  confirmAutoTakeover(after: () => void): void {
    // 已经开着一扇窗：不叠第二扇，但也不能**静默丢掉**这条消息 —— 输入框里的字还在，
    // 人以为发出去了，其实什么都没发生（点了发送却像卡死）。说一句，让他先关窗再发。
    if (document.querySelector(".modal")) {
      this.host.flashToast(tr("先关掉上面那扇窗：这条消息还没发出去。"), true, 6000);
      return;
    }
    const modal = el("div", "modal hi rv-auto-takeover");
    const form = el("form");
    const h = el("h2", "", tr("自动评审正在跑"));
    const p = el("p", "", tr("你这条消息会接管这个会话：自动评审会停在当前这一轮（进度都在，之后能继续）。"));
    const btns = el("div", "settings-foot");
    btns.append(el("span", "spacer"));
    const cancel = el("button", "btn ghost", tr("取消"));
    cancel.type = "button";
    const ok = el("button", "btn primary", tr("接管并发送"));
    ok.type = "submit";
    btns.append(cancel, ok);
    form.append(h, p, btns);
    modal.append(form);
    // 关窗必须把 Esc 层一起摘掉：只删 DOM 的话栈里留着一条 `el` 已断连的残骸，下一次按 Esc
    // 先被它吃掉一次（`escapeTopLayer` 顺手 splice 掉然后 continue），真正在顶的那层要按两次才关。
    const pop = pushEscLayer({ el: modal, onEsc: () => this.host.closeModal() });
    const close = (): void => {
      pop();
      this.host.closeModal();
    };
    cancel.onclick = close;
    form.onsubmit = (ev) => {
      ev.preventDefault();
      close();
      this.host.send({ type: "review.auto.handover", sessionId: this.host.currentId });
      this.autoTakeover = true;
      after();
    };
    // dialog-geom: 不装抓手 —— `.modal` 里那张表单写死 `min(360px, 100%)`（接管自动评审的确认框，同口令 / 安装那三个）
    this.host.overlay(modal);
  }

  /**
   * 「重新评审」：按**那条记录自己的范围**再跑一次（#741）。
   *
   * 不复用面板上现在选着的那一格 —— 那张卡可能是一条旧记录，人现在在看的是别的范围。
   * 真正开跑走 `startReview()` 同一条路：闸门、模型、错误提示全复用，不做第二个入口。
   */
  private rerunReview(runId: string): void {
    const run = (this.reviewState?.runs ?? []).find((item) => item.id === runId);
    if (!run) return;
    const before = { mode: this.reviewMode, pr: this.reviewPr, base: this.reviewBase, target: this.reviewTarget };
    // 桥那边是异步裁决的（`dup_pr` / `busy` 都可能在这里才拒），所以那份要恢复的选择得先记住。
    this.reviewRerunRestore = { ...before };
    this.reviewMode = run.mode;
    if (run.mode === "pr") {
      // 记录里没有 PR 号（老记录 / 坏数据）就别猜：沿用手上这个号等于拿**另一条** PR 去评，
      // 而且结果会安静地写进列表里 —— 正是 #666 那道闸要防的那类错。
      if (run.pr <= 0) return;
      this.reviewPr = String(run.pr);
    } else if (run.mode === "range") {
      this.reviewBase = run.from;
      this.reviewTarget = run.to || "HEAD";
    }
    // 这一下是「人自己决定的范围」：链接卡带来的「期望仓库」不再适用（与换范围同一个口径）。
    this.clearReviewExpectRepo();
    this.saveReviewPick();
    this.host.renderQueue();
    if (this.startReview()) return;
    // 页面这一侧就没开出去（缺东西 / 没目录）：当场恢复，不必等桥回话。
    this.restoreRerunPick();
    this.host.renderQueue();
  }

  private startReview(): boolean {
    const dir = this.reviewDir();
    if (!dir) return false;
    const mode = this.reviewMode;
    if (mode === "commit" && !this.reviewCommit.trim()) {
      this.host.flashToast(tr("先填一个提交号"), true, 4000);
      return false;
    }
    // `#636` 是 PR 号的手感：commitish() 会拒掉它（`--commit "#636" is not a valid commit ref`），
    // 与其让 ocr 报一句看不懂的，不如当场说清该切哪个模式。
    if (mode === "commit" && /^#\s*\d+$/.test(this.reviewCommit.trim())) {
      this.host.flashToast(tr("提交号别带 #：要评 PR 请切到「GitHub PR」"), true, 5000);
      return false;
    }
    if (mode === "pr" && !this.reviewPr.trim()) {
      this.host.flashToast(tr("先选一个 PR（或填个号）"), true, 4000);
      return false;
    }
    this.reviewError = "";
    this.reviewPrMenu = false;
    const modelInfo = this.reviewEffectiveModel();
    // D423：这次真要拿去跑的模型也算「评审用过的」——没单独挑时它跟着会话走，
    // 记下来的作用是把「确认过但还没跑」和「刚跑过」的次序理顺，下次打开就在最近里。
    if (modelInfo) rememberReviewModel(modelInfo.provider, modelInfo.id);
    // 新开一条：不再自动把人拽到某一次上（D429）—— 停在记录列表，在跑那张卡自己显示进度。
    // 浮层开着时**不清** reviewFocus：那一位是「正在看的那一次」，与新开这条无关；
    // 没开浮层时它本来就是空串，清了也没有意义。
    // （以前这里会乐观塞一份 runId 空串的进度；并发以后那样会跟另一条的进度混在一起。）
    this.saveReviewPick();
    this.host.send({
      type: "review.run",
      dir,
      sessionId: this.host.currentId,
      mode,
      base: this.reviewBase,
      target: this.reviewTarget,
      commit: this.reviewCommit.trim(),
      // #666：从链接卡点过来的那一次，带上「这张卡属于哪个仓库」；桥上拿它拒掉别仓的号。
      expectRepo: mode === "pr" ? this.reviewExpectRepo : "",
      pr: Number(this.reviewPr) || 0,
      // 没单独挑模型就把会话当前那个说明白：评审子进程用它跑，记录卡上也记的是它。
      // provider 单独发（不再拼 ``provider/id`` 让桥去切：目录里的 id 本身可能带 `/`）。
      model: modelInfo ? modelInfo.id : this.reviewModel,
      provider: modelInfo?.provider ?? "",
      lang: getLang(),
    });
    this.host.renderQueue();
    return true;
  }

  /** 一条意见 → 分支工作台的「差异」页签，选中那个文件并把命中的那段代码标出来。 */
  private openReviewFinding(path: string, line: number): void {
    // 差异工作台要在**评的那个仓库**里开：钉住的子仓库和会话目录不是一套 diff。
    const dir = this.reviewRepo || this.reviewRepoDir();
    if (!dir) return;
    const run = this.reviewActiveRun();
    const finding = run?.findings?.find((f) => f.path === path && (line === 0 || f.startLine === line)) ?? null;
    const code = finding?.existingCode ?? "";
    // 工作区模式比的是「工作区 vs HEAD」，提交模式比的是「这条提交 vs 父提交」——
    // 都别拿对照分支硬套，否则 diff 是空的、跳过去只剩一句「两边没有差异」。
    const base = run?.mode === "commit" || run?.mode === "workspace" ? "" : run?.mergeBase || this.reviewBase;
    const commit = run?.mode === "commit" ? run.to : "";
    const worktree = run?.mode === "workspace";
    const open = (sheet: BranchSheet) => void sheet.openDiffAt({ base, commit, worktree, path, line, code });
    if (this.host.branchSheet) {
      open(this.host.branchSheet);
      return;
    }
    const sheet = new BranchSheet({
      dir,
      branch: this.host.git?.branch ?? "",
      refreshChip: () => {
        void this.host.refreshGit(true);
      },
      handoff: {
        prefill: (text, name) => this.host.prefill(text, name),
        newSessionWith: (text, name) => this.host.newSessionWith(text, name),
      },
    });
    sheet.onClose = () => {
      if (this.host.branchSheet === sheet) this.host.branchSheet = null;
    };
    sheet.mount(document.getElementById("app") ?? document.body);
    this.host.branchSheet = sheet;
    open(sheet);
  }

  /** 代码评审的回包（从 App.onMessage 搬来，docs/PLAN-app-split.md 第 3 阶段）；认领了返回 true，否则交回 App。
   *  `msg: any` 与 App.onMessage / scratch.handle 同一约定：帧只有类型名表，字段没有逐帧类型；case 标签仍由 `ServerFrameType` 检查。 */
  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      // ------------------------------------------------ 代码评审（#651）
      case "review.auto": {
        // D462：一条自动评审的整份状态（桥每次迁移都会广播；页面只负责画）。
        const sessionId = String(msg.sessionId ?? "");
        const state = (msg.state ?? null) as AutoStateView | null;
        if (state) this.reviewAutoStates.set(sessionId, state);
        else this.reviewAutoStates.delete(sessionId);
        const updateId = String(msg.updateId ?? "");
        const ack = this.autoUpdatePending;
        if (msg.error) {
          // 只有本次 update 的回执才清掉 pending；别的广播 / 别的请求出错不能替它收尾。
          if (ack && ack.sessionId === sessionId && updateId && ack.id === updateId) this.clearAutoUpdate();
          this.host.flashToast(String(msg.error), true, 8000);
        }
        // 桥每次状态迁移都会广播 review.auto；必须用 updateId 认出「这是 update 的回执」，
        // 否则跑着的任意一轮推进都会被当成保存成功。
        if (
          ack &&
          ack.id === updateId &&
          ack.sessionId === sessionId &&
          sessionId === this.host.currentId &&
          !msg.error
        ) {
          this.clearAutoUpdate();
          this.host.flashToast(tr("已更新后续轮次"), false, 4000);
        }
        if (sessionId === this.host.currentId) {
          const before = this.reviewAuto?.status ?? "";
          this.reviewAuto = state;
          // 「刚接管过」这个标记只在**新起一条**（变回 running）时清：以前任何 status 变化都清，
          // 接管那一句刚发出去、帧把 running → paused 写回来，之后再变一次就把标记静默抹掉，
          // 下一条消息又会被拦下来问一遍 —— 拦不拦取决于帧到达的时序。
          if (state?.status === "running" && before !== "running") this.autoTakeover = false;
          this.syncAutoRoundSheet();
          // 全屏评审浮层里画的也是这张自动评审卡：别的评审帧都刷它，这一帧不刷就会停在上一次的状态。
          this.syncReviewSheet();
          if (this.host.queueTab === "review") this.host.renderQueue();
        }
        break;
      }
      case "review.state": {
        const dir = this.reviewDir();
        // 评审按会话分开存：别的会话的帧不许动这一个（以前只按仓库分，切会话还看得到上一份）。
        const session = String(msg.sessionId ?? "");
        if (session && this.host.currentId && session !== this.host.currentId) break;
        // 「评审仓库」变了：先把这一份清零，下面这帧就是新仓库的（顺序反过来就会把旧的留在屏幕上）。
        if (typeof msg.pinned === "string") this.applyReviewPin(msg.pinned);
        // 帧可能来自「刚才那个目录」（换仓库那一下还在路上的）：只认当前这个。
        const want = this.reviewRepo || this.reviewPin || dir;
        if (msg.dir && want && String(msg.dir) !== want && String(msg.dir) !== dir) break;
        if (msg.error) {
          this.reviewError = errText(msg);
          // 「重新评审」被桥拒了（`dup_pr` / `busy` / 别的）：把「评什么」还给点之前的样子。
          this.restoreRerunPick();
          this.reviewState = null;
          this.reviewProgresses = [];
          this.reviewTips = {};
          this.reviewTipsAt = 0;
          this.reviewTipsBranch = "";
          this.reviewNotGit = msg.code === "not_git";
          if (this.host.queueTab === "review") this.host.renderQueue();
          break;
        }
        this.reviewError = "";
        this.reviewNotGit = false;
        if (msg.dir) this.reviewRepo = String(msg.dir);
        this.reviewState = (msg.state ?? null) as ReviewState | null;
        this.reviewProgresses = Array.isArray(msg.progresses) ? (msg.progresses as ReviewProgress[]) : [];
        // #741：tips 是帧的兄弟字段（不在 `state` 里）。规则就两条：
        // 带了就**整份替换**（桥每次给的都是那一刻的完整快照，`{}` 也算一份）；
        // 不带（标意见 / 清理历史 / 停一条这些只改记录的帧）就保留上一次的 ——
        // 那些帧不该把「有新提交」那颗标弄消失。
        if (msg.tips && typeof msg.tips === "object") {
          this.reviewTips = msg.tips as Record<string, string>;
          this.reviewTipsAt = Number(msg.tipsAt) || 0;
          this.reviewTipsBranch = String(msg.tipsBranch ?? "");
        }
        if (Number(msg.cap) > 0) this.reviewCap = Number(msg.cap);
        // 老桥不发这一格：空着就退回 `reviewRepoDir()`（见 `reviewConvRoot()`）。
        if (typeof msg.mainCheckout === "string") this.reviewMainCheckout = msg.mainCheckout;
        // 盘上记的「评什么」：只在本会话头一份状态到达时恢复（以后以界面为准）。
        this.applyReviewPick();
        // 跑完的那一条自己收尾，**不动焦点**：你正看着 A 的时候 B 跑完，别把你从 A 上拽走（D420）。
        this.announceReviewDone();
        // 桥重启打断了几条：桥只在 boot 时扫一次，数着带过来（只报一次）。
        const swept = Number(msg.swept) || 0;
        if (swept > 0) this.host.flashToast(tr("桥重启了，{p1} 条评审被中断", { p1: swept }), true, 8000);
        if (this.host.queueTab === "review") this.host.renderQueue();
        this.syncReviewSheet();
        break;
      }
      case "review.started": {
        // 桥把这次「开始评审」换来的 runId 说一声：之后它跑完才认得出是自己开的哪一条。
        if (String(msg.sessionId ?? "") && this.host.currentId && String(msg.sessionId) !== this.host.currentId) break;
        const id = String(msg.runId ?? "");
        if (!id) break;
        // 这一次重评真的开出去了：不再需要恢复「评什么」。
        this.reviewRerunRestore = null;
        this.reviewPendingRuns.add(id);
        if (this.host.queueTab === "review") this.host.renderQueue();
        this.syncReviewSheet();
        break;
      }
      case "review.prs": {
        // 不按 `reviewRepo` 丢（它空着时整帧会被扔掉，面板「点开没有数据」），而是按**这次问的是什么**认：
        // 回帧带着请求时的会话与目录，只收「当前会话、最近一次问的那个目录」的。
        // 不认就会出现会话 17556 那种：切会话前没回来的 PR 列表迟到，把「评审仓库」「PR 列表」「账号」
        // 全换成上一个会话的仓库，而历史记录还是这一个的。
        if (String(msg.sessionId ?? "") !== (this.host.currentId ?? "")) break;
        if (String(msg.asked ?? "") !== this.reviewPrsAsked) break;
        if (msg.dir) this.reviewRepo = String(msg.dir);
        this.reviewPrs = Array.isArray(msg.prs) ? (msg.prs as ReviewPr[]) : [];
        this.reviewRemoteRepo = String(msg.repo ?? "");
        this.reviewPrsAt = Date.now();
        // 桥回的是「实际按谁查的」：解析结果可能来自工作区 / 全局设置，与面板本地猜的不一致。
        // 只记进 `reviewAccountUsed`（写给人看）；`reviewAccount` 是**人选的那个**，被它盖掉下拉就永远
        // 停在具体账号上、「跟随工作区」选不中。空号也得写回去，否则会留着上一个账号。
        this.reviewAccountUsed = msg.login ? String(msg.login) : "";
        this.reviewPrError = msg.ok ? "" : errText(msg) || String(msg.error ?? "");
        this.reviewPrsLoading = false;
        // 手输的号不在列表里时不要被第一项悄悄顶掉：只在没选过时挑一个。
        // 先认「当前分支对应的那个 PR」—— 用户选了「自动带上当前分支的 PR」；
        // 拿不到再退到列表第一项（旧的保守行为）。
        if (!this.reviewPr && this.reviewPrs.length) {
          const branch = (this.host.git?.branch ?? "").trim();
          const mine = branch ? this.reviewPrs.find((item) => item.headRefName === branch) : null;
          this.reviewPr = String((mine ?? this.reviewPrs[0]).number);
        }
        if (this.host.queueTab === "review") this.host.renderQueue();
        break;
      }
      case "review.prinfo": {
        // 同上：上一个会话迟到的 PR 信息不能画到这一个的 dialog 里。
        if (String(msg.sessionId ?? "") !== (this.host.currentId ?? "")) break;
        const number = Number(msg.pr) || 0;
        this.reviewPrInfo = {
          number,
          info: (msg.info ?? null) as PrInfo | null,
          error: msg.ok ? "" : errText(msg) || String(msg.error ?? ""),
        };
        this.reviewPrSheet?.set(number, this.reviewPrInfo.info, this.reviewPrInfo.error);
        break;
      }
      case "review.pinned": {
        // 钉住的仓库换了（本页签选的、别的页签选的、或者失效被桥清掉的都走这一帧）。
        if (msg.sessionId && this.host.currentId && String(msg.sessionId) !== this.host.currentId) break;
        const error = String(msg.error ?? "").trim();
        if (error) {
          // 认不出仓库（路径打错了 / 那儿不是仓库）：窗口留着让人改，别把上一份钉子画上去。
          this.host.flashToast(errText(msg) || error, true, 7000);
          break;
        }
        this.applyReviewPin(String(msg.dir ?? ""));
        this.reviewPicker?.close();
        void this.loadReview();
        if (this.host.queueTab === "review") this.host.renderQueue();
        break;
      }
      case "review.ocr":
        if (this.reviewRetryTimer !== null) {
          window.clearTimeout(this.reviewRetryTimer);
          this.reviewRetryTimer = null;
        }
        this.reviewOcr = (msg.ocr ?? null) as ReviewOcr | null;
        if (this.host.queueTab === "review") this.host.renderQueue();
        this.syncReviewSheet();
        break;
      case "review.progress": {
        if (String(msg.sessionId ?? "") && this.host.currentId && String(msg.sessionId) !== this.host.currentId) break;
        const progress = msg.progress as ReviewProgress | null | undefined;
        if (progress && progress.runId) {
          // 按 runId 换掉那一条：两条同时在跑时，谁的一帧只动谁自己。
          const at = this.reviewProgresses.findIndex((item) => item.runId === progress.runId);
          if (at >= 0) this.reviewProgresses[at] = progress;
          else this.reviewProgresses.push(progress);
        }
        if (this.host.queueTab === "review") this.host.renderQueue();
        this.syncReviewSheet();
        break;
      }
      case "review.install.log":
        this.reviewInstallLog = [...this.reviewInstallLog, String(msg.line ?? "")].slice(-50);
        if (this.host.queueTab === "review") this.host.renderQueue();
        break;
      case "review.install.done":
        this.reviewInstalling = false;
        this.reviewOcr = (msg.ocr ?? null) as ReviewOcr | null;
        if (!msg.ok) this.reviewError = errText(msg) || tr("没有装上");
        if (this.host.queueTab === "review") this.host.renderQueue();
        break;
      default:
        return false;
    }
    return true;
  }
}
