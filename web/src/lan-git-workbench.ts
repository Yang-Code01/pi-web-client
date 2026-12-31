/**
 * 局域网市场 · 发布弹窗右侧 Git 管理工作台控制器。
 *
 * 负责状态管理、WS 请求/回包分发（`market.git.res`）、三页签渲染（变更与发布 / 历史与回滚 / 载体与运维）、
 * 自适应底栏与子弹窗（安全回滚 / 创建 Tag / 新建分支 / 强制覆盖确认）。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { pushEscLayer } from "./modal.ts";
import { renderGitCarriersTab } from "./lan-git-wb-carriers.ts";
import { renderGitChangesTab, type ChangesMetaDraft, type FileFilter } from "./lan-git-wb-changes.ts";
import { renderGitHistoryTab } from "./lan-git-wb-history.ts";
import {
  giteaWebUrl,
  isChangedFileStatus,
  makeBadge,
  stateMeta,
  type ConflictResolution,
  type DiffLine,
  type HistoryCommitItem,
  type ProbeResult,
  type WbTab,
  type WorkbenchInspectData,
} from "./lan-git-wb-types.ts";

export interface GitPublishPayload {
  sourcePath: string;
  id: string;
  name: string;
  description: string;
  category: string;
  dependencies: string;
  notes: string;
  branch: string;
  baseCommit: string;
  message: string;
  tag: string;
  selectedPaths: string[];
  keepProtected: boolean;
  resolutionMap: Record<string, ConflictResolution>;
  forceOverwrite: boolean;
  carrierIds?: string[];
}

export interface GitWorkbenchHost {
  ro: boolean;
  busy: boolean;
  /** 动态读取最新只读/忙碌态（供常驻内嵌工作台随 lanBusy / 公网状态变化即时生效）。 */
  isRo?: () => boolean;
  isBusy?: () => boolean;
  hasGitConfig: boolean;
  send: (frame: Record<string, unknown>) => void;
  overlay: (node: HTMLElement) => void;
  flash: (text: string, bad?: boolean) => void;
  onOpenGitSettings: () => void;
  onPublish: (payload: GitPublishPayload) => boolean;
  onChanged: () => void;
  onRepaint: () => void;
  onSwitchTab?: (tab: WbTab) => void;
  onCloseModal?: () => void;
}

const strOf = (v: unknown, fallback = ""): string => (typeof v === "string" && v ? v : fallback);
const arrOf = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

function parseInspectMsg(msg: Record<string, unknown>, fallbackId: string): WorkbenchInspectData {
  return {
    ok: Boolean(msg.ok),
    error: strOf(msg.error) || undefined,
    state: msg.state as WorkbenchInspectData["state"],
    org: strOf(msg.org) || undefined,
    id: strOf(msg.id, fallbackId),
    repoUrl: strOf(msg.repoUrl) || undefined,
    htmlUrl: strOf(msg.htmlUrl) || undefined,
    branch: strOf(msg.branch) || undefined,
    branches: Array.isArray(msg.branches) ? (msg.branches as string[]) : undefined,
    baseCommit: strOf(msg.baseCommit) || undefined,
    remoteHead: strOf(msg.remoteHead) || undefined,
    behindCount: typeof msg.behindCount === "number" ? msg.behindCount : 0,
    files: arrOf(msg.files),
    carriers: arrOf(msg.carriers),
    currentUser: msg.currentUser as WorkbenchInspectData["currentUser"],
    binding: (msg.binding ?? null) as WorkbenchInspectData["binding"],
    skillMeta: msg.skillMeta as WorkbenchInspectData["skillMeta"],
    warnings: Array.isArray(msg.warnings) ? (msg.warnings as string[]) : undefined,
  };
}

function opSuccessMessage(action: string, msg: Record<string, unknown>): string {
  if (action === "market.git.branch") return tr("已创建并切换到分支 {p1}", { p1: strOf(msg.branch) });
  if (action === "market.git.tag") return tr("已创建 Tag {p1}", { p1: strOf(msg.tag) });
  if (action === "market.git.pull") return tr("已拉取远端最新内容到本地");
  if (action === "market.git.revert") {
    return msg.mode === "local" ? tr("已恢复到本地目录预览") : tr("已生成回滚提交并推送");
  }
  if (action === "market.git.sync") return tr("已触发镜像同步");
  if (action === "market.git.archive") return msg.archived ? tr("仓库已归档下架") : tr("仓库已恢复上架");
  if (action === "market.git.binding.reset") return tr("已重置本地基线绑定");
  return tr("操作已完成");
}

