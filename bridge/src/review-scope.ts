/**
 * 评审「评的是什么」这一层的纯逻辑：范围比较、落盘 pick 的读写、开场白、本地检出的校验。
 *
 * 从 `review.ts` 里拆出来是因为那个文件已经压着体积预算；这里不碰进程、不碰状态机，
 * 只做「什么算同一个范围」「这个路径是不是本仓的检出」这类判断，单测直接喂参数。
 */
import path from "node:path";
import type { ReviewPick, ReviewRun } from "./frames.ts";
import { listCheckouts } from "./worktrees.ts";

export class ReviewError extends Error {
  code: string;
  /** 可选：给界面翻译用的参数（`bridge.err.<code>` 里的 `{p1}` 之类）。 */
  params?: Record<string, string | number>;
  constructor(code: string, message: string, params?: Record<string, string | number>) {
    super(message);
    this.name = "ReviewError";
    this.code = code;
    this.params = params;
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * 两次评审是不是「同一个范围」：工作区 / 分支 vs 主干（同一对照分支）/ 同一个提交 / 同一份本地检出。
 *
 * 不判这个的话，拿工作区那次当基线去比一次提交评审，会把整批意见都写成「已解决」。
 */
export function sameScope(
  run: Pick<ReviewRun, "mode" | "from" | "to" | "mergeBase" | "pr" | "worktree">,
  next: Pick<ReviewRun, "mode" | "from" | "to" | "mergeBase" | "pr" | "worktree">,
): boolean {
  if (run.mode !== next.mode) return false;
  if (run.mode === "pr") return run.pr > 0 && run.pr === next.pr;
  if (run.mode === "worktree") {
    return run.worktree === next.worktree && run.from === next.from && run.to === next.to;
  }
  if (run.mode === "range") return run.from === next.from && run.to === next.to;
  if (run.mode === "commit") return run.to === next.to;
  return true;
}

/** `pick` 是老文件里没有的字段：认不出就当成「没记过」，由页面自己用默认值。 */
export function readPick(raw: unknown): ReviewPick | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const v = raw as Record<string, unknown>;
  const mode = str(v.mode);
  if (mode !== "workspace" && mode !== "range" && mode !== "commit" && mode !== "pr" && mode !== "worktree")
    return undefined;
  return {
    mode,
    pr: Number(v.pr) || 0,
    base: str(v.base),
    target: str(v.target),
    commit: str(v.commit),
    worktree: str(v.worktree),
  };
}

/** 从 `any` 消息里取一个字符串字段：非字符串一律空串（不把对象 `String()` 成 `[object Object]`）。 */
export function textField(msg: unknown, key: string): string {
  const v = msg && typeof msg === "object" ? (msg as Record<string, unknown>)[key] : undefined;
  return typeof v === "string" ? v : "";
}

/** 页面发来的 `review.pick`：桥已经校验过 mode，这里只做字段归一。 */
export function pickFromMessage(mode: ReviewPick["mode"], msg: Record<string, unknown>): ReviewPick {
  return {
    mode,
    pr: Number(msg.pr) || 0,
    base: str(msg.base),
    target: str(msg.target),
    commit: str(msg.commit),
    worktree: str(msg.worktree),
  };
}

/** `target`/`base` 这类字段空串与未填同义，统一在这里兜底。 */
function or(v: string | undefined, fallback: string): string {
  return v?.trim() ? v : fallback;
}

/** 开始评审时写进日志的第一行。 */
export function startText(opts: {
  mode: string;
  pr?: number;
  target?: string;
  base?: string;
  commit?: string;
  worktree?: string;
}): string {
  switch (opts.mode) {
    case "pr":
      return `开始评审：PR #${Number(opts.pr) || 0}`;
    case "range":
      return `开始评审：${or(opts.target, "HEAD")} vs ${or(opts.base, "主干")}`;
    case "commit":
      return `开始评审：提交 ${or(opts.commit, "HEAD")}`;
    case "worktree":
      return `开始评审：本地检出 ${path.basename(opts.worktree ?? "")}（${or(opts.target, "HEAD")} vs ${or(opts.base, "主干")}）`;
    default:
      return "开始评审：工作区改动";
  }
}

/**
 * 绝对路径归一：统一分隔符；Windows 上按不区分大小写比较。
 *
 * 单独提出来是因为「同一个检出」的判定只能靠它 —— 盘上的路径可能来自手输、
 * 桥的回包或 `git worktree list`，分隔符与大小写不一定写成一样。
 */
export function foldPath(p: string): string {
  const abs = path.resolve(p).replace(/\\/g, "/");
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

/** 把「本地检出」模式选的路径折成本仓真实的那一份；不在这份仓库里就拒掉。 */
export function checkoutDir(root: string, wanted: string): string {
  const want = String(wanted ?? "").trim();
  if (!want) throw new ReviewError("worktree_missing", "先选一份本地检出再开始");
  const hit = ((): string => {
    try {
      return listCheckouts(root).find((c) => foldPath(c.path) === foldPath(want))?.path ?? "";
    } catch {
      return "";
    }
  })();
  if (!hit) throw new ReviewError("worktree_missing", "这份检出已经不在这个仓库里了：重选一份再评");
  return hit;
}
