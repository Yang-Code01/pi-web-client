/**
 * Jira 面板（#248、#249）：顶栏「🔷 Jira」打开的那扇 dialog。
 *
 * #248 做「连接」这一层（表单 / 当前账号）；#249 在 ready 态下再放两段列表：「我的未完成」与
 * 「可访问项目」。两条边界：
 * - 凭据只在桥那边，这里拿到的永远是掩码；除了桥回的 `avatarUrl`，页面不拼任何 Jira 地址。
 * - 每次 `open()` 都重新问一次桥，不拿内存里的旧状态当已连接（换机器、隧道退连接都能立刻反映）；
 *   列表本身不缓存，60 秒的复用是桥那边的责任（D203）。
 */
import { attachWindowGeom } from "./dialoggeom.ts";
import { api } from "./api.ts";
import { createEl as el } from "./chat.ts";
import "./jira-console.css";
import { mountDirPicker } from "./dirpicker.ts";
import type { DirPicker } from "./dirpicker.ts";
import { errText, tr } from "./i18n/index.ts";
import {
  adfToText,
  browseUrl,
  downloadMark,
  emptySearch,
  formatBytes,
  formatUpdated,
  handoffPrompt,
  isUnread,
  issueMeta,
  keyMask,
  mergeSearchPage,
  recentSeenKey,
  recentSnippet,
  relativeTime,
  searchCountNote,
  normalizeSearch,
  readSavedSearch,
  searchQuery,
  serializeSearch,
  siteUrlProblem,
  SEARCH_RELATIONS,
  SEARCH_SORTS,
  SEARCH_STORAGE_KEY,
  STATUS_CATEGORY_KEYS,
} from "./jira-shared.ts";
import { markSurface, mountOverlay, retireOverlay } from "./modal.ts";
import { sessionNameFromIssueKey } from "./session-name.ts";
import type {
  JiraDownloadPlan,
  JiraDownloadResult,
  JiraIssue,
  JiraIssueDetail,
  JiraProject,
  JiraRecentItem,
  JiraSearchMeta,
  JiraUserOption,
  RecentKind,
  SearchRelation,
  SearchSort,
  SearchState,
  StatusCategoryKey,
} from "./jira-shared.ts";
// 纯函数单独一层，`web/tests/jira-unit.mjs` 才能绕开 chat.ts 直接跑（见 jira-shared.ts 头注释）。

export interface JiraHandoff {
  /** 只把提示词放进当前输入框，不发送。`name` 只在回退去建新会话时起作用（#487）。 */
  prefill(text: string, name?: string): void;
  /**
   * 开一个新会话，建好后把提示词填进它的输入框，不自动发送。
   * #487：`name` 预填进「开新会话」面板的名字框，可改可清。
   */
  newSessionWith(text: string, name?: string): void;
}

export interface JiraHost {
  /** 底部那行 MCP 提示的落点：直接开到设置里的「扩展与 MCP」。 */
  settings(tab: "ext"): void;
  /** #252：交给 agent 的两个出口；没接上时浮层里给一行错误，不静默。 */
  handoff?: JiraHandoff;
  /** D209：附件已经落到本机了，点一行就在会话里把它打开（ppt/pdf/图片都和文件树同一条路）。 */
  openFile?: (path: string) => void;
  /** Jira 面板关闭时通知宿主，以便把压在上面的浮窗落回普通层带。 */
  onClose?: () => void;
}

export interface JiraMe {
  accountId: string;
  displayName: string;
  email: string;
  timezone: string;
  avatarUrl: string;
}

interface JiraConfigView {
  configured: boolean;
  siteUrl: string;
  email: string;
  keyMask: string;
  /** 隧道访客只有读权限（D202）：桥在 GET /api/jira/config 里如实告知。 */
  readonly: boolean;
}

type ListState<T> = { kind: "loading" } | { kind: "ready"; items: T[] } | { kind: "error"; text: string; code: string };

type PanelState =
  | { kind: "loading" }
  | { kind: "form"; note: string; bad: boolean }
  | {
      kind: "ready";
      me: JiraMe;
      mask: string;
      siteUrl: string;
      issues: ListState<JiraIssue>;
      projects: ListState<JiraProject>;
      refreshing: boolean;
      /** 刷新失败时的一行错误；旧列表留着，不清空。 */
      refreshNote: string;
      /** 公网（隧道）只读：徽章与横幅都靠它，写操作仍由桥回 403 `tunnel_readonly`。 */
      readonly: boolean;
    }
  | { kind: "error"; text: string; code: string; retry: boolean };

type ReadyState = Extract<PanelState, { kind: "ready" }>;

/** #407：左导航三页；未连接时只有「连接」这一页，不在这个联合里。 */
type JiraSection = "issues" | "recent" | "search" | "account";

/** 「最近消息」一个子列表：重取时 `items` 留着不清（列表刷新不许先清空，D316）。 */
interface RecentList {
  phase: "idle" | "loading" | "ready" | "error";
  items: JiraRecentItem[];
  skipped: number;
  text: string;
  code: string;
}

const RECENT_PAGE = 10;

function emptyRecent(): RecentList {
  return { phase: "idle", items: [], skipped: 0, text: "", code: "" };
}

type DetailState =
  { kind: "loading" } | { kind: "ready"; data: JiraIssueDetail } | { kind: "error"; text: string; code: string };

/** 每行的展开状态 + 已经取到的详情（#250）：`state === null` 表示还没请求过。 */
interface DetailEntry {
  open: boolean;
  state: DetailState | null;
  /** 当前这行详情块的 DOM；整块重画后由 `issueEl` 换成新元素。 */
  el: HTMLElement | null;
  /** #251：正在下载（按钮禁用 + 文案「正在下载…」）。 */
  busy: boolean;
  /** 上一批下载的结果；null = 还没下过或刚刚失败。 */
  download: JiraDownloadResult | null;
  /** 整单失败的理由（隧道 403、目录写不进去…）；单项的理由在 item.reason 上。 */
  dlError: string;
}

/** 描述超过这个字数就截断，并给一个「在新窗口打开」。 */
const DESC_LIMIT = 800;
/** 表单里站点地址的默认值：团队就用这一个站点，省得每次手敲；用户改了以用户填的为准。 */
const DEFAULT_SITE_URL = "https://kaigit.atlassian.net/";

function isAuthCode(code: string): boolean {
  return code === "jira_auth" || code === "jira_forbidden";
}

function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}

export class JiraPanel {
  private readonly host: JiraHost;
  private root: HTMLElement | null = null;
  // 外壳（.jc-console）只在 open() 里建一次；render() 只换它的孩子，不重建它。
  // 不然每次重画都是一棵新节点，Mac 材质给它的入场动画（mac-window-in）就跟着重演一遍：
  // 一次 open() 至少重画四次（loading → config → me → 列表），看上去就是「弹了好几次」（D384，邮箱那边同病）。
  private shell: HTMLElement | null = null;
  private state: PanelState = { kind: "loading" };
  private config: JiraConfigView | null = null;
  /** 表单的当前值：每次重画都从这里恢复，别让一次渲染把用户敲的字弄丢。 */
  private form = { siteUrl: DEFAULT_SITE_URL, email: "", apiKey: "" };
  private saving = false;
  /** 关闭 / 重开时作废还在路上的请求。 */
  private seq = 0;
  private lastFocus: HTMLElement | null = null;
  private esc: ((ev: KeyboardEvent) => void) | null = null;
  /** #250：展开的行与详情缓存（面板实例内存，不落盘、桥也不缓存，D204）。 */
  private details = new Map<string, DetailEntry>();
  /** #251：附件根目录（null = 没设）；每次 open / 连接成功后向桥问一次，不信旧值。 */
  private attachRoot: string | null = null;
  /** 内嵌在面板里的目录选择层；`null` = 没开。 */
  private pickerLayer: HTMLElement | null = null;
  /** #252：交给 agent 的浮层；`off` 摘掉浮层自己的全局监听（外点 / 滚动 / 尺寸变化）。 */
  private handoffPop: { el: HTMLElement; timer: number; off: () => void } | null = null;

  // #407：本机管理同款三页导航（我的未完成 / 搜索 / 账号与附件）；切页只重画 pane。
  private section: JiraSection = "issues";
  private recentSeg: RecentKind = "mentions";
  private recent: Record<RecentKind, RecentList> = { mentions: emptyRecent(), replied: emptyRecent() };
  private recentShown: Record<RecentKind, number> = { mentions: RECENT_PAGE, replied: RECENT_PAGE };
  private recentSeq = 0;
  /** 进本页那一刻的「上次看到」：本次的蓝点按它画；存储里的值已经更新成现在。 */
  private recentSeenBase: number | null = null;
  private search: SearchState = emptySearch();
  /** 每个面板实例最多自动跑一次（首次切到搜索）。 */
  private searchAutoRan = false;
  private projectOptions: JiraProject[] = [];
  private meta: JiraSearchMeta | null = null;
  private metaProject = "";
  private metaSeq = 0;
  private metaLoading = false;
  private metaError = "";
  private searchKind: "idle" | "loading" | "ready" | "error" = "idle";
  private searchItems: JiraIssue[] = [];
  private searchNext: string | undefined;
  private searchIsLast = true;
  private searchLoadingMore = false;
  private searchMoreError = "";
  private searchErrorText = "";
  private searchErrorCode = "";
  private searchDegraded = false;
  private searchSeq = 0;
  /** 工单号走了模糊（桥用 picker 找的）：回包里有 `fuzzy` 时才非空，只用于结果区提示。 */
  private searchFuzzy: { token: string; fallback?: boolean } | null = null;
  private users: JiraUserOption[] = [];
  private usersLoading = false;
  private usersUnavailable = false;
  private usersError = "";
  private userSeq = 0;
  private userTimer = 0;
  private userOpen = false;
  private userActive = -1;
  /** 搜索表单控件；meta 到货 / 未分配切换时就地更新，不整块重画。 */
  private fields: {
    key?: HTMLInputElement;
    title?: HTMLInputElement;
    text?: HTMLInputElement;
    project?: HTMLSelectElement;
    category?: HTMLSelectElement;
    status?: HTMLSelectElement;
    type?: HTMLSelectElement;
    priority?: HTMLSelectElement;
    sort?: HTMLSelectElement;
    order?: HTMLSelectElement;
    unassigned?: HTMLInputElement;
    resolved?: HTMLInputElement;
    relations: HTMLInputElement[];
  } = { relations: [] };
  private pane: HTMLElement | null = null;
  /** 上一次画的是哪一页：换页前把 pane 的滚动位置存进 `scrollBySection`。 */
  private renderedSection: string | null = null;
  private scrollBySection = new Map<string, number>();
  /** 用户手动关掉的横幅；重开面板时清空。 */
  private dismissed = new Set<string>();
  private personBox: HTMLElement | null = null;
  private personInput: HTMLInputElement | null = null;
  private personPop: HTMLElement | null = null;
  private personHint: HTMLElement | null = null;
  private searchBtn: HTMLButtonElement | null = null;
  private resultsBox: HTMLElement | null = null;
  private metaNote: HTMLElement | null = null;
  /** 站点根地址：搜索结果复用 v1 的行（行里的浏览器链接要用它）。 */
  private siteUrl = "";

  constructor(host: JiraHost) {
    this.host = host;
  }

