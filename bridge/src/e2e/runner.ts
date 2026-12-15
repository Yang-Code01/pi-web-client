import fs from "node:fs";
import path from "node:path";
import { statePath } from "../paths.ts";
import { bundleFile, decodeBundle, type Bundle } from "./bundle.ts";
import { runtime, execute, type BundleStage } from "./runtime.ts";
import { recordRun } from "./store.ts";
import { recordBatch, type E2eBatchItemRecord, type E2eBatchRecord } from "./batch.ts";
import type { E2eCaseMeta, E2eRun } from "./model.ts";

export type BundleStepId = "unpack" | "python" | "install" | "run" | "record" | "artifacts";
export type BundleStepStatus = "pending" | "running" | "done" | "skipped" | "error";

export interface BundleExecutor {
  kind: "script" | "ai";
  engine?: string;
  model?: string;
}

export interface BundleArtifact {
  name: string;
  rel: string;
  path: string;
  size: number;
  kind: "image" | "video" | "log" | "file";
}

export interface BundleStepState {
  id: BundleStepId;
  status: BundleStepStatus;
  cached?: boolean;
  detail?: string;
  startedAt?: number;
  endedAt?: number;
  log: string;
}

export interface BundleRunState {
  group: string;
  name: string;
  stage: BundleStage;
  status: "running" | "pass" | "fail" | "blocked";
  executor?: BundleExecutor;
  startedAt: number;
  endedAt?: number;
  summary?: string;
  log: string;
  tail: string;
  steps: BundleStepState[];
  artifacts?: BundleArtifact[];
}

const TAIL_LINES = 12;
const TAIL_CHARS = 1500;
const STEP_LOG_LINES = 80;
const STEP_LOG_CHARS = 4000;
const MAX_ARTIFACTS = 100;

function trimLog(prev: string, chunk: string, maxLines: number, maxChars: number): string {
  const merged = (prev + chunk.replace(/\r\n?/g, "\n")).slice(-maxChars * 2);
  return merged.split("\n").slice(-maxLines).join("\n").slice(-maxChars);
}

function artifactKind(file: string): BundleArtifact["kind"] {
  const ext = path.extname(file).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"].includes(ext)) return "image";
  if ([".mp4", ".webm", ".mov", ".mkv"].includes(ext)) return "video";
  if ([".log", ".txt"].includes(ext)) return "log";
  return "file";
}

function collectArtifacts(outputDir: string, logPath: string): BundleArtifact[] {
  const out: BundleArtifact[] = [];
  const walk = (dir: string) => {
    if (out.length >= MAX_ARTIFACTS || !dir || !fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= MAX_ARTIFACTS) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        // 跳过录屏中间帧等隐藏/临时目录（如 output/videos/_frames），避免淹没最终产物。
        if (ent.name.startsWith("_") || ent.name.startsWith(".")) continue;
        walk(full);
      } else if (ent.isFile()) {
        const st = fs.statSync(full);
        const rel = path.relative(outputDir, full).replaceAll("\\", "/");
        out.push({ name: ent.name, rel: `output/${rel}`, path: full, size: st.size, kind: artifactKind(ent.name) });
      }
    }
  };
  walk(outputDir);
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  if (logPath && fs.existsSync(logPath)) {
    const st = fs.statSync(logPath);
    out.push({ name: path.basename(logPath), rel: path.basename(logPath), path: logPath, size: st.size, kind: "log" });
  }
  return out;
}

function buildSteps(b?: Bundle): BundleStepState[] {
  const steps: BundleStepState[] = [{ id: "unpack", status: "pending", log: "" }];
  if (b?.python) {
    steps.push({ id: "python", status: "pending", detail: `Python ${b.python}`, log: "" });
    if (b.requirements?.length) {
      steps.push({ id: "install", status: "pending", detail: `${b.requirements.length} requirements`, log: "" });
    }
  }
  steps.push({ id: "run", status: "pending", detail: b?.entry, log: "" });
  steps.push({ id: "record", status: "pending", log: "" });
  steps.push({ id: "artifacts", status: "pending", log: "" });
  return steps;
}

function cloneState(s: BundleRunState): BundleRunState {
  return {
    ...s,
    executor: s.executor ? { ...s.executor } : undefined,
    steps: s.steps.map((st) => ({ ...st })),
    artifacts: s.artifacts?.map((a) => ({ ...a })),
  };
}

function unpack(b: Bundle, root: string) {
  const dir = path.join(root, "case");
  const work = path.join(root, "work");
  const output = path.join(root, "output");
  for (const dest of [dir, work, output]) fs.mkdirSync(dest);
  for (const [key, body] of Object.entries(b.files)) {
    const dest = path.join(dir, key);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, body, { flag: "wx" });
  }
  const args = (b.args ?? []).map((arg) =>
    arg
      .replaceAll("<case>", () => dir)
      .replaceAll("<work>", () => work)
      .replaceAll("<output>", () => output),
  );
  return { dir, work, output, args: [path.join(dir, b.entry), ...args] };
}

