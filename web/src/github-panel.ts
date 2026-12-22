/**
 * GitHub 面板（#661）：右侧那扇 dock，**摘要优先** —— 面板里不铺代码差异。
 *
 * 为什么是摘要：560px 的右栏里铺并排 diff 每边只剩 270px，代码会被折成两行反而更难读。所以首屏是
 * 一篇短报告（kicker → 标题 → 署名行 → 描述全文 → 文件清单 → 讨论），想看代码点一个文件去 GitHub。
 *
 * 两条边界：
 * - 凭据只在桥里。这里只看得到登录名与「PAT 存好了」。
 * - 写操作不在这里直接打 GitHub：合并那颗按钮是把一句话交给 agent（`gh pr merge`），于是它照样过
 *   `approval-gate.ts` 那道闸 —— 和终端里手敲是同一条路，不是第二条。
 */
import { githubApi } from "./api.ts";
import { createEl as el } from "./chat.ts";
import {
  GH_TAB_KEY,
  ghAge,
  ghAgeText,
  ghChurn,
  ghIssueUrl,
  ghListUrl,
  ghPullUrl,
  issueMetaLine,
  tabFromStored,
  type GhSessionAccount,
  type GhTab,
  type GithubStateView,
  type IssueDetailView,
  type IssueRow,
  type PullDetailView,
  type PullRow,
} from "./github-shared.ts";
import { issueDetailCells, pullDetailCells, type GhDetailActions } from "./gh-detail.ts";
import { labelChips } from "./github-cards.ts";
import { errText, tr } from "./i18n/index.ts";
import { renderGhCard, type GhCardActions, type GhCardData } from "./gh-setup.ts";
import { appZoom, markSurface, mountOverlay, pushEscLayer } from "./modal.ts";
import "./github-panel.css";

/**
 * 读上次停在哪一侧。构造函数就会跑：禁用站点数据 / 沙箱 iframe 里 `getItem` 会抛
 * SecurityError，不能让它把整个面板（乃至 app 初始化）带下去 —— 读不到就当 PR 侧。
 */
function readStoredTab(): GhTab {
  try {
    return tabFromStored(localStorage.getItem(GH_TAB_KEY));
  } catch {
    return "pulls";
  }
}

export interface GithubPanelHost {
  sessionId(): string;
  cwd(): string;
  /** 外链出口：应用里所有 https 链接都要经过宿主那一份 `safeExternalUrl`。 */
  openExternal(url: string): void;
  /** 把一句话当成下一条用户消息发给当前会话（合并走这里，于是要过审批闸）。 */
  askAgent?(text: string): void;
  /** 交接：只填进输入框，不发送（与 branchsheet 的「交给 agent」同一语义）。 */
  prefill?(text: string, name?: string): void;
  /** 交接：新开一扇会话面板并预填首句。 */
  newSessionWith?(text: string, name?: string): void;
  /** 「gh 没就绪」那张卡（D428）：数据和动作都由 app 的 store 给，面板不认识桥。 */
  ghCard?(): GhCardData | null;
  ghActions?: GhCardActions;
  /** 点击顶部账号 chip 打开统一的居中 gh 工具 Dialog。 */
  openGhAccounts?(): void;
  onClose?(): void;
}

type View = "list" | "pull" | "issue";

const WIDTH_KEY = "pi.ghpW";
const MIN_W = 380;

export class GithubPanel {
  private host: GithubPanelHost;
  private root: HTMLElement | null = null;
  private head: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  /** `pushEscLayer` 返回的就是「摘掉这一层」的函数。 */
  private esc: (() => void) | null = null;
  private view: View = "list";
  private repo = "";
  private number = 0;
  private state: GithubStateView | null = null;
  private detail: PullDetailView | null = null;
  private pulls: PullRow[] = [];
  private issues: IssueRow[] = [];
  /** 名单撞了翻页上限、真 issue 没凑满：空名单不能冒充「没有 issue」。 */
  private issuesTruncated = false;
  /** 列表页签：PR 与 issue 各一份，选中项记住（同一台机器上翻在哪一侧是个稳定偏好）。 */
  private tab: GhTab = readStoredTab();
  /** 按返回键该回到哪一侧：从 issue 链接进来就是 issue，哪怕这个号其实是 PR。 */
  private returnTab: GhTab | null = null;
  /** issue 详情；`kind: "pull"` 的响应会被转成 `detail`，不会落在这里。 */
  private issueDetail: IssueDetailView | null = null;
  private error = "";
  private busy = false;
  private seq = 0;
  private menu: HTMLElement | null = null;
  /** 菜单开着时挂在 document 上的那个监听；关菜单必须一起摘掉。 */
  private menuOff: (() => void) | null = null;

