import fs from "node:fs";
import path from "node:path";
import { statePath } from "../paths.ts";
import { bundleFile, decodeBundle, type Bundle } from "./bundle.ts";
import { runtime, execute, type BundleStage } from "./runtime.ts";
import { recordRun } from "./store.ts";
import type { E2eCaseMeta, E2eRun } from "./model.ts";

export interface BundleRunState {
  group: string;
  name: string;
  stage: BundleStage;
  startedAt: number;
  log: string;
  tail: string;
}

const TAIL_LINES = 12;
const TAIL_CHARS = 1500;

function trimTail(prev: string, chunk: string): string {
  const merged = (prev + chunk.replace(/\r\n?/g, "\n")).slice(-TAIL_CHARS * 2);
  const lines = merged.split("\n");
  return lines.slice(-TAIL_LINES).join("\n").slice(-TAIL_CHARS);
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

async function launch(
  abs: string,
  command: string,
  state: BundleRunState,
  notify: (force?: boolean) => void,
): Promise<Partial<E2eRun>> {
  let log = "";
  const onStage = (stage: BundleStage) => {
    state.stage = stage;
    notify(true);
  };
  const onOutput = (chunk: string) => {
    state.tail = trimTail(state.tail, chunk);
    notify(false);
  };
  try {
    const b = decodeBundle(command, fs.readFileSync(path.join(abs, bundleFile(command)), "utf8"));
    const base = statePath("e2e-artifacts");
    fs.mkdirSync(base, { recursive: true });
    const root = fs.mkdtempSync(path.join(base, "run-"));
    log = path.join(root, "run.log");
    fs.writeFileSync(log, "", { mode: 0o600 });
    state.log = log;
    notify(true);
    const { work, dir, output, args } = unpack(b, root);
    const { bin, env } = await runtime(b, log, onStage, onOutput);
    onStage("run");
    const code = await execute(
      bin,
      args,
      work,
      { ...env, E2E_CASE: dir, E2E_WORK: work, E2E_OUTPUT: output, PYTHONNOUSERSITE: "1", PYTHONUTF8: "1" },
      log,
      onOutput,
    );
    return { result: code === 0 ? "pass" : "fail", note: `exit ${code} · ${log}` };
  } catch (err) {
    return { result: "blocked", note: `${(err as Error).message} · ${log}` };
  }
}

const running = new Map<string, BundleRunState>();

export function runningBundle(abs: string): BundleRunState | undefined {
  const s = running.get(abs);
  return s ? { ...s } : undefined;
}

export function runningBundles(): BundleRunState[] {
  return [...running.values()].map((s) => ({ ...s }));
}

export async function runBundle(
  one: E2eCaseMeta,
  abs: string,
  confirmed: unknown,
  onUpdate?: (state: BundleRunState) => void,
) {
  if (confirmed !== one.command) throw new Error("用例包需要确认，刷新后重试");
  if (running.has(abs)) throw new Error("用例正在运行");
  const state: BundleRunState = {
    group: one.group,
    name: one.name,
    stage: "prepare",
    startedAt: Date.now(),
    log: "",
    tail: "",
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const emit = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    onUpdate?.({ ...state });
  };
  const notify = (force = false) => {
    if (!onUpdate) return;
    if (force) emit();
    else timer ??= setTimeout(emit, 250);
  };
  running.set(abs, state);
  emit();
  try {
    return recordRun(one.group, one.name, await launch(abs, one.command, state, notify));
  } finally {
    if (timer) clearTimeout(timer);
    running.delete(abs);
  }
}