function primaryBtnSpec(
  d: WorkbenchInspectData | null,
  conf: number,
  blocked: boolean,
  checkedCount: number,
  hasTag: boolean,
): { label: string; disabled: boolean } {
  if (d?.state === "untracked") return { label: tr("建仓并发布"), disabled: false };
  if (d?.state === "archived") return { label: tr("恢复上架"), disabled: false };
  if (d?.state === "behind") return { label: tr("拉取更新到本地"), disabled: false };
  if (blocked) return { label: tr("需先解决 {p1} 处冲突", { p1: conf }), disabled: true };
  if (d?.state === "clean" && !hasTag) return { label: tr("无变更"), disabled: true };
  if (d && d.state !== "clean" && checkedCount === 0) return { label: tr("请选择文件"), disabled: true };
  return { label: tr("提交并发布"), disabled: false };
}

let reqSeq = 0;
const nextReqId = (): string => `gw-${Date.now()}-${++reqSeq}`;

export class GitWorkbenchController {
  private readonly host: GitWorkbenchHost;
  private sourcePath = "";
  private skillId = "";
  private branch = "";
  private tab: WbTab = "changes";
  private fileFilter: FileFilter = "all";
  private selectedFile = "";
  private checked = new Set<string>();
  private selectedCarrierIds = new Set<string>();
  private resolutions = new Map<string, ConflictResolution>();
  private meta: ChangesMetaDraft = { name: "", description: "", category: "", dependencies: "", notes: "" };
  private metaOpen = false;
  private message = "";
  private tag = "";
  private data: WorkbenchInspectData | null = null;
  private inspecting = false;
  private opInflight = false;
  private publishInflight = false;
  private inspectReqId = "";
  private historyReqId = "";
  private diffReqId = "";
  private opReqId = "";
  private commits: HistoryCommitItem[] = [];
  private historyLoading = false;
  /** 本目标是否已拉过历史：空结果 / 失败也算。`openTab` 在渲染里被调，拿条数当判据会「回包→重画→再请求」死循环。 */
  private historyAsked = false;
  private selectedCommit = "";
  private commitDiff: DiffLine[] = [];
  private diffLoading = false;
  private probes = new Map<string, ProbeResult>();
  private ignorePopOpen = false;

  constructor(host: GitWorkbenchHost) {
    this.host = host;
  }

  private isRo(): boolean {
    return this.host.isRo ? this.host.isRo() : this.host.ro;
  }

  private isBusy(): boolean {
    return this.host.isBusy ? this.host.isBusy() : this.host.busy;
  }

  /** 切换当前选中的技能源；路径或标识变化时自动触发只读预检（`deferInspect` 避免渲染期同步重画）。 */
  setTarget(sourcePath: string, id: string, initialMeta: Partial<ChangesMetaDraft>, deferInspect = false): void {
    if (this.sourcePath === sourcePath && this.skillId === id) return;
    this.sourcePath = sourcePath;
    this.skillId = id;
    this.branch = "";
    this.tab = "changes";
    this.fileFilter = "all";
    this.selectedFile = "";
    this.checked.clear();
    this.resolutions.clear();
    this.meta = {
      name: initialMeta.name ?? id,
      description: initialMeta.description ?? "",
      category: initialMeta.category ?? "",
      dependencies: initialMeta.dependencies ?? "",
      notes: initialMeta.notes ?? "",
    };
    this.metaOpen = false;
    this.message = "";
    this.tag = "";
    this.data = null;
    this.commits = [];
    this.historyAsked = this.historyLoading = false;
    this.selectedCommit = "";
    this.commitDiff = [];
    if (sourcePath && id && this.host.hasGitConfig) {
      if (deferInspect) queueMicrotask(() => this.inspect());
      else this.inspect();
    }
  }

  private onPublishOp(msg: Record<string, unknown>): void {
    if (msg.ok === true) {
      this.message = "";
      this.tag = "";
      this.resolutions.clear();
      this.inspect();
    } else if (msg.conflict === true) {
      this.host.flash(strOf(msg.error, tr("远端已变更，已拦截覆盖推送")), true);
      this.inspect();
    }
  }