function makePlanOps(state: BundleRunState, notify: (force?: boolean) => void) {
  let activeId: BundleStepId = "unpack";
  const find = (id: BundleStepId) => state.steps.find((s) => s.id === id);
  const start = (id: BundleStepId, stage?: BundleStage) => {
    const prev = find(activeId);
    if (prev && prev.id !== id && prev.status === "running") {
      prev.status = "done";
      prev.endedAt = Date.now();
    }
    activeId = id;
    if (stage) state.stage = stage;
    const step = find(id);
    if (step) {
      step.status = "running";
      step.startedAt ??= Date.now();
    }
    notify(true);
  };
  const finish = (id: BundleStepId, status: BundleStepStatus, extra?: Partial<BundleStepState>) => {
    const step = find(id);
    if (!step) return;
    step.status = status;
    step.endedAt = Date.now();
    if (extra) Object.assign(step, extra);
    notify(true);
  };
  const append = (chunk: string) => {
    state.tail = trimLog(state.tail, chunk, TAIL_LINES, TAIL_CHARS);
    const step = find(activeId);
    if (step) step.log = trimLog(step.log, chunk, STEP_LOG_LINES, STEP_LOG_CHARS);
    notify(false);
  };
  const failActive = (msg: string) => {
    append(`${msg}\n`);
    finish(activeId, "error", { detail: msg });
  };
  return { start, finish, append, failActive };
}

async function launch(
  abs: string,
  command: string,
  state: BundleRunState,
  notify: (force?: boolean) => void,
  signal: AbortSignal,
): Promise<{ run: Partial<E2eRun>; outputDir: string; log: string }> {
  let log = "";
  let outputDir = "";
  const plan = makePlanOps(state, notify);
  plan.start("unpack", "prepare");
  try {
    const b = decodeBundle(command, fs.readFileSync(path.join(abs, bundleFile(command)), "utf8"));
    const prevUnpack = state.steps[0];
    state.executor = { kind: "script", engine: b.engine };
    state.steps = buildSteps(b);
    state.steps[0] = { ...state.steps[0], ...prevUnpack, detail: `${Object.keys(b.files).length} files` };
    const base = statePath("e2e-artifacts");
    fs.mkdirSync(base, { recursive: true });
    const root = fs.mkdtempSync(path.join(base, "run-"));
    log = path.join(root, "run.log");
    fs.writeFileSync(log, "", { mode: 0o600 });
    state.log = log;
    const { work, dir, output, args } = unpack(b, root);
    outputDir = output;
    plan.append(`unpacked ${Object.keys(b.files).length} files → ${dir}\n`);
    plan.finish("unpack", "done");

    const { bin, env } = await runtime(b, log, {
      signal,
      onOutput: plan.append,
      onCacheHit: () => {
        plan.finish("python", "skipped", { cached: true, log: "reused cached Python environment\n" });
        plan.finish("install", "skipped", { cached: true, log: "reused locked dependencies\n" });
      },
      onStage: (stage) => {
        if (stage === "prepare") plan.start("python", "prepare");
        else if (stage === "install") plan.start("install", "install");
      },
    });
    plan.start("run", "run");
    const code = await execute(
      bin,
      args,
      work,
      {
        ...env,
        E2E_CASE: dir,
        E2E_WORK: work,
        E2E_OUTPUT: output,
        PYTHONNOUSERSITE: "1",
        PYTHONUTF8: "1",
        PYTHONUNBUFFERED: "1",
      },
      log,
      plan.append,
      signal,
    );
    plan.finish("run", code === 0 ? "done" : "error", { detail: `exit ${code}` });
    return { run: { result: code === 0 ? "pass" : "fail", note: `exit ${code} · ${log}` }, outputDir, log };
  } catch (err) {
    const msg = (err as Error).message;
    plan.failActive(msg);
    return { run: { result: "blocked", note: `${msg} · ${log}` }, outputDir, log };
  }
}

const running = new Map<string, { state: BundleRunState; abort: AbortController }>();

export function runningBundle(abs: string): BundleRunState | undefined {
  const entry = running.get(abs);
  return entry ? cloneState(entry.state) : undefined;
}

export function runningBundles(): BundleRunState[] {
  return [...running.values()].map((entry) => cloneState(entry.state));
}

export function abortBundle(abs: string): boolean {
  const entry = running.get(abs);
  if (!entry) return false;
  entry.abort.abort();
  return true;
}

