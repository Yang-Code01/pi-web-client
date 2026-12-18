/**
 * 回归用例库（D559 / D560 / D563 / D571）：局域网市场「我的用例库」三栏控制台。
 */
import { createEl as el } from "../chat.ts";
import { askConfirm } from "../confirm.ts";
import { icon } from "../icons.ts";
import { renderMarkdown } from "../md.ts";
import { tr } from "../i18n/index.ts";
import type { SheetHost } from "../sheet-host.ts";
import { E2eBatchDialog, type BatchRunState } from "./batch-dialog.ts";
import { E2eBatchRecordDialog, type BatchRecord, type BatchSummary } from "./batch-record-dialog.ts";
import { caseColumn, paintCaseSlot, type CaseColumnOpts, type CaseColumnRow } from "./cases-column.ts";
import { askCleanConfirm, type CleanStats } from "./clean.ts";
import { E2eGroupRecordsDialog, type GroupRecordCase } from "./group-records-dialog.ts";
import { paintGroupsColumn } from "./groups-column.ts";
import { topoSortCases } from "./order.ts";
import { lastResultButton, viewerRuns } from "./runs.ts";
import { E2eRunDialog } from "./run-dialog.ts";
import { formatBytes, RunTracker, runningBox, snapshotFromRun, type E2eRunState } from "./running-view.ts";
import { onPublished, publishGroupButton, publishOneButton, showPublishErrors } from "./publish.ts";
import { blockedNoticeBox, viewerMetaBox } from "./viewer-meta.ts";
import "./e2e.css";

export interface E2eMeta {
  group: string;
  name: string;
  command: string;
  cwd: string;
  expect: string;
  jira: string;
  suite?: string;
  dependsOn?: string[];
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

export interface E2eRun {
  at: number;
  result: "pass" | "fail" | "blocked";
  sessionId: string;
  note: string;
  snapshot?: E2eRunState;
}

export interface E2eCaseData extends E2eMeta {
  body: string;
  runs: E2eRun[];
  /** 这条用例在盘上的目录（手工用例的「交给 agent 做」要带绝对路径）。 */
  dir?: string;
  /** `cwd` 是发布者机器上的绝对路径、本机没有（D574）：右栏要标一句，别让人以为点了就能跑。 */
  cwdMissing?: boolean;
}

export interface E2eGroup {
  name: string;
  n: number;
  lastAt: number;
}

export interface E2eHost {
  /** 自动执行 / 交给 agent 后关掉「插件与 MCP」面板；页面已经切走时不会走到这里。 */
  close: () => void;
  /** 发布前选分类的浮层要压在插件面板上（publish.ts 用）。 */
  sheet: SheetHost;
  send: (msg: unknown) => void;
  /** 自动执行之后跳到那个会话（D563 的 watching 指过去）。 */
  openSession: (id: string) => void;
  /** 用例没写 cwd 时的兜底：当前会话的工作目录。 */
  sessionCwd: () => string | null;
  /** 「交给 agent 做」：只填输入框，不按发送键（跟记录 / Jira 面板同一个出口）。 */
  prefill: (text: string, name?: string) => void;
  openPreview?: (path: string) => void;
  flash: (text: string, bad?: boolean) => void;
}

/** 桥发来的 `e2e.*` 帧（字段都是 JSON，缺的按默认处理）。 */
interface E2eFrame {
  type?: string;
  group?: string;
  name?: string;
  groups?: E2eGroup[];
  cases?: E2eMeta[];
  mcp?: { registered: boolean; name?: string; conflict?: boolean };
  error?: string;
  case?: E2eCaseData;
  body?: string;
  runs?: E2eRun[];
  command?: string;
  cwd?: string;
  expect?: string;
  jira?: string;
  suite?: string;
  dependsOn?: string[];
  tags?: string[];
  createdAt?: number;
  updatedAt?: number;
  dir?: string;
  /** D574：`cwd` 是发布者机器上的绝对路径、本机没有。 */
  cwdMissing?: boolean;
  ok?: boolean;
  n?: number;
  to?: string;
  sessionId?: string;
  message?: string;
  op?: string;
  running?: E2eRunState | E2eRunState[] | null;
  batch?: BatchRunState;
  batches?: BatchRunState[];
  batchSummaries?: BatchSummary[];
  summary?: BatchSummary;
  history?: BatchRecord[];
  records?: GroupRecordCase[];
  stats?: CleanStats;
}

/** 标签在用的时候才过 `tr()`：模块加载时 `bootLang()` 还没跑，做成常量会永远停在中文（D110）。 */
export class E2eLibrary {
  private readonly host: E2eHost;
  private root: HTMLElement | null = null;
  private groups: E2eGroup[] = [];
  private cases: E2eMeta[] = [];
  private loaded = false;
  private error: string | null = null;
  private mcp: { registered: boolean; name?: string; conflict?: boolean } = { registered: false };
  private group: string | null = null;
  private suite: string | null = null;
  private name: string | null = null;
  private filter = "";
  private current: E2eCaseData | null = null;
  private activeBatch: BatchRunState | null = null;
  private batchSummaries: BatchSummary[] = [];
  /** 已经在跑的同名会话（`e2e.run.blocked` 带回来，右栏画「切过去 / 再开一个」）。 */
  private blocked: { sessionId: string; group: string; name: string } | null = null;
  private armDelete: { group: string; name: string } | null = null;
  private groupRename: { input: HTMLInputElement; from: string } | null = null;
  private readonly running = new RunTracker(() => this.root);
  private readonly runDialog: E2eRunDialog;
  private readonly batchDialog: E2eBatchDialog;
  private readonly batchRecordDialog: E2eBatchRecordDialog;
  private readonly groupRecordsDialog: E2eGroupRecordsDialog;
  private els: Record<string, HTMLElement> = {};