  private onResFrame(action: string, rid: string, msg: Record<string, unknown>): boolean {
    if (action === "market.git.inspect" && rid === this.inspectReqId) {
      this.onInspectRes(msg);
      return true;
    }
    if (action === "market.git.history" && rid === this.historyReqId) {
      this.historyLoading = false;
      this.commits = arrOf<HistoryCommitItem>(msg.commits);
      if (this.commits.length && !this.commits.some((c) => c.hash === this.selectedCommit)) {
        this.requestCommitDiff(this.commits[0].hash);
      }
      this.host.onRepaint();
      return true;
    }
    if (action === "market.git.diff" && rid === this.diffReqId) {
      this.diffLoading = false;
      this.commitDiff = arrOf<DiffLine>(msg.diff);
      this.host.onRepaint();
      return true;
    }
    if (rid && rid === this.opReqId) {
      this.onOpRes(action, msg);
      return true;
    }
    return false;
  }

  /** 接收 WS `market.git.res` 帧；认领了返回 true。 */
  handleMsg(msg: Record<string, unknown>): boolean {
    // 桥端与 ExtManager 通过 lanBusy 保证全局同时只有一个 market.op 在飞，只由发起方消费。
    if (msg.type === "market.op" && msg.op === "market.git.publish" && this.publishInflight) {
      this.publishInflight = false;
      this.onPublishOp(msg);
      this.host.onRepaint();
    }
    if (msg.type !== "market.git.res") return false;
    return this.onResFrame(strOf(msg.action), strOf(msg.reqId), msg);
  }

  inspect(): void {
    if (!this.sourcePath || !this.skillId || !this.host.hasGitConfig) return;
    this.inspectReqId = nextReqId();
    this.inspecting = true;
    this.host.send({
      type: "market.git.inspect",
      reqId: this.inspectReqId,
      input: { sourcePath: this.sourcePath, id: this.skillId, ...(this.branch ? { branch: this.branch } : {}) },
    });
    this.host.onRepaint();
  }

  private syncInspectMeta(d: WorkbenchInspectData): void {
    const m = d.skillMeta;
    if (!m) return;
    this.meta.name = this.meta.name || m.name;
    this.meta.description = this.meta.description || m.description;
    this.meta.category = this.meta.category || m.category;
    this.meta.dependencies = this.meta.dependencies || m.dependencies;
    this.meta.notes = this.meta.notes || (m.notes ?? "");
  }

  private syncInspectCarriers(d: WorkbenchInspectData): void {
    const avail = (d.carriers ?? []).filter((c) => c.hasToken).map((c) => c.id);
    const kept = [...this.selectedCarrierIds].filter((id) => avail.includes(id));
    this.selectedCarrierIds = new Set(kept.length ? kept : avail);
  }

  private onInspectRes(msg: Record<string, unknown>): void {
    this.inspecting = false;
    const d = parseInspectMsg(msg, this.skillId);
    this.data = d;
    if (d.branch) this.branch = d.branch;
    const files = d.files ?? [];
    this.checked.clear();
    for (const f of files) if (isChangedFileStatus(f.status)) this.checked.add(f.path);
    this.syncInspectCarriers(d);
    if (!files.some((f) => f.path === this.selectedFile)) {
      const pick = files.find((f) => f.status === "C") ?? files.find((f) => isChangedFileStatus(f.status)) ?? files[0];
      this.selectedFile = pick?.path ?? "";
    }
    this.syncInspectMeta(d);
    this.host.onRepaint();
  }

  private requestHistory(): void {
    if (!this.sourcePath || !this.skillId || !this.host.hasGitConfig) return;
    this.historyAsked = true;
    this.historyReqId = nextReqId();
    this.historyLoading = true;
    this.host.send({
      type: "market.git.history",
      reqId: this.historyReqId,
      input: { sourcePath: this.sourcePath, id: this.skillId, branch: this.branch },
    });
  }

  private requestCommitDiff(hash: string): void {
    this.selectedCommit = hash;
    this.diffReqId = nextReqId();
    this.diffLoading = true;
    this.host.send({
      type: "market.git.diff",
      reqId: this.diffReqId,
      input: { sourcePath: this.sourcePath, id: this.skillId, commit: hash },
    });
    this.host.onRepaint();
  }