export interface BatchItemState {
  name: string;
  status: "pending" | "running" | "pass" | "fail" | "blocked";
  runState?: BundleRunState;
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

const batches = new Map<string, { state: BatchRunState; aborted: boolean; activeAbs: string | null }>();

function cloneBatch(b: BatchRunState): BatchRunState {
  return {
    ...b,
    items: b.items.map((it) => ({ ...it, runState: it.runState ? cloneState(it.runState) : undefined })),
  };
}

export function runningBatches(): BatchRunState[] {
  return [...batches.values()].map((entry) => cloneBatch(entry.state));
}

export function abortBatch(id: string): boolean {
  const entry = batches.get(id);
  if (!entry) return false;
  entry.aborted = true;
  if (entry.activeAbs) abortBundle(entry.activeAbs);
  return true;
}

function batchItemOf(item: BatchItemState): E2eBatchItemRecord {
  const status =
    item.status === "pass" || item.status === "fail" || item.status === "blocked" ? item.status : "blocked";
  const out: E2eBatchItemRecord = { name: item.name, status };
  if (item.error) out.error = item.error;
  else if (item.status === "pending" || item.status === "running") out.error = "已中止执行";
  if (item.runState) out.run = cloneState(item.runState);
  return out;
}

function batchRecordOf(state: BatchRunState, scope: "group" | "list", aborted: boolean): E2eBatchRecord {
  return {
    id: state.id,
    group: state.group,
    suite: state.suite,
    scope,
    status: aborted ? "aborted" : "done",
    startedAt: state.startedAt,
    endedAt: state.endedAt ?? Date.now(),
    items: state.items.map(batchItemOf),
  };
}

/** 按给定顺序串行执行一组用例包（忽略单条失败，全部跑完）。 */
export async function runBatch(
  opts: {
    id: string;
    group: string;
    suite: string;
    scope?: "group" | "list";
    entries: { one: E2eCaseMeta; abs: string; confirmed: unknown }[];
  },
  onUpdate: (state: BatchRunState) => void,
  onRecorded: (name: string, runs: E2eRun[]) => void,
  onBatchRecorded?: (record: E2eBatchRecord) => void,
): Promise<BatchRunState> {
  const state: BatchRunState = {
    id: opts.id,
    group: opts.group,
    suite: opts.suite,
    status: "running",
    startedAt: Date.now(),
    items: opts.entries.map((e) => ({ name: e.one.name, status: "pending" })),
  };
  const tracker = { state, aborted: false, activeAbs: null as string | null };
  batches.set(opts.id, tracker);
  onUpdate(cloneBatch(state));
  try {
    for (let i = 0; i < opts.entries.length; i++) {
      const item = state.items[i];
      if (tracker.aborted) {
        item.status = "blocked";
        item.error = "已中止执行";
        onUpdate(cloneBatch(state));
        continue;
      }
      const { one, abs, confirmed } = opts.entries[i];
      item.status = "running";
      tracker.activeAbs = abs;
      onUpdate(cloneBatch(state));
      try {
        const runs = await runBundle(one, abs, confirmed, (runState) => {
          item.runState = runState;
          onUpdate(cloneBatch(state));
        });
        const res = runs[0]?.result ?? "blocked";
        item.status = res;
        onRecorded(one.name, runs);
      } catch (err) {
        item.status = "blocked";
        item.error = (err as Error).message;
      } finally {
        tracker.activeAbs = null;
        onUpdate(cloneBatch(state));
      }
    }
    state.status = "done";
    state.endedAt = Date.now();
    onUpdate(cloneBatch(state));
    const record = batchRecordOf(state, opts.scope ?? "list", tracker.aborted);
    recordBatch(record);
    onBatchRecorded?.(record);
    return cloneBatch(state);
  } finally {
    batches.delete(opts.id);
  }
}

export async function runBundle(
  one: E2eCaseMeta,
  abs: string,
  confirmed: unknown,
  onUpdate?: (state: BundleRunState) => void,
) {
  if (confirmed !== one.command) throw new Error("用例包需要确认，刷新后重试");
  if (running.has(abs)) throw new Error("用例正在运行");
  const abort = new AbortController();
  const state: BundleRunState = {
    group: one.group,
    name: one.name,
    stage: "prepare",
    status: "running",
    executor: { kind: "script" },
    startedAt: Date.now(),
    log: "",
    tail: "",
    steps: buildSteps(),
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const emit = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    onUpdate?.(cloneState(state));
  };
  const notify = (force = false) => {
    if (!onUpdate) return;
    if (force) emit();
    else timer ??= setTimeout(emit, 200);
  };
  running.set(abs, { state, abort });
  emit();
  try {
    const { run: res, outputDir, log } = await launch(abs, one.command, state, notify, abort.signal);
    const recStep = state.steps.find((s) => s.id === "record");
    const artStep = state.steps.find((s) => s.id === "artifacts");
    const artifacts = collectArtifacts(outputDir, log);
    state.artifacts = artifacts;
    if (recStep) {
      recStep.startedAt = Date.now();
      recStep.endedAt = Date.now();
      recStep.status = "done";
      recStep.log = `${res.result ?? "blocked"} · ${res.note ?? ""}\n`;
    }
    if (artStep) {
      artStep.startedAt = Date.now();
      artStep.endedAt = Date.now();
      artStep.status = "done";
      artStep.detail = `${artifacts.length} files`;
      artStep.log = artifacts.map((a) => `${a.rel} (${a.size} B)`).join("\n");
    }
    state.status = res.result === "pass" || res.result === "fail" ? res.result : "blocked";
    state.summary = res.note ?? "";
    state.endedAt = Date.now();
    const runs = recordRun(one.group, one.name, {
      ...res,
      snapshot: cloneState(state),
    });
    emit();
    return runs;
  } finally {
    if (timer) clearTimeout(timer);
    running.delete(abs);
  }
}
