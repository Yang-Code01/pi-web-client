/**
 * 用例包（`pi-e2e:v1:`）后台执行时的实时状态追踪与右栏摘要卡片。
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
export type E2eStepId = "unpack" | "python" | "install" | "run" | "record" | "artifacts";
export type E2eStepStatus = "pending" | "running" | "done" | "skipped" | "error";

export interface E2eExecutor {
  kind: "script" | "ai";
  engine?: string;
  model?: string;
}

export interface E2eArtifact {
  name: string;
  rel: string;
  path: string;
  size: number;
  kind: "image" | "video" | "log" | "file";
}

export interface E2eStepState {
  id: E2eStepId;
  status: E2eStepStatus;
  cached?: boolean;
  detail?: string;
  startedAt?: number;
  endedAt?: number;
  log: string;
}

export interface E2eRunState {
  group: string;
  name: string;
  stage: E2eRunStage;
  status?: "running" | "pass" | "fail" | "blocked";
  executor?: E2eExecutor;
  startedAt: number;
  endedAt?: number;
  summary?: string;
  log: string;
  tail: string;
  steps?: E2eStepState[];
  artifacts?: E2eArtifact[];
}

export function runKey(group: string, name: string): string {
  return `${group}\u0000${name}`;
}

export function stageLabel(stage: E2eRunStage): string {
  if (stage === "install") return tr("安装依赖中…");
  if (stage === "run") return tr("正在执行用例…");
  return tr("准备环境中…");
}

export function stepTitle(id: E2eStepId): string {
  if (id === "unpack") return tr("校验并解包用例包");
  if (id === "python") return tr("准备 Python 环境");
  if (id === "install") return tr("安装锁定依赖");
  if (id === "run") return tr("执行用例脚本");
  if (id === "artifacts") return tr("执行产物");
  return tr("写入运行记录");
}

export function executorLabel(exec?: E2eExecutor): string {
  if (exec?.kind === "ai") return tr("AI 执行 · {p1}", { p1: exec.model ?? tr("默认模型") });
  return tr("本地脚本（无 AI）");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatElapsed(startedAt: number, now = Date.now()): string {
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s`;
}

export function defaultSteps(): E2eStepState[] {
  return [
    { id: "unpack", status: "running", startedAt: Date.now(), log: "" },
    { id: "run", status: "pending", log: "" },
    { id: "record", status: "pending", log: "" },
    { id: "artifacts", status: "pending", log: "" },
  ];
}

/** 把一条历史履历还原成弹窗状态：新记录直接用落盘快照，老记录用 note 与日志路径兜底。 */
export function snapshotFromRun(
  group: string,
  name: string,
  run: { at: number; result: "pass" | "fail" | "blocked"; note: string; snapshot?: E2eRunState },
): E2eRunState {
  if (run.snapshot && typeof run.snapshot === "object" && Array.isArray(run.snapshot.steps)) {
    return run.snapshot;
  }
  const note = run.note ?? "";
  const logMatch = /·\s*(.+run\.log)\s*$/i.exec(note);
  const logPath = logMatch?.[1]?.trim() ?? "";
  const artifacts: E2eArtifact[] = logPath
    ? [{ name: "run.log", rel: "run.log", path: logPath, size: 0, kind: "log" }]
    : [];
  const stepStatus: E2eStepStatus = run.result === "pass" ? "done" : "error";
  return {
    group,
    name,
    stage: "run",
    status: run.result,
    executor: { kind: "script" },
    startedAt: run.at,
    endedAt: run.at,
    summary: note,
    log: logPath,
    tail: note,
    artifacts,
    steps: [
      { id: "run", status: stepStatus, detail: run.result, log: note || tr("本次运行未记录详细输出") },
      { id: "record", status: "done", log: `${run.result} · ${note}` },
      { id: "artifacts", status: "done", detail: `${artifacts.length} files`, log: logPath },
    ],
  };
}

/** 渲染右栏的运行中状态条（脉冲点 + 当前阶段 + 已耗时 + 查看进度按钮 + 实时尾部）。 */
export function runningBox(state: E2eRunState, onOpen?: () => void): HTMLElement {
  const box = el("div", "e2e-running");
  box.dataset.startedAt = String(state.startedAt);
  const head = el("div", "e2e-running-head");
  const dot = el("span", "e2e-running-dot");
  dot.setAttribute("aria-hidden", "true");
  const stage = el("span", "e2e-running-stage", stageLabel(state.stage));
  const elapsed = el("span", "e2e-running-elapsed", formatElapsed(state.startedAt));
  head.append(dot, stage, elapsed);
  if (onOpen) {
    const open = el("button", "btn ghost e2e-running-open", tr("查看进度"));
    open.type = "button";
    open.onclick = onOpen;
    head.append(open);
  }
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

  startOptimistic(group: string, name: string): E2eRunState {
    const state: E2eRunState = {
      group,
      name,
      stage: "prepare",
      status: "running",
      startedAt: Date.now(),
      log: "",
      tail: "",
      steps: defaultSteps(),
    };
    this.set(state);
    return state;
  }

  set(state: E2eRunState): void {
    const key = runKey(state.group, state.name);
    if (state.status && state.status !== "running") this.items.delete(key);
    else this.items.set(key, state);
    this.syncTimer();
  }

  syncList(list?: E2eRunState[]): void {
    if (!Array.isArray(list)) return;
    this.items.clear();
    for (const s of list) {
      if (!s.status || s.status === "running") this.items.set(runKey(s.group, s.name), s);
    }
    this.syncTimer();
  }

  syncOne(group: string, name: string, state: E2eRunState | null | undefined): void {
    if (state && (!state.status || state.status === "running")) this.items.set(runKey(group, name), state);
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

/** 产物类型标签（列表 / 弹窗共用；调用时再过 tr，避免模块加载时语言还没启动，D110）。 */
export function artifactKindLabel(kind: string): string {
  if (kind === "image") return tr("图片");
  if (kind === "video") return tr("视频");
  if (kind === "log") return tr("日志");
  return tr("文件");
}

/** 预览产物；没接预览时退回复制路径。 */
export function openArtifactPath(
  path: string,
  host: { openPreview?: (p: string) => void; flash?: (text: string) => void },
): void {
  if (host.openPreview) host.openPreview(path);
  else {
    void navigator.clipboard?.writeText(path);
    host.flash?.(tr("已复制路径"));
  }
}

/** 一行产物按钮（批量重放弹窗与组记录与产物弹窗共用同一套版式与回调）。 */
export function artifactRow(a: E2eArtifact, onOpen: (path: string) => void): HTMLElement {
  const row = el("div", "e2e-rd-art-row");
  const open = el("button", "e2e-rd-art-open");
  open.type = "button";
  open.title = a.path;
  open.append(
    el("span", `e2e-rd-art-kind ${a.kind}`, artifactKindLabel(a.kind)),
    el("span", "e2e-rd-art-rel", a.rel),
    el("span", "e2e-rd-art-size", formatBytes(a.size)),
  );
  open.onclick = () => onOpen(a.path);
  row.append(open);
  return row;
}

/** 一次运行最后一段可读日志：run 步骤 → tail → summary（找不到返回空串）。 */
export function runOutputText(run: E2eRunState | undefined): string {
  const stepLog = run?.steps?.find((s) => s.id === "run")?.log?.trim();
  if (stepLog) return stepLog;
  const tail = run?.tail?.trim();
  if (tail) return tail;
  return run?.summary?.trim() ?? "";
}