  private sendOp(action: string, input: Record<string, unknown>): void {
    if (this.opInflight) return;
    this.opReqId = nextReqId();
    this.opInflight = true;
    this.host.send({ type: action, reqId: this.opReqId, input });
    this.host.onRepaint();
  }

  private onOpRes(action: string, msg: Record<string, unknown>): void {
    this.opInflight = false;
    if (!msg.ok) {
      this.host.flash(strOf(msg.error, tr("操作失败")), true);
      this.host.onRepaint();
      return;
    }
    if (action === "market.git.probe" && Array.isArray(msg.probes)) {
      this.probes.clear();
      for (const p of msg.probes as ProbeResult[]) this.probes.set(p.id, p);
      this.host.flash(tr("载体健康检查完成"));
      this.host.onRepaint();
      return;
    }
    if (action === "market.git.branch" && typeof msg.branch === "string") this.branch = msg.branch;
    if (action === "market.git.tag") this.requestHistory();
    if (action === "market.git.revert") {
      if (msg.mode === "local") {
        this.tab = "changes";
        this.host.onSwitchTab?.("changes");
      } else this.requestHistory();
    }
    this.host.flash(opSuccessMessage(action, msg));
    this.host.onChanged();
    this.inspect();
  }

  private unresolvedCount(): number {
    return (this.data?.files ?? []).filter((f) => f.status === "C" && !this.resolutions.has(f.path)).length;
  }

  private autoCommitMsg(): string {
    const picked = [...this.checked].slice(0, 2).map((p) => p.split("/").pop() ?? p);
    const prefix = this.data?.state === "untracked" ? "chore: initial publish" : "feat";
    const suffix = picked.length ? picked.join(", ") : tr("元数据");
    const more = this.checked.size > 2 ? tr(" 等 {p1} 个文件", { p1: this.checked.size }) : "";
    return `${prefix}(${this.skillId}): ${suffix}${more}`;
  }

  private submitPublish(forceOverwrite = false): void {
    if (this.publishInflight) return;
    const d = this.data;
    if (!d?.ok) return;
    if (d.state === "archived") {
      this.sendOp("market.git.archive", { id: this.skillId, archived: false });
      return;
    }
    if (d.state === "behind") {
      this.sendOp("market.git.pull", { sourcePath: this.sourcePath, id: this.skillId, branch: this.branch });
      return;
    }
    const msg = this.message.trim() || this.autoCommitMsg();
    this.publishInflight = true;
    const sent = this.host.onPublish({
      sourcePath: this.sourcePath,
      id: this.skillId,
      name: this.meta.name.trim() || this.skillId,
      description: this.meta.description.trim(),
      category: this.meta.category.trim(),
      dependencies: this.meta.dependencies.trim(),
      notes: this.meta.notes.trim(),
      branch: this.branch,
      baseCommit: strOf(d.remoteHead, strOf(d.baseCommit)),
      message: msg,
      tag: this.tag.trim(),
      selectedPaths: [...this.checked],
      keepProtected: true,
      resolutionMap: Object.fromEntries(this.resolutions),
      forceOverwrite,
      ...(this.selectedCarrierIds.size ? { carrierIds: [...this.selectedCarrierIds] } : {}),
    });
    if (!sent) this.publishInflight = false;
    this.host.onRepaint();
  }

  /** 外部（如市场详情展平页签）切换当前页签并在需要时拉取历史。 */
  openTab(tab: WbTab): void {
    this.tab = tab;
    if (tab === "history" && !this.historyAsked) this.requestHistory();
  }

  /** 供外层展平页签读取当前计数角标。 */
  tabBadges(): { changes: string; changesTone: string; history: string; carriers: string; carriersTone: string } {
    const conf = this.unresolvedCount();
    const chg = (this.data?.files ?? []).filter((f) => isChangedFileStatus(f.status)).length;
    const opsBad = (this.data?.carriers ?? []).filter((c) => c.role === "mirror" && c.status !== "ok").length;
    return {
      changes: conf ? `${conf}` : chg ? `${chg}` : "",
      changesTone: conf ? "danger" : "",
      history: this.commits.length ? `${this.commits.length}` : "",
      carriers: opsBad ? `${opsBad}` : "",
      carriersTone: opsBad ? "warn" : "",
    };
  }