  constructor(host: E2eHost) {
    this.host = host;
    this.runDialog = new E2eRunDialog({
      onAbort: (group, name) => this.host.send({ type: "e2e.run.abort", group, name }),
      onRerun: (group, name) => {
        if (this.current?.group === group && this.current.name === name) void this.run(this.current);
      },
      onAgentFix: (group, name) => this.runByAgent(group, name),
      openPreview: (path) => this.host.openPreview?.(path),
      flash: (text) => this.host.flash(text),
    });
    this.batchDialog = new E2eBatchDialog({
      onAbort: (batchId) => this.host.send({ type: "e2e.run.batch.abort", batchId }),
      onAgentFix: (group, name) => this.runByAgent(group, name),
      onShowRecord: (group) => {
        this.batchDialog.close();
        this.host.send({ type: "e2e.batches", group });
      },
      openPreview: (path) => this.host.openPreview?.(path),
      flash: (text) => this.host.flash(text),
    });
    this.batchRecordDialog = new E2eBatchRecordDialog({
      onAgentFix: (group, name) => this.runByAgent(group, name),
      onOpenGroupRecords: (group) => this.host.send({ type: "e2e.group.records", group }),
      openPreview: (path) => this.host.openPreview?.(path),
      flash: (text) => this.host.flash(text),
    });
    this.groupRecordsDialog = new E2eGroupRecordsDialog({
      openPreview: (path) => this.host.openPreview?.(path),
      flash: (text) => this.host.flash(text),
    });
  }

  /** 「我的用例库」子页签把这一页挂进来；同一个节点反复 append 不重建，滚动与草稿都在。 */
  libraryPage(): HTMLElement {
    if (!this.root) this.buildPage();
    return this.root!;
  }

  /** 切回这一页 / 打开插件面板时刷新；`libraryPage()` 只负责建 DOM。 */
  refresh(): void {
    this.loaded = false;
    this.paint();
    this.host.send({ type: "e2e.list" });
  }

  /** 从回归用例市场安装后跳到「我的用例库」并定位到刚安装的组 / 用例。 */
  focus(group?: string, name?: string): void {
    if (group) {
      this.group = group;
      this.suite = null;
      this.name = name ?? null;
      this.current = null;
    }
    this.refresh();
  }

  // ---------------------------------------------------------------- 帧

  /** `App.msgRouter` 认领 `e2e.*`。 */
  handleMsg(raw: unknown): boolean {
    const msg = (raw ?? {}) as E2eFrame;
    const type = msg.type ?? "";
    if (!Object.hasOwn(this.frames, type)) return false;
    this.frames[type].call(this, msg);
    return true;
  }

