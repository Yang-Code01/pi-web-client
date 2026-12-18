import {
  BLOCKED_KEY,
  FAVORITES_KEY,
  loadMarketSet,
  type MarketDir,
  type MarketSort,
  type PluginDetailTab,
  type PluginMarketActions,
  type PluginMarketState,
  renderPluginMarket,
  saveMarketSet,
} from "./pluginmarket.ts";
import {
  type McpCategory,
  type McpDetailTab,
  type McpDir,
  type McpInstalledServer,
  type McpMarketActions,
  type McpMarketState,
  type McpSort,
  renderMcpMarket,
} from "./mcpmarket.ts";
import { createEl as el } from "./chat.ts";
import { errText, tr } from "./i18n/index.ts";
import { pushEscLayer, type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { checkName, freeName, secretVarName, serverNameFor } from "./mcpstore.ts";
import {
  LAN_PAGE,
  readLanFilter,
  saveLanFilter,
  type LanFilter,
  type LanRowActions,
  type LanSub,
} from "./lan-market-filter.ts";
import { lanE2eCategories, readLanE2eFilter, saveLanE2eFilter, type LanE2eFilter } from "./lan-market-query.ts";
import { showPublishErrors } from "./e2e/publish.ts";
import { openLanUpload } from "./lan-market-e2e.ts";
import { LanE2eMarketOps } from "./lan-market-e2e-ops.ts";
import { type LanPublishState } from "./lan-publish-form.ts";
import { paintLanMarketPage } from "./lan-market-page.ts";
import { paintBusyButton } from "./busy-label.ts";
import "./lan-market.css";
import { type Me, type SessionState } from "./types.ts";
import { type SheetKind } from "./sheet-host.ts";
import { type ServerFrameType } from "./frames.ts";

/**
 * 扩展管理器：已安装的插件包 / 扩展 / MCP、插件市场与 MCP 市场（搜索、安装表单、导出日志）、
 * 局域网市场（D 内网通市场：浏览、安装、发布），以及它们的回包 `ext.store` / `mcp.*` / `ext.changed` / `ext.error` / `market.*`。
 * 设置页「扩展」分页也画在这里（`paintExtManager`）；`ext.op` / `ext.inventory` / `ext.updates` 和 pi 自更新、依赖检查还在 App（跟 CLI 写操作队列 cliOps 绑在一起）。
 *
 * 从 app.ts 拆出（docs/PLAN-app-split.md 第 3 阶段）。只搬代码不改逻辑：对 App 的依赖都在 `ExtManagerHost` 里。
 */

export interface ExtPackage {
  scope: "user" | "project";
  source: string;
  path: string | null;
  name: string | null;
  version: string | null;
  origin: "npm" | "git" | "local";
  pinned: boolean;
  latest: string | null;
  update: boolean;
  checkError?: string;
  /** 停用 = still installed, pi loads nothing from it (#469). */
  disabled: boolean;
  /** A project entry of the same source would load it anyway — only set on a stopped user row. */
  alsoEnabled: boolean;
}

export interface ExtLoose {
  id: string;
  label: string;
  scope: "user" | "project" | "builtin";
  how: "builtin" | "discovered" | "listed";
  enabled: boolean;
}

export interface ExtMcp {
  name: string;
  scope: string;
  source: string;
  enabled: boolean;
  exposure: string | null;
  transport: string | null;
  state: string | null;
  tools: string[];
  error: string | null;
  version: {
    registry: string | null;
    identifier: string | null;
    version: string | null;
    latest: string | null;
    update: boolean;
  };
}

export interface ExtInventory {
  packages: ExtPackage[];
  extensions: ExtLoose[];
  mcp: ExtMcp[];
  mcpError: string | null;
  /** Server entries pi could not parse: dropped from `mcp`, explained here. */
  mcpErrors?: string[];
  /** pi's note on the run, e.g. the project's .pi/mcp.json is ignored because the project is untrusted. */
  mcpNote?: string | null;
  /** Servers only pi-mcp-adapter knows about (its own config files): listed read-only. */
  mcpAdapter?: { name: string; file: string; transport: string | null; enabled: boolean }[];
  updates: number;
  checkedAt: number;
  /** D113: `pi mcp list` has answered. Before that `mcp` holds the rows read from mcp.json, state "connecting". */
  mcpReady: boolean;
  /** `pi list` has answered; before that `packages` is empty for want of an answer. Absent = old bridge = ready. */
  packagesReady?: boolean;
  /** Package versions are final even if MCP versions are still being checked. */
  packagesChecked?: boolean;
  /** The npm / PyPI / git answers are in: `latest` and `update` are final. */
  versionsChecked: boolean;
}

/** D248：局域网共享市场。公告（published）与字节可得性（blobs）在 bridge 侧合并后发到页面。 */
export interface LanMarketProvider {
  nodeId: string;
  nickname: string;
  hostname: string;
  addr: string;
  port: number;
}

export interface LanMarketPeer extends LanMarketProvider {
  ok: boolean;
  self: boolean;
  unsupported: boolean;
  error?: string;
}

export interface LanMarketItem {
  key: string;
  schema: string;
  action: "publish";
  publisher: string;
  id: string;
  type: "skill" | "extension" | "mcp" | "e2e";
  name: string;
  description: string;
  version: number;
  category: string;
  nickname: string;
  hostname: string;
  at: number;
  delivery: "archive" | "source-ref" | "config-fragment";
  size: number;
  sha256: string;
  dependencies?: string;
  notes?: string;
  source?: string;
  requiresNetwork?: boolean;
  config?: { mcpServers?: Record<string, Record<string, unknown>> };
  requiredVars?: string[];
  providers: LanMarketProvider[];
  providerLabel: string;
  installed: boolean;
  installedVersion: number | null;
  hasUpdate: boolean;
  needsNetwork: boolean;
  needsVars: boolean;
  /**
   * `type: "e2e"` 的公告子对象（D566 / Issue #1021）：供回归用例市场三栏按组/子组/依赖聚合展示。
   * 只读展示用，写盘仍以包里的 `case.json` 为准（D561）。
   */
  e2e?: {
    group?: string;
    name?: string;
    command?: string;
    expect?: string;
    cwd?: string;
    jira?: string;
    suite?: string;
    dependsOn?: string[];
  };
}

export interface LanMarketSource {
  id: string;
  name: string;
  description: string;
  path: string;
  scope: "global" | "project";
  kind: string;
}

export interface StorePkg {
  name: string;
  version: string;
  description: string;
  monthly: number;
  weekly: number;
  link: string;
  publisher: string | null;
  owner?: string | null;
  repository?: string | null;
  homepage?: string | null;
  published?: number;
  keywords?: string[];
}

export interface McpFieldView {
  name: string;
  description: string;
  required: boolean;
  secret: boolean;
  default: string | null;
  template?: string | null;
}

export interface McpOptionView {
  kind: "npm" | "pypi" | "oci" | "remote";
  label: string;
  identifier: string;
  version: string | null;
  url?: string;
  transport: string;
  env: McpFieldView[];
  headers: McpFieldView[];
  args: string[];
  unavailable?: string;
}

export interface StoreMcpItem {
  name: string;
  title: string;
  description: string;
  version: string;
  repo: string | null;
  stars: number;
  options: McpOptionView[];
}

export interface ExtManagerHost {
  send(msg: unknown): void;
  act: (run: () => void) => void;
  readonly cliOps: Map<string, { key: string; op: string; state: "queued" | "running" }>;
  readonly cliRun: {
    runId: string | null;
    op: string;
    out: string;
    code: number | null | undefined;
    error?: string;
  } | null;
  closeSheet: () => void;
  readonly currentId: string | null;
  flashSettings: (text: string, bad?: boolean) => void;
  flashToast: (text: string, bad: boolean, ms: number, token?: string, onUndo?: () => void) => void;
  readonly me: Me;
  opFor: (key: string) => { key: string; op: string; state: "queued" | "running" } | undefined;
  opLabel: (key: string, running: string) => string | null;
  overlay: (node: HTMLElement, kind?: SurfaceKind, opts?: SurfaceOpts) => void;
  paintSettings: () => void;
  piCli: (req: Record<string, unknown>, key: string) => void;
  /** 把一段话摆进当前会话的输入框（不发送）：市场里手工用例的「交给 agent 做」用。 */
  prefill: (text: string, name?: string) => void;
  readonly session: SessionState | null;
  setSheet: (back: HTMLElement) => void;
  readonly settingsTab:
    | "global"
    | "project"
    | "trust"
    | "login"
    | "passphrase"
    | "ext"
    | "subagents"
    | "notify"
    | "preview"
    | "runtime"
    | "changelog"
    | "whatsnew";
  readonly sheet: HTMLElement | null;
  /** D571：我的用例库这一页由 E2eLibrary 建，插件面板只负责挂进来。 */
  readonly e2e: {
    libraryPage: () => HTMLElement;
    refresh: () => void;
    focus: (group?: string, name?: string) => void;
  };
  sheetKind: SheetKind | null;
}

export class ExtManager {
  private readonly host: ExtManagerHost;

  constructor(host: ExtManagerHost) {
    this.host = host;
  }

  extUpdates = 0;

  private extTab: "installed" | "ext" | "mcp" | "market" = "ext";

  extInv: ExtInventory | null = null;

  extInvLoading = false;

  /** D113: a 「联网检查更新」 request is in flight (drives the spinner and the 「检查中…」 tags). */
  extCheckLoading = false;

  /** An inventory was asked for while one was still streaming; re-ask when it lands. */
  extReloadPending = false;

  private extStore: {
    query: string;
    limit: number;
    items: StorePkg[] | null;
    error?: string;
    inflight?: string | null;
  } = { query: "", limit: 250, items: null };

  /** 插件市场（主从详情）：分类 / 排序 / 收藏与屏蔽都只存在本机。 */
  private marketCategory = "all";

  private marketSort: MarketSort = "downloads";

  private marketDir: MarketDir = "desc";

  private marketOnlyInstalled = false;

  private marketVisible = 30;

  private marketFavorites: Set<string> = loadMarketSet(FAVORITES_KEY);

  private marketBlocked: Set<string> = loadMarketSet(BLOCKED_KEY);

  private marketQueryTimer: ReturnType<typeof setTimeout> | null = null;

  private marketSelected: string | null = null;

  private marketDetailTab: PluginDetailTab = "overview";

  private marketOnlyFavorites = false;

  private marketShowBlocked = false;

  private marketSourceDraft = "";

  private mcpStore: {
    query: string;
    limit: number;
    items: StoreMcpItem[] | null;
    error?: string;
    building?: boolean;
    starsComplete?: boolean;
    hasToken?: boolean;
    truncated?: boolean;
    inflight?: string | null;
  } = { query: "", limit: 100, items: null };

  private mcpCategory: McpCategory = "all";

  private mcpSort: McpSort = "stars";

  private mcpDir: McpDir = "desc";

  private mcpVisible = 30;

  private mcpOnlyInstalled = false;

  private mcpSelected: string | null = null;

  private mcpDetailTab: McpDetailTab = "overview";

  private mcpManual = { name: "", url: "", cmd: "" };

  private mcpQueryTimer: ReturnType<typeof setTimeout> | null = null;

  private extScope: "global" | "project" = "global";

  private extArm: { key: string; until: number } | null = null;

  extDirty = false;

  mcpForm: {
    name: string;
    option: number;
    values: Record<string, string>;
    exposure: string;
    description: string;
    local: boolean;
    item: string;
  } | null = null;

  extVars: string[] = [];

  extButton: HTMLButtonElement | null = null;

  /** D248: 局域网市场的列表 / 发布来源 / 写操作回执。 */
  private lanMarket: {
    items: LanMarketItem[];
    peers: LanMarketPeer[];
    self: { nodeId: string; nickname: string; hostname: string } | null;
    generatedAt: number;
    truncated?: boolean;
    error?: string;
    loading?: boolean;
    inflight?: string | null;
  } = { items: [], peers: [], self: null, generatedAt: 0 };

  private lanSources: {
    skills: LanMarketSource[];
    extensions: LanMarketSource[];
    mcp: LanMarketSource[];
    loaded?: boolean;
    inflight?: string | null;
  } = { skills: [], extensions: [], mcp: [] };

  private lanPublish: LanPublishState | null = null;

  /** D558：局域网市场的筛选与批次。筛选只存本机（`localStorage`），不进协议。 */
  private lanFilter: LanFilter = readLanFilter();

  private lanVisible = LAN_PAGE;

  /** D566 / D571：局域网市场的三颗子页签（技能与插件 / 回归用例 / 我的用例库）与它们各自的筛选批次。 */
  private lanSub: LanSub = "plugin";

  private lanE2eFilter: LanE2eFilter = readLanE2eFilter();

  private readonly lanE2eOps = new LanE2eMarketOps({
    isBusy: () => Boolean(this.lanBusy),
    scope: () => this.extScope,
    lanOp: (req, key) => this.lanOp(req, key),
    flash: (text, bad) => this.host.flashSettings(text, bad),
    refreshMarket: () => this.requestLanMarket(),
    repaint: () => this.paintExtIfOpen(),
  });

  /** 正在上传用例包：回包 `e2e.published` 该由这一页接，而不是用例库面板。 */
  private lanUploading = false;
  private lanBusy: string | null = null;
  /** 在飞的动作键（install:/uninstall:/remove:/publish / 整组）：行按钮据此写「安装中…」。 */
  private lanBusyKey: string | null = null;
  private lanProgress: string | null = null;

  paintExtIfOpen(): void {
    const dialog = this.host.sheetKind === "ext";
    if (!dialog && !(this.host.sheetKind === "settings" && this.host.settingsTab === "ext")) return;
    // #308: both hosts are rebuilt from scratch below, so the scroll position, the focused search box
    // and its caret are saved here and restored after the paint. The settings pane used to repaint
    // bare — every inventory stage or search reply threw the page back to the top and dropped focus.
    // `.ext-host` itself does not scroll: the dialog scrolls in `.settings-body`, the console in `.st-pane`.
    const host = this.host.sheet?.querySelector<HTMLElement>(".ext-host") ?? null;
    const scrollerOf = () =>
      dialog
        ? (this.host.sheet?.querySelector<HTMLElement>(".ext-host")?.parentElement ?? null)
        : (this.host.sheet?.querySelector<HTMLElement>(".st-pane") ?? null);
    const before = scrollerOf();
    const top = before?.scrollTop ?? 0;
    const active = document.activeElement;
    const focused = active instanceof HTMLInputElement && host?.contains(active) ? active : null;
    const placeholder = focused?.placeholder ?? null;
    const caret = focused?.selectionStart ?? null;
    if (dialog) {
      if (!host) return;
      this.paintExtManager(host);
    } else this.host.paintSettings();
    const after = scrollerOf();
    // Restore focus first: `focus()` scrolls the input into view, so the scroll must be re-applied after.
    if (placeholder) {
      const again = after
        ? [...after.querySelectorAll<HTMLInputElement>("input")].find((i) => i.placeholder === placeholder)
        : undefined;
      again?.focus({ preventScroll: true });
      if (again && caret !== null) again.setSelectionRange(caret, caret);
    }
    if (after) after.scrollTop = top;
  }

  /** D113: 直接改文件的写操作（启停扩展 / MCP、bump 版本）；无控制台，回包走 `ext.op` running / done。 */
  private extWrite(req: Record<string, unknown>, key: string): void {
    if (this.host.opFor(key)) return;
    const cwd = this.host.session?.cwd;
    const reqId = `op_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    this.host.act(() => {
      this.host.cliOps.set(reqId, { key, op: String(req.type ?? ""), state: "queued" });
      this.host.send({ ...req, reqId, ...(cwd ? { cwd } : {}) });
      this.paintExtIfOpen();
    });
  }

  private lanReqId(): string {
    return `lm_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }

  /** D248: 打开局域网市场 tab 时才拉一次在线节点清单，不新增后台同步。 */
  private requestLanMarket(): void {
    if (this.extTab !== "market") return;
    const reqId = this.lanReqId();
    this.lanMarket.inflight = reqId;
    this.lanMarket.loading = true;
    this.host.send({ type: "market.list", reqId, ...(this.host.session?.cwd ? { cwd: this.host.session.cwd } : {}) });
  }

  private requestLanSources(): void {
    const reqId = this.lanReqId();
    this.lanSources.inflight = reqId;
    this.host.send({
      type: "market.sources",
      reqId,
      ...(this.host.session?.cwd ? { cwd: this.host.session.cwd } : {}),
    });
  }

  private lanOp(req: Record<string, unknown>, key?: string): void {
    if (this.lanBusy) return;
    const reqId = this.lanReqId();
    this.lanBusy = reqId;
    this.lanBusyKey = key ?? null;
    this.lanProgress = null;
    this.host.act(() => {
      this.host.send({ ...req, reqId, ...(this.host.session?.cwd ? { cwd: this.host.session.cwd } : {}) });
      this.paintExtIfOpen();
    });
  }

  /** D248 第四 tab：公告与 blobs 解耦，确认页分列原发布者与提供字节的镜像。 */
  private paintLanMarket(host: HTMLElement): void {
    const ro = Boolean(this.host.me.public);
    paintLanMarketPage(host, {
      busy: this.lanBusy,
      progress: this.lanProgress,
      state: this.lanMarket,
      sources: this.lanSources,
      sub: this.lanSub,
      onSub: (v) => {
        this.lanSub = v;
        this.paintExtIfOpen();
        if (v === "library") this.host.e2e.refresh();
      },
      onRefresh: () => this.requestLanMarket(),
      onSources: () => this.requestLanSources(),
      acts: this.lanActions(ro),
      e2e: {
        filter: this.lanE2eFilter,
        sel: this.lanE2eOps.sel,
        notice: this.lanE2eOps.notice,
        onDismissNotice: () => this.lanE2eOps.dismissNotice(),
        onGoLibrary: (group, name) => {
          this.lanSub = "library";
          this.lanE2eOps.notice = null;
          this.host.e2e.focus(group, name);
          this.paintExtIfOpen();
        },
        onChange: () => {
          saveLanE2eFilter(this.lanE2eFilter);
          this.paintExtIfOpen();
        },
        onRepaint: () => this.paintExtIfOpen(),
        onUpload: (items) => this.openLanUpload(items),
        onInstallGroup: (group, items) => this.lanE2eOps.startGroup("install", group, items),
        onDeleteGroup: (group, items) => this.lanE2eOps.startGroup("delete", group, items),
      },
      plugin: {
        filter: this.lanFilter,
        visible: this.lanVisible,
        onChange: () => {
          saveLanFilter(this.lanFilter);
          this.lanVisible = LAN_PAGE;
          this.paintExtIfOpen();
        },
        onVisible: (n) => {
          this.lanVisible = n;
          this.paintExtIfOpen();
        },
      },
      libraryPage: () => this.host.e2e.libraryPage(),
      publish: {
        state: this.lanPublish,
        scope: this.extScope,
        hasCwd: Boolean(this.host.session?.cwd),
        formRow: (label, input) => this.formRow(label, input),
        onState: (p) => {
          this.lanPublish = p;
        },
        onScope: (v) => {
          this.extScope = v;
        },
        repaint: () => this.paintExtIfOpen(),
        submit: () => void this.submitLanPublish(),
      },
    });
  }

  /** 行上的三个动作（两页共用）：安装确认 / 卸载 / 删除。 */
  private lanActions(ro: boolean): LanRowActions {
    return {
      ro,
      busy: Boolean(this.lanBusy),
      busyKey: this.lanBusyKey,
      selfNodeId: this.lanMarket.self?.nodeId ?? null,
      install: (x) => this.openLanInstall(x),
      uninstall: (x) =>
        this.lanOp({ type: "market.uninstall", publisher: x.publisher, id: x.id }, `uninstall:${x.key}`),
      remove: (x) => this.lanOp({ type: "market.delete", publisher: x.publisher, id: x.id }, `remove:${x.key}`),
    };
  }

  /** D566：上传用例包 —— 分类候选就是市场上已经出现过的分类（含默认的 jira / 其他组）。 */
  private openLanUpload(e2eItems: LanMarketItem[]): void {
    openLanUpload({
      categories: lanE2eCategories(e2eItems).map((c) => c.name),
      ro: Boolean(this.host.me.public),
      // dialog-geom: 上传对话框是 alert 形确认，不装抓手（与「确认安装」同一形制）。
      overlay: (n) => this.host.overlay(n),
      send: (zips, category) => {
        this.lanUploading = true;
        this.lanProgress = tr("正在上传 {p1} 个用例包…", { p1: zips.length });
        this.paintExtIfOpen();
        this.host.send({ type: "e2e.upload", zips, category });
      },
    });
  }

  /** D248 安装前明示：原发布者 / 镜像主机 / 风险 / MCP 要自己填的变量。 */
  private openLanInstall(it: LanMarketItem): void {
    if (document.querySelector(".modal") || this.lanBusy) return;
    const modal = el("div", "modal hi");
    const form = el("form");
    form.onsubmit = (ev) => {
      ev.preventDefault();
      go();
    };
    const title = el("h2", "", tr("确认安装「{p1}」", { p1: it.name || it.id }));
    title.style.margin = "0";
    title.style.fontSize = "16px";
    const facts = [
      tr("原发布者：{p1}", { p1: `${it.nickname || it.hostname} · ${it.publisher}` }),
      tr("提供字节：{p1}", { p1: it.providerLabel || tr("本机") }),
      tr("版本：{p1} · 类型：{p2} · 校验：{p3}", { p1: it.version, p2: it.type, p3: it.sha256.slice(0, 16) }),
      tr("风险：局域网内没有签名验证，包字节只用清单里的 sha256 与大小核对。只装你信得过的。"),
    ];
    if (it.dependencies) facts.push(tr("依赖：{p1}", { p1: it.dependencies }));
    if (it.notes) facts.push(tr("备注：{p1}", { p1: it.notes }));
    if (it.needsNetwork) facts.push(tr("这个条目要联网安装包，镜像不提供字节。"));
    form.append(title, ...facts.map((t) => el("p", "settings-hint", t)));
    const vars: Record<string, string> = {};
    for (const v of it.requiredVars ?? []) {
      const input = el("input") as HTMLInputElement;
      input.type = "text";
      input.placeholder = tr("{p1}（只写进本机的配置）", { p1: v });
      input.oninput = () => (vars[v] = input.value);
      form.append(this.formRow(v, input));
    }
    const err = el("div", "err");
    const foot = el("div", "settings-foot");
    const cancel = el("button", "btn ghost", tr("取消")) as HTMLButtonElement;
    cancel.type = "button";
    cancel.onclick = () => modal.remove();
    const goBtn = el("button", "btn primary", tr("确认安装")) as HTMLButtonElement;
    goBtn.type = "submit";
    const go = () => {
      for (const v of it.requiredVars ?? []) {
        if (!vars[v]?.trim()) {
          err.textContent = tr("请填完所有变量再安装。");
          return;
        }
      }
      goBtn.disabled = true;
      modal.remove();
      this.lanE2eOps.rememberSingle(it);
      this.lanOp(
        { type: "market.install", publisher: it.publisher, id: it.id, scope: this.extScope, vars },
        `install:${it.key}`,
      );
    };
    foot.append(err, el("span", "spacer"), cancel, goBtn);
    form.append(foot);
    modal.append(form);
    // dialog-geom: 不装抓手 —— alert 形确认：同上（安装变量的表单）
    this.host.overlay(modal);
    pushEscLayer({ el: modal, onEsc: () => modal.remove() });
  }

  /** D248 两种发布入口：从已安装一键发布 + 上传手工 zip（共用 manifest.json）。 */
  private async submitLanPublish(): Promise<void> {
    const p = this.lanPublish;
    if (!p || this.lanBusy) return;
    if (p.kind === "zip") {
      if (!p.file) {
        this.host.flashSettings(tr("请先选一个 zip 文件。"), true);
        return;
      }
      this.lanBusy = this.lanReqId();
      this.paintExtIfOpen();
      try {
        const res = await fetch("/api/market/publish-zip", {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: p.file,
        });
        const out = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        this.lanBusy = null;
        this.host.flashSettings(out.ok ? tr("已保存") : String(out.error ?? tr("操作失败")), !out.ok);
        if (out.ok) this.lanPublish = null;
        this.requestLanMarket();
        this.paintExtIfOpen();
      } catch (err: any) {
        this.lanBusy = null;
        this.host.flashSettings(String(err?.message ?? err), true);
        this.paintExtIfOpen();
      }
      return;
    }
    const [label, ...rest] = p.source.split(":");
    const sourcePath = rest.join(":");
    if (!sourcePath) {
      this.host.flashSettings(tr("请先选一个来源。"), true);
      return;
    }
    const sk = label === tr("技能"),
      mcp = label === tr("MCP 服务");
    this.lanOp({
      type: "market.publish",
      input: {
        item: {
          id: p.id || p.name,
          name: p.name,
          type: sk ? "skill" : mcp ? "mcp" : "extension",
          delivery: mcp ? "config-fragment" : "archive",
          category: p.category,
          description: p.description,
          version: p.version,
        },
        source: { kind: sk ? "skill" : mcp ? "mcp" : "extension", path: sourcePath, name: p.name },
        scope: p.scope,
        cwd: this.host.session?.cwd ?? null,
      },
    });
  }

  /** The dialog the composer's 扩展 button opens. */
  openExtManager(tab?: "installed" | "ext" | "mcp" | "market"): void {
    this.host.closeSheet();
    this.host.sheetKind = "ext";
    if (tab) this.extTab = tab;
    this.extDirty = false;
    this.extVars = [];
    const back = el("div", "sheet-back");
    const sheet = el("div", "sheet settings-sheet ext-sheet");
    const head = el("div", "sheet-head");
    head.append(el("div", "sheet-title", tr("插件与 MCP")));
    const close = el("button", "btn ghost", tr("关闭"));
    close.onclick = () => this.host.closeSheet();
    head.append(close);
    const body = el("div", "settings-body");
    const host = el("div", "ext-host");
    body.append(host);
    sheet.append(head, el("div", "settings-tabs"), el("div", "settings-note"), body);
    back.append(sheet);
    attachWindowGeom("ext", {
      back,
      panel: sheet,
      min: [560, 420],
    });
    this.host.overlay(back, "window", { enter: "drawer" });
    this.host.setSheet(back);
    // D113: keep the last inventory on screen (it is the fastest thing we have); the bridge pushes a
    // fresh one in stages, so 「联网检查」 never hides the rows again.
    this.loadExtInventory();
    this.paintExtManager(host);
    if (this.extTab === "market" && this.lanSub === "library") this.host.e2e.refresh();
  }

  /**
   * Fresh inventory with online version checks. The bridge answers in stages — installed rows first,
   * then MCP servers, then versions — so this only starts the request; the spinner state lives in
   * `extInvLoading` (rows are being read) and `extCheckLoading` (the registries are being asked).
   */
  loadExtInventory(): void {
    // One inventory at a time: a second request while the first is still streaming would run the
    // MCP connections and the registry lookups twice. Remember it and re-ask when this one lands.
    if (this.extCheckLoading) {
      this.extReloadPending = true;
      return;
    }
    this.extInvLoading = true;
    this.extCheckLoading = true;
    this.host.send({
      type: "ext.inventory",
      check: true,
      ...(this.host.session?.cwd ? { cwd: this.host.session.cwd } : {}),
    });
  }

  paintExtButton(): void {
    const btn = this.extButton;
    if (!btn) return;
    btn.querySelector(".ext-badge")?.remove();
    if (this.extUpdates > 0) {
      const badge = el("span", "ext-badge", String(this.extUpdates));
      badge.title = tr("{p1} 个可以更新", { p1: this.extUpdates });
      btn.append(badge);
    }
  }

  /** 两步确认：第一次点只记时，4 秒内再点才真执行（局域网市场那几行改用按钮上的告警态）。 */
  private extArmed(key: string): boolean {
    if (this.extArm && this.extArm.key === key && Date.now() < this.extArm.until) {
      this.extArm = null;
      return true;
    }
    this.extArm = { key, until: Date.now() + 4000 };
    this.paintExtIfOpen();
    setTimeout(() => {
      if (this.extArm?.key === key && Date.now() >= this.extArm.until) {
        this.extArm = null;
        this.paintExtIfOpen();
      }
    }, 4100);
    return false;
  }
  paintExtManager(host: HTMLElement): void {
    host.replaceChildren();
    const tabs = el("div", "settings-tabs ext-tabs");
    if (this.extTab === "installed") this.extTab = "ext";
    const fillHost = host.closest<HTMLElement>(".settings-body, .st-pane");
    const isMdFill = this.extTab === "ext" || this.extTab === "mcp";
    const isE2eFill = this.extTab === "market" && (this.lanSub === "library" || this.lanSub === "e2e");
    fillHost?.classList.toggle("ext-lib-fill", isE2eFill);
    fillHost?.classList.toggle("ext-md-fill", isMdFill);
    host.closest<HTMLElement>(".sheet.ext-sheet")?.classList.toggle("ext-md-sheet", isMdFill);
    const def: ["ext" | "mcp" | "market", string][] = [
      ["ext", tr("插件市场")],
      ["mcp", tr("MCP 市场")],
      ["market", tr("局域网市场")],
    ];
    for (const [id, label] of def) {
      const b = el("button", `chip${this.extTab === id ? " on" : ""}`, label) as HTMLButtonElement;
      b.onclick = () => {
        this.extTab = id;
        if (id === "market") this.requestLanMarket();
        this.paintExtIfOpen();
      };
      tabs.append(b);
    }
    host.append(tabs);
    if (this.host.me.public)
      host.append(
        el("div", "takeover warn", tr("通过公网访问：这里只能查看，安装 / 卸载 / 更新 / 启停请在本机或局域网操作。")),
      );
    if (this.extDirty) {
      const bar = el("div", "takeover ext-reload");
      bar.append(el("span", "", tr("改动要「重新加载」后，正在运行的会话才看得到（新开的会话直接生效）。")));
      if (this.host.session?.owned) {
        const b = el("button", "btn", tr("重新加载当前会话")) as HTMLButtonElement;
        b.disabled = Boolean(this.host.session.running);
        b.title = this.host.session.running ? tr("这一轮结束后再重新加载") : "/reload";
        b.onclick = () => {
          const sessionId = this.host.currentId;
          if (!sessionId) return;
          this.host.act(() => this.host.send({ type: "reload", sessionId }));
          this.extDirty = false;
          this.paintExtIfOpen();
        };
        bar.append(b);
      }
      host.append(bar);
    }
    if (this.extVars.length) {
      host.append(
        el(
          "div",
          "takeover warn",
          tr(
            "这个 MCP 服务要用到密钥，mcp.json 里只写了变量引用。请在系统环境变量里设置：{p1}，然后重启 bridge（或至少重新加载会话）。",
            { p1: this.extVars.join(tr("、")) },
          ),
        ),
      );
    }
    if (this.extTab === "ext") this.paintPluginMarket(host);
    else if (this.extTab === "mcp") this.paintMcpMarket(host);
    else this.paintLanMarket(host);
    // console of the last command
    const run = this.host.cliRun;
    if (run && run.op !== "pkg.list" && run.op !== "mcp.list") {
      // D113: a queued command has no run id yet — say so instead of «正在运行» for something that
      // is still waiting for the resource lock.
      const queued = run.runId === null && run.code === undefined && !run.error;
      const status = run.error
        ? tr("没跑起来：{p1}", { p1: run.error })
        : queued
          ? tr("已排队 {p1}（桥按资源一个接一个跑）", { p1: run.op })
          : run.code === undefined
            ? tr("正在运行 {p1}…", { p1: run.op })
            : run.code === 0
              ? tr("{p1} 完成", { p1: run.op })
              : tr("{p1} 退出码 {p2}", { p1: run.op, p2: run.code ?? -1 });
      host.append(
        el("div", `login-result${run.error || (run.code !== undefined && run.code !== 0) ? " bad" : ""}`, status),
      );
      const pre = el("pre", "cli-out", run.out || "");
      host.append(pre);
      queueMicrotask(() => (pre.scrollTop = pre.scrollHeight));
    }
  }

  /** A local package is stored relative to its settings file: hand pi the resolved path. */
  private pkgRef(p: { source: string; path: string | null }): string {
    return /^(npm:|git:|https?:|ssh:)/.test(p.source) ? p.source : (p.path ?? p.source);
  }

  /**
   * #308: the one place that asks for a store page. One request per (query, limit) in flight: the
   * painters run on every repaint, and before this the tab switch, each inventory stage and the
   * search itself each fired their own request (five `mcp.store` calls for one tab switch).
   */
  private requestExtStore(): void {
    const store = this.extStore;
    const key = `${store.query}\u0000${store.limit}`;
    if (store.inflight === key) return;
    store.inflight = key;
    store.error = undefined;
    this.host.send({ type: "ext.store", query: store.query, limit: store.limit });
  }

  private requestMcpStore(): void {
    const store = this.mcpStore;
    const key = `${store.query}\u0000${store.limit}`;
    if (store.inflight === key) return;
    store.inflight = key;
    store.error = undefined;
    this.host.send({ type: "mcp.store", query: store.query, limit: store.limit });
  }

  /** 插件市场：列表 + 详情的主从界面。数据仍是 pi 的 npm 商店。 */
  private paintPluginMarket(host: HTMLElement): void {
    const store = this.extStore;
    // Painting never sends by itself; this is the same 「opened with nothing to show yet」 case.
    if (store.items === null && !store.error && !store.inflight) this.requestExtStore();
    const inv = this.extInv;
    const ro = Boolean(this.host.me.public);
    const installed = new Set((inv?.packages ?? []).map((p) => p.name).filter((name): name is string => Boolean(name)));
    const armedKey = this.extArm && Date.now() < this.extArm.until ? this.extArm.key : null;
    const state: PluginMarketState = {
      query: store.query,
      category: this.marketCategory,
      sort: this.marketSort,
      dir: this.marketDir,
      onlyInstalled: this.marketOnlyInstalled,
      onlyFavorites: this.marketOnlyFavorites,
      showBlocked: this.marketShowBlocked,
      visible: this.marketVisible,
      items: store.items,
      error: store.error ?? null,
      loading: Boolean(store.inflight) || (store.items === null && !store.error),
      installed,
      installedPkgs: inv?.packages ?? [],
      installedExts: inv?.extensions ?? [],
      favorites: this.marketFavorites,
      blocked: this.marketBlocked,
      scope: this.extScope,
      canProject: Boolean(this.host.session?.cwd),
      readOnly: ro,
      updates: this.extUpdates,
      ops: [...this.host.cliOps.values()],
      moreRemote:
        !store.error &&
        (((store.items?.length ?? 0) >= store.limit && store.limit < 1000) ||
          (Boolean(store.inflight) && (store.items?.length ?? 0) > 0)),
      checkedAt: inv?.checkedAt ?? null,
      checking: this.extCheckLoading && !inv?.packagesChecked,
      inventoryReady: Boolean(inv),
      packagesReady: inv?.packagesReady !== false,
      selected: this.marketSelected,
      detailTab: this.marketDetailTab,
      armedKey,
      sourceDraft: this.marketSourceDraft,
    };
    const actions: PluginMarketActions = {
      onQuery: (query) => {
        // 输入立刻写进状态（切分类 / 点卡片不会把刚打的字丢回旧值），请求仍防抖 300ms。
        this.extStore.query = query;
        this.extStore.limit = 250;
        this.marketVisible = 30;
        if (this.marketQueryTimer) clearTimeout(this.marketQueryTimer);
        this.marketQueryTimer = setTimeout(() => {
          this.marketQueryTimer = null;
          this.requestExtStore();
          this.paintExtIfOpen();
        }, 300);
      },
      onCategory: (category) => {
        this.marketCategory = category;
        this.marketVisible = 30;
        this.paintExtIfOpen();
      },
      onSort: (sort, dir) => {
        if (this.marketSort === sort && this.marketDir === dir) return;
        this.marketSort = sort;
        this.marketDir = dir;
        this.paintExtIfOpen();
      },
      onOnlyInstalled: (only) => {
        this.marketOnlyInstalled = only;
        this.paintExtIfOpen();
      },
      onOnlyFavorites: (only) => {
        this.marketOnlyFavorites = only;
        this.paintExtIfOpen();
      },
      onShowBlocked: (show) => {
        this.marketShowBlocked = show;
        this.paintExtIfOpen();
      },
      onVisible: (n) => {
        this.marketVisible = n;
        this.paintExtIfOpen();
      },
      onMoreRemote: () => {
        this.extStore.limit = Math.min(1000, this.extStore.limit + 250);
        this.marketVisible += 30;
        this.requestExtStore();
        this.paintExtIfOpen();
      },
      onSelect: (key) => {
        this.marketSelected = key;
        this.marketDetailTab = "overview";
        this.paintExtIfOpen();
      },
      onDetailTab: (tab) => {
        this.marketDetailTab = tab;
        this.paintExtIfOpen();
      },
      onInstall: (pkg) => {
        this.host.piCli(
          { op: "pkg.install", source: `npm:${pkg.name}`, local: this.extScope === "project" },
          `install:${pkg.name}`,
        );
      },
      onSourceDraft: (value) => {
        this.marketSourceDraft = value;
        this.paintExtIfOpen();
      },
      onInstallSource: (source) => {
        if (!source) return;
        this.host.piCli({ op: "pkg.install", source, local: this.extScope === "project" }, `install:${source}`);
        this.marketSourceDraft = "";
        this.paintExtIfOpen();
      },
      onUpdate: (p) => {
        this.host.piCli({ op: "pkg.update", target: this.pkgRef(p) }, `pkg:${p.source}`);
      },
      onUpdateAll: () => {
        for (const p of (inv?.packages ?? []).filter((x) => x.update))
          this.host.piCli({ op: "pkg.update", target: this.pkgRef(p) }, `pkg:${p.source}`);
        for (const m of (inv?.mcp ?? []).filter((x) => x.version.update && x.version.latest))
          this.extWrite(
            { type: "mcp.bump", file: m.source, name: m.name, version: m.version.latest },
            `mcp:${m.source}:${m.name}`,
          );
      },
      onTogglePkg: (p) => {
        this.extWrite({ type: "pkg.toggle", scope: p.scope, source: p.source, enable: !p.disabled }, `pkg:${p.source}`);
      },
      onRemovePkg: (p) => {
        const key = `pkg:${p.source}`;
        if (this.extArmed(key))
          this.host.piCli({ op: "pkg.remove", source: this.pkgRef(p), local: p.scope === "project" }, key);
      },
      onToggleExt: (x) => {
        const cwd = this.host.session?.cwd;
        this.extWrite(
          { type: "ext.toggle", id: x.id, scope: x.scope, how: x.how, enable: !x.enabled, ...(cwd ? { cwd } : {}) },
          `ext:${x.id}`,
        );
      },
      onToggleFavorite: (name) => {
        if (this.marketFavorites.has(name)) this.marketFavorites.delete(name);
        else this.marketFavorites.add(name);
        saveMarketSet(FAVORITES_KEY, this.marketFavorites);
        this.paintExtIfOpen();
      },
      onToggleBlock: (name) => {
        if (this.marketBlocked.has(name)) this.marketBlocked.delete(name);
        else this.marketBlocked.add(name);
        saveMarketSet(BLOCKED_KEY, this.marketBlocked);
        this.paintExtIfOpen();
      },
      onUnblock: (name) => {
        this.marketBlocked.delete(name);
        saveMarketSet(BLOCKED_KEY, this.marketBlocked);
        this.paintExtIfOpen();
      },
      onRefresh: () => {
        if (this.marketQueryTimer) {
          clearTimeout(this.marketQueryTimer);
          this.marketQueryTimer = null;
        }
        this.extStore.items = null;
        this.extStore.error = undefined;
        this.extStore.inflight = null;
        this.requestExtStore();
        this.paintExtIfOpen();
      },
      onRefreshInventory: () => {
        this.loadExtInventory();
        this.paintExtIfOpen();
      },
      onScope: (scope) => {
        this.extScope = scope;
        this.paintExtIfOpen();
      },
      onExportLog: () => this.exportPluginMarketLog(),
    };
    host.append(renderPluginMarket(state, actions));
  }

  /** 插件市场的「导出日志」：当前目录 + 已装清单 + 在途操作，纯文本，不上传。 */
  private exportPluginMarketLog(): void {
    const lines: string[] = [
      "# pi plugin market",
      `generated: ${new Date().toISOString()}`,
      `query: ${this.extStore.query || "(empty)"}`,
      `category: ${this.marketCategory}`,
      `sort: ${this.marketSort} ${this.marketDir}`,
      `installed: ${(this.extInv?.packages ?? []).map((p) => `${p.name}@${p.version ?? "?"}`).join(", ") || "(none)"}`,
      `ops: ${[...this.host.cliOps.values()].map((op) => `${op.op}:${op.state}`).join(", ") || "(none)"}`,
      `catalog: ${this.extStore.items?.length ?? 0} packages`,
      "",
    ];
    for (const p of this.extStore.items ?? []) {
      lines.push(`${p.name}\t${p.version}\t${p.monthly}\t${p.owner ?? p.publisher ?? ""}\t${p.link}`);
    }
    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "pi-plugin-market.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** MCP 市场：主从详情；左边是 Registry + 本机已装的 MCP，右边是详情与安装表单。 */
  private paintMcpMarket(host: HTMLElement): void {
    const store = this.mcpStore;
    if (store.items === null && !store.error && !store.inflight) this.requestMcpStore();
    const inv = this.extInv;
    const ro = Boolean(this.host.me.public);
    const installedText = [
      ...(inv?.mcp ?? []).flatMap((m) => [m.version?.identifier ?? "", m.transport ?? ""]),
      ...(inv?.mcpAdapter ?? []).map((a) => a.transport ?? ""),
    ]
      .filter(Boolean)
      .join("\n");
    const mcpErrors: string[] = [];
    if (inv?.mcpReady) {
      if (inv.mcpError) mcpErrors.push(tr("pi mcp list 出错：{p1}", { p1: inv.mcpError }));
      for (const bad of inv.mcpErrors ?? []) mcpErrors.push(tr("pi 跳过了这个 MCP 条目：{p1}", { p1: bad }));
      if (inv.mcpNote)
        mcpErrors.push(
          /not trusted/i.test(inv.mcpNote)
            ? tr(
                "项目未受信任：pi 不会读这里的 .pi/mcp.json，装在本项目的 MCP 不生效（在该项目里启动一次 pi 即可信任）。",
              )
            : inv.mcpNote,
        );
    }
    const armedKey = this.extArm && Date.now() < this.extArm.until ? this.extArm.key : null;
    const state: McpMarketState = {
      query: store.query,
      category: this.mcpCategory,
      sort: this.mcpSort,
      dir: this.mcpDir,
      items: store.items,
      error: store.error ?? null,
      loading: Boolean(store.inflight) || (store.items === null && !store.error),
      installedMcp: inv?.mcp ?? [],
      mcpErrors,
      adapters: inv?.mcpAdapter ?? [],
      installedText,
      readOnly: ro,
      scope: this.extScope,
      canProject: Boolean(this.host.session?.cwd),
      building: Boolean(store.building),
      starsComplete: Boolean(store.starsComplete),
      hasToken: Boolean(store.hasToken),
      truncated: Boolean(store.truncated),
      onlyInstalled: this.mcpOnlyInstalled,
      visible: this.mcpVisible,
      ops: [...this.host.cliOps.values()],
      selected: this.mcpSelected,
      detailTab: this.mcpDetailTab,
      formItem: this.mcpForm?.item ?? null,
      manual: { ...this.mcpManual },
      checkedAt: inv?.checkedAt ?? null,
      mcpReady: Boolean(inv?.mcpReady),
      checking: this.extCheckLoading && !inv?.versionsChecked,
      armedKey,
    };
    const actions: McpMarketActions = {
      onQuery: (query) => {
        this.mcpStore.query = query;
        this.mcpVisible = 30;
        if (this.mcpQueryTimer) clearTimeout(this.mcpQueryTimer);
        this.mcpQueryTimer = setTimeout(() => {
          this.mcpQueryTimer = null;
          this.requestMcpStore();
          this.paintExtIfOpen();
        }, 300);
      },
      onCategory: (category) => {
        this.mcpCategory = category;
        this.mcpVisible = 30;
        this.paintExtIfOpen();
      },
      onSort: (sort, dir) => {
        if (this.mcpSort === sort && this.mcpDir === dir) return;
        this.mcpSort = sort;
        this.mcpDir = dir;
        this.paintExtIfOpen();
      },
      onOnlyInstalled: (only) => {
        this.mcpOnlyInstalled = only;
        this.paintExtIfOpen();
      },
      onVisible: (n) => {
        this.mcpVisible = n;
        this.paintExtIfOpen();
      },
      onSelect: (key) => {
        this.mcpSelected = key;
        this.mcpDetailTab = "overview";
        this.paintExtIfOpen();
      },
      onDetailTab: (tab) => {
        this.mcpDetailTab = tab;
        this.paintExtIfOpen();
      },
      onOpenInstall: (item) => {
        const first = Math.max(
          0,
          item.options.findIndex((o) => !o.unavailable),
        );
        this.mcpForm = {
          item: item.name,
          name: freeName(serverNameFor(item.name, item.title), inv?.mcp ?? []),
          option: first,
          values: {},
          exposure: "",
          description: "",
          local: this.extScope === "project",
        };
        this.mcpSelected = `reg:${item.name}`;
        this.mcpDetailTab = "config";
        this.paintExtIfOpen();
      },
      renderInstallForm: (panel, item) => {
        panel.append(this.mcpInstallForm(item));
      },
      onUpdate: (m) => {
        this.extWrite(
          { type: "mcp.bump", file: m.source, name: m.name, version: m.version.latest },
          `mcp:${m.source}:${m.name}`,
        );
      },
      onUpdateAll: () => {
        for (const p of (inv?.packages ?? []).filter((x) => x.update))
          this.host.piCli({ op: "pkg.update", target: this.pkgRef(p) }, `pkg:${p.source}`);
        for (const m of (inv?.mcp ?? []).filter((x) => x.version.update && x.version.latest))
          this.extWrite(
            { type: "mcp.bump", file: m.source, name: m.name, version: m.version.latest },
            `mcp:${m.source}:${m.name}`,
          );
      },
      onToggleServer: (m: McpInstalledServer) => {
        this.extWrite(
          { type: "mcp.toggle", file: m.source, name: m.name, enable: !m.enabled },
          `mcp:${m.source}:${m.name}`,
        );
      },
      onLogin: (m) => {
        this.host.piCli({ op: "mcp.login", name: m.name }, `mcp:${m.source}:${m.name}`);
      },
      onRemove: (m) => {
        const key = `mcp:${m.source}:${m.name}`;
        if (this.extArmed(key)) this.host.piCli({ op: "mcp.remove", name: m.name, local: m.scope === "project" }, key);
      },
      isInstalled: (identifier) => this.mcpInstalled(identifier, installedText),
      onRefresh: () => {
        if (this.mcpQueryTimer) {
          clearTimeout(this.mcpQueryTimer);
          this.mcpQueryTimer = null;
        }
        this.mcpStore.items = null;
        this.mcpStore.error = undefined;
        this.mcpStore.inflight = null;
        this.requestMcpStore();
        this.paintExtIfOpen();
      },
      onRefreshInventory: () => {
        this.loadExtInventory();
        this.paintExtIfOpen();
      },
      onExportLog: () => this.exportMcpMarketLog(),
      onManualInput: (field, value) => {
        this.mcpManual[field] = value;
        this.paintExtIfOpen();
      },
      onManualAdd: () => {
        const parts = this.mcpManual.cmd.trim().split(/\s+/).filter(Boolean);
        const name = this.mcpManual.name.trim();
        if (!name || (!this.mcpManual.url.trim() && !parts.length)) {
          this.host.flashToast(tr("填服务名，再填 URL 或启动命令"), true, 2500);
          return;
        }
        this.host.piCli(
          {
            op: "mcp.add",
            name,
            url: this.mcpManual.url.trim() || undefined,
            command: parts[0],
            args: parts.slice(1),
            local: this.extScope === "project",
          },
          "mcpadd:manual",
        );
        this.mcpManual = { name: "", url: "", cmd: "" };
        this.paintExtIfOpen();
      },
      onScope: (scope) => {
        this.extScope = scope;
        this.paintExtIfOpen();
      },
    };
    host.append(renderMcpMarket(state, actions));
  }

  /** MCP 市场的导出日志：当前目录 + 已装 MCP + 在途操作。 */
  private exportMcpMarketLog(): void {
    const lines: string[] = [
      "# pi MCP market",
      `generated: ${new Date().toISOString()}`,
      `query: ${this.mcpStore.query || "(empty)"}`,
      `category: ${this.mcpCategory}`,
      `sort: ${this.mcpSort} ${this.mcpDir}`,
      `installed: ${(this.extInv?.mcp ?? []).map((m) => `${m.name}@${m.version?.version ?? "?"}`).join(", ") || "(none)"}`,
      `catalog: ${this.mcpStore.items?.length ?? 0} servers`,
      "",
    ];
    for (const m of this.mcpStore.items ?? []) {
      lines.push(`${m.name}\t${m.version}\t${m.stars}\t${m.repo ?? ""}\t${m.title}`);
    }
    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "pi-mcp-market.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** #308: whole-token match, so `exa` never counts as installed because `exa-search` is. */
  private mcpInstalled(identifier: string, haystack: string): boolean {
    const esc = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[\\s="'([{])${esc}(?=$|[\\s@/"'\\]),:])`).test(haystack);
  }

  /** Name, required fields (secrets become ${VAR}), scope; advanced: exposure, description. */
  private mcpInstallForm(m: StoreMcpItem): HTMLElement {
    const f = this.mcpForm!;
    const box = el("div", "ext-form");
    if (m.options.length > 1) {
      const pick = el("select", "ns-input") as HTMLSelectElement;
      m.options.forEach((o, i) => {
        const opt = new Option(
          tr("{p1}{p2}", {
            p1: o.label,
            p2: o.unavailable ? tr("（{p1}）", { p1: o.unavailable.split("：")[0] }) : "",
          }),
          String(i),
        );
        opt.disabled = Boolean(o.unavailable);
        pick.append(opt);
      });
      pick.value = String(f.option);
      pick.onchange = () => {
        f.option = Number(pick.value);
        // 已填的值不清：换一种运行方式（npm ↔ docker）问的往往是同一批 env，清空只会让人重填。
        this.paintExtIfOpen();
      };
      box.append(this.formRow(tr("运行方式"), pick));
    }
    // #308: a reindex or a new search can replace the row under an open form; a stale index must not
    // make this throw on `opt.env` and take the whole manager down with it.
    if (!m.options[f.option]) f.option = 0;
    const opt = m.options[f.option];
    if (!opt) return box;
    const name = el("input", "ns-input mono") as HTMLInputElement;
    name.value = f.name;
    name.placeholder = tr("字母、数字、「-」和「_」");
    const nameHint = el("div", "ext-namehint");
    box.append(this.formRow(tr("服务名"), name), nameHint);
    const secretHints: { node: HTMLElement; field: McpFieldView; isHeader: boolean }[] = [];
    const field = (key: string, fd: McpFieldView) => {
      if (fd.secret) {
        const hintNode = el("span", "settings-hint");
        secretHints.push({ node: hintNode, field: fd, isHeader: !key.startsWith("env:") });
        box.append(this.formRow(`${fd.name}${fd.required ? " *" : ""}`, hintNode));
        return;
      }
      const input = el("input", "ns-input mono") as HTMLInputElement;
      input.placeholder = fd.description || (fd.required ? tr("必填") : tr("可选"));
      input.value = f.values[key] ?? fd.default ?? "";
      if (input.value) f.values[key] = input.value;
      input.oninput = () => (f.values[key] = input.value);
      box.append(this.formRow(`${fd.name}${fd.required ? " *" : ""}`, input));
    };
    for (const e of opt.env) field(`env:${e.name}`, e);
    for (const h of opt.headers) field(`header:${h.name}`, h);
    if (opt.kind === "remote") box.append(this.formRow(tr("地址"), el("code", "settings-hint", opt.url ?? "")));
    else
      box.append(
        this.formRow(tr("包"), el("code", "settings-hint", `${opt.identifier}${opt.version ? ` ${opt.version}` : ""}`)),
      );
    const adv = el("details", "ns-advanced");
    adv.append(el("summary", "", tr("高级")));
    const exp = el("select", "ns-input") as HTMLSelectElement;
    // D161: 「codemode」跟 pi 的 codemode.mode 撞名，这里其实是 MCP 的暴露方式；空值就是 pi 的默认
    // codemode（模型自己写脚本调），以前这条写成了 deferred，照它选会白降一档（D379）。
    exp.append(
      new Option(tr("默认（codemode：模型自己写脚本调，也能用 searchTools 找）"), ""),
      new Option("deferred", "deferred"),
      new Option("direct", "direct"),
      new Option("hidden", "hidden"),
    );
    exp.value = f.exposure;
    exp.onchange = () => (f.exposure = exp.value);
    const desc = el("input", "ns-input") as HTMLInputElement;
    desc.placeholder = tr("描述（写进系统提示词，帮模型知道它能做什么）");
    desc.value = f.description;
    desc.oninput = () => (f.description = desc.value);
    const advGrid = el("div", "ns-adv-grid");
    advGrid.append(this.formRow(tr("MCP 暴露方式"), exp), this.formRow(tr("描述"), desc));
    adv.append(advGrid);
    box.append(adv);
    const foot = el("div", "settings-foot");
    const cancel = el("button", "btn ghost", tr("取消")) as HTMLButtonElement;
    cancel.onclick = () => {
      this.mcpForm = null;
      this.paintExtIfOpen();
    };
    const go = el("button", "btn primary") as HTMLButtonElement;
    const idleLabel = tr("安装到{p1}", { p1: this.extScope === "project" ? tr("当前项目") : tr("全局") });
    const installed = this.extInv?.mcp ?? [];
    // D379: 名字是可编辑的，所以「这一装会不会替换掉谁」必须跟着输入重算；空名 / 非法字符点下去
    // 只会让 pi 报一句 stderr，按钮当场拦住。同名分两种：同目标档才是替换，项目档里面的同名只会盖住全局的。
    const target = this.extScope;
    // 输入事件与点击看同一份判断：点击前先 syncName() 一遍，比再算一次更不容易漂。
    let check = checkName(f.name, installed, target);
    const syncName = () => {
      f.name = name.value.trim();
      check = checkName(f.name, installed, target);
      const running = this.host.opLabel(`mcpadd:${f.item}`, tr("安装中…"));
      nameHint.textContent = !check.ok
        ? (check.problem ?? "")
        : check.taken
          ? tr("已有同名服务器（{p1}）：这一装会替换它的配置。", { p1: check.taken.name })
          : check.shadow
            ? tr("全局已有同名服务器（{p1}）：项目档会盖住它。", { p1: check.shadow.name })
            : "";
      nameHint.classList.toggle("warn", check.ok && Boolean(check.taken));
      nameHint.classList.toggle("bad", !check.ok);
      for (const h of secretHints) {
        h.node.textContent = tr("密钥：mcp.json 里写成 ${{p1}}，请在系统环境变量里设置它。{p2}", {
          p1: secretVarName(f.name, h.field.name, h.isHeader),
          p2: h.field.description ? ` ${h.field.description}` : "",
        });
      }
      go.disabled = Boolean(this.host.me.public) || Boolean(running) || Boolean(opt.unavailable) || !check.ok;
      paintBusyButton(go, running ?? (check.ok && check.taken ? tr("替换安装") : idleLabel), Boolean(running));
    };
    go.onclick = () => {
      syncName();
      if (!check.ok) return;
      this.host.piCli(
        {
          type: "mcp.install",
          option: opt,
          name: f.name,
          overwrite: Boolean(check.taken),
          values: f.values,
          local: this.extScope === "project",
          exposure: f.exposure,
          description: f.description,
        },
        `mcpadd:${f.item}`,
      );
    };
    foot.append(el("span", "spacer"), cancel, go);
    box.append(foot);
    name.oninput = syncName;
    // 撞名 / 空名的第一屏就要说清楚，别等点了按钮退回来才提示。
    syncName();
    return box;
  }

  private formRow(label: string, input: HTMLElement): HTMLElement {
    const row = el("label", "settings-row");
    row.append(el("span", "settings-label", label), input);
    return row;
  }

  /** 扩展管理器与市场的回包（从 App.onMessage 搬来，docs/PLAN-app-split.md 第 3 阶段）；认领了返回 true，否则交回 App。
   *  `msg: any` 与 App.onMessage / scratch.handle 同一约定：帧只有类型名表，字段没有逐帧类型；case 标签仍由 `ServerFrameType` 检查。 */
  private onMarketOp(msg: Record<string, unknown>): void {
    const rid = typeof msg.reqId === "string" ? msg.reqId : null;
    if (!rid || this.lanBusy === rid) this.lanBusy = null;
    if (!this.lanBusy) this.lanBusyKey = null;
    this.lanProgress = null;
    const ok = Boolean(msg.ok);
    const op = typeof msg.op === "string" ? msg.op : "";
    const err = typeof msg.error === "string" && msg.error ? msg.error : undefined;
    const res = this.lanE2eOps.onMarketOp(ok, op, err);
    if (res.handledQueue) return;
    if (!res.flashed) this.host.flashSettings(ok ? tr("已保存") : (err ?? tr("操作失败")), !ok);
    if (ok && op === "market.publish") this.lanPublish = null;
    this.requestLanMarket();
    this.paintExtIfOpen();
  }

  handleMsg(msg: any): boolean {
    switch (msg.type as ServerFrameType) {
      case "ext.store":
        // #308: cleared before the guard — a reply for the previous query still ends that request.
        this.extStore.inflight = null;
        if (String(msg.query ?? "") !== this.extStore.query) break;
        this.extStore.items = Array.isArray(msg.items) ? msg.items : [];
        this.extStore.error = msg.error ? errText(msg) : msg.error;
        this.paintExtIfOpen();
        break;
      case "mcp.index":
        // D81/D171: the ranked index finished building in the background — forget what is on screen (and
        // what the tab switch would show later) so the next paint re-asks. Unranked registry results
        // become the ranking without a retype. `paintMcpMarket` sends `mcp.store` itself when `items` is null.
        this.mcpStore.items = null;
        this.mcpStore.inflight = null;
        this.mcpStore.building = false;
        // A failed first search left `error` set; `paintMcpMarket` only re-asks when there is no error, so
        // keeping it would pin the page on 「没读出来」 forever and the index would never show up.
        this.mcpStore.error = undefined;
        if (
          this.extTab === "mcp" &&
          (this.host.sheetKind === "ext" || (this.host.sheetKind === "settings" && this.host.settingsTab === "ext"))
        )
          this.paintExtIfOpen();
        break;
      case "mcp.store":
        this.mcpStore.inflight = null;
        if (String(msg.query ?? "") !== this.mcpStore.query) break;
        this.mcpStore = {
          ...this.mcpStore,
          items: Array.isArray(msg.items) ? msg.items : [],
          error: msg.error ? errText(msg) : msg.error,
          building: Boolean(msg.building),
          starsComplete: Boolean(msg.starsComplete),
          hasToken: Boolean(msg.hasToken),
          truncated: Boolean(msg.truncated),
        };
        this.paintExtIfOpen();
        break;
      case "ext.changed":
        this.extDirty = true;
        if (Array.isArray(msg.vars) && msg.vars.length) this.extVars = msg.vars.map(String);
        this.loadExtInventory();
        break;
      case "ext.error":
        this.host.flashSettings(String(msg.message ?? tr("操作失败")), true);
        break;
      case "market.list": {
        const rid = typeof msg.reqId === "string" ? msg.reqId : null;
        if (rid && this.lanMarket.inflight !== rid) break;
        this.lanMarket = {
          items: Array.isArray(msg.items) ? (msg.items as LanMarketItem[]) : [],
          peers: Array.isArray(msg.peers) ? (msg.peers as LanMarketPeer[]) : [],
          self:
            msg.self && typeof msg.self === "object"
              ? (msg.self as { nodeId: string; nickname: string; hostname: string })
              : null,
          generatedAt: Number(msg.generatedAt) || 0,
          truncated: Boolean(msg.truncated),
          error: msg.error ? String(msg.error) : undefined,
        };
        this.paintExtIfOpen();
        break;
      }
      case "market.sources": {
        const rid = typeof msg.reqId === "string" ? msg.reqId : null;
        if (rid && this.lanSources.inflight !== rid) break;
        this.lanSources = {
          skills: Array.isArray(msg.skills) ? (msg.skills as LanMarketSource[]) : [],
          extensions: Array.isArray(msg.extensions) ? (msg.extensions as LanMarketSource[]) : [],
          mcp: Array.isArray(msg.mcp) ? (msg.mcp as LanMarketSource[]) : [],
          loaded: true,
        };
        this.paintExtIfOpen();
        break;
      }
      case "market.progress":
        this.lanProgress = String(msg.text ?? "");
        this.paintExtIfOpen();
        break;
      case "market.op":
        this.onMarketOp(msg as Record<string, unknown>);
        break;
      case "e2e.published": {
        // 面板自己发布的那一包由用例库面板提示；只有「这一页发起的上传」才归这里。
        if (!this.lanUploading) return false;
        this.lanUploading = false;
        this.lanProgress = null;
        // 回包是 `any`：先收成一块带类型的，后面的取值就不会踩 no-unsafe-member-access。
        const up = msg as { failed?: { name?: string; error?: string }[]; total?: number };
        if (up.failed?.length) showPublishErrors(up.failed, up.total);
        else this.host.flashSettings(tr("已上传 {p1} 个用例包", { p1: up.total ?? 0 }), false);
        this.requestLanMarket();
        this.paintExtIfOpen();
        break;
      }
      case "market.changed":
        this.requestLanMarket();
        break;
      default:
        return false;
    }
    return true;
  }
}