  private renderTabBody(d: WorkbenchInspectData, tab: WbTab): HTMLElement {
    if (tab === "history") return this.buildHistoryPane(d);
    if (tab === "carriers") return this.buildCarriersPane(d);
    return this.buildChangesPane(d);
  }

  /** 内嵌模式渲染：复用工作台主体与自适应底栏，省略重复的内层页签条。 */
  renderEmbeddedPane(tab: WbTab, extraBar?: HTMLElement | null): HTMLElement {
    this.tab = tab;
    const wrap = el("div", "gw-pane gw-embedded");
    const status = this.renderStatusGate();
    if (status) {
      if (extraBar) wrap.append(extraBar);
      wrap.append(status);
      return wrap;
    }
    const d = this.data!;
    wrap.append(this.buildHeader(d));
    if (extraBar) wrap.append(extraBar);
    wrap.append(this.renderTabBody(d, tab));
    const foot = el("div", "gw-embedded-foot");
    this.renderFooter(foot, true);
    wrap.append(foot);
    return wrap;
  }

  private renderStatusGate(): HTMLElement | null {
    if (!this.sourcePath) return el("div", "gw-empty", tr("请先从左侧选择一个技能"));
    if (!this.host.hasGitConfig) return this.buildNoConfigCard();
    if (this.inspecting && !this.data) return el("div", "gw-empty", tr("正在预检远端仓库与本地差异…"));
    if (this.data && !this.data.ok) {
      const box = el("div", "gw-empty");
      box.append(el("div", "err", this.data.error ?? tr("预检失败")));
      const retry = el("button", "btn gw-btn-sm", tr("重试预检"));
      retry.type = "button";
      retry.onclick = () => this.inspect();
      box.append(retry);
      return box;
    }
    if (!this.data) return el("div", "gw-empty", tr("等待预检…"));
    return null;
  }

  /** 渲染右侧主体。 */
  renderPane(): HTMLElement {
    const wrap = el("div", "gw-pane");
    const gate = this.renderStatusGate();
    if (gate) {
      wrap.append(gate);
      return wrap;
    }
    const d = this.data!;
    wrap.append(this.buildHeader(d), this.buildTabs(d), this.renderTabBody(d, this.tab));
    return wrap;
  }

  /** 渲染自适应底栏内容。 */
  renderFooter(foot: HTMLElement, embedded = false): void {
    foot.replaceChildren();
    const d = this.data;
    const popWrap = el("span", "gw-pop-anchor");
    const infoBtn = el(
      "button",
      "btn ghost gw-btn-sm",
      tr("已选 {p1} 文件 · 保护与剔除说明", { p1: this.checked.size }),
    );
    infoBtn.type = "button";
    infoBtn.onclick = (ev) => {
      ev.stopPropagation();
      this.ignorePopOpen = !this.ignorePopOpen;
      this.renderFooter(foot, embedded);
    };
    popWrap.append(infoBtn);
    if (this.ignorePopOpen) {
      const menu = el("div", "gw-pop-menu");
      menu.append(
        el("div", "", tr("保护保留：README.md / LICENSE / .gitignore / .gitea/** / .github/**")),
        el("div", "", tr("默认忽略：.git / .market-meta.json / node_modules / 符号链接")),
      );
      popWrap.append(menu);
    }
    foot.append(popWrap, el("span", "spacer"));
    const conf = this.unresolvedCount();
    const blocked = d?.state === "diverged" && conf > 0;
    if (blocked && !this.isRo()) {
      const force = el("button", "btn danger gw-btn-sm", tr("强制覆盖"));
      force.type = "button";
      force.onclick = () => this.openForceModal();
      foot.append(force);
    }
    if (!embedded) {
      const cancel = el("button", "btn ghost", tr("关闭"));
      cancel.type = "button";
      cancel.onclick = () => this.host.onCloseModal?.();
      foot.append(cancel);
    }
    const go = this.buildPrimaryButton(d, conf, blocked);
    foot.append(go);
  }