  /** 一帧一个函数：臂多、每个臂都有事做，塞进一条 switch 会撞上复杂度上限（D498）。 */
  private readonly frames: Record<string, (msg: E2eFrame) => void> = {
    "e2e.library": (msg) => this.onLibrary(msg),
    "e2e.case": (msg) => this.onCase(msg),
    "e2e.saved": (msg) => this.onSaved(msg),
    "e2e.deleted": (msg) => this.onDeleted(msg),
    "e2e.renamed": (msg) => this.onRenamed(msg),
    "e2e.recorded": (msg) => this.onRecorded(msg),
    "e2e.batch.recorded": () => {
      this.loaded = false;
      this.refresh();
    },
    "e2e.batches": (msg) => {
      if (msg.group && msg.history?.length) this.batchRecordDialog.open(msg.group, msg.history);
    },
    "e2e.group.records": (msg) => {
      if (msg.group) this.groupRecordsDialog.open(msg.group, msg.records ?? []);
    },
    "e2e.clean.stats": (msg) => {
      if (msg.stats) void this.confirmClean(msg.stats);
    },
    "e2e.cleaned": (msg) => this.onCleaned(msg),
    "e2e.run.progress": (msg) => {
      if (msg.running && !Array.isArray(msg.running)) {
        this.running.set(msg.running);
        this.runDialog.update(msg.running);
        this.paint();
      }
    },
    "e2e.batch.progress": (msg) => {
      if (msg.batch) {
        this.activeBatch = msg.batch.status === "running" ? msg.batch : null;
        this.batchDialog.update(msg.batch);
        this.paint();
      }
    },
    "e2e.ran": (msg) => this.onRan(msg),
    "e2e.run.blocked": (msg) => this.onBlocked(msg),
    "e2e.error": (msg) => this.onError(msg),
    "e2e.published": (msg) => onPublished(this.host, msg),
  };

  private onLibrary(msg: E2eFrame): void {
    this.groups = msg.groups ?? [];
    this.cases = msg.cases ?? [];
    this.batchSummaries = msg.batchSummaries ?? [];
    this.mcp = msg.mcp ?? { registered: false };
    if (Array.isArray(msg.running)) this.running.syncList(msg.running);
    if (Array.isArray(msg.batches)) {
      this.activeBatch = msg.batches.find((b) => b.status === "running") ?? null;
    }
    this.loaded = true;
    this.repick();
    this.paint();
    if (this.group && this.name) this.read(this.group, this.name);
  }

  /** 选中的组 / 用例没了（被删、被改名），退回到第一个。 */
  private repick(): void {
    const group = this.group && this.groups.some((g) => g.name === this.group) ? this.group : this.groups[0]?.name;
    this.group = group ?? null;
    const keep = Boolean(this.name && this.cases.some((c) => c.group === this.group && c.name === this.name));
    // 选中那条被删 / 被改名 / 被别的标签页搬走后，右栏不能继续画它：先清空，让下面重新读。
    if (!keep) this.current = null;
    this.name = keep ? this.name : (this.groupCases()[0]?.name ?? null);
  }

  private onCase(msg: E2eFrame): void {
    // 帧是平铺的，逐字段收口。
    if (msg.error) {
      this.current = null;
      this.error = msg.error;
    } else {
      this.current = {
        group: msg.group ?? "",
        name: msg.name ?? "",
        command: msg.command ?? "",
        cwd: msg.cwd ?? "",
        expect: msg.expect ?? "",
        jira: msg.jira ?? "",
        suite: msg.suite,
        dependsOn: msg.dependsOn,
        tags: msg.tags ?? [],
        createdAt: msg.createdAt ?? 0,
        updatedAt: msg.updatedAt ?? 0,
        body: msg.body ?? "",
        runs: msg.runs ?? [],
        dir: msg.dir,
        cwdMissing: msg.cwdMissing ?? false,
      };
      this.group = this.current.group;
      this.name = this.current.name;
      if (!Array.isArray(msg.running)) this.running.syncOne(this.current.group, this.current.name, msg.running);
      this.error = null;
    }
    this.paint();
  }

  private onSaved(msg: E2eFrame): void {
    this.error = null;
    this.host.flash(tr("已保存"));
    if (msg.case) {
      this.group = msg.case.group;
      this.name = msg.case.name;
      this.current = msg.case;
    }
    this.loaded = false;
    this.refresh();
  }

  private onDeleted(msg: E2eFrame): void {
    this.current = null;
    if (msg.ok) {
      this.name = null;
      this.host.flash(tr("已删除"));
    } else this.error = tr("删除失败");
    this.loaded = false;
    this.refresh();
  }

