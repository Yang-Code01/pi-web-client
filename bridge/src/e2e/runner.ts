import fs from "node:fs";
import path from "node:path";
import { statePath } from "../paths.ts";
import { bundleFile, decodeBundle, type Bundle } from "./bundle.ts";
import { runtime, execute, type BundleStage } from "./runtime.ts";
import { recordRun } from "./store.ts";
import type { E2eCaseMeta, E2eRun } from "./model.ts";

export type BundleStepId = "unpack" | "python" | "install" | "run" | "record";
export type BundleStepStatus = "pending" | "running" | "done" | "skipped" | "error";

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
  startedAt: number;
  endedAt?: number;
  summary?: string;
  log: string;
  tail: string;
  steps: BundleStepState[];
}

const TAIL_LINES = 12;
const TAIL_CHARS = 1500;
const STEP_LOG_LINES = 80;
const STEP_LOG_CHARS = 4000;

function trimLog(prev: string, chunk: string, maxLines: number, maxChars: number): string {
  const merged = (prev + chunk.replace(/\r\n?/g, "\n")).slice(-maxChars * 2);
  return merged.split("\n").slice(-maxLines).join("\n").slice(-maxChars);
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
  return steps;
}

function cloneState(s: BundleRunState): BundleRunState {
  return { ...s, steps: s.steps.map((st) => ({ ...st })) };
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
): Promise<Partial<E2eRun>> {
  let log = "";
  const plan = makePlanOps(state, notify);
  plan.start("unpack", "prepare");
  try {
    const b = decodeBundle(command, fs.readFileSync(path.join(abs, bundleFile(command)), "utf8"));
    const prevUnpack = state.steps[0];
    state.steps = buildSteps(b);
    state.steps[0] = { ...state.steps[0], ...prevUnpack, detail: `${Object.keys(b.files).length} files` };
    const base = statePath("e2e-artifacts");
    fs.mkdirSync(base, { recursive: true });
    const root = fs.mkdtempSync(path.join(base, "run-"));
    log = path.join(root, "run.log");
    fs.writeFileSync(log, "", { mode: 0o600 });
    state.log = log;
    const { work, dir, output, args } = unpack(b, root);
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
      { ...env, E2E_CASE: dir, E2E_WORK: work, E2E_OUTPUT: output, PYTHONNOUSERSITE: "1", PYTHONUTF8: "1" },
      log,
      plan.append,
      signal,
    );
    plan.finish("run", code === 0 ? "done" : "error", { detail: `exit ${code}` });
    return { result: code === 0 ? "pass" : "fail", note: `exit ${code} · ${log}` };
  } catch (err) {
    const msg = (err as Error).message;
    plan.failActive(msg);
    return { result: "blocked", note: `${msg} · ${log}` };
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
    const res = await launch(abs, one.command, state, notify, abort.signal);
    const recStep = state.steps.find((s) => s.id === "record");
    if (recStep) {
      recStep.status = "running";
      recStep.startedAt = Date.now();
    }
    const runs = recordRun(one.group, one.name, res);
    if (recStep) {
      recStep.status = "done";
      recStep.endedAt = Date.now();
      recStep.log = `${res.result ?? "blocked"} · ${res.note ?? ""}\n`;
    }
    state.status = res.result === "pass" || res.result === "fail" ? res.result : "blocked";
    state.summary = res.note ?? "";
    state.endedAt = Date.now();
    emit();
    return runs;
  } finally {
    if (timer) clearTimeout(timer);
    running.delete(abs);
  }
}
