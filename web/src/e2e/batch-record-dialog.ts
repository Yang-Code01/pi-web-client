/**
 * 批量执行重放弹窗（C 方案之一）：左栏用例队列，右栏选中用例的步骤日志与本次产物；
 * 顶部可切换该组最近 5 条批量执行记录（含已中止），只读重放。
 */
import { createEl as el } from "../chat.ts";
import { attachWindowGeom } from "../dialoggeom.ts";
import { tr } from "../i18n/index.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "../modal.ts";
import { icon } from "../icons.ts";
import { artifactRow, openArtifactPath, runOutputText, type E2eRunState } from "./running-view.ts";
import { timeText } from "./runs.ts";

export interface BatchItemRecord {
  name: string;
  status: "pass" | "fail" | "blocked";
  error?: string;
  run?: E2eRunState;
}

export interface BatchRecord {
  id: string;
  group: string;
  suite: string;
  scope: "group" | "list";
  status: "done" | "aborted";
  startedAt: number;
  endedAt: number;
  items: BatchItemRecord[];
}

export interface BatchSummary {
  group: string;
  id: string;
  startedAt: number;
  endedAt: number;
  scope: "group" | "list";
  suite: string;
  status: "done" | "aborted";
  total: number;
  pass: number;
  fail: number;
  blocked: number;
}

export interface BatchRecordHost {
  onAgentFix: (group: string, name: string) => void;
  onOpenGroupRecords: (group: string) => void;
  openPreview?: (path: string) => void;
  flash?: (text: string) => void;
}

const STATUS_KEY: Record<BatchItemRecord["status"], string> = { pass: "通过", fail: "失败", blocked: "受阻" };

function statusLabel(status: BatchItemRecord["status"]): string {
  return tr(STATUS_KEY[status]);
}

function scopeLabel(scope: BatchRecord["scope"]): string {
  return scope === "group" ? tr("整组") : tr("当前列表");
}

function recordTitle(record: BatchRecord): string {
  return record.suite ? `${record.group} / ${record.suite}` : record.group;
}

function itemLogText(item: BatchItemRecord): string {
  const text = runOutputText(item.run);
  if (text) return text;
  return item.error ?? tr("本次运行没有日志");
}

function countBadges(record: BatchRecord): string {
  const pass = record.items.filter((it) => it.status === "pass").length;
  const fail = record.items.filter((it) => it.status === "fail").length;
  const blocked = countBlocked(record);
  const parts = [tr("{p1} 通过", { p1: pass })];
  if (fail) parts.push(tr("{p1} 失败", { p1: fail }));
  if (blocked) parts.push(tr("{p1} 受阻", { p1: blocked }));
  return parts.join(" · ");
}

function countBlocked(record: BatchRecord): number {
  return record.items.filter((it) => it.status === "blocked").length;
}

function failedItem(record: BatchRecord, selected: number): BatchItemRecord | undefined {
  const cur = record.items[selected];
  if (cur && (cur.status === "fail" || cur.status === "blocked")) return cur;
  return record.items.find((it) => it.status === "fail" || it.status === "blocked");
}

export class E2eBatchRecordDialog {
  private readonly host: BatchRecordHost;
  private back: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  private untrap: (() => void) | null = null;
  private group = "";
  private records: BatchRecord[] = [];
  private idx = 0;
  private selected = 0;
  private stepEls: HTMLElement[] = [];
  private rightEl: HTMLElement | null = null;
  private footEl: HTMLElement | null = null;

  constructor(host: BatchRecordHost) {
    this.host = host;
  }

  open(group: string, records: BatchRecord[]): void {
    this.group = group;
    this.records = records;
    this.idx = 0;
    this.selected = 0;
    if (!this.back?.isConnected) this.mount();
    this.paint();
  }

  close(): void {
    this.untrap?.();
    this.untrap = null;
    if (this.back) retireOverlay(this.back);
    this.back = null;
    this.panel = null;
    this.records = [];
    this.stepEls = [];
    this.rightEl = null;
    this.footEl = null;
  }

  private mount(): void {
    const back = markSurface(el("div", "e2e-run-back"), "window");
    const panel = el("div", "e2e-run-dlg e2e-record-dlg");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", tr("批量执行记录"));
    back.append(panel);
    mountOverlay(back);
    attachWindowGeom("e2e-batch-record", { back, panel, min: [660, 440] });
    this.untrap = pushEscLayer({ el: back, onEsc: () => this.close() });
    this.back = back;
    this.panel = panel;
  }

  private record(): BatchRecord | null {
    return this.records[this.idx] ?? null;
  }

  private paint(): void {
    const panel = this.panel;
    const record = this.record();
    if (!panel || !record) return;
    if (this.selected >= record.items.length) this.selected = 0;
    const head = this.paintHead(record);
    const split = this.paintSplit(record);
    const foot = this.paintFoot(record);
    this.footEl = foot;
    panel.replaceChildren(head, split, foot);
  }