  private onRenamed(msg: E2eFrame): void {
    this.batchRecordDialog.close();
    this.groupRecordsDialog.close();
    this.host.flash(tr("改组名：{p1} 条", { p1: msg.n ?? 0 }));
    this.group = msg.to ?? "";
    this.groupRename = null;
    this.loaded = false;
    this.refresh();
  }

  private onCleaned(msg: E2eFrame): void {
    this.batchRecordDialog.close();
    this.groupRecordsDialog.close();
    this.current = null;
    const stats = msg.stats;
    if (stats) this.host.flash(tr("已清理：释放 {p1}", { p1: formatBytes(stats.artifactBytes) }));
    this.loaded = false;
    this.refresh();
  }

  private onRecorded(msg: E2eFrame): void {
    if (msg.group && msg.name) this.running.clear(msg.group, msg.name);
    // 回包带 group / name：点完马上切到另一条时，晚到的账本不能塞给现在这条。
    const mine = msg.group === this.current?.group && msg.name === this.current?.name;
    if (mine && this.current && msg.runs) {
      this.current = { ...this.current, runs: msg.runs };
      this.error = null;
      this.paint();
    }
    this.loaded = false;
    this.refresh();
  }

  private onRan(msg: E2eFrame): void {
    const sid = msg.sessionId ?? "";
    // 建会话要好几秒，这期间用户可能已经切走了：只关还挂着这一页的那一扇。
    if (this.root?.isConnected) this.host.close();
    if (sid) this.host.openSession(sid);
  }

  private onBlocked(msg: E2eFrame): void {
    // 带上组：两个组有同名用例时，A 组的拦截不能挂到 B 组那条上。
    this.blocked = { sessionId: msg.sessionId ?? "", group: msg.group ?? "", name: msg.name ?? "" };
    this.paint();
  }

  private onError(msg: E2eFrame): void {
    if (msg.op === "publish" || msg.op === "e2e.publish") return showPublishErrors([{ error: msg.message }]);
    if (msg.op === "clean" || msg.op === "e2e.clean") {
      this.host.flash(msg.message ?? tr("操作失败"), true);
      return;
    }
    if ((msg.op === "run" || msg.op === "e2e.run") && msg.message !== "用例正在运行" && this.current) {
      this.running.clear(this.current.group, this.current.name);
    }
    if (msg.op === "run.batch" || msg.op === "e2e.run.batch") {
      if (msg.message?.includes("已有批量任务正在执行")) this.host.send({ type: "e2e.list" });
      else this.activeBatch = null;
    }
    this.error = msg.message ?? tr("操作失败");
    this.paint();
  }

  // ---------------------------------------------------------------- 请求

  private read(group: string, name: string): void {
    this.current = null;
    this.host.send({ type: "e2e.read", group, name });
  }

  private groupCases(): E2eMeta[] {
    const q = this.filter.trim().toLowerCase();
    const list = this.cases
      .filter((c) => c.group === this.group)
      .filter((c) => this.suite === null || (c.suite?.trim() ?? "") === this.suite)
      .filter((c) => !q || [c.name, c.command, c.expect, c.jira, c.suite ?? ""].join(" ").toLowerCase().includes(q));
    return topoSortCases(list);
  }

  // ---------------------------------------------------------------- 骨架

  private buildPage(): void {
    const root = el("div", "e2e-page");
    const head = el("div", "e2e-lib-head");
    const title = el("div", "e2e-head-title");
    const glyph = el("span", "e2e-head-glyph");
    glyph.append(icon("checklist", { size: 15 }));
    title.append(glyph, el("span", "", tr("回归用例库")));
    const mcp = el("span", "e2e-mcp", "");
    this.els.mcp = mcp;
    const refresh = el("button", "btn ghost e2e-refresh", tr("刷新"));
    refresh.type = "button";
    refresh.onclick = () => this.refresh();
    const clean = el("button", "btn ghost e2e-clean-btn", tr("清理所有执行记录"));
    clean.type = "button";
    clean.onclick = () => this.requestClean();
    this.els.clean = clean;
    head.append(title, mcp, el("span", "spacer"), clean, refresh);

    const body = el("div", "e2e-console");
    const groups = el("aside", "e2e-col e2e-groups");
    const cases = el("section", "e2e-col e2e-cases");
    const pane = el("section", "e2e-col e2e-pane");
    this.els.groups = groups;
    this.els.cases = cases;
    this.els.pane = pane;
    body.append(groups, cases, pane);
    root.append(head, body);
    this.root = root;
    this.paint();
  }

