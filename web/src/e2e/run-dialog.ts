/**
 * 方案 B：用例包执行计划左右分栏弹窗（左执行计划 / 右实时日志）。
 *
 * - 左侧展示动态步骤清单（校验解包 → 准备 Python → 安装依赖 → 执行脚本 → 写入记录），
 *   带状态图标、耗时与缓存命中标记；点击任意一步可在右侧查看该步的独立输出日志。
 * - 运行中自动跟随当前步骤；用户手动点选某步后保持所选。
 * - 支持「转入后台」（关闭弹窗、后台继续执行，右栏点「查看进度」可随时重新打开）与「中止执行」。
 */
import { createEl as el } from "../chat.ts";
import { attachWindowGeom } from "../dialoggeom.ts";
import { tr } from "../i18n/index.ts";
import { markSurface, mountOverlay, pushEscLayer, retireOverlay } from "../modal.ts";
import { timeText } from "./runs.ts";
import {
  defaultSteps,
  executorLabel,
  formatBytes,
  formatElapsed,
  runKey,
  stepTitle,
  type E2eArtifact,
  type E2eRunState,
  type E2eStepState,
  type E2eStepStatus,
} from "./running-view.ts";

export interface RunDialogHost {
  onAbort: (group: string, name: string) => void;
  onRerun: (group: string, name: string) => void;
  onAgentFix?: (group: string, name: string) => void;
  openPreview?: (path: string) => void;
  flash?: (text: string) => void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function stepIcon(status: E2eStepStatus): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.classList.add("e2e-step-svg", `is-${status}`);
  const add = (tag: string, attrs: Record<string, string>) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.append(node);
  };
  if (status === "running") {
    add("path", { d: "M12 3a9 9 0 1 0 9 9" });
  } else if (status === "done") {
    add("circle", { cx: "12", cy: "12", r: "9" });
    add("path", { d: "m8.5 12.2 2.3 2.3 4.8-5" });
  } else if (status === "skipped") {
    add("circle", { cx: "12", cy: "12", r: "9" });
    add("path", { d: "M8 12h8" });
  } else if (status === "error") {
    add("circle", { cx: "12", cy: "12", r: "9" });
    add("path", { d: "m9 9 6 6m0-6-6 6" });
  } else {
    add("circle", { cx: "12", cy: "12", r: "8" });
  }
  return svg;
}

function progressPercent(state: E2eRunState, steps: E2eStepState[]): number {
  if (state.status && state.status !== "running") return 100;
  if (!steps.length) return 10;
  let score = 0;
  for (const s of steps) {
    if (s.status === "done" || s.status === "skipped" || s.status === "error") score += 1;
    else if (s.status === "running") score += 0.45;
  }
  return Math.max(8, Math.round((score / steps.length) * 100));
}

function stepDuration(s: E2eStepState): string {
  if (s.status === "running") return tr("进行中…");
  if (s.startedAt && s.endedAt) return `${Math.max(0.1, (s.endedAt - s.startedAt) / 1000).toFixed(1)}s`;
  if (s.status === "skipped") return tr("已跳过");
  if (s.status === "pending") return tr("待执行");
  return "";
}

function artifactKindLabel(kind: E2eArtifact["kind"]): string {
  if (kind === "image") return tr("图片");
  if (kind === "video") return tr("视频");
  if (kind === "log") return tr("日志");
  return tr("文件");
}

function pillInfo(state: E2eRunState, steps: E2eStepState[]): { cls: string; text: string } {
  if (state.status === "pass") return { cls: "pass", text: tr("执行通过") };
  if (state.status === "fail") return { cls: "fail", text: tr("执行失败") };
  if (state.status === "blocked") return { cls: "blocked", text: tr("执行受阻") };
  const idx = steps.findIndex((s) => s.status === "running");
  return {
    cls: "running",
    text: tr("第 {p1}/{p2} 步执行中", { p1: Math.max(1, idx + 1), p2: Math.max(1, steps.length) }),
  };
}

export class E2eRunDialog {
  private readonly host: RunDialogHost;
  private back: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  private untrap: (() => void) | null = null;
  private timer: number | null = null;
  private state: E2eRunState | null = null;
  private selectedIdx = 0;
  private manualPick = false;

  constructor(host: RunDialogHost) {
    this.host = host;
  }

  open(state: E2eRunState): void {
    this.state = state;
    this.manualPick = false;
    this.pickActiveIndex();
    if (!this.back?.isConnected) this.mount();
    this.paint();
    this.syncTimer();
  }

  update(state: E2eRunState): void {
    if (!this.state || !this.back?.isConnected) return;
    if (runKey(this.state.group, this.state.name) !== runKey(state.group, state.name)) return;
    this.state = state;
    if (!this.manualPick) this.pickActiveIndex();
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
    attachWindowGeom("e2e-run", { back, panel, min: [640, 420] });
    this.untrap = pushEscLayer({ el: back, onEsc: () => this.close() });
    this.back = back;
    this.panel = panel;
  }