  open(): void {
    if (this.root) this.close();
    // 每次重开都从干净的详情开始：换账号 / 换站点后旧工单的详情不该继续显示。
    this.details.clear();
    // #407：每次开面板回到「我的未完成」，重新读上次的条件；搜索结果不跨面板复用。
    this.section = "issues";
    this.recentSeg = "mentions";
    this.recent = { mentions: emptyRecent(), replied: emptyRecent() };
    this.recentShown = { mentions: RECENT_PAGE, replied: RECENT_PAGE };
    this.recentSeq += 1;
    this.recentSeenBase = null;
    this.dismissed.clear();
    this.scrollBySection.clear();
    this.renderedSection = null;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(SEARCH_STORAGE_KEY);
    } catch {
      // 隐私模式 / 存储被禁：没有记忆也能用。
    }
    this.search = readSavedSearch(saved) ?? emptySearch();
    this.searchAutoRan = false;
    this.meta = null;
    this.metaProject = "";
    this.metaError = "";
    this.metaLoading = false;
    this.metaSeq += 1;
    this.searchKind = "idle";
    this.searchItems = [];
    this.searchNext = undefined;
    this.searchIsLast = true;
    this.searchLoadingMore = false;
    this.searchMoreError = "";
    this.searchErrorText = "";
    this.searchErrorCode = "";
    this.searchDegraded = false;
    this.searchSeq += 1;
    this.users = [];
    this.usersLoading = false;
    this.usersUnavailable = false;
    this.usersError = "";
    this.userOpen = false;
    this.userActive = -1;
    this.userSeq += 1;
    window.clearTimeout(this.userTimer);
    this.pane = null;
    this.lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.state = { kind: "loading" };
    this.esc = (ev) => {
      if (ev.key !== "Escape") return;
      // D308：预览 / 表格 / 幻灯片浮窗压在 Jira 之上时，Esc 先让浮窗自己收起，不关 Jira 面板。
      if (document.querySelector(".viewer.hi, .sd.hi")) return;
      ev.preventDefault();
      ev.stopPropagation();
      // 交给 agent 的浮层最轻：Esc 先只收它（与目录层同理，一下关两层太粗）。
      if (this.handoffPop) {
        this.closeHandoff();
        return;
      }
      // 目录选择层开着时，Esc 只收这一层：一下关两层太粗（D205 的「改」也不该顺手关掉面板）。
      if (this.pickerLayer) {
        this.closePicker();
        return;
      }
      this.close();
    };
    document.addEventListener("keydown", this.esc, true);
    this.mountShell();
    this.render();
    void this.reload();
  }

  private mountShell(): void {
    const back = markSurface(el("div", "jc-back"), "window");
    const shell = el("section", "jc-console");
    shell.setAttribute("role", "dialog");
    shell.setAttribute("aria-modal", "true");
    back.append(shell);
    attachWindowGeom("jira", { back, panel: shell, min: [560, 420] });
    this.root = back;
    this.shell = shell;
    // 挂 `#app` 里，不挂 `document.body`：外观「字号」是 `#app { zoom: var(--ui-scale) }`，
    // 挂 body 上的弹层不跟它缩（与 notesheet / scratch 同一条理由）。
    mountOverlay(back);
  }

  close(): void {
    this.closeHandoff();
    this.closePicker();
    if (this.esc) document.removeEventListener("keydown", this.esc, true);
    this.esc = null;
    this.seq += 1;
    this.searchSeq += 1;
    this.metaSeq += 1;
    window.clearTimeout(this.userTimer);
    retireOverlay(this.root);
    this.root = null;
    this.shell = null;
    this.pane = null;
    this.host.onClose?.();
    this.renderedSection = null;
    this.resultsBox = null;
    this.personBox = null;
    this.personInput = null;
    this.personPop = null;
    const back = this.lastFocus;
    this.lastFocus = null;
    back?.focus();
  }

  /** 语言切了：整块重画；表单值在 `this.form` 里，列表在 `this.state` 里，不会丢也不重新请求。 */
  refreshLang(): void {
    if (this.root) this.render();
  }

  // -------------------------------------------------------------- 状态流转

  private async reload(): Promise<void> {
    const seq = ++this.seq;
    try {
      const config = await api.jiraConfig();
      if (seq !== this.seq || !this.root) return;
      this.config = config;
      if (!config.configured) {
        this.form = {
          siteUrl: config.siteUrl || this.form.siteUrl,
          email: config.email || this.form.email,
          apiKey: "",
        };
        this.state = { kind: "form", note: "", bad: false };
        this.render();
        this.focusFirst();
        return;
      }
      await this.loadAttachRoot();
      await this.loadMe(seq);
    } catch (err) {
      if (seq !== this.seq) return;
      this.showError(err, true);
    }
  }

  private async loadMe(seq = this.seq): Promise<void> {
    try {
      const me = await api.jiraMe();
      if (seq !== this.seq || !this.root) return;
      this.state = this.listsPending(me, this.config?.keyMask ?? "");
    } catch (err) {
      if (seq !== this.seq) return;
      this.showError(err, true);
      return;
    }
    this.render();
    await this.loadLists(seq, false);
  }

  /** 刚进 ready 态时列表还不知道：先占位（不抽动布局），再由 `loadLists` 填上。 */
  private listsPending(me: JiraMe, mask: string): PanelState {
    return {
      kind: "ready",
      me,
      mask,
      siteUrl: this.config?.siteUrl ?? this.form.siteUrl.trim(),
      issues: { kind: "loading" },
      projects: { kind: "loading" },
      refreshing: false,
      refreshNote: "",
      readonly: this.config?.readonly === true,
    };
  }

  private showError(err: unknown, retry: boolean): void {
    this.state = { kind: "error", text: errText(err), code: codeOf(err), retry };
    this.render();
  }

  /** 401 之后「去改 token」：站点 / 邮箱留着，token 重新填。 */
  private showForm(note = "", bad = false): void {
    const config = this.config;
    this.form = { siteUrl: config?.siteUrl || this.form.siteUrl, email: config?.email || this.form.email, apiKey: "" };
    this.state = { kind: "form", note, bad };
    this.render();
    this.focusFirst();
  }

  private async save(): Promise<void> {
    if (this.saving) return;
    const problem = siteUrlProblem(this.form.siteUrl);
    if (problem) {
      this.state = { kind: "form", note: problem, bad: true };
      this.render();
      this.focusFirst();
      return;
    }
    if (!this.form.email.trim()) {
      this.state = { kind: "form", note: tr("请填 Jira 账号邮箱"), bad: true };
      this.render();
      return;
    }
    if (!this.form.apiKey.trim()) {
      this.state = { kind: "form", note: tr("请填 API token"), bad: true };
      this.render();
      return;
    }

    this.saving = true;
    this.state = { kind: "form", note: tr("正在让 Jira 验证这组凭据…"), bad: false };
    this.render();
    let waitLists = false;
    try {
      const out = await api.jiraSave({
        siteUrl: this.form.siteUrl.trim(),
        email: this.form.email.trim(),
        apiKey: this.form.apiKey.trim(),
      });
      if (!this.root) return;
      const mask = keyMask(this.form.apiKey);
      this.config = {
        configured: true,
        siteUrl: this.form.siteUrl.trim(),
        email: this.form.email.trim(),
        keyMask: mask,
        readonly: this.config?.readonly === true,
      };
      this.details.clear();
      await this.loadAttachRoot();
      this.state = this.listsPending(out.me, mask);
      waitLists = true;
      // 验证过就把它从输入框里抹掉：留在页面上没有用，只会多一处能截到图的地方。
      this.form.apiKey = "";
    } catch (err) {
      if (!this.root) return;
      this.state = { kind: "form", note: errText(err), bad: true };
    } finally {
      this.saving = false;
    }
    this.render();
    if (waitLists) void this.loadLists(this.seq, false);
  }

  private async disconnect(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.render();
    try {
      await api.jiraClear();
      if (!this.root) return;
      this.config = null;
      this.details.clear();
      this.form = { siteUrl: DEFAULT_SITE_URL, email: "", apiKey: "" };
      this.state = { kind: "form", note: tr("已退出连接"), bad: false };
    } catch (err) {
      if (!this.root) return;
      this.state = { kind: "error", text: errText(err), code: codeOf(err), retry: true };
    } finally {
      this.saving = false;
    }
    this.render();
    this.focusFirst();
  }

  private focusFirst(): void {
    this.root?.querySelector<HTMLInputElement>(".jira-form input")?.focus();
  }

  // -------------------------------------------------------------- 渲染

  private render(): void {
    if (this.renderedSection && this.pane) this.scrollBySection.set(this.renderedSection, this.pane.scrollTop);
    // 这一轮重画会换掉搜索页的全部引用；先清空，免得后续请求把结果写进已经离开文档的节点。
    this.resultsBox = null;
    this.metaNote = null;
    this.personBox = null;
    this.personInput = null;
    this.personPop = null;
    this.personHint = null;
    this.searchBtn = null;
    this.fields = { relations: [] };
    if (this.state.kind === "ready") this.siteUrl = this.state.siteUrl;

    const back = this.shell;
    if (!back) return;
    back.setAttribute("aria-label", tr("Jira"));

    const head = el("header", "jc-head");
    const main = el("div", "jc-head__main");
    main.append(el("div", "jc-eyebrow", "Jira"));
    main.append(el("h2", "jc-title", this.headerTitle()));
    main.append(el("div", "jc-sub", this.headerSub()));
    const badges = el("div", "jc-badges");
    for (const badge of this.headerBadges()) {
      badges.append(el("span", badge.tone ? `jc-badge jc-badge--${badge.tone}` : "jc-badge", badge.text));
    }
    main.append(badges);

    const actions = el("div", "jc-head__actions");
    const refresh = el("button", "btn ghost", tr("刷新")) as HTMLButtonElement;
    refresh.type = "button";
    refresh.disabled =
      this.state.kind === "loading" ||
      (this.state.kind === "ready" && (this.state.refreshing || this.state.issues.kind === "loading"));
    refresh.onclick = () => void this.refreshAll();
    const close = el("button", "btn ghost jc-close", tr("关闭")) as HTMLButtonElement;
    close.type = "button";
    close.onclick = () => this.close();
    actions.append(refresh, close);
    head.append(main, actions);

    const banners = el("div", "jc-banners");
    for (const row of this.bannerRows()) {
      const line = el("div", `jc-banner jc-banner--${row.tone}`);
      line.append(el("span", "jc-banner__text", row.text));
      if (row.action) {
        const go = el("button", "btn ghost jc-banner__action", row.action.label) as HTMLButtonElement;
        go.type = "button";
        go.onclick = () => row.action?.run();
        line.append(go);
      }
      const x = el("button", "jc-banner__close", "×") as HTMLButtonElement;
      x.type = "button";
      x.title = tr("关闭提示");
      x.setAttribute("aria-label", tr("关闭提示"));
      x.onclick = () => {
        this.dismissed.add(row.id);
        this.render();
      };
      line.append(x);
      banners.append(line);
    }

    const body = el("div", "jc-main");
    const nav = el("nav", "jc-nav");
    nav.setAttribute("aria-label", tr("Jira 分区"));
    const active = this.activeSection();
    for (const item of this.navItems()) {
      const on = item.id === active;
      const btn = el("button", `jc-nav__item${on ? " on" : ""}`) as HTMLButtonElement;
      btn.type = "button";
      if (on) btn.setAttribute("aria-current", "page");
      btn.onclick = () => this.select(item.id);
      btn.append(el("span", "jc-nav__label", item.label));
      if (item.count) btn.append(el("span", "jc-nav__count", item.count));
      nav.append(btn);
    }
    const pane = el("div", "jc-pane");
    pane.append(this.paneEl(this.state));
    body.append(nav, pane);

    back.replaceChildren(head, banners, body, this.footEl());
    this.pane = pane;
    this.renderedSection = active;
    pane.scrollTop = this.scrollBySection.get(active) ?? 0;
  }

  private formEl(state: { note: string; bad: boolean }): HTMLElement {
    const box = el("div", "jira-form");

    const site = el("input", "jira-input") as HTMLInputElement;
    site.type = "url";
    site.value = this.form.siteUrl;
    site.placeholder = "https://acme.atlassian.net";
    site.autocomplete = "off";
    site.spellcheck = false;
    const siteHint = el("div", "jira-hint", "");
    site.oninput = () => {
      this.form.siteUrl = site.value;
      const problem = site.value.trim() ? siteUrlProblem(site.value) : null;
      siteHint.textContent = problem ?? "";
      siteHint.classList.toggle("bad", problem !== null);
    };
    if (this.form.siteUrl.trim()) {
      const problem = siteUrlProblem(this.form.siteUrl);
      siteHint.textContent = problem ?? "";
      siteHint.classList.toggle("bad", problem !== null);
    }

    const email = el("input", "jira-input") as HTMLInputElement;
    email.type = "email";
    email.value = this.form.email;
    email.placeholder = "you@acme.com";
    email.autocomplete = "off";
    email.spellcheck = false;
    email.oninput = () => {
      this.form.email = email.value;
    };

    const token = el("input", "jira-input") as HTMLInputElement;
    token.type = "password";
    token.value = this.form.apiKey;
    token.placeholder = "ATATT…";
    // 不能用 "off"：Chrome / Edge 对密码框无视它，会把浏览器存过的密码自动填进来，看着像 token 被预填了。
    token.autocomplete = "new-password";
    token.spellcheck = false;
    token.oninput = () => {
      this.form.apiKey = token.value;
    };

    box.append(this.field(tr("Jira 站点"), site, siteHint));
    box.append(this.field(tr("邮箱"), email));
    box.append(this.field(tr("API token"), token));

    const help = el("div", "jira-help");
    const link = el("a", "jira-link", tr("去 Atlassian 建 API token"));
    link.href = "https://id.atlassian.com/manage-profile/security/api-tokens";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    help.append(link);
    box.append(help);

    if (state.note) box.append(el("div", state.bad ? "jira-note bad" : "jira-note", state.note));

    const actions = el("div", "jira-actions");
    const save = el("button", "btn primary", this.saving ? tr("验证中…") : tr("保存并验证"));
    save.disabled = this.saving;
    save.onclick = () => void this.save();
    actions.append(save);
    box.append(actions);
    return box;
  }

  private field(label: string, input: HTMLInputElement, hint?: HTMLElement): HTMLElement {
    const wrap = el("div", "jira-field");
    const id = `jira-${label.replace(/\s+/g, "-")}`;
    const text = el("label", "jira-label", label);
    text.htmlFor = id;
    input.id = id;
    wrap.append(text, input);
    if (hint) wrap.append(hint);
    return wrap;
  }

  // -------------------------------------------------------------- 我的未完成 / 可访问项目

  /** 并行拉两段列表；没到货时保持占位。「刷新」失败不动旧列表，只多一行错误。 */
  private async loadLists(seq: number, refresh: boolean): Promise<void> {
    // 「@我的」跟着列表一起拉：左栏角标要它；「我回复过的」等切到那一段再拉。
    void this.loadRecent("mentions", refresh);
    if (refresh && this.recent.replied.phase !== "idle") void this.loadRecent("replied", true);
    const [issues, projects] = await Promise.allSettled([api.jiraIssues(refresh), api.jiraProjects(refresh)]);
    if (seq !== this.seq || !this.root || this.state.kind !== "ready") return;
    const prev = this.state;

    let nextIssues: ListState<JiraIssue>;
    let note = "";
    if (issues.status === "fulfilled") {
      nextIssues = { kind: "ready", items: issues.value.issues };
    } else {
      const code = codeOf(issues.reason);
      if (refresh && !isAuthCode(code) && prev.issues.kind === "ready") {
        // 强制刷新失败时不把已经读到的列表清掉，只提示这次没取到新的。
        nextIssues = prev.issues;
        note = tr("刷新失败：{p1}", { p1: errText(issues.reason) });
      } else {
        nextIssues = { kind: "error", text: errText(issues.reason), code };
      }
    }

    const nextProjects: ListState<JiraProject> =
      projects.status === "fulfilled"
        ? { kind: "ready", items: projects.value.projects }
        : { kind: "error", text: errText(projects.reason), code: codeOf(projects.reason) };

    this.state = { ...prev, issues: nextIssues, projects: nextProjects, refreshing: false, refreshNote: note };
    this.render();
  }

  private async refreshLists(): Promise<void> {
    if (this.state.kind !== "ready" || this.state.refreshing) return;
    this.state = { ...this.state, refreshing: true, refreshNote: "" };
    this.render();
    await this.loadLists(this.seq, true);
  }

  /** 左导航：三页；未连接时只有「连接」这一页（那会儿别的页都没有数据可看）。 */
  private navItems(): { id: string; label: string; count: string }[] {
    if (this.state.kind !== "ready") return [{ id: "connect", label: tr("连接"), count: "" }];
    const issues = this.state.issues;
    return [
      { id: "issues", label: tr("我的未完成"), count: issues.kind === "ready" ? String(issues.items.length) : "" },
      { id: "recent", label: tr("最近消息"), count: this.recentUnread() ? `@${this.recentUnread()}` : "" },
      { id: "search", label: tr("搜索"), count: "" },
      { id: "account", label: tr("账号与附件"), count: "" },
    ];
  }

  private activeSection(): string {
    return this.state.kind === "ready" ? this.section : "connect";
  }

  /** 站点域名当标题（决策：标题 = 站点域名，副行 = 登录邮箱）。 */
  private siteHost(): string {
    const raw = this.state.kind === "ready" ? this.state.siteUrl : this.config?.siteUrl || this.form.siteUrl;
    try {
      return new URL(raw.trim()).host;
    } catch {
      return "";
    }
  }

  private headerTitle(): string {
    if (this.state.kind !== "ready") return tr("连接 Jira");
    return this.siteHost() || "Jira";
  }

  private headerSub(): string {
    if (this.state.kind === "ready") return this.state.me.email || tr("已连接");
    if (this.state.kind === "form") return this.state.note || tr("填站点、邮箱与 API token 就能连上");
    if (this.state.kind === "error") return this.state.text;
    return tr("正在问桥…");
  }

  private headerBadges(): { text: string; tone?: "warn" }[] {
    const out: { text: string; tone?: "warn" }[] = [];
    if (this.state.kind === "ready") {
      const me = this.state.me;
      out.push({ text: me.displayName || me.email || tr("已连接") });
      if (this.state.issues.kind === "ready") {
        out.push({ text: tr("{p1} 条未完成", { p1: this.state.issues.items.length }) });
      } else if (this.state.issues.kind === "error" && isAuthCode(this.state.issues.code)) {
        out.push({ text: tr("凭据失效"), tone: "warn" });
      }
      if (this.state.readonly) out.push({ text: tr("公网只读"), tone: "warn" });
      if (this.state.mask) out.push({ text: this.state.mask });
    } else if (this.state.kind === "form") {
      out.push({ text: tr("未连接") });
    } else if (this.state.kind === "error") {
      out.push({ text: tr("出错"), tone: "warn" });
    }
    return out;
  }

  /** 横幅：刷新失败、凭据失效、关注者降级。每条都能单独关掉（重开面板时清空）。 */
  private bannerRows(): {
    id: string;
    tone: "warn" | "bad";
    text: string;
    action?: { label: string; run: () => void };
  }[] {
    const out: { id: string; tone: "warn" | "bad"; text: string; action?: { label: string; run: () => void } }[] = [];
    if (this.state.kind === "ready") {
      if (this.state.refreshNote) out.push({ id: "refresh", tone: "warn", text: this.state.refreshNote });
      const issues = this.state.issues;
      if (this.state.readonly) {
        out.push({
          id: "readonly",
          tone: "warn",
          text: tr("公网访问只能看：改连接、换附件目录要回本机。"),
        });
      }
      if (issues.kind === "error" && isAuthCode(issues.code)) {
        out.push({
          id: "auth",
          tone: "bad",
          text: tr("凭据失效，改一下 token 再试"),
          action: { label: tr("去改 token"), run: () => this.showForm(tr("重新填一次 token"), true) },
        });
      }
    }
    if (this.searchDegraded) {
      out.push({ id: "degraded", tone: "warn", text: tr("关注者权限不足，本次只查了经办人和报告人。") });
    }
    return out.filter((row) => !this.dismissed.has(row.id));
  }

  private paneEl(state: PanelState): HTMLElement {
    if (state.kind === "loading") return el("div", "jira-loading", tr("正在问桥…"));
    if (state.kind === "form") return this.formEl(state);
    if (state.kind === "error") return this.errorEl(state);
    if (this.section === "search") return this.searchEl(state);
    if (this.section === "recent") return this.recentEl(state);
    if (this.section === "account") return this.accountEl(state);
    return this.issuesEl(state);
  }

  /** 顶部「刷新」：已连接就重拉两段列表，未连接就重新问一次桥。 */
  private async refreshAll(): Promise<void> {
    if (this.state.kind === "ready") {
      await this.refreshLists();
      return;
    }
    this.state = { kind: "loading" };
    this.render();
    await this.reload();
  }

  /** 切页：重画一次（数据都在字段里）；首次进搜索页顺带拉选项、跑一次。 */
  private select(id: string): void {
    if (this.state.kind !== "ready") return;
    if (id !== "issues" && id !== "recent" && id !== "search" && id !== "account") return;
    if (this.section === id) return;
    this.section = id;
    if (id === "recent") this.onEnterRecent();
    this.render();
    if (id === "search") this.onEnterSearch();
  }

  /** 「账号与附件」：账号卡、时区 / token / 附件目录、可访问项目、退出连接。 */
  private accountEl(state: ReadyState): HTMLElement {
    const me = state.me;
    const box = el("div", "jira-profile");
    const card = el("div", "jira-card");

    const who = el("div", "jira-who");
    who.append(el("div", "jira-name", me.displayName || tr("（没有名字）")));
    if (me.email) who.append(el("div", "jira-mail", me.email));

    const initial = (me.displayName.trim() || me.email.trim() || "?").slice(0, 1).toUpperCase();
    const avatar = el("img", "jira-avatar") as HTMLImageElement;
    avatar.alt = "";
    avatar.src = "/api/jira/me/avatar";
    // 取不到就安静地退回首字母 —— 破图比没有头像更难看。
    avatar.onerror = () => avatar.replaceWith(el("span", "jira-avatar jira-avatar-fallback", initial));
    card.append(avatar, who);
    box.append(card);

    const rows = el("div", "jira-rows");
    rows.append(this.row(tr("时区"), me.timezone || "—"));
    rows.append(this.row(tr("API token"), state.mask || "—"));
    rows.append(this.attachRootRow());
    box.append(rows);

    const projects = this.projectsEl(state);
    if (projects) box.append(projects);

    const actions = el("div", "jira-actions");
    const out = el("button", "btn ghost jira-disconnect", tr("退出连接"));
    out.disabled = this.saving;
    out.onclick = () => void this.disconnect();
    actions.append(out);
    box.append(actions);
    return box;
  }

  /** 首次切到搜索：拉选项；有保存的条件就回填并自动跑一次（空条件也跑，给个「什么都能看到」的起点）。 */
  private onEnterSearch(): void {
    void this.loadMeta();
    if (this.searchAutoRan) return;
    this.searchAutoRan = true;
    this.fillSearchForm();
    void this.runSearch();
  }

  private searchEl(state: ReadyState): HTMLElement {
    this.projectOptions = state.projects.kind === "ready" ? state.projects.items : [];
    const box = el("div", "jira-search");
    const intro = el("div", "jira-search-intro");
    intro.append(
      el("div", "jira-section-title", tr("搜索工单")),
      el("div", "jira-search-hint", tr("按条件查这个站点里你能看到的工单，不限经办人。")),
    );

    const form = el("form", "jira-search-form") as HTMLFormElement;
    form.onsubmit = (ev) => {
      ev.preventDefault();
      void this.runSearch();
    };

    const grid = el("div", "jira-search-grid");
    grid.append(
      this.searchInput("key", tr("工单号")),
      this.searchInput("title", tr("标题关键字")),
      this.searchInput("text", tr("全文本")),
      this.searchSelectField("project", tr("项目")),
      this.searchSelectField("category", tr("状态类别")),
      this.searchSelectField("status", tr("具体状态")),
      this.searchSelectField("type", tr("类型")),
      this.searchSelectField("priority", tr("优先级")),
      this.searchSelectField("sort", tr("排序")),
      this.searchSelectField("order", tr("方向")),
    );

    const people = el("div", "jira-search-people");
    people.append(this.personField(), this.relationsField());
    grid.append(people);

    const toggles = el("div", "jira-search-toggles");
    toggles.append(this.checkField("unassigned", tr("未分配")), this.checkField("resolved", tr("含已解决")));
    grid.append(toggles);

    const actions = el("div", "jira-search-actions");
    const submit = el("button", "btn primary", tr("搜索")) as HTMLButtonElement;
    submit.type = "submit";
    this.searchBtn = submit;
    submit.disabled = this.searchKind === "loading";
    const clear = el("button", "btn ghost", tr("清空条件")) as HTMLButtonElement;
    clear.type = "button";
    clear.onclick = () => this.clearSearch();
    this.metaNote = el("div", "jira-search-note");
    actions.append(submit, clear, this.metaNote);
    grid.append(actions);
    form.append(grid);

    this.resultsBox = el("div", "jira-search-results");
    box.append(intro, form, this.resultsBox);
    this.paintMetaOptions();
    this.paintPerson();
    this.syncSearchControls();
    this.paintResults();
    return box;
  }

  private searchInput(key: "key" | "title" | "text", label: string): HTMLElement {
    // 工单号与标题各占两格（第一行刚好四格）；全文本占一格，剩下的下拉正好排成两行。
    const wrap = el("div", key === "text" ? "jira-search-field" : "jira-search-field span-2");
    const id = `jira-search-${key}`;
    const lab = el("label", "jira-label", label);
    lab.htmlFor = id;
    const input = el("input", "jira-input") as HTMLInputElement;
    input.id = id;
    input.placeholder = key === "key" ? tr("CASPH30BUG-123，或只写 1235") : tr("输入关键字");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.value = this.search[key];
    input.oninput = () => {
      this.search[key] = input.value;
    };
    this.fields[key] = input;
    wrap.append(lab, input);
    // 工单号怎么看：形状判定在桥里（D241），这里只把规则写给人看。
    if (key === "key") {
      wrap.append(el("div", "jira-search-hint", tr("完整工单号精确查；多个用逗号分开；半截号按号段前缀匹配。")));
    }
    return wrap;
  }

  private searchSelectField(
    key: "project" | "category" | "status" | "type" | "priority" | "sort" | "order",
    label: string,
  ): HTMLElement {
    const wrap = el("div", "jira-search-field");
    const id = `jira-search-${key}`;
    const lab = el("label", "jira-label", label);
    lab.htmlFor = id;
    const sel = el("select", "jira-input jira-select") as HTMLSelectElement;
    sel.id = id;
    sel.onchange = () => this.onSearchSelect(key, sel);
    this.fields[key] = sel;
    wrap.append(lab, sel);
    return wrap;
  }

  private onSearchSelect(
    key: "project" | "category" | "status" | "type" | "priority" | "sort" | "order",
    sel: HTMLSelectElement,
  ): void {
    if (key === "project") {
      this.search.project = sel.value;
      this.search.status = "";
      this.search.statusCategory = "";
      this.meta = null;
      this.metaProject = "";
      this.metaError = "";
      void this.loadMeta();
      return;
    }
    if (key === "category") this.search.statusCategory = sel.value as SearchState["statusCategory"];
    else if (key === "status") this.search.status = sel.value;
    else if (key === "type") this.search.type = sel.value;
    else if (key === "priority") this.search.priority = sel.value;
    else if (key === "sort") this.search.sort = sel.value as SearchSort;
    else if (key === "order") this.search.order = sel.value as SearchState["order"];
  }

  private personField(): HTMLElement {
    const wrap = el("div", "jira-search-field");
    const id = "jira-search-person";
    const lab = el("label", "jira-label", tr("人员"));
    lab.htmlFor = id;
    const box = el("div", "jira-person");
    const input = el("input", "jira-input jira-person-input") as HTMLInputElement;
    input.id = id;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.oninput = () => {
      // 一旦开始改字，之前选定的人就不算数了：留下旧 accountId 会和输入框里的名字打架。
      if (this.search.person) this.search.person = null;
      this.search.personText = input.value;
      this.paintPerson();
      this.scheduleUsers(input.value);
    };
    input.onfocus = () => {
      if (input.value.trim().length >= 2) this.scheduleUsers(input.value);
    };
    input.onblur = () => {
      window.setTimeout(() => this.closeUserPop(), 120);
    };
    input.onkeydown = (ev) => {
      if (ev.key === "Escape" && this.userOpen) {
        ev.preventDefault();
        this.closeUserPop();
        return;
      }
      if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && this.userOpen && this.users.length) {
        ev.preventDefault();
        const step = ev.key === "ArrowDown" ? 1 : -1;
        this.userActive = (this.userActive + step + this.users.length) % this.users.length;
        this.paintUserPop();
        return;
      }
      if (ev.key === "Enter" && this.userOpen && this.userActive >= 0) {
        const user = this.users[this.userActive];
        if (user) {
          ev.preventDefault();
          this.selectUser(user);
        }
        return;
      }
      if (ev.key === "Tab") this.closeUserPop();
    };
    this.personInput = input;

    const pop = markSurface(el("div", "jira-user-pop"), "menu");
    pop.hidden = true;
    this.personPop = pop;
    box.append(input, pop);
    const hint = el("div", "jira-person-hint");
    hint.setAttribute("aria-live", "polite");
    this.personHint = hint;
    this.personBox = box;
    wrap.append(lab, box, hint);
    return wrap;
  }

  private relationsField(): HTMLElement {
    const wrap = el("div", "jira-search-field");
    wrap.append(el("div", "jira-label", tr("关系")));
    const row = el("div", "jira-checks");
    this.fields.relations = [];
    for (const rel of SEARCH_RELATIONS) {
      const label = el("label", "jira-check");
      const cb = el("input") as HTMLInputElement;
      cb.type = "checkbox";
      cb.value = rel;
      cb.checked = this.search.relations.includes(rel);
      cb.onchange = () => {
        if (cb.checked) {
          if (!this.search.relations.includes(rel)) this.search.relations.push(rel);
        } else {
          const hasPerson = Boolean(this.search.person) || Boolean(this.search.personText.trim());
          // 按人查时至少留一个关系，否则「填了人却什么都没过滤」比报错更难懂。
          if (hasPerson && this.search.relations.length <= 1) {
            cb.checked = true;
            return;
          }
          this.search.relations = this.search.relations.filter((r) => r !== rel);
        }
      };
      label.append(cb, el("span", "", relationName(rel)));
      row.append(label);
      this.fields.relations.push(cb);
    }
    wrap.append(row);
    return wrap;
  }

  private checkField(key: "unassigned" | "resolved", label: string): HTMLElement {
    const wrap = el("label", "jira-check");
    const cb = el("input") as HTMLInputElement;
    cb.type = "checkbox";
    cb.checked = key === "unassigned" ? this.search.unassigned : this.search.includeResolved;
    cb.onchange = () => {
      if (key === "unassigned") {
        this.search.unassigned = cb.checked;
        if (cb.checked) this.closeUserPop();
      } else {
        this.search.includeResolved = cb.checked;
      }
      this.syncSearchControls();
      this.paintPerson();
    };
    this.fields[key] = cb;
    wrap.append(cb, el("span", "", label));
    return wrap;
  }

  private scheduleUsers(raw: string): void {
    window.clearTimeout(this.userTimer);
    const q = raw.trim();
    // 取消上一轮：请求序号一变，在途的响应就不许再画进来。
    this.userSeq += 1;
    if (this.usersUnavailable || q.length < 2) {
      this.users = [];
      this.closeUserPop();
      return;
    }
    this.userTimer = window.setTimeout(() => void this.loadUsers(q), 250);
  }

  private async loadUsers(raw: string): Promise<void> {
    const q = raw.trim();
    if (q.length < 2) return;
    const seq = ++this.userSeq;
    this.usersLoading = true;
    this.usersError = "";
    this.userOpen = true;
    this.userActive = -1;
    this.paintUserPop();
    try {
      const res = await api.jiraUsers(q);
      if (seq !== this.userSeq || !this.root) return;
      this.users = res.users;
      if (res.unavailable === true) {
        // 用户搜索没权限：后面的输入都按自由文本走，不要再每敲一个字打一次 403。
        this.usersUnavailable = true;
        this.users = [];
        this.search.person = null;
        this.userOpen = false;
      } else {
        this.usersUnavailable = false;
      }
    } catch (err) {
      if (seq !== this.userSeq || !this.root) return;
      this.usersError = errText(err);
    } finally {
      if (seq === this.userSeq) this.usersLoading = false;
    }
    if (seq !== this.userSeq || !this.root) return;
    this.userActive = this.users.length ? 0 : -1;
    this.paintUserPop();
    this.paintPerson();
  }

  private selectUser(user: JiraUserOption): void {
    this.search.person = {
      accountId: user.accountId,
      displayName: user.displayName || user.emailAddress || user.accountId,
    };
    this.search.personText = "";
    this.userOpen = false;
    this.users = [];
    this.usersError = "";
    if (this.personInput) this.personInput.value = "";
    this.paintPerson();
    this.paintUserPop();
    this.personInput?.focus();
  }

  private closeUserPop(): void {
    this.userOpen = false;
    this.userActive = -1;
    this.paintUserPop();
  }

  private paintPerson(): void {
    const box = this.personBox;
    const input = this.personInput;
    if (!box || !input) return;
    box.querySelector(".jira-person-chip")?.remove();
    input.placeholder = this.usersUnavailable ? tr("邮箱或 accountId") : tr("姓名或邮箱");
    if (this.search.person) {
      const chip = el("div", "jira-person-chip");
      chip.append(el("span", "jira-person-name", this.search.person.displayName));
      chip.title = this.search.person.accountId;
      const clear = el("button", "jira-person-x", "×") as HTMLButtonElement;
      clear.type = "button";
      clear.title = tr("清除");
      clear.setAttribute("aria-label", tr("清除"));
      clear.onclick = () => {
        this.search.person = null;
        this.search.personText = "";
        this.users = [];
        this.closeUserPop();
        this.paintPerson();
        this.personInput?.focus();
      };
      chip.append(clear);
      box.insertBefore(chip, input);
      input.value = "";
    }
    if (this.personHint) {
      let hint = "";
      if (this.search.unassigned) hint = tr("未分配时不会按人员过滤。");
      else if (this.usersUnavailable) hint = tr("用户搜索不可用，可手输邮箱或 accountId");
      else if (this.search.person) hint = tr("已选定一个人，按此过滤；点 × 可清除。");
      this.personHint.textContent = hint;
      this.personHint.classList.toggle("bad", this.usersUnavailable);
    }
  }

  private paintUserPop(): void {
    const pop = this.personPop;
    if (!pop) return;
    pop.replaceChildren();
    pop.hidden = !this.userOpen;
    this.personInput?.setAttribute("aria-expanded", this.userOpen ? "true" : "false");
    if (!this.userOpen) {
      this.personInput?.removeAttribute("aria-activedescendant");
      return;
    }
    if (this.usersLoading) {
      pop.append(el("div", "jira-user-note", tr("正在搜索…")));
      return;
    }
    if (this.usersUnavailable) {
      pop.append(el("div", "jira-user-note", tr("用户搜索不可用，可手输邮箱或 accountId")));
      return;
    }
    if (this.usersError) {
      pop.append(el("div", "jira-user-note bad", this.usersError));
      return;
    }
    if (!this.users.length) {
      pop.append(el("div", "jira-user-note", tr("未找到匹配的人")));
      return;
    }
    this.users.forEach((user, i) => {
      const row = el("div", "jira-user-opt", user.displayName || user.emailAddress || user.accountId);
      row.setAttribute("role", "option");
      row.id = `jira-user-opt-${i}`;
      row.classList.toggle("on", i === this.userActive);
      row.setAttribute("aria-selected", i === this.userActive ? "true" : "false");
      if (user.emailAddress && user.emailAddress !== user.displayName) {
        row.append(el("span", "jira-user-mail", user.emailAddress));
      }
      // mousedown 阻止默认，别让输入框先 blur 把下拉关掉再轮到 click。
      row.onmousedown = (ev) => {
        ev.preventDefault();
        this.selectUser(user);
      };
      pop.append(row);
    });
    if (this.userActive >= 0)
      this.personInput?.setAttribute("aria-activedescendant", `jira-user-opt-${this.userActive}`);
    else this.personInput?.removeAttribute("aria-activedescendant");
  }

  private async loadMeta(): Promise<void> {
    if (!this.root) return;
    const project = this.search.project;
    // 同一项目已经有结果就不重复问；换项目 / 强制刷新才重来。
    if (this.meta && this.metaProject === project && !this.metaError) return;
    const seq = ++this.metaSeq;
    this.metaLoading = true;
    this.metaError = "";
    this.paintMetaOptions();
    try {
      const meta = await api.jiraSearchMeta(project || undefined);
      if (seq !== this.metaSeq || !this.root) return;
      this.meta = meta;
      this.metaProject = project;
    } catch (err) {
      if (seq !== this.metaSeq || !this.root) return;
      this.metaError = errText(err);
      this.meta = null;
    } finally {
      if (seq === this.metaSeq) this.metaLoading = false;
    }
    if (seq !== this.metaSeq || !this.root) return;
    this.paintMetaOptions();
    this.syncSearchControls();
    this.paintResults();
  }

  private paintMetaOptions(): void {
    const f = this.fields;
    if (f.project) {
      const keep = this.search.project;
      const options = [option("", tr("全部项目"))];
      for (const p of this.projectOptions) options.push(option(p.key, p.name ? `${p.key} · ${p.name}` : p.key));
      // 上次存的项目可能不在这页（桥只取前 20 个）：保留成一项，别静默改成「全部项目」。
      if (keep && !this.projectOptions.some((p) => p.key === keep)) options.push(option(keep, keep));
      f.project.replaceChildren(...options);
      f.project.value = keep;
    }
    if (f.category) {
      f.category.replaceChildren(
        option("", tr("全部类别")),
        ...STATUS_CATEGORY_KEYS.map((k) => option(k, categoryName(k))),
      );
      f.category.value = this.search.statusCategory;
    }
    if (f.type) {
      const keep = this.search.type;
      const options = [option("", tr("全部类型"))];
      for (const t of this.meta?.types ?? []) options.push(option(t.name, t.name));
      if (keep && !options.some((o) => o.value === keep)) options.push(option(keep, keep));
      f.type.replaceChildren(...options);
      f.type.value = keep;
    }
    if (f.priority) {
      const keep = this.search.priority;
      const options = [option("", tr("全部优先级"))];
      for (const p of this.meta?.priorities ?? []) options.push(option(p.name, p.name));
      if (keep && !options.some((o) => o.value === keep)) options.push(option(keep, keep));
      f.priority.replaceChildren(...options);
      f.priority.value = keep;
    }
    if (f.status) {
      const keep = this.search.status;
      f.status.replaceChildren();
      if (this.search.project) {
        f.status.disabled = this.metaLoading || (Boolean(this.metaError) && !(this.meta?.statuses ?? []).length);
        f.status.append(option("", tr("全部状态")));
        for (const s of this.meta?.statuses ?? []) f.status.append(option(s.name, s.name));
        if (keep && !(this.meta?.statuses ?? []).some((s) => s.name === keep)) f.status.append(option(keep, keep));
        f.status.value = keep;
      } else {
        f.status.append(option("", tr("先选项目")));
        f.status.disabled = true;
        f.status.value = "";
      }
    }
    if (f.sort) {
      f.sort.replaceChildren(...SEARCH_SORTS.map((s) => option(s, sortName(s))));
      f.sort.value = this.search.sort;
    }
    if (f.order) {
      f.order.replaceChildren(option("desc", tr("降序")), option("asc", tr("升序")));
      f.order.value = this.search.order;
    }
    if (this.metaNote) {
      let note = "";
      if (this.search.project && this.metaLoading) note = tr("正在读取选项…");
      else if (this.search.project && this.metaError) note = tr("选项读取失败：{p1}", { p1: this.metaError });
      else if (this.search.project && this.meta?.partial) note = tr("项目状态没取到，其他条件仍可用。");
      this.metaNote.textContent = note;
      this.metaNote.classList.toggle("bad", Boolean(this.search.project && this.metaError));
    }
  }

  private syncSearchControls(): void {
    if (this.fields.unassigned) this.fields.unassigned.checked = this.search.unassigned;
    if (this.fields.resolved) this.fields.resolved.checked = this.search.includeResolved;
    for (const cb of this.fields.relations) cb.disabled = this.search.unassigned;
    if (this.personInput) this.personInput.disabled = this.search.unassigned;
  }

  private fillSearchForm(): void {
    const f = this.fields;
    if (f.key) f.key.value = this.search.key;
    if (f.title) f.title.value = this.search.title;
    if (f.text) f.text.value = this.search.text;
    this.paintMetaOptions();
    if (f.category) f.category.value = this.search.statusCategory;
    if (f.status) f.status.value = this.search.status;
    if (f.type) f.type.value = this.search.type;
    if (f.priority) f.priority.value = this.search.priority;
    if (f.sort) f.sort.value = this.search.sort;
    if (f.order) f.order.value = this.search.order;
    for (const cb of f.relations) cb.checked = this.search.relations.includes(cb.value as SearchRelation);
    if (f.unassigned) f.unassigned.checked = this.search.unassigned;
    if (f.resolved) f.resolved.checked = this.search.includeResolved;
    if (this.personInput) this.personInput.value = this.search.person ? "" : this.search.personText;
    this.paintPerson();
    this.syncSearchControls();
  }

  private async runSearch(): Promise<void> {
    this.search = normalizeSearch(this.search);
    this.fillSearchForm();
    try {
      localStorage.setItem(SEARCH_STORAGE_KEY, serializeSearch(this.search));
    } catch {
      // 存储被禁：搜索照旧，只是下次不记得。
    }
    const seq = ++this.searchSeq;
    this.searchKind = "loading";
    this.searchErrorText = "";
    this.searchErrorCode = "";
    this.searchItems = [];
    this.searchNext = undefined;
    this.searchIsLast = true;
    this.searchLoadingMore = false;
    this.searchMoreError = "";
    this.searchFuzzy = null;
    if (this.searchBtn) this.searchBtn.disabled = true;
    this.paintResults();
    try {
      const res = await api.jiraSearch(searchQuery(this.search).toString());
      if (seq !== this.searchSeq || !this.root) return;
      this.searchItems = res.issues;
      this.searchNext = res.nextPageToken;
      this.searchIsLast = res.isLast || !res.nextPageToken;
      this.searchDegraded = res.degraded?.watchers === true;
      this.searchFuzzy = res.fuzzy ?? null;
      this.searchKind = "ready";
    } catch (err) {
      if (seq !== this.searchSeq || !this.root) return;
      this.searchKind = "error";
      this.searchErrorText = errText(err);
      this.searchErrorCode = codeOf(err);
    }
    if (this.searchBtn) this.searchBtn.disabled = false;
    this.paintResults();
  }

  private async loadMore(): Promise<void> {
    if (this.searchLoadingMore || this.searchIsLast || !this.searchNext) return;
    const seq = this.searchSeq;
    this.searchLoadingMore = true;
    this.searchMoreError = "";
    this.paintResults();
    try {
      const params = searchQuery(this.search);
      params.set("nextPageToken", this.searchNext);
      const res = await api.jiraSearch(params.toString());
      if (seq !== this.searchSeq || !this.root) return;
      // 桥端是游标分页，理论上不重；去重仍按 key 兜一层，重复工单比少一页更刺眼。
      const merged = mergeSearchPage(this.searchItems, res.issues, seq, this.searchSeq);
      if (!merged) return;
      this.searchItems = merged;
      this.searchNext = res.nextPageToken;
      this.searchIsLast = res.isLast || !res.nextPageToken;
      this.searchDegraded = this.searchDegraded || res.degraded?.watchers === true;
    } catch (err) {
      if (seq !== this.searchSeq || !this.root) return;
      this.searchMoreError = errText(err);
    } finally {
      if (seq === this.searchSeq) this.searchLoadingMore = false;
    }
    if (seq === this.searchSeq && this.root) this.paintResults();
  }

  private clearSearch(): void {
    this.search = emptySearch();
    this.users = [];
    this.usersUnavailable = false;
    this.usersError = "";
    this.userOpen = false;
    this.fillSearchForm();
    void this.runSearch();
  }

  private paintResults(): void {
    const box = this.resultsBox;
    if (!box) return;
    box.replaceChildren();
    if (this.searchKind === "idle") return;
    if (this.searchKind === "loading") {
      box.append(el("div", "jira-loading", tr("正在查询…")));
      return;
    }
    if (this.searchKind === "error") {
      const err = el("div", "jira-error");
      err.append(el("div", "jira-error-text", this.searchErrorText));
      const actions = el("div", "jira-actions");
      if (isAuthCode(this.searchErrorCode)) {
        const fix = el("button", "btn primary", tr("去改 token"));
        fix.onclick = () => this.showForm(this.searchErrorText, true);
        actions.append(fix);
      } else {
        const again = el("button", "btn ghost", tr("重试"));
        again.onclick = () => void this.runSearch();
        actions.append(again);
      }
      err.append(actions);
      box.append(err);
      return;
    }
    if (this.searchDegraded) {
      box.append(el("div", "jira-note", tr("关注者权限不足，本次只查了经办人和报告人。")));
    }
    if (this.searchFuzzy?.fallback) {
      box.append(el("div", "jira-note", tr("没有这个工单号，下面是按号段模糊找到的")));
    }
    if (!this.searchItems.length) {
      const empty = el("div", "jira-empty");
      empty.append(
        el(
          "div",
          "jira-empty-text",
          this.searchFuzzy || this.search.key.trim() ? tr("没有匹配这个工单号的工单") : tr("没有符合条件的工单"),
        ),
      );
      const clear = el("button", "btn ghost", tr("清空条件"));
      clear.onclick = () => this.clearSearch();
      empty.append(clear);
      box.append(empty);
      return;
    }
    const list = el("div", "jira-results");
    for (const issue of this.searchItems) list.append(this.issueEl(this.siteUrl, issue, true));
    box.append(list);
    const foot = el("div", "jira-result-foot");
    if (this.searchMoreError) foot.append(el("span", "jira-hint bad", this.searchMoreError));
    if (this.searchIsLast) {
      foot.append(el("span", "jira-result-note", searchCountNote(this.searchItems.length, true)));
    } else {
      const more = el("button", "btn ghost jira-more", tr("加载更多")) as HTMLButtonElement;
      more.type = "button";
      more.disabled = this.searchLoadingMore;
      more.onclick = () => void this.loadMore();
      foot.append(more, el("span", "jira-result-note", searchCountNote(this.searchItems.length, false)));
    }
    box.append(foot);
  }

  // -------------------------------------------------------------- 最近消息（@我的 / 我回复过的）

  /** 拉一段；已有的条目在新数据到货前不动（D316）。刷新失败也不清旧列表。 */
  private async loadRecent(kind: RecentKind, refresh: boolean): Promise<void> {
    const seq = this.recentSeq;
    const list = this.recent[kind];
    this.recent[kind] = { ...list, phase: "loading" };
    if (this.section === "recent") this.render();
    try {
      const out = await api.jiraRecent(kind, refresh);
      if (seq !== this.recentSeq || !this.root) return;
      this.recent[kind] = { phase: "ready", items: out.items, skipped: out.skipped, text: "", code: "" };
      if (kind === "mentions" && this.section === "recent") this.markRecentSeen();
    } catch (err) {
      if (seq !== this.recentSeq || !this.root) return;
      this.recent[kind] = { ...this.recent[kind], phase: "error", text: errText(err), code: codeOf(err) };
    }
    this.render();
  }

  private recentStoreKey(): string | null {
    if (this.state.kind !== "ready") return null;
    return recentSeenKey(this.state.siteUrl, this.state.me.accountId || this.state.me.email);
  }

  private readRecentSeen(): number | null {
    const key = this.recentStoreKey();
    if (!key) return null;
    try {
      const raw = Number(localStorage.getItem(key));
      return Number.isFinite(raw) && raw > 0 ? raw : null;
    } catch {
      return null;
    }
  }

  /** 把「上次看到」记成现在；头一回打开（没有记录）也只记下，不点蓝点。 */
  private markRecentSeen(): void {
    const key = this.recentStoreKey();
    if (!key) return;
    try {
      localStorage.setItem(key, String(Date.now()));
    } catch {
      // 存不了就每次都当没看过：只是没有蓝点，不影响列表。
    }
  }

  /** 左栏角标：上次查看之后别人 @ 我的条数；正在看这一页时为 0。 */
  private recentUnread(): number {
    if (this.section === "recent") return 0;
    const seen = this.readRecentSeen();
    return this.recent.mentions.items.filter((x) => isUnread(x, seen)).length;
  }

  private onEnterRecent(): void {
    this.recentSeenBase = this.readRecentSeen();
    if (this.recent.mentions.phase === "ready") this.markRecentSeen();
    if (this.recentSeg === "replied" && this.recent.replied.phase === "idle") void this.loadRecent("replied", false);
  }

  private switchRecent(kind: RecentKind): void {
    if (this.recentSeg === kind) return;
    this.recentSeg = kind;
    this.render();
    if (this.recent[kind].phase === "idle") void this.loadRecent(kind, false);
  }

  private recentEl(state: ReadyState): HTMLElement {
    const box = el("div", "jira-recent");
    const bar = el("div", "jira-recent-bar");
    const seg = el("div", "jira-recent-seg");
    seg.setAttribute("role", "tablist");
    const tabs: [RecentKind, string][] = [
      ["mentions", tr("@我的")],
      ["replied", tr("我回复过的")],
    ];
    for (const [kind, label] of tabs) {
      const on = this.recentSeg === kind;
      const b = el("button", on ? "on" : "") as HTMLButtonElement;
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", on ? "true" : "false");
      b.dataset.kind = kind;
      b.append(el("span", "", label));
      const list = this.recent[kind];
      if (list.phase === "ready" || list.items.length) b.append(el("b", "", String(list.items.length)));
      b.onclick = () => this.switchRecent(kind);
      seg.append(b);
    }
    const list = this.recent[this.recentSeg];
    const refresh = el("button", "btn ghost jira-refresh", "↻") as HTMLButtonElement;
    refresh.type = "button";
    refresh.title = tr("刷新");
    refresh.setAttribute("aria-label", tr("刷新"));
    refresh.disabled = list.phase === "loading";
    refresh.onclick = () => void this.loadRecent(this.recentSeg, true);
    bar.append(seg, refresh);
    box.append(bar);
    box.append(
      el(
        "div",
        "jira-recent-hint",
        this.recentSeg === "mentions"
          ? tr("别人在评论里 @ 了你的工单，按那条评论的时间排序。")
          : tr("最近 90 天你发过评论的工单，按你最后一条评论的时间排序。"),
      ),
    );

    if (list.phase === "error" && isAuthCode(list.code)) {
      box.append(el("div", "jira-note bad", tr("凭据失效，改一下 token 再试")));
    } else if (list.phase === "error") {
      box.append(el("div", "jira-list-error", list.items.length ? tr("刷新失败：{p1}", { p1: list.text }) : list.text));
    }
    if (!list.items.length) {
      if (list.phase === "loading" || list.phase === "idle")
        box.append(el("div", "jira-list-placeholder", tr("正在读取…")));
      else if (list.phase === "ready")
        box.append(
          el(
            "div",
            "jira-empty",
            this.recentSeg === "mentions" ? tr("最近没有人在评论里 @ 你") : tr("最近 90 天没有你发过的评论"),
          ),
        );
      return box;
    }

    const rows = el("div", "jira-list");
    const shown = Math.min(this.recentShown[this.recentSeg], list.items.length);
    for (const item of list.items.slice(0, shown)) rows.append(this.recentRowEl(state.siteUrl, item, this.recentSeg));
    box.append(rows);

    const foot = el("div", "jira-recent-foot");
    if (shown < list.items.length) {
      const more = el("button", "btn ghost jira-recent-more", tr("显示更多")) as HTMLButtonElement;
      more.type = "button";
      more.onclick = () => {
        this.recentShown[this.recentSeg] += RECENT_PAGE;
        this.render();
      };
      foot.append(more);
    }
    foot.append(el("span", "", tr("显示 {p1} / {p2}", { p1: shown, p2: list.items.length })));
    if (list.skipped) foot.append(el("span", "", tr("{p1} 张工单读不到评论，已跳过", { p1: list.skipped })));
    box.append(foot);
    return box;
  }

  /** 复用「我的未完成」的行（展开详情 / 下载附件 / 交给 agent），再插一行评论摘要。 */
  private recentRowEl(siteUrl: string, item: JiraRecentItem, kind: RecentKind): HTMLElement {
    const wrap = this.issueEl(siteUrl, item, kind === "mentions");
    wrap.classList.add("jira-recent-row");
    const top = wrap.querySelector(".jira-issue-top");
    if (kind === "mentions" && isUnread(item, this.recentSeenBase)) {
      const dot = el("span", "jira-recent-dot");
      dot.title = tr("上次查看之后的新消息");
      top?.prepend(dot);
    }
    const quote = el("div", "jira-recent-quote");
    const who = kind === "replied" ? tr("我") : item.comment.author || tr("（未知）");
    quote.append(el("span", kind === "replied" ? "jira-recent-who me" : "jira-recent-who", tr("{p1}：", { p1: who })));
    quote.append(
      el("span", "jira-recent-snip", recentSnippet(item.comment.body) || tr("（只有附件或格式，没有文字）")),
    );
    const when = el("span", "jira-recent-when", relativeTime(item.comment.at));
    when.title = formatUpdated(item.comment.at);
    quote.append(when);
    top?.after(quote);
    return wrap;
  }

  private issuesEl(state: ReadyState): HTMLElement {
    const sec = el("div", "jira-section jira-issues");
    const head = el("div", "jira-section-head");
    head.append(el("div", "jira-section-title", tr("我的未完成")));
    const refresh = el("button", "btn ghost jira-refresh", "↻");
    refresh.title = tr("刷新");
    refresh.setAttribute("aria-label", tr("刷新"));
    refresh.disabled = state.refreshing || state.issues.kind === "loading";
    refresh.onclick = () => void this.refreshLists();
    head.append(refresh);
    sec.append(head);

    if (state.refreshNote) sec.append(el("div", "jira-note bad", state.refreshNote));

    if (state.issues.kind === "loading") {
      sec.append(el("div", "jira-list-placeholder", tr("正在读取…")));
    } else if (state.issues.kind === "error") {
      if (isAuthCode(state.issues.code)) {
        const expired = el("div", "jira-expired");
        expired.append(el("div", "jira-note bad", tr("凭据失效，改一下 token 再试")));
        const fix = el("button", "btn primary", tr("去改 token"));
        fix.onclick = () => this.showForm(tr("重新填一次 token"), true);
        expired.append(fix);
        sec.append(expired);
      } else {
        sec.append(el("div", "jira-list-error", state.issues.text));
      }
    } else if (state.issues.items.length === 0) {
      sec.append(el("div", "jira-empty", tr("没有分配给你且未完成的工单")));
    } else {
      const list = el("div", "jira-list");
      for (const issue of state.issues.items) list.append(this.issueEl(state.siteUrl, issue));
      sec.append(list);
    }
    return sec;
  }

  /** 项目取不到或为空时整段不渲染（标题也不留）。 */
  private projectsEl(state: ReadyState): HTMLElement | null {
    if (state.projects.kind !== "ready" || state.projects.items.length === 0) return null;
    const sec = el("div", "jira-section jira-projects");
    const head = el("div", "jira-section-head");
    head.append(el("div", "jira-section-title", tr("可访问项目")));
    sec.append(head);

    const chips = el("div", "jira-chips");
    for (const project of state.projects.items) {
      const chip = el("a", "jira-chip", project.name || project.key);
      chip.href = browseUrl(state.siteUrl, project.key);
      chip.target = "_blank";
      chip.rel = "noopener noreferrer";
      chip.title = project.name ? `${project.key} · ${project.name}` : project.key;
      chips.append(chip);
    }
    sec.append(chips);
    return sec;
  }

  /**
   * 点一行就地展开 / 收起详情（#250）：不重画列表，滚动位置自然不动。
   * `showAssignee` 只给搜索结果用（#259）；列表是「我的」，meta 不重复经办人。
   */
  private issueEl(siteUrl: string, issue: JiraIssue, showAssignee = false): HTMLElement {
    const wrap = el("div", "jira-issue-wrap");
    const line = el("div", "jira-issue");
    const top = el("div", "jira-issue-top");
    const key = el("a", "jira-issue-key", issue.key);
    key.href = browseUrl(siteUrl, issue.key);
    key.target = "_blank";
    key.rel = "noopener noreferrer";
    top.append(key, el("span", "jira-issue-summary", issue.summary || tr("（没有标题）")));
    // #407：行尾两颗动作按钮同一组靠右，摘要占剩余宽度（否则窄屏下按钮会被挤成两行）。
    const acts = el("div", "jira-issue-acts");
    acts.append(this.downloadButton(issue, siteUrl), this.handoffButton(issue, siteUrl));
    top.append(acts);
    line.append(top);
    const meta = issueMeta(issue, showAssignee);
    if (meta) line.append(el("div", "jira-issue-meta", meta));

    const entry = this.details.get(issue.key);
    const detail = el("div", "jira-detail");
    const dlStrip = el("div", "jira-row-dl");
    wrap.dataset.key = issue.key;
    line.classList.toggle("open", entry?.open === true);
    line.tabIndex = 0;
    line.setAttribute("role", "button");
    line.setAttribute("aria-expanded", entry?.open ? "true" : "false");
    const toggle = () => this.toggleDetail(issue.key, siteUrl, detail);
    line.onclick = (ev) => {
      // key 是「去 Jira 看」的链接，行内的按钮有自己的动作：两者都不当展开 / 收起。
      if ((ev.target as HTMLElement).closest("a, button")) return;
      toggle();
    };
    line.onkeydown = (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      if ((ev.target as HTMLElement).closest("a, button")) return;
      ev.preventDefault();
      toggle();
    };

    wrap.append(line, dlStrip, detail);
    this.paintRowDl(wrap, issue.key);
    if (entry) {
      entry.el = detail;
      this.paintDetail(entry, siteUrl, issue.key);
    }
    return wrap;
  }

  private toggleDetail(key: string, siteUrl: string, box: HTMLElement): void {
    const entry = this.details.get(key) ?? {
      open: false,
      state: null,
      el: box,
      busy: false,
      download: null,
      dlError: "",
    };
    entry.el = box;
    entry.open = !entry.open;
    this.details.set(key, entry);
    const line = box.parentElement?.querySelector<HTMLElement>(".jira-issue");
    line?.classList.toggle("open", entry.open);
    line?.setAttribute("aria-expanded", entry.open ? "true" : "false");
    this.paintDetail(entry, siteUrl, key);
    // 收起再展开不重请求：只有第一次展开（state 还是 null）才去问桥。
    if (entry.open && entry.state === null) void this.loadDetail(key, siteUrl);
  }

  /** 详情只影响这一行：请求失败也只在这一行里显示错误 + 重试。 */
  private async loadDetail(key: string, siteUrl: string): Promise<void> {
    const seq = this.seq;
    const entry = this.details.get(key);
    if (!entry) return;
    entry.state = { kind: "loading" };
    this.paintDetail(entry, siteUrl, key);
    try {
      const data = await api.jiraIssue(key);
      const current = this.details.get(key);
      if (!current || seq !== this.seq) return;
      current.state = { kind: "ready", data };
      this.paintDetail(current, siteUrl, key);
    } catch (err) {
      const current = this.details.get(key);
      if (!current || seq !== this.seq) return;
      current.state = { kind: "error", text: errText(err), code: codeOf(err) };
      this.paintDetail(current, siteUrl, key);
    }
  }

  private paintDetail(entry: DetailEntry, siteUrl: string, key: string): void {
    const box = entry.el;
    if (!box) return;
    box.replaceChildren();
    box.classList.toggle("open", entry.open);
    if (!entry.open || !entry.state) return;
    const state = entry.state;

    if (state.kind === "loading") {
      box.append(el("div", "jira-detail-loading", tr("正在读取详情…")));
      return;
    }
    if (state.kind === "error") {
      box.append(el("div", "jira-detail-error", state.text));
      const actions = el("div", "jira-actions");
      const again = el("button", "btn ghost", tr("重试"));
      again.onclick = () => void this.loadDetail(key, siteUrl);
      actions.append(again);
      box.append(actions);
      return;
    }

    const data = state.data;
    const desc = el("div", "jira-desc");
    const text = adfToText(data.issue.description);
    if (text) {
      const cut = text.length > DESC_LIMIT;
      desc.append(el("div", "jira-desc-text", cut ? `${text.slice(0, DESC_LIMIT)}…` : text));
      if (cut) {
        const more = el("a", "jira-link", tr("在新窗口打开"));
        more.href = browseUrl(siteUrl, key);
        more.target = "_blank";
        more.rel = "noopener noreferrer";
        desc.append(more);
      }
    } else {
      desc.append(el("div", "jira-desc-empty", tr("没有描述")));
    }
    box.append(desc);

    // 两段附件：空的那段整段不渲染（标题也不留）。只列不下载（#251 才谈下载）。
    const parts = [
      { title: tr("issue 附件"), items: data.attachments.issue },
      { title: tr("评论附件"), items: data.attachments.comments },
    ];
    for (const part of parts) {
      if (part.items.length === 0) continue;
      const sec = el("div", "jira-attachments");
      sec.append(el("div", "jira-section-title", part.title));
      for (const item of part.items) {
        // D209：这批已经落到本机了，就点这一行打开它（跟文件树里点一个文件是同一件事）。
        // 没下载过的不装作能点——只有在已经有 path 时才变成按钮。
        const saved = entry.download?.items.find((it) => it.path && it.filename === item.filename);
        const row = saved?.path ? el("button", "jira-attach open") : el("div", "jira-attach");
        if (row instanceof HTMLButtonElement) {
          row.type = "button";
          row.title = saved!.path!;
          row.onclick = () => this.host.openFile?.(saved!.path!);
        }
        row.append(el("div", "jira-attach-name", item.filename || tr("（没有文件名）")));
        const info = [formatBytes(item.size), item.author, formatUpdated(item.created)].filter(Boolean).join(" · ");
        if (info) row.append(el("div", "jira-attach-meta", info));
        sec.append(row);
      }
      box.append(sec);
    }

    box.append(this.downloadEl(entry, key, siteUrl));

    // #252：详情底部也能直接交给 agent（工单信息与行内那颗用同一份）。
    const bar = el("div", "jira-handoff-bar");
    bar.append(this.handoffButton(data.issue, siteUrl));
    box.append(bar);
  }

  /** #407：行尾那颗「下载附件」——不展开详情也能用。 */
  private downloadButton(issue: JiraIssue, siteUrl: string): HTMLButtonElement {
    const btn = el("button", "btn ghost jira-row-dl-btn", tr("下载附件"));
    btn.type = "button";
    btn.onclick = (ev) => {
      ev.stopPropagation();
      void this.startDownload(issue.key, siteUrl);
    };
    return btn;
  }

  /** #251：下载按钮 + 结果就地显示，不再弹第二层结果窗。 */
  private downloadEl(entry: DetailEntry, key: string, siteUrl: string): HTMLElement {
    const box = el("div", "jira-download");
    const bar = el("div", "jira-actions");
    const btn = el(
      "button",
      "btn primary jira-dl-btn",
      entry.busy ? tr("正在下载…（一次一个）") : tr("下载全部"),
    ) as HTMLButtonElement;
    btn.disabled = entry.busy;
    btn.onclick = () => void this.startDownload(key, siteUrl);
    bar.append(btn);
    if (entry.download?.items.some((item) => item.status === "exists")) {
      const over = el("button", "btn ghost", tr("覆盖已存在的")) as HTMLButtonElement;
      over.disabled = entry.busy;
      over.onclick = () => void this.overwriteDownload(key, siteUrl);
      bar.append(over);
    }
    box.append(bar);
    if (entry.dlError) box.append(el("div", "jira-note bad", entry.dlError));
    const result = entry.download;
    if (!result) return box;

    const dir = el("div", "jira-dl-dir");
    dir.append(el("span", "jira-dl-dir-k", tr("已保存到")), el("span", "jira-dl-dir-v", result.dir));
    dir.title = result.dir;
    box.append(dir);
    for (const item of result.items) {
      const row = el("div", `jira-dl-item ${item.status}`);
      row.title = item.path;
      const text = el("div", "jira-dl-text");
      text.append(el("div", "jira-dl-name", item.filename || tr("（没有文件名）")));
      text.append(el("div", "jira-dl-path", item.path));
      if (item.reason) text.append(el("div", "jira-dl-reason", item.reason));
      row.append(el("span", "jira-dl-mark", downloadMark(item.status)), text);
      box.append(row);
    }
    return box;
  }

  /** 没展开过详情也可能点下载：先建一份只带下载状态的 entry。 */
  private ensureEntry(key: string): DetailEntry {
    const existing = this.details.get(key);
    if (existing) return existing;
    const created: DetailEntry = { open: false, state: null, el: null, busy: false, download: null, dlError: "" };
    this.details.set(key, created);
    return created;
  }

  /** 同一份下载状态有两个落点：行下方的一行小结，和展开后的详情块。 */
  private repaintDownloads(key: string, siteUrl: string): void {
    const wrap = this.pane?.querySelector<HTMLElement>(`.jira-issue-wrap[data-key="${key}"]`);
    if (wrap) this.paintRowDl(wrap, key);
    const entry = this.details.get(key);
    if (entry?.el) this.paintDetail(entry, siteUrl, key);
  }

  /** 行里的下载小结：只有真的下过东西才出现，不占没附件那几行的地方。 */
  private paintRowDl(wrap: HTMLElement, key: string): void {
    const btn = wrap.querySelector<HTMLButtonElement>(".jira-row-dl-btn");
    const strip = wrap.querySelector<HTMLElement>(".jira-row-dl");
    if (!btn || !strip) return;
    const entry = this.details.get(key);
    const busy = entry?.busy === true;
    btn.textContent = busy ? tr("下载中…") : tr("下载附件");
    btn.disabled = busy;
    strip.replaceChildren();
    if (!entry) return;
    if (entry.dlError) strip.append(el("div", "jira-note bad", entry.dlError));
    const result = entry.download;
    if (!result) return;
    const count = (status: string) => result.items.filter((item) => item.status === status).length;
    const bits = [tr("已下载 {p1} 个", { p1: count("saved") })];
    if (count("exists")) bits.push(tr("{p1} 个同名文件没动", { p1: count("exists") }));
    if (count("failed")) bits.push(tr("{p1} 个失败", { p1: count("failed") }));
    const note = el("div", "jira-row-dl-note", `${bits.join(" · ")} · ${result.dir}`);
    note.title = result.dir;
    strip.append(note);
    if (count("exists")) {
      const over = el("button", "btn ghost jira-row-dl-over", tr("覆盖已存在的")) as HTMLButtonElement;
      over.onclick = (ev) => {
        ev.stopPropagation();
        void this.overwriteDownload(key, "");
      };
      strip.append(over);
    }
  }

  /**
   * #407：先问桥「会落到哪、有没有同名」，再决定问不问覆盖；确认之后才真写盘。
   * 取消就什么都不动；「跳过已存在的」其余照下（用户选的收场方式）。
   */
  private async startDownload(key: string, siteUrl: string): Promise<void> {
    const entry = this.ensureEntry(key);
    if (entry.busy) return;
    entry.busy = true;
    entry.dlError = "";
    this.repaintDownloads(key, siteUrl);
    let plan: JiraDownloadPlan;
    try {
      plan = await api.jiraDownloadPlan(key);
    } catch (err) {
      entry.busy = false;
      // 还没设目录：弹一次选择器，选完自动重来（只一次，不无限弹）。
      if (codeOf(err) === "need_root") {
        this.openRootPicker(() => void this.startDownload(key, siteUrl));
        this.repaintDownloads(key, siteUrl);
        return;
      }
      entry.dlError = errText(err);
      this.repaintDownloads(key, siteUrl);
      return;
    }
    const clash = plan.items.filter((item) => item.exists);
    let conflict: "skip" | "overwrite" = "skip";
    if (clash.length > 0) {
      const pick = await this.ask({
        title: tr("有 {p1} 个同名附件已经在这个目录里", { p1: clash.length }),
        text: tr("覆盖会用 Jira 上的版本重写这几个文件；跳过则只下还没有的。"),
        buttons: [
          { label: tr("跳过已存在的"), value: "skip", primary: true },
          { label: tr("覆盖"), value: "overwrite" },
        ],
        cancel: tr("取消下载"),
      });
      if (!pick) {
        entry.busy = false;
        this.repaintDownloads(key, siteUrl);
        return;
      }
      conflict = pick === "overwrite" ? "overwrite" : "skip";
    }
    await this.runDownload(key, siteUrl, conflict);
  }

  /** 已经看过清单、只差覆盖：不再问第二遍（行里那颗「覆盖已存在的」走这条）。 */
  private async overwriteDownload(key: string, siteUrl: string): Promise<void> {
    const entry = this.ensureEntry(key);
    if (entry.busy) return;
    entry.busy = true;
    entry.dlError = "";
    this.repaintDownloads(key, siteUrl);
    await this.runDownload(key, siteUrl, "overwrite");
  }

  private async runDownload(key: string, siteUrl: string, conflict: "skip" | "overwrite"): Promise<void> {
    const entry = this.ensureEntry(key);
    try {
      const out = await api.jiraDownload(key, conflict);
      entry.download = out;
      entry.dlError = "";
    } catch (err) {
      entry.download = null;
      entry.dlError = errText(err);
    } finally {
      entry.busy = false;
    }
    this.repaintDownloads(key, siteUrl);
  }

  /** 面板里的一层小确认（下载冲突、交接前问要不要先下附件）。Esc / 取消按钮 = 取消；点遮罩不关（D437）。 */
  private ask(opts: {
    title: string;
    text?: string;
    buttons: { label: string; value: string; primary?: boolean }[];
    cancel?: string;
  }): Promise<string | null> {
    return new Promise((resolve) => {
      const host = this.pane?.closest<HTMLElement>(".jc-console") ?? document.body;
      const back = markSurface(el("div", "jira-ask-back"), "window");
      const card = el("div", "jira-ask");
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "true");
      card.append(el("div", "jira-ask-title", opts.title));
      if (opts.text) card.append(el("div", "jira-ask-text", opts.text));
      const row = el("div", "jira-ask-actions");
      let done = false;
      const finish = (value: string | null) => {
        if (done) return;
        done = true;
        document.removeEventListener("keydown", onKey, true);
        retireOverlay(back);
        resolve(value);
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        ev.stopPropagation();
        finish(null);
      };
      for (const button of opts.buttons) {
        const b = el("button", button.primary ? "btn primary" : "btn ghost", button.label) as HTMLButtonElement;
        b.onclick = () => finish(button.value);
        row.append(b);
      }
      if (opts.cancel) {
        const b = el("button", "btn ghost jira-ask-cancel", opts.cancel) as HTMLButtonElement;
        b.onclick = () => finish(null);
        row.append(b);
      }
      card.append(row);
      back.append(card);
      // dialog-geom: 不装抓手 —— 确认框（覆盖 / 知道了 / 下载附件…），每次内容不同、一两行到几段都有，
      // 同一个 id 记一份尺寸会让后面每一个都写死成上一次的宽高。与写信确认同一条取舍。
      document.addEventListener("keydown", onKey, true);
      host.append(back);
      card.querySelector<HTMLElement>("button")?.focus();
    });
  }

  // -------------------------------------------------------------- 交给 agent（#252）

  /** 行尾与详情底部共用的一颗。点在行里时不能冒泡成「展开 / 收起」。 */
  private handoffButton(issue: JiraIssue, siteUrl: string): HTMLButtonElement {
    const btn = el("button", "btn ghost jira-handoff", tr("交给 agent ▾"));
    btn.onclick = (ev) => {
      ev.stopPropagation();
      this.openHandoffMenu(btn, issue, siteUrl);
    };
    return btn;
  }

  /**
   * 浮层的一份拷贝（笔记面板 `notesheet.ts` 的 `handoffMenu`，按用户要求不抽共用件）：
   * 两项文案与那边完全一致，点外面 / Esc / 滚动 / 改尺寸都关，放不下就翻到锚点上方。
   */
  private openHandoffMenu(anchor: HTMLElement, issue: JiraIssue, siteUrl: string): void {
    this.closeHandoff();
    const pop = markSurface(el("div", "jira-handoff-pop"), "menu");
    pop.style.position = "fixed";
    const r = anchor.getBoundingClientRect();
    // 左右夹进窗口；先贴在锚点下方，量过高度再决定要不要翻上去。
    pop.style.left = `${Math.max(12, Math.min(r.right - 260, innerWidth - 274))}px`;
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.visibility = "hidden";
    const add = (label: string, hint: string, run: () => void) => {
      const b = el("button");
      b.append(el("span", "handoff-label", label), el("span", "handoff-hint", hint));
      b.onclick = () => run();
      pop.append(b);
    };
    add(tr("预填到当前会话"), tr("写进输入框，Enter 才发"), () => void this.handoffRun(issue, siteUrl, "prefill"));
    add(
      tr("新开一个会话"),
      tr("建好后填进那个会话的输入框，不自动发送"),
      () => void this.handoffRun(issue, siteUrl, "new"),
    );
    document.body.append(pop);
    // 下方放不下且上方更宽裕就翻上去；上下都窄就贴窗口顶，不让浮层探出窗口。
    const h = pop.offsetHeight;
    const below = innerHeight - r.bottom - 6 - 12;
    if (h > below && r.top - 6 - 12 > below) pop.style.top = `${Math.max(12, r.top - 6 - h)}px`;
    pop.style.visibility = "";

    const onOutside = (ev: Event) => {
      if (!pop.contains(ev.target as Node)) this.closeHandoff();
    };
    const onMove = () => this.closeHandoff();
    // 打开浮层的这一下 click 还在冒泡：下一轮再挂外点监听，否则它立刻把自己关掉。
    const timer = window.setTimeout(() => document.addEventListener("click", onOutside), 0);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    this.handoffPop = {
      el: pop,
      timer,
      off: () => {
        window.clearTimeout(timer);
        document.removeEventListener("click", onOutside);
        window.removeEventListener("scroll", onMove, true);
        window.removeEventListener("resize", onMove);
      },
    };
  }

  /** 只收浮层，不动 Jira 面板（预填完用户可能还想看别的工单）。 */
  private closeHandoff(): void {
    const pop = this.handoffPop;
    if (!pop) return;
    pop.off();
    pop.el.remove();
    this.handoffPop = null;
  }

  /**
   * #252：这单已经下到哪了。详情里刚下载过就复用那个目录，否则问桥；问不到按「没下过」处理，
   * 不阻断交接（少一行路径总比交不出去好）。
   */
  private async downloadedDir(key: string): Promise<string | null> {
    const known = this.details.get(key)?.download;
    // 只有真落过盘才复用：整单全跳过/失败时目录是空的，不能拿它去拼「已经下载到本机」。
    if (known?.dir && known.items.some((item) => item.status === "saved")) return known.dir;
    try {
      return (await api.jiraDownloaded(key)).dir;
    } catch {
      return null;
    }
  }

  private handoffRun(issue: JiraIssue, siteUrl: string, kind: "prefill" | "new"): Promise<void> {
    // 选了菜单项就先把浮层收掉：后面可能弹「还有 N 个附件没下载」的对话框，别让两层叠在一起。
    this.closeHandoff();
    return this.promptAndHandoff(issue, siteUrl, kind);
  }

  /** 交接失败用同一个对话框说明：浮层已经关了，写进浮层里等于没写（#407）。 */
  private async tell(text: string): Promise<void> {
    await this.ask({
      title: tr("没法交给 agent"),
      text,
      buttons: [{ label: tr("知道了"), value: "ok", primary: true }],
    });
  }

  private async promptAndHandoff(issue: JiraIssue, siteUrl: string, kind: "prefill" | "new"): Promise<void> {
    // #407：先把「这单还有多少附件没下」弄清楚；没下完就先问，而不是把缺口埋进提示词。
    let plan: JiraDownloadPlan | null = null;
    try {
      plan = await api.jiraDownloadPlan(issue.key);
    } catch {
      plan = null; // 问不到就当没下过，不阻断交接（D206 的老口径）。
    }
    const missing = plan?.items.filter((item) => !item.exists).length ?? 0;
    if (missing > 0) {
      const pick = await this.ask({
        title: tr("这张票还有 {p1} 个附件没下载", { p1: missing }),
        text: tr("下载完会把每个附件的绝对路径一起写进提示词；也可以先不下，稍后自己点「下载附件」。"),
        buttons: [
          { label: tr("立即下载"), value: "download", primary: true },
          { label: tr("就先用现有的"), value: "keep" },
        ],
        cancel: tr("取消"),
      });
      if (!pick) return;
      if (pick === "download") {
        await this.startDownload(issue.key, siteUrl);
        const entry = this.details.get(issue.key);
        if (entry?.dlError) {
          await this.tell(entry.dlError);
          return;
        }
        try {
          plan = await api.jiraDownloadPlan(issue.key);
        } catch {
          // 重问不到就用旧计划：能列几个是几个。
        }
      }
    }
    const files = (plan?.items ?? [])
      .filter((item) => item.exists)
      .map((item) => ({ name: item.filename, path: item.path }));
    const dir = files.length > 0 ? plan!.dir : await this.downloadedDir(issue.key);
    const text = handoffPrompt({
      key: issue.key,
      summary: issue.summary,
      siteUrl,
      status: issue.status,
      priority: issue.priority,
      type: issue.type,
      dir,
      files,
    });
    try {
      const handoff = this.host.handoff;
      if (!handoff) throw new Error(tr("没有可用的会话出口"));
      // 面板整屏盖着（`.jc-back` z-index 80 / `.jc-pane` 90），比底部 sheet（60）与它的 modal（70）都高：
      // 不先收掉，交接出来的输入框（预填 / 新开会话面板）在下面点不到。笔记面板同样先 close() 再交。
      this.close();
      // #487：会话名就用这张票的数字号码（票号去掉前缀），省得自己再抄一遍。
      const name = sessionNameFromIssueKey(issue.key);
      if (kind === "prefill") handoff.prefill(text, name);
      else handoff.newSessionWith(text, name);
    } catch (e) {
      await this.tell(tr("交给 agent 失败：{p1}", { p1: errText(e) }));
    }
  }

  // -------------------------------------------------------------- 附件根目录（#251）

  private async loadAttachRoot(): Promise<void> {
    try {
      this.attachRoot = (await api.jiraAttachRoot()).root;
    } catch {
      // 问不到就当没设：面板照常能用，只是下载前会先弹选择器。
    }
  }

  /** 账号信息里的一行：路径等宽、过长省略（title 给全），右边一颗设置 / 修改。 */
  private attachRootRow(): HTMLElement {
    const line = el("div", "jira-row jira-root");
    line.append(el("span", "jira-k", tr("附件目录")));
    const root = this.attachRoot;
    const value = el("span", `jira-v${root ? " mono" : ""}`, root ?? tr("未设置"));
    if (root) value.title = root;
    const btn = el("button", "btn ghost jira-root-btn", root ? tr("修改") : tr("设置"));
    btn.onclick = () => this.openRootPicker(() => undefined);
    line.append(value, btn);
    return line;
  }

  private closePicker(): void {
    retireOverlay(this.pickerLayer);
    this.pickerLayer = null;
  }

  /**
   * 在面板里内嵌一层目录选择（复用 dirpicker.ts，不另起 window.prompt）。
   * 选完 PUT 到桥，成功后重画面板（那一行跟着变）再回调；取消就什么都不动。
   */
  private openRootPicker(onSaved: (root: string) => void): void {
    this.closePicker();
    const layer = markSurface(el("div", "jira-picker"), "window");
    const box = el("div", "jira-picker-box");
    const head = el("div", "jira-picker-head");
    head.append(el("div", "sheet-title", this.attachRoot ? tr("换一个附件根目录") : tr("选一个附件根目录")));
    head.append(el("button", "btn ghost jira-close", "×"));
    (head.lastElementChild as HTMLButtonElement).title = tr("取消");
    (head.lastElementChild as HTMLButtonElement).setAttribute("aria-label", tr("取消"));
    (head.lastElementChild as HTMLButtonElement).onclick = () => this.closePicker();

    const hint = el("div", "jira-hint", tr("每个工单的附件落在 <根目录>/<KEY>/ 里。"));
    const body = el("div", "jira-picker-body");
    const err = el("div", "jira-note bad");
    err.hidden = true;
    const foot = el("div", "jira-picker-foot");
    const cancel = el("button", "btn ghost", tr("取消"));
    cancel.onclick = () => this.closePicker();
    const ok = el("button", "btn primary", tr("用这个目录")) as HTMLButtonElement;
    ok.disabled = true;
    foot.append(err, cancel, ok);

    let current = "";
    let picker: DirPicker | null = null;
    picker = mountDirPicker(body, {
      start: this.attachRoot ?? "",
      files: false,
      fallback: true,
      onState: (s) => {
        current = s.path;
        ok.disabled = !s.path || !!s.error;
      },
    });

    ok.onclick = () => {
      const root = current || picker?.path() || "";
      if (!root) return;
      ok.disabled = true;
      ok.textContent = tr("正在保存…");
      err.hidden = true;
      void (async () => {
        try {
          const out = await api.jiraSetAttachRoot(root);
          if (!this.root) return;
          this.attachRoot = out.root;
          this.closePicker();
          this.render();
          onSaved(out.root);
        } catch (e) {
          err.textContent = errText(e);
          err.hidden = false;
          ok.textContent = tr("用这个目录");
          ok.disabled = false;
        }
      })();
    };

    box.append(head, hint, body, foot);
    layer.append(box);
    attachWindowGeom("jira-picker", { back: layer, panel: box, min: [420, 320] });
    this.root?.append(layer);
    this.pickerLayer = layer;
  }

  private row(key: string, value: string): HTMLElement {
    const line = el("div", "jira-row");
    line.append(el("span", "jira-k", key), el("span", "jira-v", value));
    return line;
  }

  private errorEl(state: { text: string; code: string; retry: boolean }): HTMLElement {
    const box = el("div", "jira-error");
    box.append(el("div", "jira-error-text", state.text));
    const actions = el("div", "jira-actions");
    if (state.code === "jira_auth" || state.code === "jira_forbidden") {
      const fix = el("button", "btn primary", tr("去改 token"));
      fix.onclick = () => this.showForm(state.text, true);
      actions.append(fix);
    } else if (state.retry) {
      const again = el("button", "btn ghost", tr("重试"));
      again.onclick = () => {
        this.state = { kind: "loading" };
        this.render();
        void this.reload();
      };
      actions.append(again);
    }
    box.append(actions);
    return box;
  }

  /** 底部固定一行 MCP 提示：本单不探测 MCP 装没装，只把人送到设置页（D202）。 */
  private footEl(): HTMLElement {
    const foot = el("footer", "jc-foot");
    foot.append(el("span", "jc-foot__hint", tr("读工单描述和评论要用 Jira MCP：在「设置 → 插件与 MCP」里安装。")));
    const go = el("button", "btn ghost", tr("打开设置"));
    go.onclick = () => {
      this.host.settings("ext");
      this.close();
    };
    foot.append(go);
    return foot;
  }
}

function option(value: string, label: string): HTMLOptionElement {
  const opt = document.createElement("option");
  opt.value = value;
  opt.textContent = label;
  return opt;
}

function relationName(rel: SearchRelation): string {
  if (rel === "assignee") return tr("经办人");
  if (rel === "reporter") return tr("报告人");
  return tr("关注者");
}

function categoryName(key: StatusCategoryKey): string {
  if (key === "new") return tr("待办");
  if (key === "indeterminate") return tr("进行中");
  return tr("已完成");
}

function sortName(sort: SearchSort): string {
  if (sort === "updated") return tr("最近更新");
  if (sort === "created") return tr("最近创建");
  return tr("优先级");
}
