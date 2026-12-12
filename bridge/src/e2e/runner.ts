import fs from "node:fs";
import path from "node:path";
import { statePath } from "../paths.ts";
import { bundleFile, decodeBundle, type Bundle } from "./bundle.ts";
import { runtime, execute } from "./runtime.ts";
import { recordRun } from "./store.ts";
import type { E2eCaseMeta, E2eRun } from "./model.ts";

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
async function launch(abs: string, command: string): Promise<Partial<E2eRun>> {
  let log = "";
  try {
    const b = decodeBundle(command, fs.readFileSync(path.join(abs, bundleFile(command)), "utf8"));
    const base = statePath("e2e-artifacts");
    fs.mkdirSync(base, { recursive: true });
    const root = fs.mkdtempSync(path.join(base, "run-"));
    log = path.join(root, "run.log");
    fs.writeFileSync(log, "", { mode: 0o600 });
    const { work, dir, output, args } = unpack(b, root);
    const { bin, env } = await runtime(b, log);
    const code = await execute(
      bin,
      args,
      work,
      { ...env, E2E_CASE: dir, E2E_WORK: work, E2E_OUTPUT: output, PYTHONNOUSERSITE: "1", PYTHONUTF8: "1" },
      log,
    );
    return { result: code === 0 ? "pass" : "fail", note: `exit ${code} · ${log}` };
  } catch (err) {
    return { result: "blocked", note: `${(err as Error).message} · ${log}` };
  }
}
const running = new Set<string>();
export async function runBundle(one: E2eCaseMeta, abs: string, confirmed: unknown) {
  if (confirmed !== one.command) throw new Error("用例包需要确认，刷新后重试");
  if (running.has(abs)) throw new Error("用例正在运行");
  running.add(abs);
  try {
    return recordRun(one.group, one.name, await launch(abs, one.command));
  } finally {
    running.delete(abs);
  }
}