  private steps(): E2eStepState[] {
    return this.state?.steps?.length ? this.state.steps : defaultSteps();
  }

  private pickActiveIndex(): void {
    const steps = this.steps();
    const running = steps.findIndex((s) => s.status === "running");
    if (running >= 0) {
      this.selectedIdx = running;
      return;
    }
    const err = steps.findIndex((s) => s.status === "error");
    if (err >= 0) {
      this.selectedIdx = err;
      return;
    }
    this.selectedIdx = Math.max(0, steps.length - 1);
  }

  private syncTimer(): void {
    const running = Boolean(this.back?.isConnected && (!this.state?.status || this.state.status === "running"));
    if (running && this.timer === null) {
      this.timer = window.setInterval(() => this.tickElapsed(), 1000);
    } else if (!running && this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tickElapsed(): void {
    const node = this.panel?.querySelector<HTMLElement>(".e2e-rd-elapsed");
    if (node && this.state) node.textContent = formatElapsed(this.state.startedAt);
  }

  private paint(): void {
    const panel = this.panel;
    const state = this.state;
    if (!panel || !state) return;
    const steps = this.steps();
    if (this.selectedIdx >= steps.length) this.selectedIdx = Math.max(0, steps.length - 1);
    const active = steps[this.selectedIdx] ?? steps[0];
    const running = !state.status || state.status === "running";

    panel.setAttribute("aria-label", state.name);
    panel.replaceChildren(
      this.paintHead(state, steps),
      this.paintProgress(state, steps),
      this.paintSplit(state, steps, active),
      this.paintFoot(state, running),
    );
    const pre = panel.querySelector<HTMLElement>(".e2e-rd-log-pre");
    if (pre) pre.scrollTop = pre.scrollHeight;
  }

  private paintHead(state: E2eRunState, steps: E2eStepState[]): HTMLElement {
    const head = el("div", "e2e-rd-head");
    const wrap = el("div", "e2e-rd-title-wrap");
    const row = el("div", "e2e-rd-title-row");
    const pill = pillInfo(state, steps);
    row.append(el("h2", "e2e-rd-title", state.name), el("span", `e2e-rd-pill ${pill.cls}`, pill.text));
    const sub = el("div", "e2e-rd-sub");
    const execCls = state.executor?.kind === "ai" ? "e2e-rd-exec ai" : "e2e-rd-exec";
    sub.append(el("span", "", state.group), el("span", execCls, executorLabel(state.executor)));
    // 按钮里只有 `12/13 23:23`，完整时间在这里（D584）；没有时间戳（极老的记录）就不占位。
    const at = timeText(state.startedAt);
    if (at) sub.append(el("span", "e2e-rd-at", at));
    wrap.append(row, sub);
    const elapsed = el("div", "e2e-rd-elapsed", formatElapsed(state.startedAt, state.endedAt ?? Date.now()));
    head.append(wrap, elapsed);
    return head;
  }

  private paintProgress(state: E2eRunState, steps: E2eStepState[]): HTMLElement {
    const track = el("div", "e2e-rd-track");
    const fill = el("div", `e2e-rd-fill ${state.status ?? "running"}`);
    fill.style.width = `${progressPercent(state, steps)}%`;
    track.append(fill);
    return track;
  }

  private paintSplit(state: E2eRunState, steps: E2eStepState[], active: E2eStepState): HTMLElement {
    const split = el("div", "e2e-rd-split");
    const left = el("div", "e2e-rd-left");
    steps.forEach((step, idx) => {
      const cls = [
        "e2e-rd-step",
        step.status === "running" ? "active" : "",
        step.status === "error" ? "error" : "",
        step.status === "pending" ? "pending" : "",
        idx === this.selectedIdx ? "selected" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const item = el("button", cls);
      item.type = "button";
      const ico = el("span", "e2e-rd-ico");
      ico.append(stepIcon(step.status));
      const main = el("span", "e2e-rd-step-main");
      const nameRow = el("span", "e2e-rd-step-name");
      nameRow.append(el("span", "", `${idx + 1}. ${stepTitle(step.id)}`));
      if (step.cached) nameRow.append(el("span", "e2e-rd-step-tag", tr("复用缓存")));
      main.append(nameRow);
      if (step.detail) main.append(el("span", "e2e-rd-step-detail", step.detail));
      item.append(ico, main, el("span", "e2e-rd-step-time", stepDuration(step)));
      item.onclick = () => {
        this.selectedIdx = idx;
        this.manualPick = true;
        this.paint();
      };
      left.append(item);
    });

    const right = el("div", "e2e-rd-right");
    if (state.status && state.status !== "running") {
      const banner = el("div", `e2e-rd-banner ${state.status}`);
      const ico = el("span", "e2e-rd-ico");
      ico.append(stepIcon(state.status === "pass" ? "done" : "error"));
      const txt = el("div", "e2e-rd-banner-body");
      let title = tr("执行受阻");
      if (state.status === "pass") title = tr("执行通过");
      else if (state.status === "fail") title = tr("执行失败");
      txt.append(el("div", "e2e-rd-banner-title", title));
      if (state.summary) txt.append(el("div", "e2e-rd-banner-desc", state.summary));
      banner.append(ico, txt);
      right.append(banner);
    }

    if (active.id === "artifacts") {
      right.append(this.paintArtifacts(state));
    } else {
      const logCard = el("div", "e2e-rd-log");
      const logHead = el("div", "e2e-rd-log-head");
      logHead.append(
        el("span", "", tr("步骤 {p1} 输出：{p2}", { p1: this.selectedIdx + 1, p2: stepTitle(active.id) })),
        el("span", "e2e-rd-log-path", state.log || ""),
      );
      const bodyText = active.log.trim() || (this.selectedIdx === 0 && state.tail.trim()) || tr("等待当前步骤输出…");
      const pre = el("pre", "e2e-rd-log-pre", bodyText);
      logCard.append(logHead, pre);
      right.append(logCard);
    }
    split.append(left, right);
    return split;
  }

  private paintArtifacts(state: E2eRunState): HTMLElement {
    const card = el("div", "e2e-rd-log");
    const list = state.artifacts ?? [];
    const head = el("div", "e2e-rd-log-head");
    head.append(
      el("span", "", tr("执行产物（{p1} 个文件）", { p1: list.length })),
      el("span", "e2e-rd-log-path", state.log || ""),
    );
    const body = el("div", "e2e-rd-artifacts");
    if (!list.length) {
      body.append(el("div", "e2e-rd-art-empty", tr("暂无产物（执行完成后自动收集）")));
    } else {
      for (const art of list) body.append(this.paintArtifactRow(art));
    }
    card.append(head, body);
    return card;
  }

  private paintArtifactRow(art: E2eArtifact): HTMLElement {
    const row = el("div", "e2e-rd-art-row");
    const open = el("button", "e2e-rd-art-open");
    open.type = "button";
    open.title = art.path;
    open.append(
      el("span", `e2e-rd-art-kind ${art.kind}`, artifactKindLabel(art.kind)),
      el("span", "e2e-rd-art-rel", art.rel),
      el("span", "e2e-rd-art-size", formatBytes(art.size)),
    );
    open.onclick = () => {
      if (this.host.openPreview) {
        // D308：预览浮在执行计划弹窗之上（`.viewer.hi` 83 > `.e2e-run-back` 82），关掉预览回到原弹窗。
        this.host.openPreview(art.path);
      } else {
        void navigator.clipboard?.writeText(art.path);
        this.host.flash?.(tr("已复制路径"));
      }
    };
    const copy = el("button", "btn ghost e2e-rd-art-copy", tr("复制路径"));
    copy.type = "button";
    copy.onclick = () => {
      void navigator.clipboard?.writeText(art.path);
      this.host.flash?.(tr("已复制路径"));
    };
    row.append(open, copy);
    return row;
  }

  private paintFoot(state: E2eRunState, running: boolean): HTMLElement {
    const foot = el("div", "e2e-rd-foot");
    const pathEl = el("div", "e2e-rd-foot-path", state.log || tr("准备日志文件中…"));
    pathEl.title = state.log || "";
    const acts = el("div", "e2e-rd-foot-acts");
    if (running) {
      const bg = el("button", "btn ghost", tr("转入后台"));
      bg.type = "button";
      bg.onclick = () => this.close();
      const abort = el("button", "btn primary danger", tr("中止执行"));
      abort.type = "button";
      abort.onclick = () => this.host.onAbort(state.group, state.name);
      acts.append(bg, abort);
    } else {
      const again = el("button", "btn ghost", tr("再跑一次"));
      again.type = "button";
      again.onclick = () => this.host.onRerun(state.group, state.name);
      if ((state.status === "fail" || state.status === "blocked") && this.host.onAgentFix) {
        const fix = el("button", "btn e2e-agent-btn", tr("交给 Agent 修复"));
        fix.type = "button";
        fix.onclick = () => {
          this.close();
          this.host.onAgentFix?.(state.group, state.name);
        };
        acts.append(fix);
      }
      const done = el("button", "btn primary", tr("完成"));
      done.type = "button";
      done.onclick = () => this.close();
      acts.append(again, done);
    }
    foot.append(pathEl, acts);
    return foot;
  }
}