  private buildPrimaryButton(d: WorkbenchInspectData | null, conf: number, blocked: boolean): HTMLButtonElement {
    const spec = primaryBtnSpec(d, conf, blocked, this.checked.size, Boolean(this.tag.trim()));
    const btn = el("button", "btn primary", this.publishInflight ? tr("发布中…") : spec.label);
    btn.type = "button";
    btn.disabled =
      spec.disabled ||
      !d?.ok ||
      this.isRo() ||
      this.isBusy() ||
      this.opInflight ||
      this.inspecting ||
      this.publishInflight;
    btn.onclick = () => this.submitPublish(false);
    return btn;
  }

  private buildNoConfigCard(): HTMLElement {
    const box = el("div", "gw-empty");
    box.append(el("div", "gw-card-title", tr("需要先配置 Git 载体")));
    box.append(
      el(
        "div",
        "gw-card-sub",
        tr("配置固定组织与 Gitea 实例（PAT 加密落盘）后，即可使用 Diff、冲突拦截、历史回滚与镜像运维。"),
      ),
    );
    const go = el("button", "btn primary", tr("去设置 →"));
    go.type = "button";
    go.onclick = () => this.host.onOpenGitSettings();
    box.append(go);
    return box;
  }

  private buildBranchSelect(d: WorkbenchInspectData): HTMLSelectElement {
    const sel = document.createElement("select");
    sel.className = "gw-branch-sel";
    for (const b of d.branches ?? [this.branch || "main"]) sel.append(new Option(b, b));
    sel.append(new Option(tr("+ 新建分支…"), "__new__"));
    sel.value = this.branch || (d.branch ?? "main");
    sel.disabled = d.state === "untracked" || this.isRo() || this.opInflight || this.publishInflight;
    sel.onchange = () => {
      if (sel.value === "__new__") {
        sel.value = this.branch || "main";
        this.openBranchModal();
        return;
      }
      this.branch = sel.value;
      this.inspect();
      if (this.tab === "history") this.requestHistory();
    };
    return sel;
  }

  private buildHeader(d: WorkbenchInspectData): HTMLElement {
    const bar = el("div", "gw-skill-bar");
    const main = el("div", "gw-skill-main");
    const top = el("div", "gw-skill-top");
    const meta = stateMeta(d.state);
    top.append(el("span", "gw-skill-title", this.meta.name || this.skillId), makeBadge(meta.label, meta.tone));
    if (d.org && d.id) top.append(makeBadge(`${d.org}/${d.id}`, "", "mono"));
    const sub = el("div", "gw-skill-sub");
    const baseShort = d.baseCommit ? d.baseCommit.slice(0, 7) : "—";
    const remoteShort = d.remoteHead ? d.remoteHead.slice(0, 7) : tr("未建仓");
    sub.append(el("span", "gw-commit-flow mono", tr("基线 {p1} → 远端 {p2}", { p1: baseShort, p2: remoteShort })));
    main.append(top, sub);

    const ctrls = el("div", "gw-skill-ctrls");
    const refresh = el("button", "btn gw-btn-sm");
    refresh.type = "button";
    refresh.disabled = this.inspecting || this.opInflight || this.publishInflight;
    refresh.append(icon("refresh", { size: 14 }), el("span", "", this.inspecting ? tr("预检中…") : tr("重新预检")));
    refresh.onclick = () => {
      this.historyAsked = false; // 手动重新预检 = 允许再拉一次历史
      this.inspect();
    };
    ctrls.append(icon("branch", { size: 14 }), this.buildBranchSelect(d), refresh);
    const web = giteaWebUrl(d.htmlUrl ?? d.repoUrl ?? "");
    if (web && d.state !== "untracked") {
      const link = el("a", "btn ghost gw-btn-sm");
      link.href = web;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = tr("在 Gitea 打开仓库");
      link.append(icon("link", { size: 14 }));
      ctrls.append(link);
    }
    bar.append(main, ctrls);
    return bar;
  }

