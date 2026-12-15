/**
 * 批量组合执行计划弹窗（方案 B 扩展版：左栏按依赖顺序排列的用例队列 / 右栏选中用例的实时日志与产物）。
 *
 * - 策略：忽略单条失败，全部按顺序跑完；
 * - 结束后若存在失败/受阻用例，提供一键「把失败用例交给 Agent 修复」；
 * - 产物预览遵循 D308（`z-index: 82` 低于 `.viewer.hi` 83），点击产物不关闭本弹窗。
 */
import { createEl as el } from "../chat.ts";
import { attachWindowGeom } from "../dialoggeom.ts";
import { tr } from "../i18n/index.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "../modal.ts";
import { formatBytes, formatElapsed, type E2eRunState } from "./running-view.ts";

export interface BatchItemState {
  name: string;
  status: "pending" | "running" | "pass" | "fail" | "blocked";
  runState?: E2eRunState;
  error?: string;
}

export interface BatchRunState {
  id: string;
  group: string;
  suite: string;
  status: "running" | "done";
  startedAt: number;
  endedAt?: number;
  items: BatchItemState[];
}

export interface BatchDialogHost {
  onAbort: (batchId: string) => void;
  onAgentFix: (group: string, name: string) => void;
  onShowRecord?: (group: string) => void;
  openPreview?: (path: string) => void;
  flash?: (text: string) => void;
}

function statusText(st: BatchItemState["status"]): string {
  if (st === "running") return tr("运行中");
  if (st === "pass") return tr("通过");
  if (st === "fail") return tr("失败");
  if (st === "blocked") return tr("受阻");
  return tr("待执行");
}

function badgeKind(st: BatchItemState["status"]): string {
  if (st === "pass") return "pass";
  if (st === "fail") return "fail";
  return "blocked";
}

function itemLogText(cur: BatchItemState | undefined): string {
  if (cur?.error) return cur.error;
  const runLog = cur?.runState?.steps?.find((s) => s.id === "run")?.log?.trim();
  if (runLog) return runLog;
  const tail = cur?.runState?.tail?.trim();
  if (tail) return tail;
  return tr("等待排队执行…");
}

function itemRowClass(st: BatchItemState["status"], selected: boolean): string {
  const parts = ["e2e-rd-step"];
  if (st === "running") parts.push("active");
  if (st === "fail" || st === "blocked") parts.push("error");
  if (st === "pending") parts.push("pending");
  if (selected) parts.push("selected");
  return parts.join(" ");
}

export class E2eBatchDialog {
  private readonly host: BatchDialogHost;
  private back: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  private untrap: (() => void) | null = null;
  private timer: number | null = null;
  private state: BatchRunState | null = null;
  private selectedIdx = 0;
  private manualPick = false;

  constructor(host: BatchDialogHost) {
    this.host = host;
  }

  open(state: BatchRunState): void {
    this.state = state;
    this.manualPick = false;
    this.pickActive();
    if (!this.back?.isConnected) this.mount();
    this.paint();
    this.syncTimer();
  }

  update(state: BatchRunState): void {
    if (!this.state || !this.back?.isConnected || this.state.id !== state.id) return;
    this.state = state;
    if (!this.manualPick) this.pickActive();
    this.paint();
    this.syncTimer();
  }

  close(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.untrap?.();
    this.untrap = null;
    if (this.back) retireOverlay(this.back);
    this.back = null;
    this.panel = null;
  }

  private mount(): void {
    const back = markSurface(el("div", "e2e-run-back"), "window");
    const panel = el("div", "e2e-run-dlg");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    back.append(panel);
    mountOverlay(back);
    attachWindowGeom("e2e-batch", { back, panel, min: [660, 440] });
    this.untrap = pushEscLayer({ el: back, onEsc: () => this.close() });
    this.back = back;
    this.panel = panel;
  }

  private pickActive(): void {
    const items = this.state?.items ?? [];
    const cur = items.findIndex((i) => i.status === "running");
    if (cur >= 0) this.selectedIdx = cur;
    else if (this.selectedIdx >= items.length) this.selectedIdx = Math.max(0, items.length - 1);
  }

