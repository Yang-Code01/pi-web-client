import type { HotdeployPhase, HotdeployRun } from "./hotdeploy-types.ts";

type Phase = HotdeployPhase | "idle";
type Status = "ok" | "run" | "fail" | "skip" | "";

function previousStatus(run: HotdeployRun, index: number): Status {
  // 直接换脑、旧壳或 worker 还没落盘时，不凭空给此前的步骤打勾。
  if (run.stage && !run.stamps?.some((s) => s.step === index)) return "skip";
  if (index === 3 && !run.stash) return "skip";
  return "ok";
}

function statusFor(run: HotdeployRun, phase: Phase, index: number): Status {
  if (phase === "idle") return "";
  const step = run.step ?? 0;
  if (run.docsOnly && index === 2) return "skip";
  if (index === 3 && run.stashRestored) return "ok";
  if (index === step) return phase === "running" ? "run" : phase;
  if (index > step) return phase === "running" ? "" : "skip";
  return previousStatus(run, index);
}

/** 结束取下一条实际记录（没暂存时从编译直接到换进程），不要把后续时间算给编译。 */
export function progressRow(run: HotdeployRun | null, phase: Phase, index: number, now: number) {
  const status = statusFor(run ?? {}, phase, index);
  const stamps = run?.stamps ?? [];
  const from = stamps.find((s) => s.step === index)?.at;
  const end = status === "run" ? now : Date.parse(run?.finishedAt ?? "");
  const to = stamps.find((s) => s.step > index)?.at ?? end;
  const seconds = from && to > from ? ((to - from) / 1000).toFixed(1) : "";
  return { status, seconds };
}