  private buildTabs(d: WorkbenchInspectData): HTMLElement {
    const bar = el("div", "gw-tabs");
    const conf = this.unresolvedCount();
    const chg = (d.files ?? []).filter((f) => isChangedFileStatus(f.status)).length;
    const opsBad = (d.carriers ?? []).filter((c) => c.role === "mirror" && c.status !== "ok").length;
    const defs: [WbTab, string, string, string][] = [
      ["changes", tr("变更与发布"), conf ? `${conf}` : chg ? `${chg}` : "", conf ? "danger" : ""],
      ["history", tr("历史与回滚"), this.commits.length ? `${this.commits.length}` : "", ""],
      ["carriers", tr("载体与运维"), opsBad ? `${opsBad}` : "", opsBad ? "warn" : ""],
    ];
    for (const [id, label, badge, tone] of defs) {
      const b = el("button", `gw-tab${this.tab === id ? " on" : ""}`);
      b.type = "button";
      b.append(el("span", "", label));
      if (badge) b.append(el("span", `gw-tab-cnt${tone ? ` ${tone}` : ""}`, badge));
      b.onclick = () => {
        this.tab = id;
        if (id === "history" && !this.commits.length) this.requestHistory();
        this.host.onRepaint();
      };
      bar.append(b);
    }
    return bar;
  }

  private buildChangesPane(d: WorkbenchInspectData): HTMLElement {
    return renderGitChangesTab({
      data: d,
      fileFilter: this.fileFilter,
      selectedPath: this.selectedFile,
      checked: this.checked,
      resolutions: this.resolutions,
      meta: this.meta,
      metaOpen: this.metaOpen,
      message: this.message,
      tag: this.tag,
      selectedCarrierIds: this.selectedCarrierIds,
      busy: this.isBusy() || this.opInflight,
      ro: this.isRo(),
      onFileFilter: (f) => {
        this.fileFilter = f;
        this.host.onRepaint();
      },
      onSelectFile: (p) => {
        this.selectedFile = p;
        this.host.onRepaint();
      },
      onToggleFile: (p, on) => {
        if (on) this.checked.add(p);
        else this.checked.delete(p);
        this.host.onRepaint();
      },
      onToggleCarrier: (id, on) => {
        if (on) this.selectedCarrierIds.add(id);
        else this.selectedCarrierIds.delete(id);
        this.host.onRepaint();
      },
      onResolve: (p, mode) => {
        if (mode) this.resolutions.set(p, mode);
        else this.resolutions.delete(p);
        this.host.onRepaint();
      },
      onResolveAllRemote: () => {
        for (const f of d.files ?? []) if (f.status === "C") this.resolutions.set(f.path, "theirs");
        this.host.onRepaint();
      },
      onPull: () =>
        this.sendOp("market.git.pull", { sourcePath: this.sourcePath, id: this.skillId, branch: this.branch }),
      onViewHistory: () => {
        this.tab = "history";
        this.requestHistory();
        this.host.onRepaint();
      },
      onUnarchive: () => this.sendOp("market.git.archive", { id: this.skillId, archived: false }),
      onMetaChange: (k, v) => {
        this.meta[k] = v;
        this.checked.add("SKILL.md");
      },
      onMetaToggle: (open) => (this.metaOpen = open),
      onMessageChange: (v) => (this.message = v),
      onTagChange: (v) => {
        this.tag = v;
        this.host.onRepaint();
      },
      onAutoMessage: () => {
        this.message = this.autoCommitMsg();
        this.host.onRepaint();
      },
      onGoCarriers: () => {
        this.tab = "carriers";
        this.host.onRepaint();
      },
    });
  }

  private buildHistoryPane(d: WorkbenchInspectData): HTMLElement {
    return renderGitHistoryTab({
      commits: this.commits,
      loading: this.historyLoading,
      selectedHash: this.selectedCommit,
      diff: this.commitDiff,
      diffLoading: this.diffLoading,
      repoUrl: d.htmlUrl ?? d.repoUrl ?? "",
      archived: d.state === "archived",
      ro: this.isRo(),
      busy: this.isBusy() || this.opInflight,
      onSelect: (h) => this.requestCommitDiff(h),
      onRevert: (c) => this.openRevertModal(c),
      onAddTag: (c) => this.openTagModal(c),
    });
  }

  private buildCarriersPane(d: WorkbenchInspectData): HTMLElement {
    return renderGitCarriersTab({
      data: d,
      sourcePath: this.sourcePath,
      probes: this.probes,
      busy: this.isBusy() || this.opInflight,
      ro: this.isRo(),
      onProbe: () => this.sendOp("market.git.probe", {}),
      onSyncAll: () => this.sendOp("market.git.sync", { id: this.skillId, createIfMissing: false }),
      onSyncOne: (carrierId, createIfMissing) =>
        this.sendOp("market.git.sync", { id: this.skillId, carrierId, createIfMissing }),
      onToggleArchive: (archived) => this.sendOp("market.git.archive", { id: this.skillId, archived }),
      onResetBinding: () => this.sendOp("market.git.binding.reset", { sourcePath: this.sourcePath }),
      onOpenSettings: () => this.host.onOpenGitSettings(),
    });
  }