  private paint(): void {
    if (!this.root) return;
    this.paintMcp();
    this.paintClean();
    this.paintGroups();
    this.paintCases();
    this.paintPane();
  }

  private cleanBlocked(): boolean {
    return Boolean(this.activeBatch?.status === "running" || this.running.keys().size > 0);
  }

  private paintClean(): void {
    const btn = this.els.clean as HTMLButtonElement | undefined;
    if (!btn) return;
    const blocked = this.cleanBlocked();
    btn.disabled = blocked;
    btn.title = blocked ? tr("有正在运行的用例或批量任务，先结束再清理") : tr("清空所有执行记录并删除全部运行产物");
  }

  private requestClean(): void {
    if (this.cleanBlocked()) {
      this.host.flash(tr("有正在运行的用例或批量任务，先结束再清理"), true);
      return;
    }
    this.host.send({ type: "e2e.clean.stats" });
  }

  private async confirmClean(stats: CleanStats): Promise<void> {
    if (await askCleanConfirm(stats)) this.host.send({ type: "e2e.clean" });
  }

  private paintMcp(): void {
    const box = this.els.mcp;
    if (!box) return;
    box.textContent = this.mcp.registered ? tr("MCP：已接入") : tr("MCP：未接入");
    box.classList.toggle("on", this.mcp.registered);
    box.title = this.mcp.conflict
      ? tr("pi 的 mcp.json 里已经有另一个叫 e2e 的服务，桥不改它")
      : tr("pi 里的服务名是 e2e；工具靠 tool_search 按需出现（deferred）");
  }

  private paintGroups(): void {
    const host = this.els.groups;
    if (!host) return;
    paintGroupsColumn({
      host,
      groups: this.groups,
      cases: this.cases,
      loaded: this.loaded,
      currentGroup: this.group,
      currentSuite: this.suite,
      groupRename: this.groupRename,
      onPickGroup: (g, suite) => this.pickGroup(g, suite),
      onStartRename: (g) => {
        const input = el("input", "e2e-input");
        input.placeholder = tr("新的组名");
        input.value = g;
        this.groupRename = { input, from: g };
        this.paint();
      },
      onCommitRename: (from, to) => {
        this.host.send({ type: "e2e.group.rename", from, to });
        this.groupRename = null;
        this.paint();
      },
      onCancelRename: () => {
        this.groupRename = null;
        this.paint();
      },
    });
  }

  private pickGroup(group: string, suite: string | null): void {
    this.batchRecordDialog.close();
    this.groupRecordsDialog.close();
    this.group = group;
    this.suite = suite;
    this.name = null;
    this.current = null;
    this.blocked = null;
    this.groupRename = null;
    this.filter = "";
    this.paint();
    const first = this.groupCases()[0];
    if (first) this.read(group, first.name);
  }

  private paintCases(): void {
    const host = this.els.cases;
    if (!host) return;
    if (!this.els.caseSlot || !host.contains(this.els.caseSlot)) this.els.caseSlot = caseColumn(this.caseColumnOpts());
    paintCaseSlot(this.els.caseSlot, this.caseColumnOpts());
  }

  private groupRunnable(group: string | null): CaseColumnRow[] {
    if (!group) return [];
    return topoSortCases(this.cases.filter((c) => c.group === group)).filter((c) => c.command.startsWith("pi-e2e:v1:"));
  }

  private caseColumnOpts(): CaseColumnOpts {
    const group = this.group;
    const wholeRunnable = this.groupRunnable(group);
    const lastBatch = group ? (this.batchSummaries.find((s) => s.group === group) ?? null) : null;
    return {
      host: this.els.cases,
      filter: this.filter,
      group,
      suite: this.suite,
      current: this.name,
      loaded: this.loaded,
      rows: this.groupCases(),
      runningKeys: this.running.keys(),
      activeBatch: this.activeBatch,
      whole: group ? this.cases.filter((c) => c.group === group).map((c) => c.name) : [],
      groupRunnableCount: wholeRunnable.length,
      hasBatchRecords: Boolean(group && this.batchSummaries.some((s) => s.group === group)),
      lastBatch,
      onRunAllGroup: () => void this.runBatch(wholeRunnable, "group"),
      onRunList: (rows) => void this.runBatch(rows, "list"),
      onOpenBatchRecord: () => {
        if (group) this.host.send({ type: "e2e.batches", group });
      },
      onOpenGroupRecords: () => {
        if (group) this.host.send({ type: "e2e.group.records", group });
      },
      onFilter: (value) => {
        this.filter = value;
        paintCaseSlot(this.els.caseSlot, this.caseColumnOpts());
      },
      onPick: (g, name) => {
        this.name = name;
        this.blocked = null;
        this.error = null;
        this.paint();
        this.read(g, name);
      },
      onOpenBatch: () => {
        if (this.activeBatch) this.batchDialog.open(this.activeBatch);
      },
      publishFoot: (names) => publishGroupButton(this.host, group ?? "", names),
    };
  }