  private paintHead(record: BatchRecord): HTMLElement {
    const head = el("div", "e2e-rd-head");
    const wrap = el("div", "e2e-rd-title-wrap");
    const titleRow = el("div", "e2e-rd-title-row");
    titleRow.append(
      el("h2", "e2e-rd-title", recordTitle(record)),
      el(
        "span",
        `e2e-rd-pill ${record.status === "aborted" ? "blocked" : "pass"}`,
        record.status === "aborted" ? tr("已中止") : tr("完成"),
      ),
    );
    const sub = el("div", "e2e-rd-sub");
    sub.append(
      el("span", "e2e-rd-at", timeText(record.startedAt)),
      el("span", "", scopeLabel(record.scope)),
      el("span", "", countBadges(record)),
    );
    wrap.append(titleRow, sub);
    head.append(
      wrap,
      el("div", "e2e-rd-elapsed", `${Math.max(0, Math.round((record.endedAt - record.startedAt) / 1000))}s`),
    );
    head.append(this.paintHistory(record));
    const close = el("button", "e2e-rec-close");
    close.type = "button";
    close.title = tr("关闭");
    close.setAttribute("aria-label", tr("关闭"));
    close.append(icon("close", { size: 14 }));
    close.onclick = () => this.close();
    head.append(close);
    return head;
  }

  private paintHistory(cur: BatchRecord): HTMLElement {
    const sel = document.createElement("select");
    sel.className = "e2e-rec-select";
    sel.title = tr("切换历次批量记录");
    sel.setAttribute("aria-label", tr("切换历次批量记录"));
    this.records.forEach((one, i) => {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = `${timeText(one.startedAt)} · ${scopeLabel(one.scope)} · ${one.status === "aborted" ? tr("已中止") : tr("完成")}`;
      if (one.id === cur.id) opt.selected = true;
      sel.append(opt);
    });
    sel.onchange = () => this.switchTo(Number(sel.value) || 0);
    return sel;
  }

  private switchTo(idx: number): void {
    const curName = this.record()?.items[this.selected]?.name;
    this.idx = idx;
    const items = this.record()?.items ?? [];
    const found = curName ? items.findIndex((one) => one.name === curName) : -1;
    this.selected = found >= 0 ? found : 0;
    this.paint();
  }

  private paintSplit(record: BatchRecord): HTMLElement {
    const split = el("div", "e2e-rd-split");
    const left = el("div", "e2e-rd-left");
    this.stepEls = [];
    record.items.forEach((it, i) => {
      const row = this.paintItem(it, i);
      this.stepEls.push(row);
      left.append(row);
    });
    const right = el("div", "e2e-rd-right");
    right.append(
      this.paintLog(record.items[this.selected], this.selected),
      this.paintArts(record.items[this.selected]),
    );
    this.rightEl = right;
    split.append(left, right);
    return split;
  }

  /** 只切选中：不重建左栏（滚动位置与焦点都不跳），右栏与底栏就地换。 */
  private select(idx: number): void {
    const record = this.record();
    if (!record || idx === this.selected || !record.items[idx]) return;
    this.selected = idx;
    this.stepEls.forEach((row, i) => row.classList.toggle("selected", i === idx));
    this.rightEl?.replaceChildren(this.paintLog(record.items[idx], idx), this.paintArts(record.items[idx]));
    if (this.footEl) {
      const foot = this.paintFoot(record);
      this.footEl.replaceWith(foot);
      this.footEl = foot;
    }
  }

  private paintItem(item: BatchItemRecord, idx: number): HTMLElement {
    const cls = ["e2e-rd-step"];
    if (idx === this.selected) cls.push("selected");
    if (item.status === "fail" || item.status === "blocked") cls.push("error");
    const row = el("button", cls.join(" "));
    row.type = "button";
    row.append(
      el("span", "e2e-order-num", String(idx + 1)),
      el("span", "e2e-rd-step-main", item.name),
      el("span", `e2e-badge ${item.status}`, statusLabel(item.status)),
    );
    row.onclick = () => this.select(idx);
    return row;
  }

  private paintLog(item: BatchItemRecord | undefined, idx: number): HTMLElement {
    const card = el("div", "e2e-rd-log");
    const head = el("div", "e2e-rd-log-head");
    head.append(
      el("span", "", item ? `#${idx + 1} ${item.name}` : ""),
      el("span", "e2e-rd-log-path", item?.run?.log ?? ""),
    );
    card.append(head, el("pre", "e2e-rd-log-pre", item ? itemLogText(item) : ""));
    return card;
  }

  private paintArts(item: BatchItemRecord | undefined): HTMLElement {
    const card = el("div", "e2e-rec-arts");
    const arts = item?.run?.artifacts ?? [];
    card.append(el("div", "e2e-rd-log-head", tr("本次产物（{p1} 个）", { p1: arts.length })));
    if (!arts.length) {
      card.append(el("div", "e2e-rd-art-empty", tr("本次没有产物")));
      return card;
    }
    const list = el("div", "e2e-rec-art-list");
    for (const a of arts) list.append(artifactRow(a, (path) => openArtifactPath(path, this.host)));
    card.append(list);
    return card;
  }

  private paintFoot(record: BatchRecord): HTMLElement {
    const foot = el("div", "e2e-rd-foot");
    foot.append(el("div", "e2e-rd-foot-path", tr("重放那一次批量执行的用例队列、日志与产物")));
    const acts = el("div", "e2e-rd-foot-acts");
    const failed = failedItem(record, this.selected);
    if (failed) {
      const fix = el("button", "btn e2e-agent-btn", tr("交给 Agent 修复"));
      fix.type = "button";
      fix.onclick = () => {
        this.close();
        this.host.onAgentFix(record.group, failed.name);
      };
      acts.append(fix);
    }
    const summary = el("button", "btn ghost", tr("组记录与总产物"));
    summary.type = "button";
    summary.onclick = () => this.host.onOpenGroupRecords(record.group);
    const done = el("button", "btn primary", tr("完成"));
    done.type = "button";
    done.onclick = () => this.close();
    acts.append(summary, done);
    foot.append(acts);
    return foot;
  }
}
