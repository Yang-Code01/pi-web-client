/**
 * 组记录与产物（上下两块）：上半是整组全部 case 的最近一次记录表（可展开日志），
 * 下半是总产物一览（按 case 分组，取各 case 最近一次运行的产物）。
 *
 * 这个弹窗不绑定某次批量、不带历次批量切换；每次打开按当下数据取。
 */
import { createEl as el } from "../chat.ts";
import { attachWindowGeom } from "../dialoggeom.ts";
import { tr } from "../i18n/index.ts";
import { icon } from "../icons.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "../modal.ts";
import { topoSortCases } from "./order.ts";
import type { E2eRun } from "./panel.ts";
import { formatBytes, formatElapsed, snapshotFromRun, type E2eArtifact } from "./running-view.ts";
import { timeText } from "./runs.ts";

export interface GroupRecordCase {
  group: string;
  name: string;
  suite?: string;
  dependsOn?: string[];
  latest: E2eRun | null;
}

export interface GroupRecordsHost {
  openPreview?: (path: string) => void;
  flash?: (text: string) => void;
}

const RESULT_KEY: Record<E2eRun["result"], string> = { pass: "通过", fail: "失败", blocked: "受阻" };

function sortedCases(cases: GroupRecordCase[]): GroupRecordCase[] {
  return topoSortCases(cases.map((c) => ({ ...c, suite: c.suite ?? "", dependsOn: c.dependsOn ?? [] })));
}

function durationOf(latest: E2eRun | null): string {
  const snap = latest?.snapshot;
  if (!snap?.startedAt) return "—";
  return formatElapsed(snap.startedAt, snap.endedAt ?? snap.startedAt);
}

function logOf(c: GroupRecordCase): string {
  if (!c.latest) return "";
  const snap = snapshotFromRun(c.group, c.name, c.latest);
  const stepLog = snap.steps?.find((s) => s.id === "run")?.log?.trim();
  if (stepLog) return stepLog;
  const anyLog = snap.steps?.find((s) => s.log?.trim())?.log?.trim();
  if (anyLog) return anyLog;
  return snap.tail?.trim() || c.latest.note || tr("没有日志");
}

function artifactsOf(c: GroupRecordCase): E2eArtifact[] {
  if (!c.latest) return [];
  return snapshotFromRun(c.group, c.name, c.latest).artifacts ?? [];
}

function resultBadge(latest: E2eRun | null): HTMLElement {
  if (!latest) return el("span", "e2e-badge", tr("未执行"));
  return el("span", `e2e-badge ${latest.result}`, tr(RESULT_KEY[latest.result]));
}

function kindLabel(kind: E2eArtifact["kind"]): string {
  if (kind === "image") return tr("图片");
  if (kind === "video") return tr("视频");
  if (kind === "log") return tr("日志");
  return tr("文件");
}

export class E2eGroupRecordsDialog {
  private readonly host: GroupRecordsHost;
  private back: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  private untrap: (() => void) | null = null;
  private group = "";
  private cases: GroupRecordCase[] = [];
  private expanded: string | null = null;

  constructor(host: GroupRecordsHost) {
    this.host = host;
  }

  open(group: string, cases: GroupRecordCase[]): void {
    this.group = group;
    this.cases = sortedCases(cases);
    this.expanded = null;
    if (!this.back?.isConnected) this.mount();
    this.paint();
  }

  close(): void {
    this.untrap?.();
    this.untrap = null;
    if (this.back) retireOverlay(this.back);
    this.back = null;
    this.panel = null;
    this.cases = [];
  }

  private mount(): void {
    const back = markSurface(el("div", "e2e-run-back"), "window");
    const panel = el("div", "e2e-run-dlg e2e-group-rec-dlg");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", tr("组记录与产物"));
    back.append(panel);
    mountOverlay(back);
    attachWindowGeom("e2e-group-records", { back, panel, min: [620, 420] });
    this.untrap = pushEscLayer({ el: back, onEsc: () => this.close() });
    this.back = back;
    this.panel = panel;
  }

  private paint(): void {
    const panel = this.panel;
    if (!panel) return;
    const oldBody = panel.querySelector<HTMLElement>(".e2e-group-rec-body");
    const scrollTop = oldBody?.scrollTop ?? 0;
    panel.replaceChildren(this.paintHead(), this.paintBody(), this.paintFoot());
    const body = panel.querySelector<HTMLElement>(".e2e-group-rec-body");
    if (body) body.scrollTop = scrollTop;
  }

  private paintHead(): HTMLElement {
    const head = el("div", "e2e-rd-head");
    const wrap = el("div", "e2e-rd-title-wrap");
    const titleRow = el("div", "e2e-rd-title-row");
    titleRow.append(el("h2", "e2e-rd-title", tr("组「{p1}」记录与产物", { p1: this.group })));
    wrap.append(titleRow, el("div", "e2e-rd-sub", tr("整组全部 case 的最近一次记录与各 case 最近一次运行的产物合集")));
    head.append(wrap);
    const closeBtn = el("button", "e2e-rec-close");
    closeBtn.type = "button";
    closeBtn.title = tr("关闭");
    closeBtn.setAttribute("aria-label", tr("关闭"));
    closeBtn.append(icon("close", { size: 14 }));
    closeBtn.onclick = () => this.close();
    head.append(closeBtn);
    return head;
  }