  private paintPane(): void {
    const host = this.els.pane;
    if (!host) return;
    host.replaceChildren();
    const one = this.current;
    if (!one) {
      const why = this.error ?? (this.name ? tr("读取中…") : tr("选一条用例，或通过 AI（MCP）/ 局域网市场添加"));
      host.append(el("div", "e2e-empty", why));
      return;
    }
    host.append(this.paintViewer(one));
  }

  // ---------------------------------------------------------------- 右栏：查看 / 编辑

  private paintViewer(one: E2eCaseData): HTMLElement {
    const wrap = el("div", "e2e-view");
    wrap.append(this.viewerHead(one));
    const active = this.running.get(one.group, one.name);
    if (active) wrap.append(runningBox(active, () => this.runDialog.open(active)));
    if (this.error) wrap.append(el("div", "e2e-error", this.error));
    if (this.blocked?.group === one.group && this.blocked.name === one.name) {
      wrap.append(
        blockedNoticeBox(this.blocked.name, {
          onSwitch: () => {
            const sid = this.blocked?.sessionId ?? "";
            this.blocked = null;
            if (this.root?.isConnected) this.host.close();
            if (sid) this.host.openSession(sid);
          },
          onForce: () => {
            this.blocked = null;
            this.host.send({
              type: "e2e.run",
              group: one.group,
              name: one.name,
              cwd: this.host.sessionCwd(),
              force: true,
            });
            this.paint();
          },
          onCancel: () => {
            this.blocked = null;
            this.paint();
          },
        }),
      );
    }
    wrap.append(
      viewerMetaBox(one, (group, dep) => {
        this.name = dep;
        this.paint();
        this.read(group, dep);
      }),
    );
    const md = el("div", "e2e-md md");
    md.append(renderMarkdown(one.body || ""));
    wrap.append(
      md,
      viewerRuns({
        runs: one.runs,
        inspect: (run) => this.runDialog.open(snapshotFromRun(one.group, one.name, run)),
      }),
    );
    return wrap;
  }

  /** 标题行 + 动作：自动执行 / 交给 agent 做 / 发布 / 删除。 */
  private viewerHead(one: E2eCaseData): HTMLElement {
    const head = el("div", "e2e-pane-h");
    const title = el("div", "e2e-pane-title");
    title.append(el("span", "e2e-pane-name", one.name), el("span", "e2e-pane-group", one.group));
    const acts = el("div", "e2e-acts");
    const last = one.runs[0];
    if (last) {
      // 和右栏「最近结果」里第一颗是同一个按钮：点击打开最近这一次的执行计划（D584）。
      acts.append(lastResultButton(last, (run) => this.runDialog.open(snapshotFromRun(one.group, one.name, run))));
    }
    if (one.command) {
      const active = this.running.get(one.group, one.name);
      const run = el(
        "button",
        active ? "btn e2e-run-btn running" : "btn primary e2e-run-btn",
        active ? tr("运行中 · 查看进度") : tr("自动执行"),
      );
      run.type = "button";
      run.title = active ? tr("正在后台执行用例包，点击查看执行步骤与实时日志") : tr("直接运行本地脚本（无 AI）");
      run.onclick = () => (active ? this.runDialog.open(active) : void this.run(one));
      const agent = el("button", "btn e2e-agent-btn", tr("交给 Agent 执行"));
      agent.type = "button";
      agent.title = tr("新开会话由 AI 执行并自动诊断修复失败原因直至通过");
      agent.onclick = () => this.runByAgent(one.group, one.name);
      acts.append(run, agent);
    } else {
      const hand = el("button", "btn primary", tr("交给 agent 做"));
      hand.type = "button";
      hand.title = tr("手工用例：把步骤与路径摆进当前会话的输入框，不替你按发送");
      hand.onclick = () => this.handoff(one);
      acts.append(hand);
    }
    acts.append(publishOneButton(this.host, one), this.deleteButton(one));
    head.append(title, el("span", "spacer"), acts);
    return head;
  }