  constructor(host: GithubPanelHost) {
    this.host = host;
  }

  get isOpen(): boolean {
    return this.root !== null;
  }

  /** 打开面板。`number` 有值就进详情（`kind` 说进哪一种），否则停在列表。 */
  async open(opts: { repo?: string; number?: number; kind?: "pull" | "issue" } = {}): Promise<void> {
    if (!this.root) this.mount();
    const prevRepo = this.repo;
    this.repo = opts.repo || this.repo;
    // 换了号（或换了仓库）就得丢掉上一条的详情：否则先画出来的是上一个 PR 的标题/文件/评论，
    // 而且这次请求一失败，旧内容会一直挂在面板上（列表行那条路径一直是对的，这里是漏的）。
    // 换了号、换了仓库、或换了种类都要丢上一条详情：否则先画出来的是上一条（可能是另一种
    // 卡片）的标题/文件/评论，请求一失败旧内容还会一直挂着。
    const kind: "pull" | "issue" = opts.kind === "issue" ? "issue" : "pull";
    const nextView: View = opts.number ? kind : "list";
    const switched = (opts.number ?? 0) !== this.number || this.repo !== prevRepo || nextView !== this.view;
    this.number = opts.number ?? 0;
    if (switched) {
      this.detail = null;
      this.issueDetail = null;
      // 名单只在换仓库时清：换到 B 仓后请求失败，绝不能把 A 仓的名单挂在 B 仓标题下。
      // 同仓从列表点进详情（list → pull/issue）不清 —— 回来时那次请求失败的话，
      // 刚看过的列表就会被清成「这个仓库没有开着的 PR」，比留着旧（同仓）名单更误导。
      if (this.repo !== prevRepo) {
        this.issues = [];
        this.issuesTruncated = false;
        this.pulls = [];
      }
    }
    this.view = nextView;
    // 从来处回去：issue 链接卡进来的，就算这个号其实是 PR，按回也落到 issue 页签。
    if (!this.number) this.returnTab = null;
    else if (kind === "issue") this.returnTab = "issues";
    else this.returnTab = "pulls";
    this.error = "";
    await this.reload();
  }

  close(): void {
    if (!this.root) return;
    // 账号菜单挂在面板外面（fixed 定位），关面板时它不会跟着走。
    this.closeMenu();
    this.esc?.();
    this.esc = null;
    this.root.remove();
    this.root = null;
    this.head = null;
    this.body = null;
    this.host.onClose?.();
  }

