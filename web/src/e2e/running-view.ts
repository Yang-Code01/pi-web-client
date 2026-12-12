/**
 * 用例包（`pi-e2e:v1:`）后台执行时的实时状态追踪与渲染卡片。
 *
 * 单独拆出模块，避免 `panel.ts` 撞上 800 行上限（D498）。
 */
import { tr } from "../i18n/index.ts";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export type E2eRunStage = "prepare" | "install" | "run";

export interface E2eRunState {
  group: string;
  name: string;
  stage: E2eRunStage;
  startedAt: number;
  log: string;
  tail: string;
}

export function runKey(group: string, name: string): string {
  return `${group}\u0000${name}`;
}

export function stageLabel(stage: E2eRunStage): string {
  if (stage === "install") return tr("安装依赖中…");
  if (stage === "run") return tr("正在执行用例…");
  return tr("准备环境中…");
}

export function formatElapsed(startedAt: number, now = Date.now()): string {
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s`;
}

/** 渲染右栏的运行中状态条（脉冲点 + 当前阶段 + 已耗时 + 日志路径 + 实时尾部）。 */
export function runningBox(state: E2eRunState): HTMLElement {
  const box = el("div", "e2e-running");
  box.dataset.startedAt = String(state.startedAt);
  const head = el("div", "e2e-running-head");
  const dot = el("span", "e2e-running-dot");
  dot.setAttribute("aria-hidden", "true");
  const stage = el("span", "e2e-running-stage", stageLabel(state.stage));
  const elapsed = el("span", "e2e-running-elapsed", formatElapsed(state.startedAt));
  head.append(dot, stage, elapsed);
  box.append(head);
  if (state.log) box.append(el("div", "e2e-running-path", state.log));
  const log = el("pre", "e2e-running-log", state.tail.trim() || tr("等待输出…"));
  box.append(log);
  return box;
}

/** 追踪所有正在后台执行的用例包，并在页面可见时每秒只刷新「已耗时」文本。 */
export class RunTracker {
  private readonly items = new Map<string, E2eRunState>();
  private timer: number | null = null;
  private readonly getRoot: () => HTMLElement | null;

  constructor(getRoot: () => HTMLElement | null) {
    this.getRoot = getRoot;
  }

  get(group: string, name: string): E2eRunState | undefined {
    return this.items.get(runKey(group, name));
  }

  keys(): Set<string> {
    return new Set(this.items.keys());
  }

  startOptimistic(group: string, name: string): void {
    this.set({ group, name, stage: "prepare", startedAt: Date.now(), log: "", tail: "" });
  }

  set(state: E2eRunState): void {
    this.items.set(runKey(state.group, state.name), state);
    this.syncTimer();
  }

  syncList(list?: E2eRunState[]): void {
    if (!Array.isArray(list)) return;
    this.items.clear();
    for (const s of list) this.items.set(runKey(s.group, s.name), s);
    this.syncTimer();
  }

  syncOne(group: string, name: string, state: E2eRunState | null | undefined): void {
    if (state) this.items.set(runKey(group, name), state);
    else if (state === null) this.items.delete(runKey(group, name));
    this.syncTimer();
  }

  clear(group: string, name: string): void {
    this.items.delete(runKey(group, name));
    this.syncTimer();
  }

  private syncTimer(): void {
    if (this.items.size > 0 && this.timer === null) {
      this.timer = window.setInterval(() => this.tick(), 1000);
    } else if (this.items.size === 0 && this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    const root = this.getRoot();
    if (!root?.isConnected) return;
    const box = root.querySelector<HTMLElement>(".e2e-running");
    const elSpan = box?.querySelector<HTMLElement>(".e2e-running-elapsed");
    if (!box || !elSpan) return;
    const startedAt = Number(box.dataset.startedAt);
    if (Number.isFinite(startedAt) && startedAt > 0) elSpan.textContent = formatElapsed(startedAt);
  }
}