  /** 删除是两步：点一次变红问一次，3 秒内再点才真删（只对同一条有效）。 */
  private deleteButton(one: E2eCaseData): HTMLButtonElement {
    const armed = this.armDelete?.group === one.group && this.armDelete?.name === one.name;
    const del = el("button", "btn ghost", armed ? tr("确认删除") : tr("删除"));
    del.type = "button";
    del.onclick = () => {
      if (!armed) {
        const mine = { group: one.group, name: one.name };
        this.armDelete = mine;
        this.paint();
        // 只清自己这一次：在 A 上点出的确认，不能把 3 秒内 B 的确认窗口一起收掉。
        window.setTimeout(() => {
          if (this.armDelete === mine) {
            this.armDelete = null;
            this.paint();
          }
        }, 3000);
        return;
      }
      this.armDelete = null;
      this.host.send({ type: "e2e.delete", group: one.group, name: one.name });
    };
    return del;
  }

  // ---------------------------------------------------------------- 动作

  private async run(one: E2eCaseData): Promise<void> {
    const confirmedBundle = one.command.startsWith("pi-e2e:v1:") ? one.command : undefined;
    if (confirmedBundle) {
      if (
        !(await askConfirm({
          title: tr("准备环境并运行用例包？"),
          body:
            one.name +
            "\n" +
            tr("可能下载 uv、Python 和依赖。代码将以你的权限在本机运行，可访问本机数据。仅运行你信任的用例包。") +
            "\n" +
            confirmedBundle,
          ok: tr("准备并执行"),
          danger: true,
        }))
      )
        return;
      const optimistic = this.running.startOptimistic(one.group, one.name);
      this.runDialog.open(optimistic);
      this.host.flash(tr("正在准备环境，结果将写入运行记录"));
    }
    this.blocked = null;
    this.error = null;
    if (confirmedBundle) this.paint();
    this.host.send({ type: "e2e.run", group: one.group, name: one.name, cwd: this.host.sessionCwd(), confirmedBundle });
  }

  private async runBatch(rows: CaseColumnRow[], scope: "group" | "list"): Promise<void> {
    if (!this.group || !rows.length || this.activeBatch) return;
    if (
      !(await askConfirm({
        title: tr("按依赖顺序执行全部 {p1} 条用例？", { p1: rows.length }),
        body:
          rows.map((r, i) => `${i + 1}. ${r.name}`).join("\n") +
          "\n\n" +
          tr("代码将以你的权限在本机顺序运行，单条失败会继续跑完其余用例。"),
        ok: tr("全部执行"),
        danger: true,
      }))
    )
      return;
    const batchId = `batch-${Date.now()}`;
    const confirmedBundles: Record<string, string> = {};
    for (const r of rows) confirmedBundles[r.name] = r.command;
    const initial: BatchRunState = {
      id: batchId,
      group: this.group,
      suite: this.suite ?? "",
      status: "running",
      startedAt: Date.now(),
      items: rows.map((r) => ({ name: r.name, status: "pending" })),
    };
    this.activeBatch = initial;
    this.paint();
    this.batchDialog.open(initial);
    this.host.send({
      type: "e2e.run.batch",
      batchId,
      group: this.group,
      suite: this.suite ?? "",
      scope,
      names: rows.map((r) => r.name),
      confirmedBundles,
    });
  }

  private runByAgent(group: string, name: string): void {
    this.error = null;
    this.host.send({ type: "e2e.run.agent", group, name, cwd: this.host.sessionCwd() });
  }

  /** 手工用例：只预填不发送（D559）。 */
  private handoff(one: E2eCaseData): void {
    const where = one.dir ? `${one.dir}/CASE.md` : "CASE.md";
    const lines = [
      tr("这是一条回归用例「{p1}」（组 {p2}）。", { p1: one.name, p2: one.group }),
      tr("先读 {p1}，按里面的步骤人工跑一遍。", { p1: where }),
      one.cwd ? tr("工作目录：{p1}", { p1: one.cwd }) : "",
      one.expect ? tr("期望：{p1}", { p1: one.expect }) : "",
      tr("跑完把结果告诉我。"),
    ].filter(Boolean);
    if (this.root?.isConnected) this.host.close();
    this.host.prefill(lines.join("\n"), one.name);
  }
}