  private paintBody(): HTMLElement {
    const body = el("div", "e2e-group-rec-body");
    body.append(this.paintCases(), this.paintArtifacts());
    return body;
  }

  private paintCases(): HTMLElement {
    const section = el("section", "e2e-rec-section");
    const head = el("div", "e2e-rec-section-h");
    head.append(el("span", "", tr("每个 case 的记录一览（{p1} 条）", { p1: this.cases.length })));
    section.append(head);
    if (!this.cases.length) {
      section.append(el("div", "e2e-empty", tr("这个组里还没有用例")));
      return section;
    }
    const table = el("table", "e2e-rec-table");
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const title of ["#", tr("用例"), tr("结果"), tr("耗时"), tr("时间"), ""]) {
      const th = document.createElement("th");
      th.textContent = title;
      headRow.append(th);
    }
    thead.append(headRow);
    const tbody = document.createElement("tbody");
    this.cases.forEach((one, idx) => {
      tbody.append(this.paintCaseRow(one, idx));
      if (this.expanded === one.name && one.latest) tbody.append(this.paintLogRow(one));
    });
    table.append(thead, tbody);
    section.append(table);
    return section;
  }

  private paintCaseRow(one: GroupRecordCase, idx: number): HTMLTableRowElement {
    const row = document.createElement("tr");
    row.className = "e2e-rec-row";
    if (this.expanded === one.name) row.classList.add("on");
    if (one.latest) row.onclick = () => this.toggle(one.name);
    const cells = [
      String(idx + 1),
      one.name,
      resultBadge(one.latest),
      durationOf(one.latest),
      one.latest ? timeText(one.latest.at) : "—",
      one.latest ? (this.expanded === one.name ? tr("收起日志") : tr("查看日志")) : "",
    ];
    cells.forEach((value, i) => {
      const td = document.createElement("td");
      if (value instanceof HTMLElement) td.append(value);
      else td.textContent = value;
      if (i === 0) td.className = "e2e-rec-num";
      row.append(td);
    });
    return row;
  }

  private paintLogRow(one: GroupRecordCase): HTMLTableRowElement {
    const row = document.createElement("tr");
    row.className = "e2e-rec-log-row";
    const td = document.createElement("td");
    td.colSpan = 6;
    td.append(el("pre", "e2e-rd-log-pre", logOf(one)));
    row.append(td);
    return row;
  }

  private toggle(name: string): void {
    this.expanded = this.expanded === name ? null : name;
    this.paint();
  }

  private paintArtifacts(): HTMLElement {
    const section = el("section", "e2e-rec-section");
    const groups = this.cases.map((one) => ({ one, arts: artifactsOf(one) })).filter((g) => g.arts.length > 0);
    const totalCount = groups.reduce((n, g) => n + g.arts.length, 0);
    const totalBytes = groups.reduce((n, g) => n + g.arts.reduce((m, a) => m + a.size, 0), 0);
    const head = el("div", "e2e-rec-section-h");
    head.append(
      el("span", "", tr("总产物一览")),
      el("span", "e2e-rec-total", tr("{p1} 个文件 · {p2}", { p1: totalCount, p2: formatBytes(totalBytes) })),
    );
    section.append(head);
    if (!groups.length) {
      section.append(el("div", "e2e-empty", tr("还没有产物")));
      return section;
    }
    const box = el("div", "e2e-rec-art-groups");
    for (const g of groups) box.append(this.paintArtifactGroup(g.one, g.arts));
    section.append(box);
    return section;
  }

  private paintArtifactGroup(one: GroupRecordCase, arts: E2eArtifact[]): HTMLElement {
    const box = el("div", "e2e-rec-art-group");
    const head = el("div", "e2e-rec-art-head");
    const bytes = arts.reduce((n, a) => n + a.size, 0);
    head.append(
      el("span", "e2e-rec-art-case", one.name),
      el("span", "e2e-rec-art-count", tr("{p1} 个 · {p2}", { p1: arts.length, p2: formatBytes(bytes) })),
    );
    box.append(head);
    for (const a of arts) box.append(this.paintArtifactRow(a));
    return box;
  }

  private paintArtifactRow(a: E2eArtifact): HTMLElement {
    const row = el("div", "e2e-rd-art-row");
    const open = el("button", "e2e-rd-art-open");
    open.type = "button";
    open.title = a.path;
    open.append(
      el("span", `e2e-rd-art-kind ${a.kind}`, kindLabel(a.kind)),
      el("span", "e2e-rd-art-rel", a.rel),
      el("span", "e2e-rd-art-size", formatBytes(a.size)),
    );
    open.onclick = () => this.openArtifact(a.path);
    row.append(open);
    return row;
  }

  private openArtifact(path: string): void {
    if (this.host.openPreview) this.host.openPreview(path);
    else {
      void navigator.clipboard?.writeText(path);
      this.host.flash?.(tr("已复制路径"));
    }
  }

  private paintFoot(): HTMLElement {
    const foot = el("div", "e2e-rd-foot");
    foot.append(el("div", "e2e-rd-foot-path", tr("按各 case 最近一次运行汇总")));
    const done = el("button", "btn primary", tr("关闭"));
    done.type = "button";
    done.onclick = () => this.close();
    foot.append(done);
    return foot;
  }
}