  private syncTimer(): void {
    const running = Boolean(this.back?.isConnected && this.state?.status === "running");
    if (running && this.timer === null) {
      this.timer = window.setInterval(() => {
        const node = this.panel?.querySelector<HTMLElement>(".e2e-rd-elapsed");
        if (node && this.state) node.textContent = formatElapsed(this.state.startedAt);
      }, 1000);
    } else if (!running && this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private paint(): void {
    const panel = this.panel;
    const state = this.state;
    if (!panel || !state) return;
    const items = state.items;
    const cur = items[this.selectedIdx] ?? items[0];
    const done = items.filter((i) => i.status === "pass" || i.status === "fail" || i.status === "blocked").length;
    const pass = items.filter((i) => i.status === "pass").length;
    const fail = items.filter((i) => i.status === "fail" || i.status === "blocked").length;
    const running = state.status === "running";

    const head = el("div", "e2e-rd-head");
    const wrap = el("div", "e2e-rd-title-wrap");
    const titleRow = el("div", "e2e-rd-title-row");
    const titleText = state.suite ? `${state.group} / ${state.suite}` : state.group;
    const pillCls = running ? "running" : fail ? "fail" : "pass";
    const pillText = running
      ? tr("批量执行中（{p1}/{p2}）", { p1: done, p2: items.length })
      : tr("完成：{p1} 通过 · {p2} 失败", { p1: pass, p2: fail });
    titleRow.append(el("h2", "e2e-rd-title", titleText), el("span", `e2e-rd-pill ${pillCls}`, pillText));
    const sub = el("div", "e2e-rd-sub");
    sub.append(el("span", "e2e-rd-exec", tr("本地脚本（无 AI）· 忽略失败全部跑完")));
    wrap.append(titleRow, sub);
    head.append(wrap, el("div", "e2e-rd-elapsed", formatElapsed(state.startedAt, state.endedAt ?? Date.now())));

    const track = el("div", "e2e-rd-track");
    const fill = el("div", `e2e-rd-fill ${running ? "running" : fail ? "fail" : "pass"}`);
    fill.style.width = `${items.length ? Math.max(5, Math.round((done / items.length) * 100)) : 100}%`;
    track.append(fill);

    const split = this.paintSplit(items, cur);
    const foot = this.paintFoot(state, running, fail, cur);
    panel.replaceChildren(head, track, split, foot);
    const pre = panel.querySelector<HTMLElement>(".e2e-rd-log-pre");
    if (pre) pre.scrollTop = pre.scrollHeight;
  }

  private paintSplit(items: BatchItemState[], cur: BatchItemState | undefined): HTMLElement {
    const split = el("div", "e2e-rd-split");
    const left = el("div", "e2e-rd-left");
    items.forEach((it, idx) => left.append(this.paintItemRow(it, idx)));

    const right = el("div", "e2e-rd-right");
    const logCard = el("div", "e2e-rd-log");
    const logHead = el("div", "e2e-rd-log-head");
    logHead.append(
      el("span", "", cur ? `#${this.selectedIdx + 1} ${cur.name}` : ""),
      el("span", "e2e-rd-log-path", cur?.runState?.log ?? ""),
    );
    logCard.append(logHead, el("pre", "e2e-rd-log-pre", itemLogText(cur)));
    right.append(logCard);

    const artBar = this.paintArtifactsBar(cur);
    if (artBar) right.append(artBar);
    split.append(left, right);
    return split;
  }

  private paintItemRow(it: BatchItemState, idx: number): HTMLElement {
    const row = el("button", itemRowClass(it.status, idx === this.selectedIdx));
    row.type = "button";
    row.append(
      el("span", "e2e-order-num", String(idx + 1)),
      el("span", "e2e-rd-step-main", it.name),
      el("span", `e2e-badge ${badgeKind(it.status)}`, statusText(it.status)),
    );
    row.onclick = () => {
      this.selectedIdx = idx;
      this.manualPick = true;
      this.paint();
    };
    return row;
  }

  private paintArtifactsBar(cur: BatchItemState | undefined): HTMLElement | null {
    const arts = cur?.runState?.artifacts ?? [];
    if (!arts.length) return null;
    const artBar = el("div", "e2e-batch-arts");
    for (const a of arts.slice(0, 8)) {
      const chip = el("button", "btn ghost e2e-batch-art", `${a.rel} (${formatBytes(a.size)})`);
      chip.type = "button";
      chip.title = a.path;
      chip.onclick = () => {
        if (this.host.openPreview) this.host.openPreview(a.path);
        else {
          void navigator.clipboard?.writeText(a.path);
          this.host.flash?.(tr("已复制路径"));
        }
      };
      artBar.append(chip);
    }
    return artBar;
  }

  private paintFoot(
    state: BatchRunState,
    running: boolean,
    fail: number,
    cur: BatchItemState | undefined,
  ): HTMLElement {
    const foot = el("div", "e2e-rd-foot");
    const hint = el(
      "div",
      "e2e-rd-foot-path",
      fail ? tr("有失败用例，可点右侧按钮交给 Agent 诊断修复并重跑") : tr("按依赖顺序组合执行"),
    );
    const acts = el("div", "e2e-rd-foot-acts");
    if (running) {
      const bg = el("button", "btn ghost", tr("转入后台"));
      bg.type = "button";
      bg.onclick = () => this.close();
      const abort = el("button", "btn primary danger", tr("中止执行"));
      abort.type = "button";
      abort.onclick = () => this.host.onAbort(state.id);
      acts.append(bg, abort);
    } else {
      if (fail > 0) {
        const failed =
          cur && (cur.status === "fail" || cur.status === "blocked")
            ? cur
            : state.items.find((i) => i.status === "fail" || i.status === "blocked");
        if (failed) {
          const fix = el("button", "btn e2e-agent-btn", tr("交给 Agent 修复"));
          fix.type = "button";
          fix.onclick = () => {
            this.close();
            this.host.onAgentFix(state.group, failed.name);
          };
          acts.append(fix);
        }
      }
      if (this.host.onShowRecord) {
        const rec = el("button", "btn ghost", tr("显示记录"));
        rec.type = "button";
        rec.onclick = () => this.host.onShowRecord?.(state.group);
        acts.append(rec);
      }
      const done = el("button", "btn primary", tr("完成"));
      done.type = "button";
      done.onclick = () => this.close();
      acts.append(done);
    }
    foot.append(hint, acts);
    return foot;
  }
}