  private openSubmodal(
    title: string,
    body: HTMLElement[],
    onGo: () => void,
    goLabel: string,
    danger = false,
  ): HTMLElement {
    const back = el("div", "modal hi gw-submodal-back");
    const box = el("div", "gw-submodal");
    box.append(el("h3", "", title), ...body);
    const foot = el("div", "settings-foot");
    const cancel = el("button", "btn ghost", tr("取消"));
    cancel.type = "button";
    const go = el("button", `btn ${danger ? "danger" : "primary"}`, goLabel);
    go.type = "button";
    const close = (): void => {
      popEsc();
      back.remove();
    };
    cancel.onclick = close;
    go.onclick = () => {
      onGo();
      close();
    };
    foot.append(el("span", "spacer"), cancel, go);
    box.append(foot);
    back.append(box);
    const popEsc = pushEscLayer({ el: back, onEsc: close });
    // dialog-geom: 不装抓手 —— 短小确认表单弹窗
    this.host.overlay(back);
    return go;
  }

  private openForceModal(): void {
    const desc = el(
      "p",
      "settings-hint",
      tr(
        "将以当前本地文件生成新的覆盖提交推送到主载体（不使用 force push，远端历史仍可找回）。输入仓库名 {p1} 确认：",
        {
          p1: this.skillId,
        },
      ),
    );
    const inp = el("input", "ns-input mono");
    inp.placeholder = this.skillId;
    const go = this.openSubmodal(
      tr("强制覆盖推送"),
      [desc, inp],
      () => this.submitPublish(true),
      tr("确认覆盖推送"),
      true,
    ) as HTMLButtonElement;
    go.disabled = true;
    inp.oninput = () => (go.disabled = inp.value.trim() !== this.skillId);
  }

  private openRevertModal(c: HistoryCommitItem): void {
    let mode: "commit" | "local" = "commit";
    const mkOpt = (val: "commit" | "local", label: string, hint: string): HTMLElement => {
      const lbl = el("label", "gw-radio-opt");
      const r = document.createElement("input");
      r.type = "radio";
      r.name = "gw-rev-mode";
      r.checked = val === mode;
      r.onchange = () => (mode = val);
      const tx = el("div");
      tx.append(el("strong", "", label), el("div", "settings-hint", hint));
      lbl.append(r, tx);
      return lbl;
    };
    this.openSubmodal(
      tr("回滚到 {p1}", { p1: c.shortHash }),
      [
        el("p", "settings-hint", c.msg),
        mkOpt("commit", tr("生成新的回滚提交并推送"), tr("保留远端历史，安全可审计。")),
        mkOpt("local", tr("仅恢复到本地目录预览"), tr("回到「变更与发布」查看差异后再决定是否提交。")),
      ],
      () =>
        this.sendOp("market.git.revert", {
          sourcePath: this.sourcePath,
          id: this.skillId,
          commit: c.hash,
          branch: this.branch,
          mode,
        }),
      tr("执行回滚"),
    );
  }

  private openTagModal(c: HistoryCommitItem): void {
    const inp = el("input", "ns-input mono");
    inp.value = "v1.0.0";
    this.openSubmodal(
      tr("为 {p1} 创建 Tag", { p1: c.shortHash }),
      [inp],
      () => {
        const tag = inp.value.trim();
        if (tag) this.sendOp("market.git.tag", { sourcePath: this.sourcePath, id: this.skillId, commit: c.hash, tag });
      },
      tr("创建"),
    );
  }

  private openBranchModal(): void {
    const inp = el("input", "ns-input mono");
    inp.value = `feat/${this.skillId}`;
    this.openSubmodal(
      tr("新建分支"),
      [inp],
      () => {
        const name = inp.value.trim();
        if (name)
          this.sendOp("market.git.branch", {
            sourcePath: this.sourcePath,
            id: this.skillId,
            newBranch: name,
            fromRef: this.branch || "main",
          });
      },
      tr("创建并切换"),
    );
  }
}
