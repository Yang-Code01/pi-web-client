import {
  BLOCKED_KEY,
  FAVORITES_KEY,
  loadMarketSet,
  type MarketActions,
  type MarketDir,
  type MarketSort,
  type MarketTab,
  type MarketViewState,
  RECENT_HIDDEN_KEY,
  renderPluginMarket,
  saveMarketSet,
} from "./pluginmarket.ts";
import {
  type McpCategory,
  type McpDir,
  type McpMarketActions,
  type McpMarketState,
  type McpSort,
  type McpTab,
  renderMcpMarket,
} from "./mcpmarket.ts";
import { createEl as el } from "./chat.ts";
import { errText, fmtNum, fmtTime, tr } from "./i18n/index.ts";
import { pushEscLayer, type SurfaceKind, type SurfaceOpts } from "./modal.ts";
import { attachWindowGeom } from "./dialoggeom.ts";
import { checkName, freeName, secretVarName, serverNameFor } from "./mcpstore.ts";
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
  type: "skill" | "extension" | "mcp";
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

/** 运行时面板里的一行「闲了多久」（D120 / #77）：秒 / 分 / 时三个粒度就够，单位走词典。 */
export function idleLabel(ms: number): string {
  if (ms < 60_000) return tr("{p1} 秒", { p1: fmtNum(Math.max(0, Math.round(ms / 1000))) });
  if (ms < 3_600_000) return tr("{p1} 分钟", { p1: fmtNum(Math.round(ms / 60_000)) });
  return tr("{p1} 小时", { p1: fmtNum(Math.round(ms / 3_600_000)) });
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

  /** 插件市场（照 dshmarket 重画）：内层页签 / 分类 / 排序 / 收藏与屏蔽都只存在本机。 */
  private marketTab: MarketTab = "discover";

  private marketCategory = "all";

  private marketSort: MarketSort = "downloads";

  private marketDir: MarketDir = "desc";

  private marketOnlyInstalled = false;

  private marketVisible = 30;

  private marketFavorites: Set<string> = loadMarketSet(FAVORITES_KEY);

  private marketBlocked: Set<string> = loadMarketSet(BLOCKED_KEY);

  private marketQueryTimer: ReturnType<typeof setTimeout> | null = null;

  private marketRecentHidden = (() => {
    try {
      return localStorage.getItem(RECENT_HIDDEN_KEY) === "1";
    } catch {
      return false;
    }
  })();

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

  private mcpTab: McpTab = "discover";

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

  private lanPublish: {
    kind: "installed" | "zip";
    source: string;
    id: string;
    name: string;
    category: string;
    description: string;
    version: number;
    scope: "global" | "project";
    file: File | null;
  } | null = null;

  private lanBusy: string | null = null;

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

  /**
   * D113: a write that just edits a file (启用 / 停用 an extension or MCP server, bump a channel's
   * version). No console: the bridge answers with `ext.op` running / done for this `reqId`.
   */
  private extWrite(req: Record<string, unknown>, key: string): void {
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

  private lanOp(req: Record<string, unknown>): void {
    const reqId = this.lanReqId();
    this.lanBusy = reqId;
    this.lanProgress = null;
    this.host.act(() => {
      this.host.send({ ...req, reqId, ...(this.host.session?.cwd ? { cwd: this.host.session.cwd } : {}) });
      this.paintExtIfOpen();
    });
  }

  private lanBytes(n: number): string {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${(v / 1024 / 1024).toFixed(1)} MB`;
  }

  /** D248 第四 tab：公告与 blobs 解耦，确认页分列原发布者与提供字节的镜像。 */
  private paintLanMarket(host: HTMLElement): void {
    const ro = Boolean(this.host.me.public);
    const state = this.lanMarket;
    if (!this.lanSources.loaded && !this.lanSources.inflight) this.requestLanSources();
    const bar = el("div", "settings-foot");
    const refresh = el("button", "btn", state.loading ? tr("查询中…") : tr("刷新")) as HTMLButtonElement;
    refresh.disabled = Boolean(state.loading || this.lanBusy);
    refresh.onclick = () => this.requestLanMarket();
    const self = state.self;
    bar.append(
      el(
        "span",
        "settings-hint",
        self
          ? tr("本机：{p1}", { p1: `${self.nickname || self.hostname} · ${self.nodeId.slice(0, 8)}` })
          : tr("正在连接局域网…"),
      ),
      el("span", "spacer"),
      refresh,
    );
    host.append(bar);
    if (self) {
      const peers = state.peers.filter((p) => !p.self);
      const good = peers.filter((p) => p.ok && !p.unsupported).length;
      const old = peers.filter((p) => p.unsupported).length;
      host.append(
        el(
          "div",
          "settings-hint",
          tr("在线节点 {p1} 个，其中 {p2} 个支持市场、{p3} 个是旧节点。", { p1: peers.length, p2: good, p3: old }),
        ),
      );
    }
    if (state.error) host.append(el("div", "takeover warn", state.error));
    if (this.lanProgress) host.append(el("div", "settings-hint", this.lanProgress));
    if (state.truncated) host.append(el("div", "takeover warn", tr("有节点的清单太长被截断了，旧条目可能没显示。")));
    if (!state.items.length) {
      host.append(el("div", "settings-hint", state.loading ? tr("查询中…") : tr("没有找到")));
    } else {
      const list = el("div", "login-list");
      for (const it of state.items) list.append(this.lanMarketRow(it, ro));
      host.append(list);
    }
    this.lanPublishForm(host, ro);
  }

  private lanMarketRow(it: LanMarketItem, ro: boolean): HTMLElement {
    const row = el("div", "login-row");
    const name = el("div", "login-name");
    const tags: string[] = [
      it.type === "skill" ? tr("技能") : it.type === "extension" ? tr("扩展") : tr("MCP 服务"),
      `v${it.version}`,
    ];
    if (it.needsNetwork) tags.push(tr("需联网"));
    if (it.needsVars) tags.push(tr("需填变量"));
    if (it.installed) tags.push(it.hasUpdate ? tr("有新版本") : tr("已安装"));
    name.append(el("strong", "", it.name || it.id), el("span", "ext-kind", ` · ${tags.join(" · ")}`));
    name.append(
      el(
        "div",
        "ext-desc",
        [
          it.description,
          it.category ? tr("分类：{p1}", { p1: it.category }) : "",
          it.delivery === "archive" ? this.lanBytes(it.size) : tr("无实体包"),
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    name.append(
      el(
        "div",
        "ext-desc",
        tr("原发布者：{p1} · 提供字节：{p2} · sha256 {p3}", {
          p1: `${it.nickname || it.hostname} · ${it.publisher.slice(0, 8)}`,
          p2: it.providerLabel || tr("本机"),
          p3: it.sha256.slice(0, 12),
        }),
      ),
    );
    if (it.dependencies) name.append(el("div", "ext-desc", tr("依赖：{p1}", { p1: it.dependencies })));
    if (it.notes) name.append(el("div", "ext-desc", tr("备注：{p1}", { p1: it.notes })));
    const acts = el("div", "login-acts");
    const install = el(
      "button",
      it.installed && !it.hasUpdate ? "btn" : "btn primary",
      it.installed && it.hasUpdate ? tr("更新") : tr("安装"),
    ) as HTMLButtonElement;
    install.disabled = ro || Boolean(this.lanBusy) || (it.delivery === "archive" && !it.providers.length);
    install.onclick = () => this.openLanInstall(it);
    acts.append(install);
    if (it.installed) {
      const rm = el("button", "btn ghost", tr("卸载")) as HTMLButtonElement;
      rm.disabled = ro || Boolean(this.lanBusy);
      rm.onclick = () => {
        if (!this.extArmed(`market-uninstall:${it.key}`)) {
          this.paintExtIfOpen();
          return;
        }
        this.lanOp({ type: "market.uninstall", publisher: it.publisher, id: it.id });
      };
      acts.append(rm);
    }
    if (this.lanMarket.self?.nodeId === it.publisher) {
      const del = el("button", "btn ghost", tr("删除")) as HTMLButtonElement;
      del.disabled = ro || Boolean(this.lanBusy);
      del.onclick = () => {
        if (!this.extArmed(`market-delete:${it.key}`)) {
          this.paintExtIfOpen();
          return;
        }
        this.lanOp({ type: "market.delete", publisher: it.publisher, id: it.id });
      };
      acts.append(del);
    }
    row.append(name, acts);
    return row;
  }

  /** D248 安装前明示：原发布者 / 镜像主机 / 风险 / MCP 要自己填的变量。 */
  private openLanInstall(it: LanMarketItem): void {
    if (document.querySelector(".modal")) return;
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
      this.lanOp({ type: "market.install", publisher: it.publisher, id: it.id, scope: this.extScope, vars });
    };
    foot.append(err, el("span", "spacer"), cancel, goBtn);
    form.append(foot);
    modal.append(form);
    // dialog-geom: 不装抓手 —— alert 形确认：同上（安装变量的表单）
    this.host.overlay(modal);
    pushEscLayer({ el: modal, onEsc: () => modal.remove() });
  }

  /** D248 两种发布入口：从已安装一键发布 + 上传手工 zip（共用 manifest.json）。 */
  private lanPublishForm(host: HTMLElement, ro: boolean): void {
    const wrap = el("details", "ext-form");
    wrap.open = true;
    wrap.append(el("summary", "", tr("发布到局域网市场")));
    const hint = el(
      "div",
      "settings-hint",
      tr("每个用户都能上传技能、扩展、MCP 服务。分类只是各人本地自建的归类路径，不校验成员身份。"),
    );
    wrap.append(hint);
    const p = this.lanPublish ?? {
      kind: "installed" as const,
      source: "",
      id: "",
      name: "",
      category: tr("其他"),
      description: "",
      version: 1,
      scope: this.extScope,
      file: null,
    };
    const kind = el("select", "ns-input") as HTMLSelectElement;
    kind.append(new Option(tr("从已安装发布"), "installed"), new Option(tr("上传手工 zip"), "zip"));
    kind.value = p.kind;
    wrap.append(this.formRow(tr("发布方式"), kind));
    const source = el("select", "ns-input") as HTMLSelectElement;
    const id = el("input", "ns-input") as HTMLInputElement;
    const name = el("input", "ns-input") as HTMLInputElement;
    const category = el("input", "ns-input") as HTMLInputElement;
    const description = el("input", "ns-input") as HTMLInputElement;
    const version = el("input", "ns-input") as HTMLInputElement;
    const file = el("input") as HTMLInputElement;
    const scope = el("select", "ns-input") as HTMLSelectElement;
    const sync = () => {
      this.lanPublish = {
        kind: kind.value === "zip" ? "zip" : "installed",
        source: source.value,
        id: id.value.trim(),
        name: name.value.trim(),
        category: category.value.trim(),
        description: description.value.trim(),
        version: Number(version.value) || 1,
        scope: scope.value === "project" ? "project" : "global",
        file: file.files?.[0] ?? p.file,
      };
    };
    const fillSources = () => {
      source.replaceChildren();
      if (kind.value === "zip") {
        source.append(new Option(tr("zip 根目录要有 manifest.json，文件放 payload/"), ""));
        return;
      }
      const groups: [string, LanMarketSource[]][] = [
        [tr("技能"), this.lanSources.skills],
        [tr("扩展"), this.lanSources.extensions],
        [tr("MCP 服务"), this.lanSources.mcp],
      ];
      for (const [label, list] of groups)
        for (const s of list) {
          const suffix = s.scope === "project" ? " · " + tr("当前项目") : "";
          source.append(new Option(label + " · " + s.name + suffix, label + ":" + s.path));
        }
      if (!source.options.length) source.append(new Option(tr("没有找到"), ""));
    };
    kind.onchange = () => {
      sync();
      fillSources();
      this.paintExtIfOpen();
    };
    scope.append(new Option(tr("装到全局"), "global"), new Option(tr("装到当前项目"), "project"));
    scope.value = p.scope;
    scope.disabled = !this.host.session?.cwd;
    scope.onchange = () => {
      sync();
      this.extScope = scope.value === "project" ? "project" : "global";
    };
    id.placeholder = tr("标识（同一发布者内唯一）");
    name.placeholder = tr("名称");
    category.placeholder = tr("分类（例：公司 / 项目 / 其他）");
    description.placeholder = tr("描述（可选）");
    version.type = "number";
    version.min = "1";
    version.value = String(p.version);
    file.type = "file";
    file.accept = ".zip,application/zip";
    id.value = p.id;
    name.value = p.name;
    category.value = p.category;
    description.value = p.description;
    for (const input of [id, name, category, description, version, file, source]) input.onchange = () => sync();
    fillSources();
    source.value = p.source;
    if (kind.value === "installed") {
      const chosen = this.lanSources.skills
        .concat(this.lanSources.extensions, this.lanSources.mcp)
        .find((s) => p.source.endsWith(s.path));
      if (chosen && !p.name) {
        name.value = chosen.name;
        id.value = chosen.id;
      }
      wrap.append(
        this.formRow(tr("来源"), source),
        this.formRow(tr("标识"), id),
        this.formRow(tr("名称"), name),
        this.formRow(tr("分类"), category),
        this.formRow(tr("描述"), description),
        this.formRow(tr("版本"), version),
      );
    } else {
      wrap.append(
        this.formRow(tr("zip 文件"), file),
        el("div", "settings-hint", tr("手工 zip 的发布者、昵称、主机名、时间以本机为准。")),
      );
    }
    wrap.append(this.formRow(tr("装到"), scope));
    const submit = el("button", "btn primary", tr("发布")) as HTMLButtonElement;
    submit.disabled = ro || Boolean(this.lanBusy);
    submit.onclick = () => {
      sync();
      this.submitLanPublish();
    };
    const foot = el("div", "settings-foot");
    foot.append(el("span", "spacer"), submit);
    wrap.append(foot);
    host.append(wrap);
  }

  private async submitLanPublish(): Promise<void> {
    const p = this.lanPublish;
    if (!p) return;
    const reqId = this.lanReqId();
    this.lanBusy = reqId;
    if (p.kind === "zip") {
      if (!p.file) {
        this.host.flashSettings(tr("请先选一个 zip 文件。"), true);
        this.lanBusy = null;
        return;
      }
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
      this.lanBusy = null;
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
  openExtManager(tab: "installed" | "ext" | "mcp" | "market" = "ext"): void {
    this.host.closeSheet();
    this.host.sheetKind = "ext";
    this.extTab = tab;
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

  private extArmed(key: string): boolean {
    if (this.extArm && this.extArm.key === key && Date.now() < this.extArm.until) {
      this.extArm = null;
      return true;
    }
    this.extArm = { key, until: Date.now() + 4000 };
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

  /**
   * The 已安装 page, embedded in a market's inner tab: `plugins` (pi packages + loose extensions) in
   * the plugin market, `mcp` (servers + the manual add form) in the MCP market. Rows use the market's
   * card look (`.ext-row`), not the old settings rows, so the two halves of the dialog read as one.
   */
  private paintExtInstalled(host: HTMLElement, part: "plugins" | "mcp"): void {
    const inv = this.extInv;
    // D113: no global busy flag any more — each row waits for its own operation, the rest stay live.
    const ro = Boolean(this.host.me.public);
    const cwd = this.host.session?.cwd;
    const top = el("div", "ext-inst-top");
    const hint = el("span", "ext-inst-hint");
    const connecting = part === "mcp" && inv && !inv.mcpReady;
    const listing = part === "plugins" && inv?.packagesReady === false;
    if (!inv) {
      // The very first read (no cache): say what is happening, not that the network is slow.
      hint.append(el("span", "act-spin"), el("span", "", tr("读取已安装的包和扩展…")));
    } else if (listing) hint.append(el("span", "act-spin"), el("span", "", tr("读取已安装的包和扩展…")));
    else if (connecting)
      hint.append(el("span", "act-spin"), el("span", "", tr("后台连接 MCP 服务器中，连上一个更新一个状态…")));
    else if (this.extCheckLoading && !(part === "plugins" && inv.packagesChecked))
      hint.append(el("span", "act-spin"), el("span", "", tr("联网检查版本中…")));
    else hint.textContent = tr("检查于 {p1}", { p1: fmtTime(inv.checkedAt) });
    top.append(hint, el("span", "mk-grow"));
    const updatable = !inv
      ? []
      : part === "plugins"
        ? inv.packages.filter((p) => p.update).map((p) => ({ kind: "pkg" as const, p }))
        : inv.mcp.filter((m) => m.version.update).map((m) => ({ kind: "mcp" as const, m }));
    const rowKey = (u: (typeof updatable)[number]) =>
      u.kind === "pkg" ? `pkg:${u.p.source}` : `mcp:${u.m.source}:${u.m.name}`;
    if (updatable.length) {
      const all = el(
        "button",
        "mk-install primary",
        tr("全部更新（{p1}）", { p1: updatable.length }),
      ) as HTMLButtonElement;
      all.type = "button";
      all.title = tr("一次全点下去：桥按资源排队跑，不会两个同时改同一个目录");
      all.disabled = ro || updatable.every((u) => this.host.opFor(rowKey(u)));
      all.onclick = () => {
        for (const u of updatable) {
          if (u.kind === "pkg") this.host.piCli({ op: "pkg.update", target: this.pkgRef(u.p) }, `pkg:${u.p.source}`);
          else if (u.m.version.latest)
            this.extWrite(
              { type: "mcp.bump", file: u.m.source, name: u.m.name, version: u.m.version.latest },
              `mcp:${u.m.source}:${u.m.name}`,
            );
        }
      };
      top.append(all);
    }
    const refresh = el("button", "mk-install", tr("刷新")) as HTMLButtonElement;
    refresh.type = "button";
    refresh.onclick = () => {
      this.loadExtInventory();
      this.paintExtIfOpen();
    };
    top.append(refresh);
    host.append(top);
    if (!inv) return;
    const section = (title: string, count: number | null) => {
      const head = el("div", "ext-inst-label", title);
      if (count !== null) head.append(el("span", "mk-pill-count", ` ${count}`));
      host.append(head);
      const list = el("div", "ext-inst-list");
      host.append(list);
      return list;
    };

    if (part === "plugins") {
      const pkgs = section(tr("pi 包"), listing ? null : inv.packages.length);
      if (listing) pkgs.append(el("div", "mk-empty-text", tr("读取中…")));
      else if (!inv.packages.length) pkgs.append(el("div", "mk-empty-text", tr("还没有装任何包，去「发现」看看")));
      for (const p of inv.packages) pkgs.append(this.pkgRow(p, ro));
      const exts = section(tr("插件（内置 / 单独的文件）"), inv.extensions.length);
      for (const x of inv.extensions) exts.append(this.extRow(x, ro, cwd));
      return;
    }

    const mcp = section(tr("MCP 服务器"), inv.mcp.length);
    if (inv.mcpReady) {
      if (inv.mcpError)
        mcp.append(el("div", "mk-note mk-note-bad", tr("pi mcp list 出错：{p1}", { p1: inv.mcpError })));
      // pi drops entries it cannot parse from `servers` and lists them here; silence made them vanish.
      for (const bad of inv.mcpErrors ?? [])
        mcp.append(el("div", "mk-note", tr("pi 跳过了这个 MCP 条目：{p1}", { p1: bad })));
      // The project's .pi/mcp.json only counts when pi trusts the project (D171).
      if (inv.mcpNote)
        mcp.append(
          el(
            "div",
            "mk-note",
            /not trusted/i.test(inv.mcpNote)
              ? tr(
                  "项目未受信任：pi 不会读这里的 .pi/mcp.json，装在本项目的 MCP 不生效（在该项目里启动一次 pi 即可信任）。",
                )
              : inv.mcpNote,
          ),
        );
    }
    // The rows come from mcp.json right away (D113 follow-up); `pi mcp list` only fills in the states.
    if (!inv.mcp.length) mcp.append(el("div", "mk-empty-text", tr("没有配置 MCP 服务器，去「发现」看看")));
    for (const m of inv.mcp) mcp.append(this.mcpRow(m, ro));

    const adapter = inv.mcpAdapter ?? [];
    if (adapter.length) {
      const list = section(tr("pi-mcp-adapter 的服务器"), adapter.length);
      list.append(
        el(
          "div",
          "mk-note",
          tr(
            "这些写在 pi-mcp-adapter 自己的配置里，由那个扩展在会话里连接；pi mcp 管不到，这里只列出来。用 /mcp-adapter 管理。",
          ),
        ),
      );
      for (const a of adapter) {
        const row = el("div", `ext-row${a.enabled ? "" : " off"}`);
        const main = el("div", "ext-row-main");
        const title = el("div", "ext-row-title");
        title.append(el("span", "ext-row-name", a.name), el("span", "ext-row-meta", tr("pi-mcp-adapter")));
        main.append(title, el("div", "ext-row-sub", a.transport ?? ""));
        main.title = a.file;
        row.append(main, el("span", "ext-state", a.enabled ? tr("由扩展管理") : tr("已停用")));
        list.append(row);
      }
    }
    this.paintMcpAdd(host, ro);
  }

  /** One row of the 已安装 lists: title + meta, a one-line sub, a state chip, and its buttons. */
  private extRowShell(o: {
    on: boolean;
    off?: boolean;
    name: string;
    meta: string;
    sub: string;
    title?: string;
    state: string;
    tone?: "ok" | "warn" | "bad" | "busy" | "";
  }): { row: HTMLElement; acts: HTMLElement } {
    const row = el("div", `ext-row${o.on ? " on" : ""}${o.off ? " off" : ""}`);
    const main = el("div", "ext-row-main");
    const title = el("div", "ext-row-title");
    title.append(el("span", "ext-row-name", o.name));
    if (o.meta) title.append(el("span", "ext-row-meta", o.meta));
    main.append(title);
    if (o.sub) main.append(el("div", "ext-row-sub", o.sub));
    if (o.title) main.title = o.title;
    const state = el("span", `ext-state${o.tone ? ` ${o.tone}` : ""}`);
    if (o.tone === "busy") state.append(el("span", "act-spin"));
    state.append(document.createTextNode(o.state));
    const acts = el("div", "ext-row-acts");
    row.append(main, state, acts);
    return { row, acts };
  }

  private extBtn(label: string, kind: "" | "primary" | "danger" = ""): HTMLButtonElement {
    const b = el("button", `mk-install compact${kind ? ` ${kind}` : ""}`, label) as HTMLButtonElement;
    b.type = "button";
    return b;
  }

  /** One pkg row: name, status, and the buttons that only wait for this row. */
  private pkgRow(p: ExtPackage, ro: boolean): HTMLElement {
    const key = `pkg:${p.source}`;
    const checking = this.extCheckLoading && !this.extInv?.packagesChecked;
    // While the registries are being asked, an unchanged row is 「检查中」 — not 「最新」, which it
    // only knows after the answer comes back.
    const tag = p.disabled
      ? tr("已停用") +
        (p.alsoEnabled ? (p.scope === "project" ? tr(" · 全局仍在加载") : tr(" · 项目里仍启用")) : "") +
        (p.update ? tr(" · 可更新到 {p1}", { p1: p.latest ?? "" }) : "")
      : p.update
        ? tr("可更新到 {p1}", { p1: p.latest ?? "" })
        : p.origin === "local"
          ? tr("本地")
          : p.checkError
            ? tr("没查到最新版")
            : p.pinned
              ? tr("固定版本")
              : checking
                ? tr("检查中…")
                : tr("最新");
    const tone = p.update
      ? "warn"
      : p.disabled || p.origin === "local" || p.checkError || p.pinned
        ? ""
        : checking
          ? "busy"
          : "ok";
    const { row, acts } = this.extRowShell({
      on: !p.disabled,
      off: p.disabled,
      name: p.name ?? p.source,
      meta: [p.version ? `v${p.version}` : "", p.scope === "project" ? tr("项目") : tr("全局")]
        .filter(Boolean)
        .join(" · "),
      sub: p.source,
      title: `${p.source}${p.path ? `\n${p.path}` : ""}`,
      state: tag,
      tone,
    });
    if (p.update) {
      const label = this.host.opLabel(key, tr("更新中…"));
      const up = this.extBtn(label ?? tr("更新"), "primary");
      up.disabled = ro || Boolean(label);
      up.onclick = () => this.host.piCli({ op: "pkg.update", target: this.pkgRef(p) }, key);
      acts.append(up);
    }
    // 停用 keeps the package installed and updatable; it only stops pi from loading anything from it,
    // so the user can put an extension aside without losing the entry or its filters (#469).
    const tk = this.host.opLabel(key, p.disabled ? tr("启用中…") : tr("停用中…"));
    const tg = this.extBtn(tk ?? (p.disabled ? tr("启用") : tr("停用")));
    tg.disabled = ro || Boolean(tk);
    tg.onclick = () => this.extWrite({ type: "pkg.toggle", scope: p.scope, source: p.source, enable: p.disabled }, key);
    acts.append(tg);
    const armed = this.extArm?.key === key;
    // While this row's own operation runs, its other buttons wait too — but they keep their own
    // label (a 卸载 button saying 「更新中…」 would be a lie), and no other row is affected.
    const rm = this.extBtn(armed ? tr("确认卸载？") : tr("卸载"), armed ? "danger" : "");
    rm.disabled = ro || Boolean(this.host.opFor(key));
    rm.onclick = () => {
      if (this.extArmed(key))
        this.host.piCli({ op: "pkg.remove", source: this.pkgRef(p), local: p.scope === "project" }, key);
      this.paintExtIfOpen();
    };
    acts.append(rm);
    return row;
  }

  /** One ext row: name, status, and the buttons that only wait for this row. */
  private extRow(x: ExtLoose, ro: boolean, cwd: string | undefined): HTMLElement {
    const key = `ext:${x.id}`;
    const { row, acts } = this.extRowShell({
      on: x.enabled,
      off: !x.enabled,
      name: x.label,
      meta: [
        x.scope === "builtin" ? tr("内置") : x.scope === "project" ? tr("项目") : tr("全局"),
        x.how === "listed" ? tr("settings 里列出") : x.how === "discovered" ? tr("extensions 目录") : "",
      ]
        .filter(Boolean)
        .join(" · "),
      sub: x.scope === "builtin" ? "" : x.id,
      title: x.id,
      state: x.enabled ? tr("启用") : tr("已停用"),
      tone: x.enabled ? "ok" : "",
    });
    const label = this.host.opLabel(key, x.enabled ? tr("停用中…") : tr("启用中…"));
    const t = this.extBtn(label ?? (x.enabled ? tr("停用") : tr("启用")));
    t.disabled = ro || Boolean(label);
    t.onclick = () =>
      this.extWrite(
        { type: "ext.toggle", id: x.id, scope: x.scope, how: x.how, enable: !x.enabled, ...(cwd ? { cwd } : {}) },
        key,
      );
    acts.append(t);
    return row;
  }

  /** One mcp row: name, status, and the buttons that only wait for this row. */
  private mcpRow(m: ExtMcp, ro: boolean): HTMLElement {
    const key = `mcp:${m.source}:${m.name}`;
    const v = m.version;
    const connecting = m.enabled && m.state === "connecting";
    const state = !m.enabled
      ? tr("已停用")
      : connecting
        ? tr("连接中…")
        : m.state === "connected"
          ? tr("已连接 · {p1} 个工具", { p1: m.tools.length })
          : m.state === "needs-auth"
            ? tr("需要登录")
            : (m.state ?? tr("状态未知"));
    const bad = m.enabled && !connecting && m.state !== "connected";
    const { row, acts } = this.extRowShell({
      on: m.state === "connected",
      off: !m.enabled,
      name: m.name,
      meta: [
        m.scope === "project" ? tr("项目") : m.scope === "global" ? tr("全局") : m.scope,
        v.version ? `v${v.version}` : v.identifier ? tr("始终用最新") : "",
        m.exposure ?? "",
      ]
        .filter(Boolean)
        .join(" · "),
      sub: m.transport ?? "",
      title: `${m.transport ?? ""}\n${m.source}`,
      state: v.update ? tr("可更新到 {p1} · {p2}", { p1: v.latest ?? "", p2: state }) : state,
      tone: v.update ? "warn" : connecting ? "busy" : m.state === "connected" ? "ok" : bad ? "bad" : "",
    });
    if (v.update && v.latest) {
      const label = this.host.opLabel(key, tr("更新中…"));
      const up = this.extBtn(label ?? tr("更新"), "primary");
      up.disabled = ro || Boolean(label);
      up.onclick = () => this.extWrite({ type: "mcp.bump", file: m.source, name: m.name, version: v.latest }, key);
      acts.append(up);
    }
    const t = this.extBtn(m.enabled ? tr("停用") : tr("启用"));
    t.disabled = ro || Boolean(this.host.opFor(key));
    t.onclick = () => this.extWrite({ type: "mcp.toggle", file: m.source, name: m.name, enable: !m.enabled }, key);
    acts.append(t);
    // OAuth only means something for a URL server; offering it on a stdio command just failed.
    if (/^https?:/i.test(m.transport ?? "")) {
      const login = this.extBtn(tr("OAuth 登录"), m.state === "needs-auth" ? "primary" : "");
      login.title = tr("pi mcp login：在这台电脑上打开浏览器完成授权");
      login.disabled = ro || Boolean(this.host.opFor(key));
      login.onclick = () => this.host.piCli({ op: "mcp.login", name: m.name }, key);
      acts.append(login);
    }
    const armed = this.extArm?.key === key;
    const rm = this.extBtn(armed ? tr("确认删除？") : tr("删除"), armed ? "danger" : "");
    rm.disabled = ro || Boolean(this.host.opFor(key));
    rm.onclick = () => {
      if (this.extArmed(key)) this.host.piCli({ op: "mcp.remove", name: m.name, local: m.scope === "project" }, key);
      this.paintExtIfOpen();
    };
    acts.append(rm);
    if (m.error || m.tools.length) {
      const extra = el("div", "ext-row-extra");
      if (m.error) extra.append(el("div", "ext-row-err", m.error.slice(0, 300)));
      if (m.tools.length) {
        const tools = el("details", "ext-tools");
        tools.append(
          el("summary", "", tr("工具（{p1}）", { p1: m.tools.length })),
          el("div", "ext-row-sub wrap", m.tools.join(" · ")),
        );
        extra.append(tools);
      }
      row.append(extra);
    }
    return row;
  }

  /** 手动添加 MCP 服务器：市场里没有的、自己写命令或 URL 的。 */
  private paintMcpAdd(host: HTMLElement, ro: boolean): void {
    const box = el("div", "mk-adv-card");
    box.append(
      el("div", "mk-adv-title", tr("手动添加 MCP 服务器")),
      el(
        "div",
        "mk-adv-hint",
        tr("市场里没有的服务：填 URL（HTTP 服务器）或启动命令（stdio 服务器），写进 pi 的 mcp.json。"),
      ),
    );
    const mName = el("input", "mk-input mono") as HTMLInputElement;
    mName.placeholder = tr("MCP 服务名，例如 github");
    const mUrl = el("input", "mk-input mono") as HTMLInputElement;
    mUrl.placeholder = tr("HTTP 服务器 URL（stdio 服务器留空，填下面的命令）");
    const mCmd = el("input", "mk-input mono") as HTMLInputElement;
    mCmd.placeholder = tr("启动命令 + 参数（空格分隔），例如 npx -y @modelcontextprotocol/server-everything");
    const mGo = el("button", "mk-install primary", tr("添加 MCP")) as HTMLButtonElement;
    mGo.type = "button";
    mGo.disabled = ro;
    mGo.onclick = () => {
      const parts = mCmd.value.trim().split(/\s+/).filter(Boolean);
      const name = mName.value.trim();
      // Without a name or anything to run, `pi mcp add` only fails in the console below; say it here.
      if (!name || (!mUrl.value.trim() && !parts.length)) {
        this.host.flashToast(tr("填服务名，再填 URL 或启动命令"), true, 2500);
        return;
      }
      this.host.piCli(
        {
          op: "mcp.add",
          name,
          url: mUrl.value.trim() || undefined,
          command: parts[0],
          args: parts.slice(1),
          local: this.extScope === "project",
        },
        `mcpadd:${name}`,
      );
    };
    const grid = el("div", "ext-add-grid");
    grid.append(mName, mUrl, mCmd);
    const foot = el("div", "mk-adv-form");
    foot.append(el("span", "mk-grow"), mGo);
    box.append(grid, foot);
    host.append(box);
  }

  /** A local package is stored relative to its settings file: hand pi the resolved path. */
  private pkgRef(p: { source: string; path: string | null }): string {
    return /^(npm:|git:|https?:|ssh:)/.test(p.source) ? p.source : (p.path ?? p.source);
  }

  private storeHeader(
    host: HTMLElement,
    store: { query: string; limit: number },
    placeholder: string,
    run: () => void,
  ): void {
    const bar = el("div", "info-compact");
    const q = el("input", "ns-input") as HTMLInputElement;
    q.placeholder = placeholder;
    q.value = store.query;
    let timer: ReturnType<typeof setTimeout> | null = null;
    q.oninput = () => {
      // #308: keep the store in step with every keystroke. A repaint restores `q.value` from
      // `store.query`, so syncing only after the debounce let a repaint mid-typing put the old text
      // back (and pin the caret at the old offset).
      store.query = q.value;
      if (timer) clearTimeout(timer);
      timer = setTimeout(run, 350);
    };
    const scope = el("select", "ns-input") as HTMLSelectElement;
    scope.append(new Option(tr("装到全局"), "global"), new Option(tr("装到当前项目"), "project"));
    scope.value = this.extScope;
    scope.style.flex = "0 0 auto";
    scope.style.width = "auto";
    scope.disabled = !this.host.session?.cwd;
    scope.onchange = () => (this.extScope = scope.value === "project" ? "project" : "global");
    bar.append(q, scope);
    host.append(bar);
    const chips = el("div", "settings-trust-opts");
    chips.append(el("span", "settings-hint", store.query ? tr("搜索结果，按热度排：") : tr("热度前")));
    for (const n of [10, 20, 50]) {
      const b = el("button", `chip${store.limit === n ? " on" : ""}`, String(n)) as HTMLButtonElement;
      b.onclick = () => {
        store.limit = n;
        run();
      };
      chips.append(b);
    }
    host.append(chips);
    queueMicrotask(() => {
      if (document.activeElement === document.body) q.focus();
    });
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

  /** 插件市场：照 dshmarket 的发现页重画。数据仍是 pi 的 npm 商店。 */
  private paintPluginMarket(host: HTMLElement): void {
    const store = this.extStore;
    // Painting never sends by itself; this is the same 「opened with nothing to show yet」 case.
    if (store.items === null && !store.error && !store.inflight) this.requestExtStore();
    const installed = new Set(
      (this.extInv?.packages ?? []).map((p) => p.name).filter((name): name is string => Boolean(name)),
    );
    const state: MarketViewState = {
      tab: this.marketTab,
      query: store.query,
      category: this.marketCategory,
      sort: this.marketSort,
      dir: this.marketDir,
      onlyInstalled: this.marketOnlyInstalled,
      items: store.items,
      error: store.error ?? null,
      loading: Boolean(store.inflight) || (store.items === null && !store.error),
      installed,
      favorites: this.marketFavorites,
      blocked: this.marketBlocked,
      visible: this.marketVisible,
      scope: this.extScope,
      canProject: Boolean(this.host.session?.cwd),
      readOnly: Boolean(this.host.me.public),
      updates: this.extUpdates,
      ops: [...this.host.cliOps.values()],
      recentHidden: this.marketRecentHidden,
      moreRemote:
        !store.error &&
        (((store.items?.length ?? 0) >= store.limit && store.limit < 1000) ||
          (Boolean(store.inflight) && (store.items?.length ?? 0) > 0)),
    };
    const actions: MarketActions = {
      onTab: (tab) => {
        this.marketTab = tab;
        this.paintExtIfOpen();
      },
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
      onInstall: (pkg) => {
        this.host.piCli(
          { op: "pkg.install", source: `npm:${pkg.name}`, local: this.extScope === "project" },
          `install:${pkg.name}`,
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
      renderInstalled: (host) => {
        this.paintExtInstalled(host, "plugins");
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
      onScope: (scope) => {
        this.extScope = scope;
        this.paintExtIfOpen();
      },
      onInstallSource: (source) => {
        this.host.piCli({ op: "pkg.install", source, local: this.extScope === "project" }, `install:${source}`);
      },
      onExportLog: () => this.exportPluginMarketLog(),
      onToggleRecent: (hidden) => {
        this.marketRecentHidden = hidden;
        try {
          localStorage.setItem(RECENT_HIDDEN_KEY, hidden ? "1" : "");
        } catch {
          // Private mode: the choice only lasts this page.
        }
        this.paintExtIfOpen();
      },
    };
    host.append(renderPluginMarket(state, actions));
  }

  /** 插件市场的「导出日志」：当前目录 + 已装清单 + 在途操作，纯文本，不上传。 */
  private exportPluginMarketLog(): void {
    const lines: string[] = [
      "# pi plugin market",
      `generated: ${new Date().toISOString()}`,
      `query: ${this.extStore.query || "(empty)"}`,
      `tab: ${this.marketTab}`,
      `category: ${this.marketCategory}`,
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

  /** MCP 市场：沿用插件市场的卡片/瀑布流外观，数据来自官方 MCP Registry。 */
  private paintMcpMarket(host: HTMLElement): void {
    const store = this.mcpStore;
    if (store.items === null && !store.error && !store.inflight) this.requestMcpStore();
    const installedText = [
      ...(this.extInv?.mcp ?? []).flatMap((m) => [m.version?.identifier ?? "", m.transport ?? ""]),
      ...(this.extInv?.mcpAdapter ?? []).map((a) => a.transport ?? ""),
    ]
      .filter(Boolean)
      .join("\n");
    const state: McpMarketState = {
      query: store.query,
      category: this.mcpCategory,
      sort: this.mcpSort,
      dir: this.mcpDir,
      items: store.items,
      error: store.error ?? null,
      loading: Boolean(store.inflight) || (store.items === null && !store.error),
      formItem: this.mcpForm?.item ?? null,
      installedText,
      readOnly: Boolean(this.host.me.public),
      building: Boolean(store.building),
      starsComplete: Boolean(store.starsComplete),
      hasToken: Boolean(store.hasToken),
      truncated: Boolean(store.truncated),
      visible: this.mcpVisible,
      tab: this.mcpTab,
      installedCount: (this.extInv?.mcp.length ?? 0) + (this.extInv?.mcpAdapter?.length ?? 0),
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
      onVisible: (n) => {
        this.mcpVisible = n;
        this.paintExtIfOpen();
      },
      onOpenInstall: (item) => {
        const first = Math.max(
          0,
          item.options.findIndex((o) => !o.unavailable),
        );
        this.mcpForm = {
          item: item.name,
          name: freeName(serverNameFor(item.name, item.title), this.extInv?.mcp ?? []),
          option: first,
          values: {},
          exposure: "",
          description: "",
          local: this.extScope === "project",
        };
        this.paintExtIfOpen();
      },
      renderInstallForm: (panel, item) => {
        panel.append(this.mcpInstallForm(item));
      },
      onExportLog: () => this.exportMcpMarketLog(),
      onTab: (tab) => {
        this.mcpTab = tab;
        this.paintExtIfOpen();
      },
      renderInstalled: (host) => this.paintExtInstalled(host, "mcp"),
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
    const go = el(
      "button",
      "btn primary",
      this.host.opLabel(`mcpadd:${f.item}`, tr("安装中…")) ??
        tr("安装到{p1}", { p1: this.extScope === "project" ? tr("当前项目") : tr("全局") }),
    ) as HTMLButtonElement;
    const idleLabel = tr("安装到{p1}", { p1: this.extScope === "project" ? tr("当前项目") : tr("全局") });
    const installed = this.extInv?.mcp ?? [];
    // D379: 名字是可编辑的，所以「这一装会不会替换掉谁」必须跟着输入重算；空名 / 非法字符点下去
    // 只会让 pi 报一句 stderr，按钮当场拦住。替换不禁用按钮 —— 把话写清楚，让人自己决定。
    // 同名分两种：同目标档（项目/全局）才是替换，项目档里面的同名只会盖住全局的。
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
      go.textContent = running ?? (check.ok && check.taken ? tr("替换安装") : idleLabel);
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
      case "market.op": {
        const rid = typeof msg.reqId === "string" ? msg.reqId : null;
        if (rid) this.lanBusy = this.lanBusy === rid ? null : this.lanBusy;
        else this.lanBusy = null;
        this.lanProgress = null;
        const ok = Boolean(msg.ok);
        this.host.flashSettings(ok ? tr("已保存") : String(msg.error ?? tr("操作失败")), !ok);
        if (ok && String(msg.op) === "market.publish") this.lanPublish = null;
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