  private mount(): void {
    const root = markSurface(el("aside", "ghp"), "dock");
    root.dataset.ghp = "1";
    root.tabIndex = -1;
    // 跟 readStoredTab 同理：禁用站点数据 / 沙箱 iframe 里读也会抛，缺省 560 就够用。
    let saved = NaN;
    try {
      saved = Number(localStorage.getItem(WIDTH_KEY));
    } catch {
      /* 读不到就用默认宽 */
    }
    root.style.setProperty("--ghp-w", `${Number.isFinite(saved) && saved >= MIN_W ? Math.round(saved) : 560}px`);

    // 可拖的边：和预览面板同一个语言（左缘 8px 的命中带，看起来只有 3px 一道）。
    const grip = el("div", "ghp-grip");
    grip.title = tr("拖动调整宽度");
    grip.onpointerdown = (ev) => {
      ev.preventDefault();
      grip.setPointerCapture(ev.pointerId);
      root.classList.add("resizing");
      const startX = ev.clientX;
      const startW = root.getBoundingClientRect().width;
      const s = appZoom();
      const move = (e: PointerEvent) => {
        const w = Math.max(MIN_W, Math.min(window.innerWidth - 240, startW + (startX - e.clientX)));
        root.style.setProperty("--ghp-w", `${Math.round(w / s)}px`);
      };
      const up = () => {
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", up);
        root.classList.remove("resizing");
        try {
          grip.releasePointerCapture(ev.pointerId);
        } catch {
          /* 已经松开 */
        }
        const w = parseInt(root.style.getPropertyValue("--ghp-w"), 10);
        if (w >= MIN_W) {
          try {
            localStorage.setItem(WIDTH_KEY, String(w));
          } catch {
            /* 记不住宽度不影响拖动 */
          }
        }
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", up);
    };

    const head = el("header", "ghp-head");
    const body = el("div", "ghp-body");
    root.append(grip, head, body);
    mountOverlay(root);
    this.root = root;
    this.head = head;
    this.body = body;
    this.esc = pushEscLayer({ el: root, focusScoped: true, onEsc: () => this.close() });
  }

  /**
   * 一次只认最后一次请求的结果：连点两个 PR 时，先发的那个回来晚不能盖掉后发的。
   * 面板外面（`github.seen` 帧）也可以叫它重读一遍。
   */
  async reload(): Promise<void> {
    const seq = ++this.seq;
    this.busy = true;
    this.paint();
    const sessionId = this.host.sessionId();
    const cwd = this.host.cwd();
    try {
      const state = await githubApi.state(sessionId, cwd);
      if (seq !== this.seq) return;
      this.state = state;
      if (!this.repo && state.repo) this.repo = state.repo;
      if (this.view === "pull" && this.number) {
        this.detail = await githubApi.pull(sessionId, cwd, this.number, this.repo || undefined);
        if (seq !== this.seq) return;
      } else if (this.view === "issue" && this.number) {
        const detail = await githubApi.issue(sessionId, cwd, this.number, this.repo || undefined);
        if (seq !== this.seq) return;
        if (detail.kind === "pull") {
          // issue 号与 PR 号共用一套编号：这个号其实是一只 PR，改走 PR 详情，
          // 硬当 issue 画会少掉文件清单、checks 与合并入口，读起来像一张残页。
          this.view = "pull";
          try {
            this.detail = await githubApi.pull(sessionId, cwd, this.number, this.repo || undefined);
          } catch (err) {
            // 回退失败就退回 issue 视图：留在 "pull" 而 detail 是 null，只会一直画「正在读 PR…」。
            this.view = "issue";
            throw err;
          }
          if (seq !== this.seq) return;
        } else {
          this.issueDetail = detail;
        }
      } else {
        // 列表要跟着头部的仓库走：从别的仓库的链接卡进来时，`this.repo` 才是那个仓库，
        // 不传它就变成「头写 A 仓、内容是本仓的 PR」。
        const known = this.repo || state.repo;
        if (this.tab === "issues") {
          const v = known ? await githubApi.issues(sessionId, cwd, this.repo || undefined) : null;
          // 先判「还是不是最后一次」：晚到的旧仓库名单不能写进来，不然新标题下会先画一遍旧列表。
          if (seq !== this.seq) return;
          this.issues = v?.issues ?? [];
          this.issuesTruncated = v?.issuesTruncated === true;
        } else {
          const v = known ? await githubApi.pulls(sessionId, cwd, this.repo || undefined) : null;
          if (seq !== this.seq) return;
          this.pulls = v?.pulls ?? [];
        }
      }
      this.error = "";
    } catch (err) {
      if (seq !== this.seq) return;
      this.error = errText(err);
    } finally {
      if (seq === this.seq) {
        this.busy = false;
        this.paint();
      }
    }
  }

  private paint(): void {
    if (!this.head || !this.body) return;
    this.head.replaceChildren(...this.headCells());
    this.body.replaceChildren(...this.bodyCells());
  }

  // ------------------------------------------------------------ 头部

  private headCells(): HTMLElement[] {
    const cells: HTMLElement[] = [];
    if (this.view !== "list") {
      const back = el("button", "ghp-icon ghp-back", "←") as HTMLButtonElement;
      // 来处优先：issue 号其实是 PR 时 view 已被改成 pull，但按回落的是来时的 issue 页签，
      // 提示语得跟实际去向一致，否则悬停说「PR 列表」、按下去却回了 issue。
      const backTab = this.returnTab ?? (this.view === "issue" ? "issues" : "pulls");
      back.title = backTab === "issues" ? tr("回到 issue 列表") : tr("回到 PR 列表");
      back.onclick = () => {
        this.view = "list";
        this.number = 0;
        this.detail = null;
        this.issueDetail = null;
        this.returnTab = null;
        this.setTab(backTab);
        void this.reload();
      };
      cells.push(back);
    }
    const repo = this.repo || this.state?.repo || "";
    const title = el("div", "ghp-headline");
    title.append(el("span", "ghp-title", this.headName(repo)));
    if (repo && this.view !== "list") title.append(el("span", "ghp-repo", repo));
    cells.push(title);
    cells.push(this.accountChip());

    const url = this.headUrl(repo);
    if (url) {
      const open = el("button", "ghp-open", tr("在 GitHub 打开")) as HTMLButtonElement;
      open.onclick = () => this.host.openExternal(url);
      cells.push(open);
    }
    const close = el("button", "ghp-icon ghp-close", "✕") as HTMLButtonElement;
    close.title = tr("关闭");
    close.onclick = () => this.close();
    cells.push(close);
    return cells;
  }

  /**
   * 头部标题：详情写号，列表写仓库名。
   * 列表不再写「我的 PR」—— 页签已经说清是哪一侧，而列表本来就不按作者过滤。
   */
  private headName(repo: string): string {
    // 详情页的标题始终是号：详情没到时退回仓库名的话，右边那颗仓库 chip 会把同一个名字写第二遍。
    if (this.view !== "list" && this.number) return `#${this.number}`;
    return repo || "GitHub";
  }

  /** 「在 GitHub 打开」的去向：详情紧跟那一条，列表落在当前页签的列表页。 */
  private headUrl(repo: string): string {
    if (this.view === "pull") {
      if (this.detail) return this.detail.pull.url;
      // 同 issue 分支：详情没到 / 读失败时按号码拼，别退回 this.tab（可能是 issues）。
      if (repo && this.number) return ghPullUrl(repo, this.number);
    }
    if (this.view === "issue") {
      if (this.issueDetail?.issue?.url) return this.issueDetail.issue.url;
      // 详情还没到 / 读失败时别退回 `this.tab` 拼列表：从 issue 卡进来时那一侧可能还停在 pulls，
      // 按钮会把人送去 PR 列表。号码在手，两条路都能拼出这条 issue。
      if (repo && this.number) return ghIssueUrl(repo, this.number);
    }
    if (!repo) return "";
    return ghListUrl(repo, this.tab);
  }

  /** 「现在是谁」常驻在标题旁：用错账号是这套东西最想消灭的失败，不能只在设置里看得见。 */
  private accountChip(): HTMLElement {
    const session = this.state?.session ?? null;
    const chip = el("button", "ghp-acct") as HTMLButtonElement;
    chip.append(el("span", "ghp-dot"), el("span", "ghp-acct-name", session ? session.login : tr("没有账号")));
    chip.title = session ? tr("会话账号：{p1}", { p1: sourceLabel(session) }) : tr("还没有可用的 GitHub 账号");
    chip.onclick = (ev) => {
      ev.stopPropagation();
      if (this.host.openGhAccounts) {
        this.host.openGhAccounts();
        return;
      }
      this.toggleMenu(chip);
    };
    return chip;
  }

  private toggleMenu(anchor: HTMLElement): void {
    if (this.menu) {
      this.closeMenu();
      return;
    }
    const menu = markSurface(el("div", "ghp-menu"), "menu");
    const state = this.state;
    const add = (label: string, onClick: () => void, cls = "") => {
      const row = el("button", `ghp-menu-row ${cls}`.trim()) as HTMLButtonElement;
      row.append(el("span", "ghp-menu-label", label));
      row.onclick = () => {
        this.closeMenu();
        onClick();
      };
      menu.append(row);
    };
    for (const account of state?.accounts ?? []) {
      const on = state?.session?.login === account.login;
      const hasPat = state?.pats?.includes(account.login);
      add(
        `${account.login}${hasPat ? ` · ${tr("PAT")}` : ""}${on ? " ✓" : ""}`,
        () => void this.choose(account.login),
        on ? "on" : "",
      );
      if (hasPat) add(tr("删掉本机存的这枚 PAT"), () => void this.dropPat(account.login), "dim sub");
    }
    if (state?.session) {
      add(tr("只在这次会话里换（不记住）"), () => void this.choose(""), "dim");
      add(tr("设为这个工作区的默认"), () => void this.rememberWorkspace(state.session!.login), "dim");
    }
    add(tr("存一枚 PAT…"), () => this.patForm(menu), "sep");
    mountOverlay(menu);
    const r = anchor.getBoundingClientRect();
    const w = 260;
    const s = appZoom();
    menu.style.top = `${Math.round(r.bottom / s + 6)}px`;
    menu.style.left = `${Math.round(Math.max(8, (r.right - w) / s))}px`;
    this.menu = menu;
    const off = (ev: MouseEvent) => {
      if (menu.contains(ev.target as Node) || anchor.contains(ev.target as Node)) return;
      this.closeMenu();
    };
    this.menuOff = () => document.removeEventListener("mousedown", off, true);
    document.addEventListener("mousedown", off, true);
  }

  /**
   * 关掉账号菜单：元素、document 上的监听、闭包一起收。
   * 只 `remove()` 元素的话监听会活到下一次 mousedown —— 反复开菜单就攒一堆同样的捕获监听。
   */
  private closeMenu(): void {
    this.menu?.remove();
    this.menu = null;
    this.menuOff?.();
    this.menuOff = null;
  }

  private async choose(login: string): Promise<void> {
    try {
      await githubApi.setAccount(this.host.sessionId(), login);
      await this.reload();
    } catch (err) {
      this.error = errText(err);
      this.paint();
    }
  }

  /** 把当前账号记成这个工作区的默认（写 `<cwd>/.pi/settings.json`，跟着仓库走）。 */
  private async rememberWorkspace(login: string): Promise<void> {
    try {
      await githubApi.setProjectAccount(this.host.cwd(), login);
      await this.reload();
    } catch (err) {
      this.error = errText(err);
      this.paint();
    }
  }

  private async dropPat(login: string): Promise<void> {
    try {
      await githubApi.deletePat(login);
      await this.reload();
    } catch (err) {
      this.error = errText(err);
      this.paint();
    }
  }

  /** 存 PAT：一行输入 + 保存。桥先拿它问一次 `/user`，认不出是谁就不存。 */
  private patForm(menu: HTMLElement): void {
    const form = el("div", "ghp-pat");
    const input = el("input", "ghp-pat-input") as HTMLInputElement;
    input.type = "password";
    input.placeholder = "github_pat_… / ghp_…";
    const save = el("button", "ghp-pat-save", tr("保存")) as HTMLButtonElement;
    save.onclick = async () => {
      save.disabled = true;
      try {
        const r = await githubApi.putPat(input.value.trim());
        this.closeMenu();
        this.error = "";
        // 存完顺手把这个会话指到新账号上：用户点「存 PAT」的时候想的就是「用它」。
        await this.choose(r.login);
      } catch (err) {
        this.error = errText(err);
        this.paint();
      } finally {
        save.disabled = false;
      }
    };
    form.append(input, save);
    menu.append(form);
    input.focus();
  }

  // ------------------------------------------------------------ 主体

  private bodyCells(): HTMLElement[] {
    const cells: HTMLElement[] = [];
    if (this.error) cells.push(el("div", "ghp-error", this.error));
    cells.push(...this.hintCells());
    // 认面板自己的仓库（`this.repo`）：从 PR 卡进来时它就是卡上的仓库。会话目录不是 git 仓库
    // （多仓工作区的根，比如 C:\api）时 `state.repo` 是空的，但卡上的 PR 照样拿得到。
    if (!this.repo && !this.state?.repo) {
      cells.push(el("div", "ghp-empty", tr("这个会话的目录没有 GitHub 远端（git remote get-url origin 是空的）。")));
      return cells;
    }
    if (this.view === "pull") cells.push(...this.detailCells());
    else if (this.view === "issue") cells.push(...this.issueCells());
    else cells.push(...this.listCells());
    return cells;
  }

  /** 降级要说清是哪一档：没装 gh / gh 没登录 / 匿名只读。三种的下一步完全不同。 */
  private hintCells(): HTMLElement[] {
    const cells: HTMLElement[] = [];
    // 装 gh / 登录 gh 不再是两句静态提示（D428）：走同一张卡，安装、设备码、PAT 都在里面。
    const card = this.host.ghCard?.() ?? null;
    if (card && this.host.ghActions) cells.push(renderGhCard(card, this.host.ghActions));
    const state = this.state;
    if (!state) return cells;
    if (!state.session)
      cells.push(el("div", "ghp-hint", tr("还没有可用的 GitHub 账号：存一枚 PAT 就能看私有仓库、也能建 PR。")));
    return cells;
  }

  private listCells(): HTMLElement[] {
    // 页签在列表最上头，跟内容一起重画：切页签只换内容，页签本身不动位置。
    const cells: HTMLElement[] = [this.tabBar()];
    if (this.tab === "issues") {
      if (this.busy && this.issues.length === 0) cells.push(el("div", "ghp-empty", tr("正在读 issue…")));
      else if (this.issues.length === 0)
        cells.push(
          el(
            "div",
            "ghp-empty",
            this.issuesTruncated ? tr("issue 列表没读全，后面可能还有") : tr("这个仓库没有开着的 issue。"),
          ),
        );
      else {
        cells.push(...this.issues.map((it) => this.issueRow(it)));
        // 名单非空也可能没读全（翻页断了 / 撞了上限）：不说的话用户以为已经到底了。
        if (this.issuesTruncated) cells.push(el("div", "ghp-note", tr("issue 列表没读全，后面可能还有")));
      }
      return cells;
    }
    if (this.busy && this.pulls.length === 0) cells.push(el("div", "ghp-empty", tr("正在读 PR…")));
    else if (this.pulls.length === 0) cells.push(el("div", "ghp-empty", tr("这个仓库没有开着的 PR。")));
    else cells.push(...this.pulls.map((pr) => this.listRow(pr)));
    return cells;
  }

  /** PR / Issue 两颗页签。选中项写进 `localStorage`，下次开面板还是上次那一侧。 */
  private tabBar(): HTMLElement {
    // `aria-selected` 只在 `role=tab` 上有效；不声明角色的话读屏软件听不出当前选的是哪一侧。
    const bar = el("div", "ghp-tabs");
    bar.setAttribute("role", "tablist");
    const tab = (id: GhTab, label: string) => {
      const b = el("button", `ghp-tab${this.tab === id ? " on" : ""}`, label) as HTMLButtonElement;
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", this.tab === id ? "true" : "false");
      b.onclick = () => this.switchTab(id);
      return b;
    };
    // 「PR」「Issue」是 GitHub 自己的名字，三种语言里都用原词，不走 tr（否则词典里多两条同值噪音）。
    bar.append(tab("pulls", "PR"), tab("issues", "Issue"));
    return bar;
  }

  private switchTab(tab: GhTab): void {
    if (this.tab === tab) return;
    this.setTab(tab);
    // 上一个页签的失败横幅别跟到这一侧来：新页签还在读的时候，它看起来像「这边也失败了」。
    this.error = "";
    // 另一侧的数据可能还是上一次读的：切过去必须重读，不能拿旧的冒充。
    void this.reload();
  }

  /** 认下这一侧并记住；重读由调用方决定（详情页按回只是换页签，不用另发一次请求之前的等待）。 */
  private setTab(tab: GhTab): void {
    this.tab = tab;
    try {
      localStorage.setItem(GH_TAB_KEY, tab);
    } catch {
      /* 隐私模式 / 配额满：记不住就记不住，这侧仍然能用 */
    }
  }

  /** issue 行：号 + 标题 + 标签 + 作者/评论数/时间。形状跟 PR 行一样，眼睛不用重新学一遍。 */
  private issueRow(it: IssueRow): HTMLElement {
    const { row, meta } = this.rowShell(it.number, it.title);
    const chips = labelChips(it.labels, 3);
    if (chips.length) {
      const labels = el("div", "ghp-row-labels");
      labels.append(...chips);
      row.append(labels);
    }
    meta.append(el("span", undefined, issueMetaLine(it)));
    row.append(meta);
    row.onclick = () => {
      this.view = "issue";
      this.number = it.number;
      this.issueDetail = null;
      this.returnTab = this.tab;
      void this.reload();
    };
    return row;
  }

  /**
   * 两种列表行共用的壳：`button.ghp-row` + 号 + 标题。标签、草稿角标、meta 由调用方接，
   * 以后给 PR 行加东西时不会只在一边生效。`meta` 还没挂上去，行内元素的顺序由调用方定。
   */
  private rowShell(number: number, title: string): { row: HTMLButtonElement; top: HTMLElement; meta: HTMLElement } {
    const row = el("button", "ghp-row") as HTMLButtonElement;
    row.type = "button";
    const top = el("div", "ghp-row-top");
    top.append(el("span", "ghp-num", `#${number}`), el("span", "ghp-row-title", title));
    row.append(top);
    return { row, top, meta: el("div", "ghp-row-meta") };
  }

  private listRow(pr: PullRow): HTMLElement {
    const { row, top, meta } = this.rowShell(pr.number, pr.title);
    if (pr.draft) top.append(el("span", "ghp-badge", tr("草稿")));
    const age = ghAge(pr.updatedAt);
    meta.append(
      el(
        "span",
        undefined,
        [pr.author || "—", `${pr.head} → ${pr.base}`, ghChurn(pr.additions, pr.deletions), age ? ghAgeText(age) : ""]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    row.append(meta);
    row.onclick = () => {
      this.view = "pull";
      this.number = pr.number;
      this.detail = null;
      // 从列表点进去，返回就该回这张列表所在的页签（可能刚在列表里切过）。
      this.returnTab = this.tab;
      void this.reload();
    };
    return row;
  }

  /** 详情渲染住在 `gh-detail.ts`：右栏面板与内网通的详情弹层共用同一份。 */
  private detailActions(): GhDetailActions {
    return {
      openExternal: (url: string) => this.host.openExternal(url),
      askAgent: this.host.askAgent ? (text: string) => this.host.askAgent?.(text) : undefined,
      prefill: this.host.prefill ? (text: string, name?: string) => this.host.prefill?.(text, name) : undefined,
      newSessionWith: this.host.newSessionWith
        ? (text: string, name?: string) => this.host.newSessionWith?.(text, name)
        : undefined,
    };
  }

  private detailCells(): HTMLElement[] {
    // 加载态留在面板：弹层有它自己的骨架，两边不该共用一句「正在读」。
    if (!this.detail) return [el("div", "ghp-empty", tr("正在读 PR…"))];
    return pullDetailCells(this.detail, this.detailActions());
  }

  private issueCells(): HTMLElement[] {
    const d = this.issueDetail;
    if (!d || !d.issue) {
      // 失败时 finally 已经把 busy 放掉，但 issueDetail 还是 null：再写「正在读」就永远在读了。
      // 错误横幅由 bodyCells 统一画，这里不再重复一句自己。
      if (this.error) return [];
      return [el("div", "ghp-empty", tr("正在读 issue…"))];
    }
    return issueDetailCells(d, this.detailActions());
  }
}

function sourceLabel(session: GhSessionAccount): string {
  if (session.source === "session") return tr("这个会话临时选的");
  if (session.source === "project") return tr("工作区设置里定的");
  if (session.source === "global") return tr("全局设置里定的");
  if (session.source === "active") return tr("gh 的 active 账号");
  return tr("存过的那枚 PAT");
}
