/**
 * 自动评审（D462 / D477）：**每一轮两家同评同一份 diff**，意见合并成一次修，修完再评，
 * 直到一轮里两家都签收，或者撞上熔断 / 你按停。
 *
 * 形态：**由 ticker 驱动的状态机**，不是一条长跑 async 函数。理由与 D446 同一套 ——
 * 换脑、崩溃、页面关掉都得能接回来，而「现在停在等哪一步」是可以落盘的一句话：
 *
 *   wait = "review"  正在等第 cur 轮的评审 run 跑完（run 本身是 detached worker，见 D446）
 *   wait = "fix"     正在等会话里的 agent 把这一轮的意见修完（agent_settled）
 *   wait = "merge"   正在等会话里的 agent 合并 PR
 *
 * 每完成一次状态迁移就整份落盘；脑开机时 `AutoRunner.resume()` 把 `running` 的那几条接回来。
 * 评审 run 的进度、意见、token 都从盘上（`review.ts` 的 job/state）读，这里不另存一份。
 *
 * 这个模块**不碰** fs 之外的系统能力：起评审、读进度、跑 git、给会话发话、合并 PR、打标记
 * 全部走注入的 `AutoHost`，所以纯逻辑部分能单测（`bridge/tests/reviewauto-unit.mjs`）。
 */
import fs from "node:fs";
import path from "node:path";
import { ensureDir, readJson, readJsonChecked, statePath, writeJson } from "./paths.ts";
import { VERDICT_KINDS, fenceBlocks, topLevelJsonRanges, verdictFields, verdictList } from "./review-verdicts.ts";
import type { VerdictKind } from "./review-verdicts.ts";
import { sanitizeHistory, sessionKey } from "./review.ts";
import type { ReviewHistoryItem, ReviewLang } from "./review.ts";
import { mergeTwinFindings } from "./frames.ts";
import type { ReviewFinding, ReviewMark, ReviewMode, ReviewRunStatus } from "./frames.ts";
import {
  DEFAULT_CHECK,
  asMergeMethod,
  convMergeFlag,
  convRemote,
  mergeMethodLabel,
  normalizeConventions,
} from "./review-conv.ts";
import type { AutoConventions } from "./review-conv.ts";

// 「仓库约定」的规则住在 `review-conv.ts`（页面也引那一份）：这里转出去，调用方仍然只认本模块。
export {
  CONV_MAX_LEN,
  DEFAULT_CHECK,
  DEFAULT_LAYOUT_TEMPLATE,
  DEFAULT_REMOTE,
  EMPTY_CONV,
  MERGE_METHODS,
  convMergeFlag,
  convRemote,
  convProblems,
  layoutInsideRepo,
  layoutOk,
  mergeMethodLabel,
  normalizeConventions,
  remoteNameOk,
} from "./review-conv.ts";
export type { AutoConventions, ConvProblems, MergeMethod } from "./review-conv.ts";

// 同义词表与取条目顺序在 `review-verdicts.ts`：页面（`web/src/receipt.ts`）直接引那一份，
// 这里只 import 来用，不再转导一遍（转导出来也没人引，还会让人以为页面引的是本文件）。

/**
 * 把 git 的错误输出变成能给用户看的一句话。
 *
 * ①只取第一行：`fatal:` 那一句就够定位，堆一整个堆栈进面板没人看。
 * ②**必须把 URL 里的凭据抹掉**：git 报连接失败时会把 origin 的 URL 原样打印
 *  （`fatal: unable to access 'https://<user>:<token>@host/repo/'`），而这句话会落进自动评审的
 *  状态文件、桥日志与面板提示 —— HTTPS 令牌挂在 origin 里是常见做法，漏出去就是凭据外泄。
 */
export function redactGitError(raw: string): string {
  const first = String(raw ?? "")
    .trim()
    .split("\n")[0]
    .trim();
  if (!first) return "";
  return (
    first
      // scheme://userinfo@host → scheme://<REDACTED>@host
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1<REDACTED>@")
      // ?access_token=… / &token=… 这类查询参数
      .replace(/([?&](?:access_token|private_token|token|auth|key)=)[^\s&'"]+/gi, "$1<REDACTED>")
  );
}

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

export interface AutoModel {
  provider: string;
  model: string;
  /** 面板上显示的名字（`ModelInfo.name`）；空就退回 `provider/model`。 */
  label: string;
}

/** 这一条自动评审评的是什么（与手动「开始评审」的四块一对一）。 */
export interface AutoScope {
  mode: ReviewMode;
  base: string;
  target: string;
  commit: string;
  pr: number;
}

export interface AutoConfig extends AutoScope {
  /** 仓库约定（面板可改；老状态没有这一格，读的时候补默认）。 */
  conv: AutoConventions;
  models: { a: AutoModel; b: AutoModel };
  /** 轮数上限（熔断之一）。最小 2：双签至少要两轮。 */
  maxRounds: number;
  autoMerge: boolean;
  /** 评审仓库根（评审跑在这里）。PR 模式开跑前会换成那条 head 分支的检出（见 `worktrees.ts`）。 */
  repo: string;
  /**
   * 被改的那份检出（git 命令都与它算）：PR 模式是**这条分支的检出**（可能是 `../<repo>-wt/<分支>`
   * 的 worktree），其余模式就是会话的评审目录。D462 补记之前这里等于会话 cwd，agent 在 worktree
   * 里提交、桥却在主检出里找 commit。
   */
  cwd: string;
  /**
   * 这份检出是不是本次自动评审新建的（`ensureCheckout().created`）。只有它会在合并成功后
   * 交给会话删掉；原本就有的检出、以及 agent 自己的会话目录，一律留着（D470）。
   */
  created: boolean;
  /** 要改的那条分支（PR 模式 = PR 的 head）。 */
  branch: string;
  /** 这个仓库的 `owner/name`（从 origin 认，认不出空串）：限时授权拿它拒掉同名别仓。 */
  slug: string;
  /**
   * 「工作区改动」模式的起点 sha：第一轮评的是 `git diff HEAD`，之后每轮都有提交，
   * 所以第二轮起改按 `baseSha..HEAD` 评（D462 第 9 条），否则会「0 条意见」假签收。
   */
  baseSha: string;
  lang: ReviewLang;
}

export interface Verdict {
  path: string;
  line: number;
  verdict: VerdictKind;
  why: string;
}

/** 修复那一轮：谁改的、改成了什么、推没推上去。 */
export interface AutoFix {
  promptAt: string;
  shaBefore: string;
  shaAfter: string;
  files: number;
  added: number;
  removed: number;
  pushed: boolean;
  /** 回执里「判为误报 / 不值得改」的条数。 */
  dismissed: number;
  fixed: number;
  note: string;
  /** 真实提交的标题（`git log -1 --format=%s`）：页面直接显示它，不再按模板自造一句。 */
  subject?: string;
  /** 提交了但会话没按格式回执（git 事实兜底；这种轮次不会走「误报签收」）。 */
  noReceipt?: boolean;
  /**
   * 重试过之后**仍然读不到**远端时，`git ls-remote` 给的那句话。
   *
   * 与 `pushed: false` 分开存：`pushed: false` 有两种完全不同的处境 —— 「核对了，远端确实没有它」
   * 与「压根没核对成（网络 / 代理 / 权限）」。混成一句话就会把网络抖动说成「没推上去」，
   * 页面也跟着在 PR 模式下写「只在本地」（#783 22:03 那次）。
   */
  remoteError?: string;
  /** 核对过远端（读到了，不论指到哪）；`pushed: false` + `checked: false` + 无 `remoteError` = 根本没核（非 PR 模式）。 */
  checked?: boolean;
  /** 核对时远端那条分支指着哪个提交（空 = 远端没这条分支）。只有 `checked` 时才有意义。 */
  remoteSha?: string;
  /**
   * 「改了没提交」那句话已经补过一次了（只补一次，第二次直接暂停）。
   *
   * 单独一格，不拿 `note` 兼任：`note` 也装回执里的理由 / `uncommitted` 这类码，一旦混用，
   * 哪次回执带了 note 就会把「已经提醒过」这件事抹掉，变成无限提醒。
   */
  nudged?: boolean;
}

export type RoundStatus = "running" | "clean" | "findings" | "failed" | "skipped" | "stopped";

/**
 * 同一轮里的第二家（D477）：两家并行评同一个 sha，意见并起来只修一次。
 *
 * 老记录没有它 —— 那就是旧的交替模式，签收仍按「末两轮」判。
 */
export interface AutoTwin {
  runId: string;
  model: string;
  provider: string;
  label: string;
}

export interface AutoRound {
  /** 从 1 开始。 */
  n: number;
  slot: "A" | "B";
  model: string;
  provider: string;
  label: string;
  runId: string;
  /** 同一轮并行评的第二家（D477）；老记录 / 第二家没起来时为空。 */
  twin?: AutoTwin;
  at: string;
  finishedAt: string;
  status: RoundStatus;
  /** 这一轮评的是哪个 sha（workspace 模式第一轮是当时的 HEAD）。 */
  sha: string;
  findings: number;
  /** 其中够「阻塞」的那几条（见 `blockingFindings`）：只有它们才让轮次继续。 */
  blocking?: number;
  /** 这一轮里「可评但模型既没给意见也没说 skip」的文件数：评没评全，签收要看它。 */
  notReported?: number;
  severity: Record<string, number>;
  /** 意见的 `findingKey`：认「还是那一条」（跨轮判「原地打转」）。 */
  keys: string[];
  /**
   * 意见的**主题**（`themeOf`：文件 + 类别 + 十行一档的桶）。
   * `keys` 里带着命中的原文片段，代码一改就变 —— 27 轮里 22 对相邻意见轮一个相同的 key 都没有，
   * 所以「原地打转」的熔断从来没触发过（D476）。主题键在改了几个字之后仍能对上。
   */
  themes?: string[];
  tokens: number;
  ms: number;
  /** 失败原因 / 「判为误报」这类一句话。 */
  note: string;
  /** 评审 worker 给的错误码（`child_failed` / `child_no_output` / `start-failed` …）：失败时页面要能说出原因。 */
  errorCode?: string;
  /** worker 给的错误原文；老记录没有。 */
  error?: string;
  fix?: AutoFix;
  /** 收尾时要打上去的标记（修掉的 → 接受，误报 → 误报）。 */
  marks: { key: string; mark: ReviewMark }[];
  /** 会话回执（逐条的判定与理由）：轮次专用窗的「回执」那一栏就读它。 */
  verdicts: Verdict[];
}

export type AutoStatus = "running" | "paused" | "signed" | "merged" | "stopped" | "failed";
export type AutoWait = "" | "review" | "fix" | "merge";

export interface AutoState {
  id: string;
  session: string;
  config: AutoConfig;
  status: AutoStatus;
  wait: AutoWait;
  /** 当前轮（`rounds` 里 `n === cur` 的那条）。 */
  cur: number;
  rounds: AutoRound[];
  /** 暂停 / 停止的原因（给卡片看）。`reasonCode` 给 i18n 与测试认。 */
  reason: string;
  reasonCode: string;
  /** 按了「停止」但还在等修复轮跑完（D462 第 13 条）。 */
  stopping: boolean;
  /** 内存到 2 倍水位：当前这一轮跑完再暂停，不中途取消（只影响下一轮）。 */
  pauseAfterRound: boolean;
  startedAt: string;
  endedAt: string;
  tokens: number;
  merge: {
    pr: number;
    state: "waiting" | "merged" | "failed";
    note: string;
    /** 合并那句话发出去的时刻（有值才开始等 turn 结束）。 */ at: string;
  };
  /** 卡片底行的一句话结论。 */
  summary: string;
}

/** 脑给这个模块的全部能力（好让纯逻辑能单测）。 */
export interface AutoHost {
  start(o: {
    dir: string;
    scope: AutoScope;
    session: string;
    model: AutoModel;
    lang: ReviewLang;
    /** 前几轮判过的意见（D476）：拼进提示词，换一家模型时才不会把同一件事再提一遍。 */
    history?: ReviewHistoryItem[];
    /** D477：这一条是同一轮的第二家（并行的两条评同一个 PR，不算重复开）。 */
    twin?: boolean;
  }): Promise<{ runId: string; repo: string }>;
  /** 某一轮已经跑完的意见（「继续」要拿它重发提示词）。 */
  findings(repo: string, session: string, runId: string): ReviewFinding[] | null;
  /** 评审 run 现在到哪了（进度帧那份；没有进度就看记录）。 */
  progress(
    repo: string,
    session: string,
    runId: string,
  ): { status: ReviewRunStatus; findings: ReviewFinding[]; tokens: number; errorCode?: string; error?: string } | null;
  /**
   * 这一轮评得全不全：可评几个文件、交代了几个、其中「模型没提」的几个。
   * 收尾判干净时要它 —— 只数 `findings` 会把「只评了 1/11 个文件」记成干净轮。
   */
  coverage?(
    repo: string,
    session: string,
    runId: string,
  ): { total: number; reviewed: number; notReported: number; missing?: string[] } | null;
  cancel(repo: string, session: string, runId: string): void;
  /** 会话：在不在跑、发一句话、最后一条 assistant 文本、这一轮有没有报错。 */
  session(id: string): {
    running: boolean;
    prompt(text: string): Promise<void>;
    /** 我们最后那句 prompt 之后的那条 assistant：文本与报错**一次取回**，保证来自同一条消息。 */
    lastReply(since: string): { text: string; error: string };
  } | null;
  /**
   * 这个会话归不归这个桥管（只认名册，不建对象）。与 `session()` 的区别：换脑开机时壳里活着的
   * 会话要过几秒才被认领进来 —— 那段时间 `session()` 是 null，但会话**不是没了**。
   */
  known(id: string): boolean;
  head(cwd: string): string;
  /** `git status --porcelain` 有没有东西（修完没提交也算改过）。 */
  dirty(cwd: string): boolean;
  /** 这一轮改了什么（`git diff --shortstat` 口径）。 */
  diffstat(cwd: string, from: string): { files: number; added: number; removed: number };
  /** 某个提交的标题（`git log -1 --format=%s`）：页面「本轮改动」显示真实的那句。 */
  subject(cwd: string, sha: string): string;
  /**
   * 远端那条分支现在指着哪个提交（`git ls-remote --heads <remote> <branch>`）。
   *
   * PR 模式靠它核对「这一轮提交真的推上去了」—— D462 第 20① 补记：推送交给会话里的 agent，
   * 桥只核对（它就在那份检出里，没人比它更清楚该推什么）。
   *
   * 三个结果要分得开，别都收成空串：`sha` 有值 = 读到了；`sha` 空 + `error` 空 = 远端确实没有这条
   * 分支；`error` 有值 = **没读到**（网络 / 代理 / 权限），这句话要原样显示给用户看，不能拿来断言
   * 「没推上去」。
   *
   * `remote` 是仓库约定里的远端（`conv.remote`），空 = `origin`。
   */
  remoteHead(cwd: string, branch: string, remote?: string): Promise<{ sha: string; error: string }>;
  /** PR 的 checks 绿不绿、合没合（PR 模式 + 自动合并用）。 */
  prChecks(config: AutoConfig, session: string): Promise<{ ok: boolean; note: string }>;
  prState(config: AutoConfig, session: string): Promise<{ merged: boolean; note: string }>;
  /** 授权：运行期间只放行这一个 PR 的合并（D462 第 5 条）。 */
  grant(session: string, g: { pr: number; repo: string; branch: string; slug: string } | null): void;
  /** 收尾：打标记 + 往会话上挂一条结论 + 徽标。 */
  finish(
    state: AutoState,
    text: string,
    marks: { repo: string; session: string; key: string; mark: ReviewMark }[],
  ): void;
  /** 每次状态变化都广播给页面。 */
  emit(state: AutoState): void;
  log(line: string): void;
}

// ---------------------------------------------------------------------------
// 纯逻辑（单测直接打这里）
// ---------------------------------------------------------------------------

export const MIN_ROUNDS = 2;
/** 补过「还没提交」那句提醒之后，等它回话的宽限期（过了还这样才判「改了没提交」）。 */
export const NUDGE_GRACE_MS = 2 * 60 * 1000;
/** 换脑后等壳里的会话被认领进来的宽限（`activate` 比 `resume` 晚几秒；超了才判「会话没了」）。 */
export const SESSION_GRACE_MS = 60 * 1000;
/** 2 倍水位暂停的三句固定理由（避免同一句在四五个收尾分支里各写一遍）。 */
const MEMORY_DONE = "内存到了水位的 2 倍，自动评审停在这一轮之后";
const MEMORY_NO_MERGE = "内存到了水位的 2 倍，自动评审停在这一轮之后（没有合并 PR）";
const MEMORY_BEFORE = "内存到了水位的 2 倍，自动评审先停在这里（没有取消这一轮）";
/** 合并那句话发出后，至少等这么久再去问 PR 状态（prompt 可能还排在会话的队里）。 */
export const MERGE_MIN_WAIT_MS = 15 * 1000;
export const MAX_ROUNDS_CAP = 30;
export const DEFAULT_MAX_ROUNDS = 10;

/** 注入进会话的那段话的抬头标记：页面靠它把长提示词折成一张轮次卡。 */
export const AUTO_MARK = "[pi-web:auto]";

export function clampRounds(n: unknown): number {
  const v = Math.floor(Number(n) || 0);
  if (!Number.isFinite(v) || v < MIN_ROUNDS) return DEFAULT_MAX_ROUNDS;
  return Math.min(MAX_ROUNDS_CAP, v);
}

/**
 * 运行中改轮数：不能低于**已经开始的轮次**（那等于改历史），也不能低于双签的 2 轮。
 * 与新起一条时的 `clampRounds` 分开：那边 `1` 要退回默认 10，这边 `1` 是「这一轮结束就停」。
 */
export function clampRoundsForEdit(n: unknown, cur: unknown): number {
  const floor = Math.max(MIN_ROUNDS, Math.floor(Number(cur) || 0));
  const v = Math.floor(Number(n) || 0);
  if (!Number.isFinite(v) || v <= 0) return floor;
  return Math.min(MAX_ROUNDS_CAP, Math.max(floor, v));
}

/** 第 n 轮用哪个槽：A 先，之后交替（D462 第 1 条）。 */
export function slotOf(n: number): "A" | "B" {
  return n % 2 === 1 ? "A" : "B";
}

/**
 * 哪些意见算「阻塞」：只有它们才值得再开一轮。
 *
 * critical / high 一律算；medium 只在 bug / security / performance 上算 —— 风格、可维护性、
 * 注释位置、测试没登记这类 medium 是「建议」，让它们也能拖住轮次，一条 1000 行的 PR 就永远签不了收。
 * low 一律不算（52/66 条是 low 的那条 PR：每一条都得清零，于是 27 轮）。
 */
const BLOCKING_ALWAYS = new Set(["critical", "high"]);
const BLOCKING_MEDIUM = new Set(["bug", "security", "performance"]);

export function isBlockingFinding(f: Pick<ReviewFinding, "severity" | "category">): boolean {
  const sev = String(f.severity ?? "").toLowerCase();
  if (BLOCKING_ALWAYS.has(sev)) return true;
  if (sev !== "medium") return false;
  return BLOCKING_MEDIUM.has(String(f.category ?? "").toLowerCase());
}

/** 这一批意见里真正要改的那些（顺序不变）。 */
export function blockingFindings<T extends Pick<ReviewFinding, "severity" | "category">>(findings: readonly T[]): T[] {
  return findings.filter(isBlockingFinding);
}

/**
 * 这一批意见算不算「没意见」：①没有阻塞意见；②这一轮的文件都交代过了。
 * **判为误报 / 不值得改**由修复轮的回执决定，那一路也走 `isCleanRound(round)`。
 */
export function isCleanRound(r: Pick<AutoRound, "status" | "notReported">): boolean {
  if (r.status !== "clean") return false;
  // 「可评但没交代」= 这一轮没看全：当干净轮会让签收签在没评过的代码上（第 10 轮只交代了 1/11 个文件）。
  return !r.notReported;
}

/**
 * 「同一份 sha 上两家都签过」。
 *
 * 两种形态：
 * - 一轮两家同评（D477，`twin` 里有 runId）：这一轮干净就够了；第二家没起来的那一轮不算（不能让单家签收）。
 * - 老记录 / 第二家没起来：末两轮都干净、且评的是同一个 sha；交替轮值下这两轮的模型必然不同（`slotOf`）。
 *
 * 「同一份 diff」只按 head sha 比，不看 base 有没有动（PR 模式下 base 前进了、merge base 变了，
 * 这一条仍算签收）：真去核 base 只能靠每次轮询问远端，代价远大于收益 —— 两家评的都是
 * **同一个 head 上的同一段改动**，这就够「都看过了」。
 */
export function signedOff(rounds: readonly AutoRound[]): boolean {
  const list = rounds.filter((r) => r.status !== "running" && r.status !== "skipped");
  if (!list.length) return false;
  // D477：一轮里两家都在（`twin`）且干净 —— 这一份 sha 上两家都已经签过，不用再等下一轮。
  const last = list[list.length - 1];
  // 只有「第二家真跑起来了」（有 runId）才算两家都签过；单家退回的那一轮不能一轮签收。
  if (last.twin?.runId && isCleanRound(last)) return Boolean(last.sha);
  if (list.length < 2) return false;
  const [a, b] = list.slice(-2).reverse();
  if (!isCleanRound(a) || !isCleanRound(b)) return false;
  // 跳过 / 重跑会打乱交替的奇偶：同一个模型连签两次不算「两家都没意见」。
  if (a.slot === b.slot) return false;
  return Boolean(a.sha) && a.sha === b.sha;
}

/** 熔断之一：同一个 `findingKey` 连续两轮还在（改了也没消掉 / 两家对着提）。 */
export function repeatedKeys(rounds: readonly AutoRound[]): string[] {
  const done = rounds.filter((r) => r.status === "findings");
  if (done.length < 2) return [];
  const prev = new Set(done[done.length - 2].keys);
  return done[done.length - 1].keys.filter((k) => prev.has(k));
}

/** 主题键里的行号分桶：同一件事挪了几行仍算同一件。 */
export const THEME_BUCKET = 10;

/**
 * 一条意见的「主题」：**文件 + 类别 + 行号桶**。
 *
 * 与 `findingKey` 的区别是它不含命中的原文片段 —— 那一段一改，key 就变了，跨轮就对不上了
 * （#778 的 22 对相邻意见轮里，`findingKey` 的交集是 0）。主题键的用途只有一个：
 * 判「这轮说的还是上轮那件事」，以及给下一家模型看的历史（D476）。标记 / 合并仍用 `findingKey`。
 */
export function themeOf(f: Pick<ReviewFinding, "path" | "category" | "startLine">): string {
  const line = Math.floor(Number(f.startLine) || 0);
  // 行号 ≤ 0 是「定位不到行」（提示词允许），它跟 1–9 行不是同一处：单独一档，别混进 0 号桶。
  const bucket = line > 0 ? Math.floor(line / THEME_BUCKET) : -1;
  return `${String(f.path ?? "")}\0${String(f.category ?? "")}\0${bucket}`;
}

function themeHead(t: string): { head: string; n: number } {
  const parts = String(t ?? "").split("\0");
  const n = Number(parts.pop()) || 0;
  return { head: parts.join("\0"), n };
}

/** 同一个文件、同一个类别、行号桶相差不超过一档（±10 行）就算「同一处」。 */
function themeNear(set: ReadonlySet<string>, t: string): boolean {
  const { head, n } = themeHead(t);
  // 定位不到行的（n < 0）只跟同样定位不到的认「同一处」，不参与 ±1 桶的容差。
  const buckets = n < 0 ? [-1] : [n - 1, n, n + 1].filter((i) => i >= 0);
  return buckets.some((i) => set.has(`${head}\0${i}`));
}

/** 熔断之二：同一处（见 `themeOf`）连续两轮还在 —— 换了说法、挪了几行也算。 */
export function repeatedThemes(rounds: readonly AutoRound[]): string[] {
  const done = rounds.filter((r) => r.status === "findings");
  if (done.length < 2) return [];
  const prev = new Set(done[done.length - 2].themes ?? []);
  return (done[done.length - 1].themes ?? []).filter((t) => themeNear(prev, t));
}

/** 熔断检查：返回原因码，没撞线就是空串。 */
export function fuseReason(state: Pick<AutoState, "rounds" | "config">): { code: string; keys: string[] } | null {
  const counted = state.rounds.filter((r) => r.status !== "skipped");
  if (counted.length >= clampRounds(state.config.maxRounds)) return { code: "max-rounds", keys: [] };
  const dup = [...repeatedKeys(state.rounds), ...repeatedThemes(state.rounds)];
  if (dup.length) return { code: "repeat", keys: dup };
  return null;
}

/** 一条 check（口径与右栏 PR 详情那份一样：`state` 是 success / pending / failure…）。 */
export interface AutoCheck {
  name: string;
  state: string;
}

/**
 * 合并前的 checks 闸。
 *
 * 与右栏 PR 详情**同一口径**：一条检查都没有（仓库没接 CI）算过；有就一律要求 success。
 * `mergeable === false`（有冲突 / 被锁）**不再在这里判死**（D470）：合并那一步会先 `git merge
 * origin/<base>` 解冲突、跑检查、再合；它真解不了会在会话里停下并报告。`null` 同理不预判。
 * 这里只管 checks —— 那是解冲突也补不出来的东西。
 * `truncated` = checks 没读全（翻页中途出错 / 到页数上限）：那就不能说「全绿」。
 *
 * 判定写在这里（而不是脑的 `prChecks` 里），是因为它曾经拿一份**没有 `checks` 字段**的
 * PR 结构去读：`info.checks` 恒为 `undefined`，于是「CI 没过」静默判成「没有 checks」。
 */
export function checksGate(
  checks: readonly AutoCheck[],
  mergeable: boolean | null,
  truncated = false,
): { ok: boolean; note: string } {
  if (truncated) return { ok: false, note: "checks 没读全（翻页中途出错），看不出是不是全绿" };
  const bad = checks.filter((c) => c.state !== "success");
  if (bad.length) {
    return {
      ok: false,
      note: `${bad.length} 个 check 没过：${bad
        .slice(0, 3)
        .map((c) => `${c.name}（${c.state}）`)
        .join("、")}`,
    };
  }
  // 冲突 / 锁交给合并那一步去解（D470）：它解不了会停下报告，比在这里提前否定多一条出路。
  if (mergeable === false) return { ok: true, note: "PR 有冲突：交给合并那一步先去解" };
  return { ok: true, note: checks.length ? `${checks.length} 个 check 全过` : "没有 checks" };
}

/**
 * 合并到底成没成。
 *
 * GitHub 合完 `state` 仍是 `closed`（与「关掉没合」同一个值），所以只有 `merged` 或 `MERGED` 算合上；
 * 别拿 `state === "CLOSED"` 当「没合」的判据，否则合成功也会被当成失败暂停（自动合并永远走不到 `merged`）。
 */
export function mergeResult(view: { merged: boolean; state: string }): { merged: boolean; note: string } {
  const state = String(view?.state ?? "").toUpperCase();
  if (view?.merged || state === "MERGED") return { merged: true, note: "" };
  return { merged: false, note: `PR 还是 ${state || "未知"} 状态：合并那句话没有生效` };
}

/** 下一轮：还没开始就 A，否则接在最后一轮后面。 */
export function nextRoundNo(rounds: readonly AutoRound[]): number {
  return rounds.reduce((max, r) => Math.max(max, r.n), 0) + 1;
}

/** 一轮评审该按什么范围评（workspace 第一轮之后升成 `baseSha..HEAD`）。 */
export function scopeForRound(config: AutoConfig, n: number): AutoScope {
  const base: AutoScope = {
    mode: config.mode,
    base: config.base,
    target: config.target,
    commit: config.commit,
    pr: config.pr,
  };
  if (config.mode !== "workspace" || !config.baseSha) return base;
  if (n <= 1) return base;
  // 第二轮起：第一轮的修复已经提交，`git diff HEAD` 是空的了 —— 改按起点..HEAD 评。
  return { ...base, mode: "range", base: config.baseSha, target: "HEAD" };
}

/**
 * 解析修复轮的回执。
 *
 * 找一个 `{"verdicts":[…]}` / `{"items":[…]}` 形状的 JSON —— 优先最后一个 ```json 围栏，
 * 没有围栏就在整段里从后往前试括号；解析不了就返回 `ok:false`，交给 git 事实兜底。
 */
export function parseVerdict(text: string): { ok: boolean; verdicts: Verdict[]; note: string } {
  const raw = String(text ?? "");
  if (!raw.trim()) return { ok: false, verdicts: [], note: "" };
  const candidates: string[] = [];
  const spans: { from: number; to: number; terminal: boolean }[] = [];
  // 围栏按行配对，不能把每一处 ``` 都当开口：收尾的 ``` 同样满足开口样式，
  // 一旦把它当开口，span 会一路盖到全文，把后面合法的裸回执全拉黑。
  // 行首的 ``` 才算围栏，行内的 ``` 是正文引用（why 里的示例）。
  const blocks = fenceBlocks(raw);
  const tail = blocks[blocks.length - 1];
  // 提示词要求回执是「回复的最后一段」，页面同样要求围栏后面没有任何内容。
  // 桥这边必须同一口径：围栏后还有话时不认这份，否则页面会把原始 JSON 摊在气泡里，
  // 桥却已经按它签收了。漏写收尾 ```（流式被截断）时后面本来就没东西，按末尾处理：
  // 页面 receiptIn 的 dangling 分支会折它，桥不认的话用户就看到「卡已出现、这轮没签收」。
  const terminal =
    !!tail && (tail.closed ? tail.closeEnd > tail.closeStart && raw.slice(tail.closeEnd).trim() === "" : true);
  const fenced: string[] = [];
  for (const b of blocks) {
    const isTerminal = terminal && b === tail;
    // 非末尾围栏里的 `{` 不当裸 JSON 起点：那等于绕开上面那条口径，页面又不会折它。
    // 末尾围栏仍允许兜底去捞（body 可能尾逗号之类解析不了，但里面的对象还能救）。
    spans.push({ from: b.bodyStart, to: isTerminal ? b.closeStart : b.closeEnd, terminal: isTerminal });
    if (isTerminal && b.closeStart > b.bodyStart) fenced.push(raw.slice(b.bodyStart, b.closeStart));
  }
  candidates.push(...fenced.reverse());
  // 没有围栏（或围栏里不是我们要的形状）：一遍扫出顶层 JSON（O(n)），从后往前试，
  // 取的是**最后**一份：正文先贴一份形似回执的示例、真正的回执裸写在后面时，别拿示例签收。
  // 每个 range 都是配平好的最外层值，内层 [{"path":…}] 不会混进来把 note 吃掉。
  for (const range of topLevelJsonRanges(raw).slice().reverse()) {
    // 同样要求顶到结尾：页面 receiptIn 对裸回执也是 parse 到结尾才认。
    // 带尾巴的即使能解析也不签收，免得桥已收、页面却把原文摊在气泡里。
    // 末尾围栏里兜底捞出来的那份例外：它后面本来还隔着收尾的围栏行。
    const inFence = spans.some((s) => s.terminal && range.start >= s.from && range.start < s.to);
    if (!inFence && raw.slice(range.end).trim()) continue;
    if (spans.some((s) => !s.terminal && range.start >= s.from && range.start < s.to)) continue;
    candidates.push(raw.slice(range.start, range.end));
  }
  for (const text of candidates) {
    // `any`：这是模型自由文本里抠出来的 JSON，形状未知，逐层探（`verdictList` 才是收口的地方）
    let parsed: any;
    try {
      parsed = JSON.parse(text.trim());
    } catch {
      continue;
    }
    const list = verdictList<Record<string, unknown>>(parsed);
    if (!list.length) continue;
    const verdicts: Verdict[] = [];
    for (const item of list) {
      const f = verdictFields(item);
      if (!f.verdict) continue;
      verdicts.push({ path: f.path, line: f.line, verdict: f.verdict, why: f.why });
    }
    if (!verdicts.length) continue;
    return { ok: true, verdicts, note: String(parsed?.note ?? parsed?.summary ?? "").trim() };
  }
  return { ok: false, verdicts: [], note: "" };
}

/** 回执里「这条不用改」的比例够不够把这一轮算成签收（D462 第 2 条的「误报签收」）。 */
export function dismissalMarks(
  findings: readonly Pick<ReviewFinding, "key" | "path" | "startLine">[],
  verdicts: readonly Verdict[],
): { all: boolean; marks: { key: string; mark: ReviewMark }[] } {
  if (!findings.length) return { all: false, marks: [] };
  const marks: { key: string; mark: ReviewMark }[] = [];
  // 一条 verdict 只能用在一处。不占位的话，同一份文件里「只写了路径」的那一条会被**每条**意见
  // 各认一次（三条意见共用一条判定），另外两条其实没被看过，这一轮也会被算成签收。
  const used = new Set<number>();
  const take = (f: { path: string; startLine: number }): number => {
    for (const [i, v] of verdicts.entries()) {
      if (used.has(i) || !v.path || v.path !== f.path) continue;
      // `-1` 是「整份文件」：这一条能对上文件里的任何一行
      if (v.line && (v.line === f.startLine || v.line === -1)) return i;
    }
    for (const [i, v] of verdicts.entries()) {
      if (used.has(i) || !v.path || v.path !== f.path) continue;
      // 只写了路径、没写行号：顺序上认领一条（同一文件多条意见时对不上具体是哪条，
      // 但只占一条，不会让一条判定给整份文件的所有意见背书）
      if (!v.line) return i;
    }
    return -1;
  };
  let handled = 0;
  for (const f of findings) {
    const i = take(f);
    if (i < 0) continue;
    used.add(i);
    handled++;
    const hit = verdicts[i];
    if (hit.verdict === "false-positive") marks.push({ key: f.key, mark: "false-positive" });
    else if (hit.verdict === "fixed") marks.push({ key: f.key, mark: "accept" });
  }
  const all = handled === findings.length && marks.every((m) => m.mark !== "accept");
  return { all, marks };
}

/**
 * 注入提示词的第一行：**机器可读**（`round=3 findings=2` / `merge pr=747`），
 * 页面据此拼一张本地化的轮次卡标题 —— 桥写的中文不直接当界面文案用（`tr()` 规矩）。
 */
export function markerLine(kind: "round", n: number, findings: number): string;
export function markerLine(kind: "merge", pr: number): string;
export function markerLine(kind: "round" | "merge", a: number, b = 0): string {
  return kind === "round" ? `${AUTO_MARK} round=${a} findings=${b}` : `${AUTO_MARK} merge pr=${a}`;
}

const SUMMARY_LANG: Record<ReviewLang, string> = { zh: "中文", en: "英文", ja: "日文" };

/**
 * 注入会话的修复提示词（D462 第 3 条）：逐条意见 + 规矩 + 最后那段固定 JSON 回执。
 * 开头必须是 `AUTO_MARK`：页面靠它把这段折成一张轮次卡。
 */
export function fixPrompt(o: {
  round: number;
  findings: readonly ReviewFinding[];
  config: AutoConfig;
  where: string;
}): string {
  const { round, findings, config, where } = o;
  const lines: string[] = [];
  lines.push(markerLine("round", round, findings.length));
  lines.push(where ? `代码评审意见（${where}）` : "代码评审意见");
  lines.push("");
  lines.push(`一共 ${findings.length} 条，逐条核实并处理：`);
  for (const [i, f] of findings.entries()) {
    const head = f.anchored === false || !f.startLine ? f.path : `${f.path}:${f.startLine}`;
    lines.push(`${i + 1}. ${head} · ${f.severity} · ${f.category} — ${f.content}`);
    if (f.existingCode) {
      const code = String(f.existingCode);
      // 围栏要比源码里最长的一串反引号更长：源码自己带 ``` 时，三反引号会被提前闭合，
      // 后面的源码行就跑到代码块外面，变成对 agent 的指令（prompt injection）。
      const longest = (code.match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length), 0);
      const fence = "`".repeat(Math.max(3, longest + 1));
      lines.push(`   ${fence}`, ...code.split("\n").map((l) => `   ${l}`), `   ${fence}`);
    }
  }
  lines.push("");
  lines.push(
    "每条都先判断是否真的成立：不成立就说明理由、跳过；成立就修掉，并说明改了什么。不要为了对齐意见而改无关代码。",
  );
  lines.push("");
  lines.push("自动评审的规矩（必读）：");
  lines.push("- 只改这些意见涉及的地方，不顺手重构、不改无关文件。");
  // 「跑什么检查」是仓库各自的约定（`conv.check`）：留空才是默认那句，填了就照用户写的来。
  const check = config.conv?.check || DEFAULT_CHECK;
  lines.push(`- 改完跑一次与改动相关的检查（${check}），失败了先修到过；不跑全量、不跑 e2e。`);
  lines.push(`- 把这一轮的改动提交成一个 commit，提交信息用 \`fix(review): …\`。`);
  if (config.cwd) {
    // 修一轮必须落在**指定的那份检出**里（可能是 `../<repo>-wt/<分支>`）：不写的话 agent 会按
    // 自己的规矩另开一份 worktree，桥在 `config.cwd` 上就看不到任何提交（D462 补记）。
    lines.push(`- 所有改动都在 \`${config.cwd}\` 里做（那条分支的检出）。不要另开 worktree，也不要切回主检出。`);
  }
  if (config.mode === "pr") {
    // 推送也归会话（桥只核对）：提交与推送是同一口气的事，中间隔一层桥只会多一类失败。
    // 远端名是仓库约定（`conv.remote`）：fork / 多 remote 的仓库里写死 `origin` 会推到错的地方。
    lines.push(
      `- 提交完把它推上去：\`git push ${convRemote(config.conv)} ${config.branch}\`（自动评审只核对远端，不代推）。`,
    );
  }
  // 小结是要铺在对话里的正文，得跟用户选的语言走（`config.lang`）；以前回复只有 JSON，没这问题。
  lines.push(
    `- 最后先用 2–4 行${SUMMARY_LANG[config.lang]}小结这一轮：改了哪些、哪条判为误报 / 不改、跑了什么检查、有没有提交与推送。直接说事，不要寒暄、不要复述意见原文。`,
  );
  // 行内不再写 ```json：它会和下面的示例围栏配对成一段跨行代码，边界看着像已经开了一个围栏。
  lines.push(
    "- 小结后面紧跟一个 json 代码围栏（围栏必须是回复的**最后一段**，后面不要再写任何内容），里面**只有一个**回执对象，形状：",
  );
  lines.push("  ```json");
  lines.push(
    '  {"verdicts":[{"path":"相对路径","line":42,"verdict":"fixed|false-positive|wontfix","why":"一句话"}],"note":"这一轮做了什么"}',
  );
  lines.push("  ```");
  lines.push(
    "- `verdict` 只能是三个值之一：`fixed`（按意见改了）/ `false-positive`（意见不成立）/ `wontfix`（成立但不该在这一轮改）。",
  );
  return lines.join("\n");
}

/**
 * 合并那一步交给会话的那句话（D470 取代 D462 第 15 条）：有冲突先解、跑相关检查、再合；
 * 合成功后删掉**本次新建**的检出。会话开着的地方由它自己 `pwd -P` 判，不要在这里猜。
 */
export function mergePrompt(o: {
  pr: number;
  rounds: number;
  models: string;
  cwd: string;
  branch: string;
  repo: string;
  created: boolean;
  /** 仓库约定（合并方式从这里来；不传就是 merge commit，与以前一字不差）。 */
  conv?: AutoConventions;
}): string {
  // 合并方式：叫法从 `mergeMethodLabel()` 来（与面板同一份），参数交给 `gh pr merge`
  const flag = convMergeFlag(o.conv);
  const how = mergeMethodLabel(asMergeMethod(o.conv?.mergeMethod));
  // `repo` 正常是绝对路径（`gitRoot()` 会 `path.resolve`），但状态文件可能被手改 / 来自旧版本：
  // 相对路径在这里会按**桥进程的 cwd** 解析，既可能命中别处同名脚本，也会让 AI 在自己的 cwd 里跑错文件。
  const repoAbs = o.repo ? path.resolve(o.repo) : "";
  const tool = repoAbs ? path.join(repoAbs, "tools", "worktree-remove.mjs") : "";
  const hasTool = Boolean(tool) && fs.existsSync(tool);
  // 分支名（PR 的 headRefName，作者可控）与路径都会被拼进要 AI 执行的 shell 命令：
  // 双引号挡不住 `$(…)` / 反引号，所以统一单引号包裹并转义单引号；分支名带不认识的字符就不拼命令、直接停。
  const shq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  // 分支名（headRefName，作者可控）会被拼进 shell 命令，但内容已经单引号转义了，挡不住的东西
  // 在这里只留「转义也救不了」的几种：空、开头是 `-`（会被 git 当选项）、含 `..`、含控制字符。
  // 别再按 ASCII 白名单卡：`feat/修复`、`release@2`、`_wip` 都合法，卡掉只会让它们的自动合并永久失效。
  const branchOk =
    o.branch.length > 0 &&
    !o.branch.startsWith("-") &&
    !o.branch.includes("..") &&
    !/[\u0000-\u001f\u007f]/.test(o.branch);
  const cwd = shq(o.cwd);
  const branch = shq(o.branch);
  const toolQ = shq(tool);
  const step6 = o.created
    ? [
        "6. 删掉本次自动评审新建的那份检出（只删这一份）：",
        `   - 先 \`pwd -P\` 看会话自己开在哪；在里面就不要删（删了会把自己弄断），报告取消即可。`,
        hasTool
          ? `   - 用仓库自带的脚本删（它先拆外链再交给 git）：\`node ${toolQ} ${cwd}\`。`
          : `   - 仓库里没有 tools/worktree-remove.mjs：**不要用裸 \`git worktree remove\`**（它会在 Windows 上顺着指向主检出的 junction 删掉主检出的依赖），停下报告、把检出留着，让人自己删。`,
        "   - 不要加 `--force`。删不掉就停下报告、把检出留着，不要硬删。",
      ]
    : ["6. 这份检出不是本次新建的，**不要删**它，也不要删任何别的检出。"];
  if (!branchOk) {
    return [
      markerLine("merge", o.pr),
      `PR #${o.pr} 的 head 分支名是 ${JSON.stringify(o.branch)}，不是能拼进 shell 命令的分支名（空 / 开头是 - / 含 .. / 含控制字符）。`,
      "停下报告，不要合并、不要碰代码；把这个分支名原样报给用户看。",
      ...step6,
    ].join("\n");
  }
  const lines = [
    markerLine("merge", o.pr),
    `两个模型都签收了同一份 diff（${o.rounds} 轮 · ${o.models}），checks 已经全绿。`,
    `这次的检出是 \`${o.cwd}\`（分支 \`${o.branch}\`，${o.created ? "本次自动评审新建的" : "原本就有的，不要删"}）。`,
    "",
    "按顺序做完这几件事，别顺手干别的：",
    `1. 先看 PR 现状：\`gh pr view ${o.pr} --json state,mergeable,isDraft,baseRefName\`（把 baseRefName 记下来，下面用 <baseRefName> 指它）。state 是 MERGED 就跳到第 5 步；还是 draft 就停下报告，不要合并；mergeable 是 UNKNOWN 就隔几秒再查（最多 4 次）。`,
    `2. 只有 mergeable=CONFLICTING 才解冲突。**不要 \`cd\` 进去**（shell 的当前目录不保证跨调用保留，cd 进别处会把 base 合进别的检出）：每条 git 命令都带 \`git -C ${cwd}\` —— \`git -C ${cwd} fetch origin <baseRefName>\`，\`git -C ${cwd} merge origin/<baseRefName>\`。`,
    "   冲突按语义解决，不许简单选一侧；文档、编号类冲突按这个仓库 AGENTS.md 与 docs/agents 的约定处理（例如 docs/DECISIONS.md 的 D 编号被占了就顺延，并同步改引用）。",
    `   解不了就 \`git -C ${cwd} merge --abort\` 恢复干净，然后停下报告，不要硬提交。`,
    `   解完把与冲突文件相关的 typecheck / 单测在检出里跑一遍（写 \`(cd ${cwd} && <检查命令>)\`，子 shell 用完即退；用仓库 package.json 与 AGENTS.md 里的约定）。**至少真跑过一项且通过**；这个仓库没有任何可跑的检查（没有 typecheck / 单测这类脚本）时不要推也不要合，停下报告、把解好的合并在检出里留着给人看；检查不过也停下报告。`,
    `   过了就把解完的文件 \`git -C ${cwd} add -A\` 入索引（冲突时索引里还是 unmerged，不 add 直接 commit 会报 "Committing is not possible because you have unmerged files"），再 \`git -C ${cwd} commit --no-edit\` 收尾 merge commit，最后 \`git -C ${cwd} push origin ${branch}\`。`,
    "3. 没有冲突就不要动代码，直接往下走。",
    `4. 第 2 步推过代码的话，新一轮 checks 还没跑：\`gh pr checks ${o.pr} --watch\` 等它跑完（有失败就停下报告、不要合；仓库没接 CI 时会说没有 checks，那**不算全绿**，只能靠第 2 步真跑过的本地检查挡着 —— 一项都没跑成就停下报告，不要合）。然后等 GitHub 把 mergeable 重算成 MERGEABLE（\`gh pr view ${o.pr} --json mergeable -q .mergeable\`，最多查 6 次、每次隔 5 秒；一直 CONFLICTING 说明没解干净，回第 2 步看，一直 UNKNOWN 就停下报告）。再 \`gh pr merge ${o.pr} ${flag}\`（合并方式：${how}）；被 ruleset 以 base branch policy 之类拒掉时，改用 \`gh api -X PUT repos/<owner/name>/pulls/${o.pr}/merge -f merge_method=merge\`（\`<owner/name>\` 用 \`gh repo view --json nameWithOwner -q .nameWithOwner\` 取）。合不上就停下报告，不要删检出。`,
    `5. 确认真的合上了：\`gh pr view ${o.pr} --json state -q .state\` 输出 MERGED 才继续；不是 MERGED 就停下报告，不要删检出。`,
    ...step6,
    "只动这份检出和这个 PR：不要拉本地 main、不要删远端或本地分支、不要碰其它检出。",
  ];
  return lines.join("\n");
}

/** 会话里那条结论消息（收尾时挂到自动评审卡上；也发一条 notice）。 */
export function summaryText(state: AutoState): string {
  const rounds = state.rounds.length;
  const tokens = state.tokens;
  const signed = state.status === "merged" || state.status === "signed";
  if (state.status === "merged")
    return `自动评审结束：${rounds} 轮 · 两家签收 · 已合并 #${state.config.pr} · ${fmtTok(tokens)}`;
  if (signed)
    return `自动评审结束：${rounds} 轮 · 两家签收（${state.config.mode === "pr" ? `PR #${state.config.pr}` : "本地 diff"}）· ${fmtTok(tokens)}`;
  if (state.status === "stopped") return `自动评审已停止：停在第 ${state.cur || rounds} 轮 · ${fmtTok(tokens)}`;
  if (state.status === "failed") return `自动评审失败：${state.reason || "没有跑到签收"} · ${fmtTok(tokens)}`;
  if (state.status === "paused")
    return `自动评审已暂停：${state.reason || "需要你处理"} · 停在第 ${state.cur || rounds} 轮`;
  return `自动评审进行到第 ${state.cur || 1} 轮 · ${fmtTok(tokens)}`;
}

export function fmtTok(tokens: number): string {
  const n = Number(tokens) || 0;
  if (n < 1000) return `${n} tok`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k tok`;
  return `${(n / 1_000_000).toFixed(1)}M tok`;
}

/** 一条自动评审该不该继续把进度帧推出去（免得 800ms 一帧把页面刷爆）。 */
export function sameProgress(a: AutoState | null, b: AutoState | null): boolean {
  if (!a || !b) return false;
  return hashState(a) === hashState(b);
}

function hashState(s: AutoState): string {
  return JSON.stringify([
    s.status,
    s.wait,
    s.cur,
    s.rounds.length,
    s.rounds.at(-1)?.status,
    s.rounds.at(-1)?.runId,
    s.reasonCode,
    s.stopping,
    s.merge.state,
  ]);
}

// ---------------------------------------------------------------------------
// 落盘
// ---------------------------------------------------------------------------

export function autoDir(): string {
  return statePath("review", "auto");
}

export function autoFile(session: string): string {
  return path.join(autoDir(), `${sessionKey(session)}.json`);
}

export function readAuto(session: string): AutoState | null {
  const read = readJsonChecked<AutoState | null>(autoFile(session), null);
  if (!read.ok || !read.value || typeof read.value !== "object") return null;
  return normalizeAuto(read.value);
}

/** 严重度计数：只留「值是数字」的那几格（数组 / 字符串计数会让 `+ 1` 变成字符串拼接）。 */
function normalizeSeverity(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) out[key] = n;
  }
  return out;
}

const MARKS: ReviewMark[] = ["accept", "ignore", "false-positive"];

/** 一条「收尾时要打上去的标记」：`mark` 只认三个已知值（`finish()` 会把它直接交给桥打标）。 */
function normalizeMark(raw: unknown): { key: string; mark: ReviewMark } | null {
  const m = raw as { key?: unknown; mark?: unknown } | null;
  const key = typeof m?.key === "string" ? m.key : "";
  const mark = MARKS.includes(m?.mark as ReviewMark) ? (m?.mark as ReviewMark) : null;
  return key && mark ? { key, mark } : null;
}

function normalizeMarks(raw: unknown): { key: string; mark: ReviewMark }[] {
  if (!Array.isArray(raw)) return [];
  const out: { key: string; mark: ReviewMark }[] = [];
  for (const item of raw as unknown[]) {
    const one = normalizeMark(item);
    if (one) out.push(one);
  }
  return out;
}

function normalizeVerdicts(raw: unknown): Verdict[] {
  if (!Array.isArray(raw)) return [];
  const out: Verdict[] = [];
  for (const item of raw as unknown[]) {
    const one = normalizeVerdict(item);
    if (one) out.push(one);
  }
  return out;
}

/** 一条回执判定：`verdict` 只认三个已知值，其余按「没写」丢掉。 */
function normalizeVerdict(raw: unknown): Verdict | null {
  const v = raw as { path?: unknown; line?: unknown; verdict?: unknown; why?: unknown } | null;
  const verdict = VERDICT_KINDS.includes(v?.verdict as VerdictKind) ? (v?.verdict as VerdictKind) : null;
  const path = typeof v?.path === "string" ? v.path : "";
  if (!verdict || !path) return null;
  const line = Number(v?.line);
  return { path, line: Number.isFinite(line) ? line : 0, verdict, why: String(v?.why ?? "") };
}

/** 修复那一轮：字段逐个收口（`{...raw}` 会把盘上任意键一起带进内存与页面）。 */
function normalizeFix(raw: any): AutoFix {
  return {
    promptAt: String(raw?.promptAt ?? ""),
    shaBefore: String(raw?.shaBefore ?? ""),
    shaAfter: String(raw?.shaAfter ?? ""),
    files: Number(raw?.files) || 0,
    added: Number(raw?.added) || 0,
    removed: Number(raw?.removed) || 0,
    pushed: Boolean(raw?.pushed),
    dismissed: Number(raw?.dismissed) || 0,
    fixed: Number(raw?.fixed) || 0,
    note: String(raw?.note ?? ""),
    subject: String(raw?.subject ?? ""),
    noReceipt: Boolean(raw?.noReceipt),
    nudged: Boolean(raw?.nudged),
    remoteError: String(raw?.remoteError ?? ""),
    checked: Boolean(raw?.checked),
    remoteSha: String(raw?.remoteSha ?? ""),
  };
}

/**
 * 老状态 / 半截写入都补齐成现在的形状：读出来不该因为少个字段就崩。
 *
 * `raw` 是 `any`：盘上那份可能是上一个大版本写的，也可能是写到一半的文件，逐字段 `?.` 探测。
 */
export function normalizeAuto(raw: any): AutoState {
  const config: AutoConfig = {
    mode: ["workspace", "range", "commit", "pr"].includes(raw?.config?.mode) ? raw.config.mode : "workspace",
    base: String(raw?.config?.base ?? ""),
    target: String(raw?.config?.target ?? ""),
    commit: String(raw?.config?.commit ?? ""),
    pr: Number(raw?.config?.pr) || 0,
    conv: normalizeConventions(raw?.config?.conv),
    maxRounds: clampRounds(raw?.config?.maxRounds),
    autoMerge: Boolean(raw?.config?.autoMerge),
    repo: String(raw?.config?.repo ?? ""),
    cwd: String(raw?.config?.cwd ?? ""),
    created: raw?.config?.created === true,
    branch: String(raw?.config?.branch ?? ""),
    slug: String(raw?.config?.slug ?? ""),
    baseSha: String(raw?.config?.baseSha ?? ""),
    lang: ["zh", "en", "ja"].includes(raw?.config?.lang) ? raw.config.lang : "zh",
    models: {
      a: {
        provider: String(raw?.config?.models?.a?.provider ?? ""),
        model: String(raw?.config?.models?.a?.model ?? ""),
        label: String(raw?.config?.models?.a?.label ?? ""),
      },
      b: {
        provider: String(raw?.config?.models?.b?.provider ?? ""),
        model: String(raw?.config?.models?.b?.model ?? ""),
        label: String(raw?.config?.models?.b?.label ?? ""),
      },
    },
  };
  const rounds: AutoRound[] = (Array.isArray(raw?.rounds) ? raw.rounds : []).map((r: any) => ({
    n: Number(r?.n) || 0,
    slot: r?.slot === "B" ? "B" : "A",
    model: String(r?.model ?? ""),
    provider: String(r?.provider ?? ""),
    label: String(r?.label ?? ""),
    runId: String(r?.runId ?? ""),
    // D477：同一轮的第二家。老记录没有这一项 —— 那就是交替模式，签收按「末两轮」判。
    // 两个字段有一个就留着：第二家可能还没起来（只有固化的模型），重跑时要按它再来一次。
    ...(r?.twin && typeof r.twin === "object" && (String(r.twin.runId ?? "") || String(r.twin.model ?? ""))
      ? {
          twin: {
            runId: String(r.twin.runId ?? ""),
            model: String(r.twin.model ?? ""),
            provider: String(r.twin.provider ?? ""),
            label: String(r.twin.label ?? ""),
          },
        }
      : {}),
    at: String(r?.at ?? ""),
    finishedAt: String(r?.finishedAt ?? ""),
    status: ["running", "clean", "findings", "failed", "skipped", "stopped"].includes(r?.status) ? r.status : "running",
    sha: String(r?.sha ?? ""),
    findings: Number(r?.findings) || 0,
    severity: normalizeSeverity(r?.severity),
    blocking: Number(r?.blocking) || 0,
    notReported: Number(r?.notReported) || 0,
    keys: Array.isArray(r?.keys) ? r.keys.map((k: unknown) => String(k ?? "")).filter(Boolean) : [],
    themes: Array.isArray(r?.themes) ? r.themes.map((k: unknown) => String(k ?? "")).filter(Boolean) : [],
    tokens: Number(r?.tokens) || 0,
    ms: Number(r?.ms) || 0,
    note: String(r?.note ?? ""),
    errorCode: String(r?.errorCode ?? ""),
    error: String(r?.error ?? ""),
    marks: normalizeMarks(r?.marks),
    verdicts: normalizeVerdicts(r?.verdicts),
    ...(r?.fix && typeof r.fix === "object" ? { fix: normalizeFix(r.fix) } : {}),
  }));
  const out: AutoState = {
    id: String(raw?.id ?? ""),
    session: String(raw?.session ?? ""),
    config,
    status: ["running", "paused", "signed", "merged", "stopped", "failed"].includes(raw?.status)
      ? raw.status
      : "paused",
    wait: ["", "review", "fix", "merge"].includes(raw?.wait) ? raw.wait : "",
    cur: Number(raw?.cur) || 0,
    rounds,
    reason: String(raw?.reason ?? ""),
    reasonCode: String(raw?.reasonCode ?? ""),
    stopping: Boolean(raw?.stopping),
    pauseAfterRound: Boolean(raw?.pauseAfterRound),
    startedAt: String(raw?.startedAt ?? ""),
    endedAt: String(raw?.endedAt ?? ""),
    tokens: Number(raw?.tokens) || 0,
    merge: {
      pr: Number(raw?.merge?.pr) || 0,
      state: ["waiting", "merged", "failed"].includes(raw?.merge?.state) ? raw.merge.state : "waiting",
      note: String(raw?.merge?.note ?? ""),
      at: String(raw?.merge?.at ?? ""),
    },
    summary: String(raw?.summary ?? ""),
  };
  // 老记录里父状态已经收了（停止 / 失败），却还挂着一条 running 的轮次：按父状态收口。
  // 暂停不动 —— 暂停是「等人」，继续时那一轮要接着跑（同号重跑）。
  if (out.status === "stopped" || out.status === "failed") {
    for (const r of out.rounds) {
      if (r.status !== "running") continue;
      r.status = out.status;
      if (!r.note) r.note = out.status === "stopped" ? "migrated" : "failed";
      if (!r.finishedAt) r.finishedAt = out.endedAt || nowIso();
    }
  }
  return out;
}

export function writeAuto(state: AutoState): void {
  ensureDir(autoDir());
  writeJson(autoFile(state.session), state);
}

/**
 * 盘上所有的自动评审（换脑接回时逐个 `resume`）。
 *
 * 一个会话只有一份：`start()` 直接覆盖同名文件，上一次的轮次也跟着被换掉（卡片看的是新的那一次）。
 */
export function listAuto(): AutoState[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(autoDir()).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: AutoState[] = [];
  for (const name of names) {
    try {
      // `any`：盘上那份可能是上一个大版本 / 半截写入，形状未知（`normalizeAuto` 逐字段收口）
      const raw = readJson<any>(path.join(autoDir(), name), null);
      if (raw && typeof raw === "object" && raw.session) out.push(normalizeAuto(raw));
    } catch {
      /* 半截写入：跳过，下一次运行会覆盖它 */
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 编排器
// ---------------------------------------------------------------------------

export interface StartAutoInput {
  session: string;
  config: AutoConfig;
}

/** 运行中编辑：只允许改后续轮次的模型与总轮数（D462 补强）。 */
export interface UpdateAutoInput {
  models?: { a: AutoModel; b: AutoModel };
  maxRounds?: number;
}

export interface AutoResult {
  ok: boolean;
  code: string;
  error: string;
  state: AutoState | null;
}

/** 「这一段意见在哪个 PR / 分支上」：与手动评审的 `whereText()` 同一套说法。 */
export function whereOf(config: AutoConfig): string {
  if (config.mode === "pr") return config.pr ? `PR #${config.pr}${config.branch ? ` · ${config.branch}` : ""}` : "";
  if (config.mode === "range") return `分支：${config.target || "HEAD"} → ${config.base || "main"}`;
  if (config.mode === "commit") return `提交：${config.commit || "HEAD"}`;
  return "工作区改动（HEAD 之前）";
}

const nowIso = (): string => new Date().toISOString();

/**
 * 编排器：一个会话一条。所有外部能力走 `AutoHost`，这里只管「现在该干什么」。
 * `tick()` 由脑的定时器每 800ms 调一次；每次状态迁移都落盘（换脑 / 崩溃都能接回来）。
 */
export class AutoRunner {
  private states = new Map<string, AutoState>();
  /** 每条自动评审「进入内存」的时刻：会话对象还没被认领时的宽限从它算。 */
  private enteredAt = new Map<string, number>();
  /** 每个会话当前正在 await 的外部动作（起评审 / 发提示词 / 合并）：防重入。 */
  private busy = new Set<string>();
  /**
   * 正在跑「修复收尾」的会话（completeFix 整段）。与 `busy` 分开记：`completeFixInner` 尾部会
   * `void` 起下一个动作（beginRound / settle→beginMerge / nudgeCommit），那些会自己 `busy.add`；
   * 如果收尾也往 `busy` 里写，它返回时的 `delete` 会把刚起的那个动作的标记一起抹掉（加删不配对），
   * 防重入反而在这几个窗口失效。
   */
  private settling = new Set<string>();
  /**
   * 核推送时「读远端」失败的重试间隔（ms）：第 n 次失败后等 `pushRetryMs[n]` 再试，总次数 = 长度 + 1。
   * 单测里置空数组 = 不重试；默认一共试 3 次、加起来最多等 ~4 秒 —— 代理抖一下不该把整轮判死，
   * 但也不该为了等网络把面板挂上一分钟。
   */
  pushRetryMs: number[] = [1_200, 2_800];
  /**
   * 整个重试窗口的上限（从第一次 ls-remote 开始数）：过了这个时长就拿着最后一次的结果收口。
   * 没有它的话，单次 `remoteHead` 自己带 20s 超时，三次就是半分钟到一分钟 —— 面板会卡在「核对中」，
   * 而这段时间的结论一般人根本不会去看。
   */
  pushRetryBudgetMs = 15_000;
  private host: AutoHost;

  constructor(host: AutoHost) {
    this.host = host;
  }

  get(session: string): AutoState | null {
    return this.states.get(session) ?? null;
  }

  /** 盘上那份（页面 first paint 时可能还没接回内存）。 */
  read(session: string): AutoState | null {
    return this.get(session) ?? readAuto(session);
  }

  /** 生命周期豁免：这一刻真正处于「评审中」的会话。暂停 / 终态都不算。 */
  runningSessions(): Set<string> {
    const out = new Set<string>();
    for (const state of this.states.values()) if (state.status === "running") out.add(state.session);
    return out;
  }

  /**
   * 2 倍内存水位：只暂停后续轮次，**不取消当前轮**。
   *
   * 取消当前 worker 等于主动把这一轮弄失败 —— 那正是这次要避免的事；让它在内存里跑完，
   * 下一轮开始前停在 paused，人处理完内存再「继续」。返回停了几条。
   */
  pauseForMemory(): number {
    let n = 0;
    for (const state of [...this.states.values()]) {
      if (state.status !== "running" || state.stopping) continue;
      // 当前轮在跑：只记「跑完这一轮就停」，不 cancel、不立刻把状态改成 paused。
      // 否则 tick 不再推进这一轮，`continue()` 会把它当成没跑完同号重跑 —— 等于主动取消。
      if (state.wait === "review" || state.wait === "fix") {
        // 幂等：已经记过就等这一轮跑完，别每个 tick 都 save 一次（会重复写盘 + 广播）。
        if (state.pauseAfterRound) continue;
        state.pauseAfterRound = true;
        state.reasonCode = "memory-2x";
        state.reason = "内存到了水位的 2 倍，自动评审跑完这一轮就停（没有取消这一轮）";
        this.save(state);
        n++;
        continue;
      }
      // 正在合并：不打断（合并是一句话 + 查状态，马上结束）；两个轮次之间的空档直接停。
      if (state.wait === "merge") continue;
      this.pause(state, "memory-2x", MEMORY_BEFORE);
      n++;
    }
    return n;
  }

  /** 运行中改后续轮次：已开始的轮次用轮次里固化的模型，这里改的只影响还没开始的轮。 */
  update(session: string, input: UpdateAutoInput): AutoResult {
    const state = this.states.get(session) ?? readAuto(session);
    if (!state) return { ok: false, code: "none", error: "这个会话没有自动评审", state: null };
    if (state.status !== "running" && state.status !== "paused") {
      return { ok: false, code: "state", error: "这条自动评审已经结束了，改不了后续轮次", state };
    }
    if (state.wait === "merge") return { ok: false, code: "merging", error: "正在合并 PR，这时候不支持改轮次", state };
    if (state.stopping) return { ok: false, code: "stopping", error: "已经按了停止，正在等这一轮收尾", state };
    if (!input.models && input.maxRounds === undefined) return { ok: false, code: "noop", error: "没有要改的", state };
    if (input.models) {
      const a = input.models.a;
      const b = input.models.b;
      if (!a?.model || !b?.model)
        return { ok: false, code: "no_model", error: "两个模型都要选：每一轮两家同评，缺一个就开不了", state };
    }
    this.states.set(session, state);
    if (input.models) {
      state.config.models = {
        a: { provider: input.models.a.provider, model: input.models.a.model, label: input.models.a.label },
        b: { provider: input.models.b.provider, model: input.models.b.model, label: input.models.b.label },
      };
    }
    if (input.maxRounds !== undefined) state.config.maxRounds = clampRoundsForEdit(input.maxRounds, state.cur);
    this.save(state);
    return { ok: true, code: "", error: "", state };
  }

  start(input: StartAutoInput): AutoResult {
    const session = String(input.session ?? "");
    const config = input.config;
    if (!session) return { ok: false, code: "no_session", error: "没有会话：自动评审评的是它的目录", state: null };
    const cur = this.states.get(session);
    if (cur && cur.status === "running")
      return { ok: false, code: "busy", error: "这个会话已经有一条自动评审在跑了", state: cur };
    if (!config.models.a.model)
      return { ok: false, code: "no_model", error: "第一个模型没选：每一轮两家同评，要两个", state: null };
    if (!config.models.b.model)
      return { ok: false, code: "no_model", error: "第二个模型没选：每一轮两家同评，要两个", state: null };
    if (!config.repo)
      return { ok: false, code: "not_git", error: "这个目录不是 git 仓库，没有东西可评。", state: null };
    const state: AutoState = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      session,
      config: { ...config, conv: normalizeConventions(config.conv), maxRounds: clampRounds(config.maxRounds) },
      status: "running",
      wait: "",
      cur: 0,
      rounds: [],
      reason: "",
      reasonCode: "",
      stopping: false,
      pauseAfterRound: false,
      startedAt: nowIso(),
      endedAt: "",
      tokens: 0,
      merge: { pr: config.pr, state: "waiting", note: "", at: "" },
      summary: "",
    };
    this.states.set(session, state);
    this.enteredAt.set(session, Date.now());
    this.host.grant(
      session,
      config.autoMerge && config.mode === "pr" && config.pr
        ? { pr: config.pr, repo: config.cwd, branch: config.branch, slug: config.slug }
        : null,
    );
    this.save(state);
    this.host.log(
      `auto-review start ${session.slice(0, 8)} · ${config.mode}${config.pr ? ` #${config.pr}` : ""} · max ${state.config.maxRounds}`,
    );
    void this.beginRound(state);
    return { ok: true, code: "", error: "", state };
  }

  /** 停止（D462 第 13 条）：评审立即 cancel；正在改代码的那一轮让它跑完再收。 */
  stop(session: string): AutoResult {
    const state = this.states.get(session) ?? readAuto(session);
    if (!state) return { ok: false, code: "none", error: "这个会话没有自动评审", state: null };
    return this.act(session, state, () => {
      // 终态（签收 / 已合并 / 已停 / 失败）点「停止」不该改写结论 —— 那不是停止，
      // 是把「两家签收」覆盖成「已停止」。什么都不做，把原样交回去。
      if (state.status !== "running" && state.status !== "paused") return false;
      state.stopping = true;
      if (state.wait === "review") {
        const round = this.roundOf(state);
        if (round) this.cancelRound(state, round);
        // 这一轮还没给出结论：记成「已停止」，别让它永远停在 running 上（复现：手停后轮次窗还写「评审中」）。
        if (round) {
          round.status = "stopped";
          round.note = "user-stopped";
          round.finishedAt = nowIso();
        }
        this.stopNow(state);
        return true;
      }
      if (state.wait === "merge") {
        this.stopNow(state);
        return true;
      }
      // 已经暂停着（等人处理）时按停：没有「正在跑的那一轮」要等，当场收成 stopped ——
      // 否则 status 停在 paused、tick 不跑它，`stopping` 永远没人消费。
      if (state.status === "paused") {
        this.stopNow(state);
        return true;
      }
      // wait 为空 = 两轮之间的空档，没有可等的轮次。
      if (state.wait !== "fix") {
        this.stopNow(state);
        return true;
      }
      // wait === "fix" 且还在跑：让它跑完（下面 tick 里 settle 之后收）
      state.reason = "跑完这一轮就停";
      state.reasonCode = "stopping";
      this.save(state);
      return true;
    });
  }

  /**
   * 你在会话里发言 = 接管（D462 第 14 条）：停在「已暂停」，进度保留，之后能【继续】。
   * 正在跑的评审立即 cancel；正在改代码的那一轮不 abort（会留半成品工作区）。
   */
  handOver(session: string): AutoResult {
    const state = this.states.get(session) ?? readAuto(session);
    if (!state) return { ok: false, code: "none", error: "这个会话没有自动评审", state: null };
    return this.act(session, state, () => {
      if (state.status !== "running") return false;
      const round = this.roundOf(state);
      if (state.wait === "review") {
        // 这一轮没跑完：作废（继续时会同号重跑），别让它继续烧 token
        if (round) this.cancelRound(state, round);
        if (round) {
          round.status = "skipped";
          round.note = "takeover";
          round.finishedAt = nowIso();
        }
      } else if (state.wait === "fix") {
        // 修复轮交给你的话去接管：这一轮**作废**（skipped），不再替它发下一条，继续时直接开下一轮。
        // 以前只清 wait、这一轮还停在「有意见」上 —— 时间线上它永远显示「有意见但没修」。
        if (round) {
          round.status = "skipped";
          round.note = "takeover";
          round.finishedAt = nowIso();
        }
        state.wait = "";
      }
      this.pause(state, "user-takeover", "你在会话里接管了，自动评审停在这里");
      return true;
    });
  }

  /** 继续：从暂停处重跑被打断的那一步。 */
  continue(session: string): AutoResult {
    const state = this.states.get(session) ?? readAuto(session);
    if (!state) return { ok: false, code: "none", error: "这个会话没有自动评审", state: null };
    return this.act(session, state, () => {
      if (state.status !== "paused") return false;
      // 待会儿要清 reasonCode，先把它存下来：「继续」做什么取决于刚才是哪种暂停。
      const wasCode = state.reasonCode;
      state.status = "running";
      state.stopping = false;
      state.pauseAfterRound = false;
      state.reason = "";
      state.reasonCode = "";
      this.host.grant(
        session,
        state.config.autoMerge && state.config.mode === "pr" && state.config.pr
          ? { pr: state.config.pr, repo: state.config.cwd, branch: state.config.branch, slug: state.config.slug }
          : null,
      );
      const round = this.roundOf(state);
      if (state.wait === "review") {
        // 上一次那一轮没跑完：同号重跑（签收要的是「这一份 diff 上」的结论，重跑不改语义）
        if (round) {
          round.runId = "";
          // 第二家也同号重跑：只清 runId，模型留着（冻结在轮次里，跟主评审一致）。
          if (round.twin) round.twin = { ...round.twin, runId: "" };
          round.status = "running";
          round.note = "";
          round.errorCode = "";
          round.error = "";
          state.rounds = state.rounds.filter((r) => r.n <= state.cur);
          void this.beginReview(state, round);
        } else {
          void this.beginRound(state);
        }
        this.save(state);
        return true;
      }
      if (state.wait === "fix") {
        // 「读不到远端」只差**核对**这一步：agent 已经把话修完提交、也推了（回执里有 sha），
        // 停住的只是桥没读到。再发一遍修复指令会让 agent 回「上一轮已修」，人就以为它在原地打转
        // （#783 22:03 那次就是：继续 → 它回「已修无需改动」→ 再暂停）。这里直接重核一次。
        const sess = this.host.session(session);
        if (wasCode === "push-unreadable" && round && round.fix && sess) {
          void this.completeFix(state, round, sess);
          this.save(state);
          return true;
        }
        // 继续 = 让它把这一轮再修一次（上一次没跑完 / 卡在没提交）
        const findings = round ? this.findingsFor(state, round) : [];
        if (round && findings.length) {
          round.fix = undefined;
          void this.injectFix(state, round, findings);
        } else {
          // 走 pause()：它会收回刚发出去的授权、打日志、写 summary —— 手写这三行会漏掉授权，
          // 于是「已经暂停」的会话还捏着一张 6 小时的推送 / 合并许可。
          this.pause(state, "lost-findings", "找不到那一轮的意见了，重开一条吧");
        }
        return true;
      }
      if (state.wait === "merge") {
        // 两种暂停要分开：
        //   • 接管 / 会话报错暂停（指令已发、结果未明）：**不重发**，只把上次查到的结果忘掉，
        //     让 stepMerge 再去问一次 PR —— 它可能已经合了；
        //   • 上次查完确认没合（merge-failed）：指令那一下没生效，把「发过了」撤回、从 checks
        //     重新走一遍。不清的话 beginMerge 直接 return，用户会陷进「继续 → 立刻又失败」的空转。
        if (state.merge.state === "failed") state.merge.at = "";
        state.merge.state = "waiting";
        state.merge.note = "";
        void this.beginMerge(state);
        this.save(state);
        return true;
      }
      void this.beginRound(state);
      return true;
    });
  }

  /** 跳过这一轮：永不计入签收（D462 第 12 条）。 */
  skip(session: string): AutoResult {
    const state = this.states.get(session) ?? readAuto(session);
    if (!state) return { ok: false, code: "none", error: "这个会话没有自动评审", state: null };
    return this.act(session, state, () => {
      if (state.status !== "paused" && state.status !== "running") return false;
      const round = this.roundOf(state);
      // 会话正在改代码时不能跳：下一轮评的是它改到一半的工作区，而且会给正在跑的会话再排一条
      // 修复指令 —— 两条修复叠在一起。要跳，先等它改完（或者按「停止」）。
      if (state.wait === "fix") {
        const sess = this.host.session(session);
        if (sess?.running) return false;
      }
      if (round && (state.wait === "review" || state.wait === "fix")) {
        // 评审 run 早就结束了，这里 cancel 的是「万一还没跑完」（两家都在时两条一起）；修复轮没有 run 可取消。
        if (state.wait === "review") this.cancelRound(state, round);
        round.status = "skipped";
        round.note = "skipped";
        round.finishedAt = nowIso();
      }
      state.stopping = false;
      state.reason = "";
      state.reasonCode = "";
      if (state.wait === "merge") {
        // 停在合并那一步被跳过：算签收但没合并
        state.status = "signed";
        this.finish(state);
        return true;
      }
      state.status = "running";
      void this.beginRound(state);
      return true;
    });
  }

  /** 开机接回上一代留下的自动评审（D462 第 4 条）。 */
  resume(): number {
    let n = 0;
    for (const state of listAuto()) {
      if (!state.session) continue;
      if (state.status !== "running" && !(state.status === "paused" && state.reasonCode === "stopping")) continue;
      this.states.set(state.session, state);
      this.enteredAt.set(state.session, Date.now());
      // 会话没了 / 目录没了：停在原地等人，而不是自己去点一遍。
      // 「会话没了」只看**名册**：换脑开机时壳里活着的会话要过几秒才被认领进来，那一刻
      // `session()` 还是 null —— 以前就是在这里把每条 running 都判成了 session-gone。
      if (!this.host.known(state.session) || !state.config.cwd) {
        state.status = "paused";
        state.reason = "会话没在运行，接不回来了";
        state.reasonCode = "session-gone";
        this.save(state);
        continue;
      }
      if (state.config.autoMerge && state.config.mode === "pr" && state.config.pr && state.status === "running") {
        this.host.grant(state.session, {
          pr: state.config.pr,
          repo: state.config.cwd,
          branch: state.config.branch,
          slug: state.config.slug,
        });
      }
      n++;
      this.host.log(`auto-review resume ${state.session.slice(0, 8)} · wait=${state.wait || "-"} · round ${state.cur}`);
    }
    return n;
  }

  /** 全局定时器：每个会话推进一小步。 */
  tick(): void {
    for (const state of [...this.states.values()]) {
      if (state.status !== "running") continue;
      void this.step(state);
    }
  }

  // ------------------------------------------------------------------ 步骤

  private async step(state: AutoState): Promise<void> {
    if (this.busy.has(state.session) || this.settling.has(state.session)) return;
    const session = this.host.session(state.session);
    if (!session) {
      // 名册里有、对象还没有：多半是换脑后壳里的会话还没被认领进来（`activate` 比 `resume` 晚几秒）。
      // 给一段宽限让它被接回来；名册里都没有、或者等过头了，才是真的接不回来。
      if (this.host.known(state.session) && Date.now() - this.resumedAt(state) < SESSION_GRACE_MS) return;
      this.pause(state, "session-gone", "会话没在运行，自动评审接不回来");
      return;
    }
    if (state.wait === "review") return this.stepReview(state);
    if (state.wait === "fix") return this.stepFix(state);
    if (state.wait === "merge") return this.stepMerge(state);
  }

  private stepReview(state: AutoState): void {
    const round = this.roundOf(state);
    if (!round || !round.runId) return;
    // 两家并行时两条 run 都看：任何一家还在跑就继续等；两家都完了才收这一轮（D477）。
    const ids = this.runIdsOf(round);
    const ps = ids.map((id) => this.host.progress(state.config.repo, state.session, id));
    if (ps.some((p) => !p || p.status === "running")) return;
    if (state.stopping) {
      this.cancelRound(state, round);
      round.status = "stopped";
      round.note = "user-stopped";
      round.finishedAt = nowIso();
      this.stopNow(state);
      return;
    }
    const bad = ps.find((p) => p && p.status !== "done");
    if (bad) {
      round.status = "failed";
      round.note = bad.status;
      round.errorCode = String(bad.errorCode ?? "");
      round.error = String(bad.error ?? "");
      round.finishedAt = nowIso();
      this.pause(state, bad.status === "stale" ? "review-stale" : "review-failed", round.note);
      return;
    }
    const tokens = ps.reduce((sum, p) => sum + (p?.tokens ?? 0), 0);
    this.completeReview(state, round, this.findingsFor(state, round), tokens);
  }

  private stepFix(state: AutoState): void {
    const round = this.roundOf(state);
    const sess = this.host.session(state.session);
    if (state.stopping) {
      // 修复轮没有 `fix` 记录（发提示词那一步抛了 / 还没发出去）时没有「改完」可等，当场收；
      // 有 fix 且会话还在跑：等它跑完（正在改的时候按停不 abort：会留半成品工作区）。
      if (round?.fix && sess?.running) return;
      if (round?.fix && sess && !this.busy.has(state.session)) {
        void this.completeFix(state, round, sess);
        return;
      }
      if (this.busy.has(state.session)) return;
      this.stopNow(state);
      return;
    }
    if (!round || !round.fix) return;
    if (!sess) {
      this.pause(state, "session-gone", "会话没在运行，修完没修完看不出来");
      return;
    }
    // 等它把这一轮改完再停（正在改的时候按停不 abort：会留半成品工作区）
    if (sess.running) return;
    if (this.busy.has(state.session)) return; // 上一次的收尾（可能要推几分钟）还没回来
    void this.completeFix(state, round, sess);
  }

  private stepMerge(state: AutoState): void {
    if (!state.merge.at) return;
    const sess = this.host.session(state.session);
    if (!sess) {
      this.pause(state, "session-gone", "会话没在运行，合并结果看不出来");
      return;
    }
    if (sess.running) return;
    // 那句话刚发出去时 `running` 可能还没翻上来（followUp 在队里、pi 还没开始跑）：
    // 立刻查 PR 只会得到「还是 OPEN：合并那句话没有生效」。给一个最小等待。
    if (Date.now() - Date.parse(state.merge.at) < MERGE_MIN_WAIT_MS) return;
    this.busy.add(state.session);
    void this.host
      .prState(state.config, state.session)
      .then((out) => {
        if (state.stopping || state.status !== "running") return;
        if (out.merged) {
          state.merge.state = "merged";
          state.merge.note = out.note;
          state.status = "merged";
          this.finish(state);
        } else {
          state.merge.state = "failed";
          state.merge.note = out.note || "合并没有成功";
          this.pause(state, "merge-failed", state.merge.note);
        }
      })
      .catch((err: any) => this.pause(state, "merge-failed", String(err?.message ?? err)))
      .finally(() => this.busy.delete(state.session));
  }

  /** 起第 n 轮（n = 已有最大号 + 1）。 */
  private async beginRound(state: AutoState): Promise<void> {
    if (state.status !== "running") return;
    if (this.holdAfterRound(state, MEMORY_BEFORE)) return;
    // 轮数上限在这里也要查一次：以前只在「有意见」的分支查，两轮都干净但 sha 不同时会开出
    // 第 maxRounds+1 轮 —— 上限实际比设置的多一轮。
    const cap = clampRounds(state.config.maxRounds);
    if (state.rounds.filter((r) => r.status !== "skipped").length >= cap) {
      this.pause(state, "max-rounds", `到了轮数上限（${cap} 轮）`);
      return;
    }
    const n = nextRoundNo(state.rounds);
    const slot = slotOf(n);
    const model = slot === "A" ? state.config.models.a : state.config.models.b;
    const round: AutoRound = {
      n,
      slot,
      model: model.model,
      provider: model.provider,
      label: model.label || `${model.provider}/${model.model}`,
      runId: "",
      at: nowIso(),
      finishedAt: "",
      status: "running",
      sha: this.host.head(state.config.cwd) || "",
      findings: 0,
      severity: {},
      keys: [],
      tokens: 0,
      ms: 0,
      note: "",
      marks: [],
      verdicts: [],
    };
    state.rounds.push(round);
    state.cur = n;
    state.wait = "review";
    this.save(state);
    await this.beginReview(state, round);
  }

  private async beginReview(state: AutoState, round: AutoRound): Promise<void> {
    this.busy.add(state.session);
    try {
      const scope = scopeForRound(state.config, round.n);
      const slot = round.slot;
      const slotModel = slot === "A" ? state.config.models.a : state.config.models.b;
      // 用轮次里固化的模型：暂停后改槽位再「继续」，重跑的仍是这一轮开始时的那一个。
      // 老记录 model 为空时才退回当前配置。
      const model = round.model
        ? { provider: round.provider || slotModel.provider, model: round.model, label: round.label || slotModel.label }
        : slotModel;
      const out = await this.host.start({
        dir: state.config.repo,
        scope,
        session: state.session,
        model,
        lang: state.config.lang,
        history: this.historyFor(state),
      });
      round.runId = out.runId;
      // 起的过程中被按停 / 接管：状态已经不是 running 了，这条 run 没人会去读 —— 取消掉，
      // 别让它在后台把一整轮 token 烧完（stop() 那边拿不到 runId，取消不了）。
      if (state.status !== "running") {
        this.cancelRound(state, round);
        return;
      }
      // 第二家（D477）：与主评审并行评同一个 sha。起不来（会话里已经有两条在评 / 重复 PR 被拒）
      // 就只跑这一家 —— 并行是省轮次的手段，不该变成「这一轮能不能跑」的前提。
      // 重跑（暂停后「继续」）要用轮次里固化的那一家，跟主评审一个道理。
      const other = slot === "A" ? state.config.models.b : state.config.models.a;
      const twinModel = round.twin?.model
        ? {
            provider: round.twin.provider || other.provider,
            model: round.twin.model,
            label: round.twin.label || other.label,
          }
        : other;
      if (twinModel.model) {
        try {
          const twin = await this.host.start({
            dir: state.config.repo,
            scope,
            session: state.session,
            model: twinModel,
            lang: state.config.lang,
            history: this.historyFor(state),
            twin: true,
          });
          round.twin = {
            runId: twin.runId,
            model: twinModel.model,
            provider: twinModel.provider,
            label: twinModel.label,
          };
        } catch (err: any) {
          // 只记一条日志、只清 runId：固化的那一家人还在，重跑时照它再试一次，不会被新配置换掉。
          round.twin = { runId: "", model: twinModel.model, provider: twinModel.provider, label: twinModel.label };
          this.host.log(
            `auto-review ${state.session.slice(0, 8)} · 第 ${round.n} 轮的第二家没起来（${String(err?.code ?? "twin-failed")}）：${String(err?.message ?? err)}`,
          );
        }
      }
      if (state.status !== "running") {
        this.cancelRound(state, round);
        return;
      }
      round.sha = this.host.head(state.config.cwd) || round.sha;
      this.save(state);
    } catch (err: any) {
      round.status = "failed";
      round.note = String(err?.message ?? err);
      round.errorCode = String(err?.code ?? "start-failed");
      round.error = String(err?.message ?? err);
      round.finishedAt = nowIso();
      this.pause(state, String(err?.code ?? "start-failed"), round.note);
    } finally {
      this.busy.delete(state.session);
    }
  }

  private completeReview(state: AutoState, round: AutoRound, findings: ReviewFinding[], tokens: number): void {
    round.finishedAt = nowIso();
    round.tokens = tokens;
    round.findings = findings.length;
    round.severity = {};
    for (const f of findings) round.severity[f.severity] = (round.severity[f.severity] ?? 0) + 1;
    const blocking = blockingFindings(findings);
    round.blocking = blocking.length;
    // 熔断只记**阻塞**意见：非阻塞的不拦轮次、修复轮也不要求改（只修阻塞项），把「同一批 low
    // 连续两轮还在」也算原地打转，就会反复暂停一个本来能签收的评审。
    round.keys = blocking.map((f) => String(f.key ?? ""));
    round.themes = blocking.map((f) => themeOf(f));
    // 评得全不全：漏报的文件也算「没评」（桥端 `unaccounted()` 已经把 not_reported 算好了）。
    // 两家并行时按「两家都没交代」算 —— 只要有一家认真评过那个文件，就不算没人看（D477）。
    round.notReported = this.coverOf(state, round);
    state.tokens = state.rounds.reduce((sum, r) => sum + (r.tokens || 0), 0);
    state.rounds = state.rounds.map((r) => (r.n === round.n ? round : r));
    if (!blocking.length) {
      // 只剩非阻塞意见：不再开修复轮。它们会跟着后面真需要改的那一轮一起修；没那一轮就留在
      // 面板上（记 `advisory`），不拿「还有 3 条 low」拖住签收 —— 那也是这次 27 轮的大头。
      round.status = "clean";
      // 只带一条说明：没评全 / 只剩非阻塞 / 真零意见。
      round.note = "";
      if (round.notReported) round.note = "unreviewed";
      else if (findings.length) round.note = "advisory";
      this.save(state);
      // 没评全：这一轮没有任何修复动作，同一份 sha 再自动评一遍只会拿到同样的「漏报」，
      // 一路烧到轮数上限才停、还把真正原因藏在上限文案后面 —— 停下来让人看一眼。
      // 继续 = 同一份 sha 重评（wait 仍是 review）。
      if (round.notReported) {
        this.pause(state, "unreviewed", `有 ${round.notReported} 个文件模型没交代，这一轮不算评过`);
        return;
      }
      // 两家都签收了：交给 settle 处理停止 / 内存闸 / 合并；
      // 先判签收，避免内存暂停清掉 wait 后「继续」又去开一轮（到上限就永远合不了）。
      if (signedOff(state.rounds)) return this.settle(state);
      if (this.holdAfterRound(state, MEMORY_DONE)) return;
      void this.beginRound(state);
      return;
    }
    round.status = "findings";
    this.save(state);
    // 意见还没交给会话：继续时仍要回到「修这一轮」，不能直接开下一轮。
    if (this.holdAfterRound(state, MEMORY_DONE, "fix")) return;
    const fuse = fuseReason(state);
    if (fuse) {
      this.pause(
        state,
        fuse.code,
        fuse.code === "max-rounds"
          ? `到了轮数上限（${clampRounds(state.config.maxRounds)} 轮）`
          : `同一批意见连续两轮还在（${fuse.keys.length} 条）`,
      );
      return;
    }
    void this.injectFix(state, round, findings);
  }

  /**
   * 收尾这一轮修复：解析回执 → 看 git 事实 → （PR 模式）核远端 → 开下一轮。
   *
   * 整个方法持 `busy`：以前只在「核远端」那一段加，前面的解析与收尾依旧能被 800ms 后的 tick
   * 再进来一次 —— `continue()` 重核与 tick 撞上时，两条各开一轮评审、白烧 token（#788 评审）。
   */
  private async completeFix(
    state: AutoState,
    round: AutoRound,
    sess: NonNullable<ReturnType<AutoHost["session"]>>,
  ): Promise<void> {
    if (this.busy.has(state.session) || this.settling.has(state.session)) return; // 已经在收尾里
    this.settling.add(state.session);
    try {
      await this.completeFixInner(state, round, sess);
    } finally {
      this.settling.delete(state.session);
    }
  }

  private async completeFixInner(
    state: AutoState,
    round: AutoRound,
    sess: NonNullable<ReturnType<AutoHost["session"]>>,
  ): Promise<void> {
    const fix = round.fix;
    if (!fix) return;
    // 一次取回：各读一次的话，两次之间 items 被追加，文本与报错就会落在不同的消息上。
    const reply = sess.lastReply(fix.promptAt);
    const text = reply.text;
    const err = reply.error;
    const parsed = parseVerdict(text);
    const findings = this.findingsFor(state, round);
    const shaAfter = this.host.head(state.config.cwd) || "";
    const dirty = this.host.dirty(state.config.cwd);
    const changed = Boolean(shaAfter && shaAfter !== fix.shaBefore);

    if (err && !parsed.ok) {
      if (state.stopping) {
        this.stopNow(state);
        return;
      }
      this.pause(state, "session-error", err.slice(0, 200));
      return;
    }

    if (!changed && !dirty) {
      // 什么都没动：只有**回执逐条说「不成立 / 不改」**才算签过（D462 第 2 条的误报签收）。
      // 没有可用的回执就停下来问人 —— 「它没干活」与「它判过不改」在 git 上长得一样，
      // 不能拿「没改动」当签收的证据（D462 第 3 / 12 条）。
      const judged = parsed.ok
        ? dismissalMarks(findings, parsed.verdicts)
        : { all: false, marks: [] as { key: string; mark: ReviewMark }[] };
      if (!judged.all) {
        round.note = "no-evidence";
        if (state.stopping) this.stopNow(state);
        else this.pause(state, "no-evidence", "这一轮既没有提交、也没有可用回执 —— 看不出它判了什么");
        return;
      }
      round.status = "clean";
      round.note = "dismissed";
      round.marks = judged.marks;
      round.verdicts = parsed.verdicts;
      fix.dismissed = parsed.verdicts.filter((v) => v.verdict !== "fixed").length;
      fix.fixed = parsed.verdicts.filter((v) => v.verdict === "fixed").length;
      fix.note = parsed.note;
      this.save(state);
      // 两家都签收了：交给 settle，别再在这里先按内存闸暂停（会丢掉「接下来该合并」）。
      if (signedOff(state.rounds)) return this.settle(state);
      // 按了停止：结果照常落盘，但不再签收 / 起下一轮。
      if (this.holdAfterRound(state, MEMORY_DONE)) return;
      void this.beginRound(state);
      return;
    }

    if (dirty) {
      // 按了停止：不提醒、不推、不再起下一轮；这一轮已经拿到的状态原样留在记录里。
      // 内存闸：这一轮改了但没提交，不能跳去评下一轮（评的是不含脏改动的 HEAD）；
      // wait 留成 fix，继续时重走这一轮。
      if (this.holdAfterRound(state, MEMORY_DONE, "fix")) return;
      // 工作区还脏着（不管有没有提交）：改了没提交，或者提交了一部分、还留着半截没提交。
      // 两种都不能往下走 —— 推上去 / 开下一轮评的都是**不含脏改动**的 HEAD，签收后合并的
      // 就是个不完整的修复。再提醒一次（只提醒一次，第二次还没提交就停下来）。
      // 「提醒过没有」用 `nudged` 记，不借用 `note` —— 那格装着回执的理由。
      if (!fix.nudged) {
        fix.nudged = true;
        fix.note = "uncommitted";
        this.save(state);
        void this.nudgeCommit(state, round, changed);
        return;
      }
      // 补过提醒了：还要给它一点时间。没有新的 assistant 消息 = 那句提醒可能还排在队里
      // （会话在跑时它是 followUp），这时候立刻判死等于把它刚排上的队作废；但也不能无限等 ——
      // 过了宽限期还是没有动静，就按「改了没提交」停下来问人。
      if (!text && Date.now() - Date.parse(fix.promptAt || "") < NUDGE_GRACE_MS) return;
      if (state.stopping) this.stopNow(state);
      else this.pause(state, "uncommitted", "这一轮改完没有提交（改了但没 commit）");
      return;
    }

    // 有提交：记下改了什么，PR 模式把分支推上去
    fix.shaAfter = shaAfter;
    fix.subject = this.host.subject(state.config.cwd, shaAfter);
    const stat = this.host.diffstat(state.config.cwd, fix.shaBefore);
    fix.files = stat.files;
    fix.added = stat.added;
    fix.removed = stat.removed;
    fix.dismissed = parsed.verdicts.filter((v) => v.verdict !== "fixed").length;
    fix.fixed = parsed.verdicts.filter((v) => v.verdict === "fixed").length;
    if (parsed.note) fix.note = parsed.note;
    // 提交了、但没按格式回执：git 事实兜底往下走（下一轮评的是真代码），但记一笔「无回执」——
    // 这种轮次永远走不到「误报签收」，面板与日志都该看得出它和「回了」的区别。
    if (!parsed.ok) fix.noReceipt = true;
    if (parsed.ok) {
      const judged = dismissalMarks(findings, parsed.verdicts);
      round.marks = judged.marks;
      round.verdicts = parsed.verdicts;
    }
    if (state.config.mode === "pr") {
      // 推送由会话里的 agent 做（D462 第 20① 补记）：它就在那份检出里，commit 与 push 是同一口气；
      // 桥只读远端核对 —— 「指望 agent 记得推」那一类失败由这次核对兜住。
      const read = await this.readRemote(state, shaAfter);
      fix.pushed = Boolean(read.sha) && read.sha === shaAfter;
      fix.remoteError = read.error;
      // 读到了才算「核对过」：页面据此区分「远端还停在上一轮」与「压根没核对成 / 不用推」。
      fix.checked = !read.error;
      fix.remoteSha = fix.checked ? read.sha : "";
      if (!fix.pushed) {
        this.save(state);
        if (state.stopping) {
          this.stopNow(state);
          return;
        }
        // 读不到 ≠ 没推上去。这一格以前把两者合成了同一句「没有推上去」—— 代理抖一下、
        // ls-remote 报一次错，面板就断言一件它并不知道的事，用户只能看着旁边「已推送」的
        // 回执发懵（#783）。现在分开报，并原样带上 git 的那句话。
        if (read.error) {
          this.pause(
            state,
            "push-unreadable",
            `读不到远端 ${state.config.branch}（${read.error}）：核对不了这一轮的提交推没推，本地是 ${shaAfter.slice(0, 7)}`,
          );
          return;
        }
        // 两个都报出来：只看到其中一头时，人没法判断是「没推」还是「推了别的分支」。
        this.pause(
          state,
          "push-failed",
          read.sha
            ? `这一轮的提交没推上去：远端 ${read.sha.slice(0, 7)}，本地 ${shaAfter.slice(0, 7)}`
            : `远端 ${state.config.branch} 上没有这条分支：这一轮的提交没有推上去`,
        );
        return;
      }
    }
    this.save(state);
    if (this.holdAfterRound(state, MEMORY_DONE)) return;
    void this.beginRound(state);
  }

  /**
   * 读远端那条分支，失败就等一会儿再试（`pushRetryMs`）。
   *
   * 两种「还没对」都重试：读失败（网络 / 代理抖一下）与远端还不是 `want`（agent 刚 commit、
   * push 正在路上）。每次失败都写进桥日志 —— 以前那个 `catch { remote = "" }` 把 stderr 吞了，
   * 面板只能说「读不到」，下一次还是没人知道为什么。
   */
  private async readRemote(state: AutoState, want: string): Promise<{ sha: string; error: string }> {
    const started = Date.now();
    let last: { sha: string; error: string } = { sha: "", error: "" };
    for (let attempt = 0; attempt <= this.pushRetryMs.length; attempt++) {
      if (attempt) {
        // 用户按了停止 / 已经不在这条评审里：别再等网络，赶快交回上面去收口。
        if (state.stopping || state.status !== "running") break;
        // 总时长的预算：单次 ls-remote 自己也会耗时间（见 `pushRetryBudgetMs`），不能只看间隔。
        const wait = this.pushRetryMs[attempt - 1];
        if (Date.now() - started + wait >= this.pushRetryBudgetMs) break;
        await new Promise((r) => setTimeout(r, wait));
      }
      try {
        const read = await this.host.remoteHead(state.config.cwd, state.config.branch, convRemote(state.config.conv));
        // 不信任调用方已脱敏：这句话会落盘、进日志、上屏幕，统一在这里过一道。
        last = { sha: String(read?.sha ?? ""), error: redactGitError(String(read?.error ?? "")) };
      } catch (err: any) {
        // 抛上来的异常里同样可能带着 origin 的 URL（含凭据）：脱敏后才进日志与 `fix.remoteError`。
        last = { sha: "", error: redactGitError(String(err?.message ?? err)) };
      }
      if (!last.error && last.sha === want) return last;
      this.host.log(
        `auto-review ls-remote ${state.config.branch} try ${attempt + 1}/${this.pushRetryMs.length + 1} ` +
          (last.error
            ? `failed: ${redactGitError(last.error)}`
            : `remote=${last.sha.slice(0, 7) || "(无此分支)"} want=${want.slice(0, 7)}`),
      );
    }
    return last;
  }

  private async injectFix(state: AutoState, round: AutoRound, findings: ReviewFinding[]): Promise<void> {
    const sess = this.host.session(state.session);
    if (!sess) {
      this.pause(state, "session-gone", "会话没在运行，没法把意见交给它");
      return;
    }
    const text = fixPrompt({ round: round.n, findings, config: state.config, where: whereOf(state.config) });
    round.fix = {
      promptAt: nowIso(),
      shaBefore: round.sha || this.host.head(state.config.cwd) || "",
      shaAfter: "",
      files: 0,
      added: 0,
      removed: 0,
      pushed: false,
      dismissed: 0,
      fixed: 0,
      note: "",
    };
    state.wait = "fix";
    this.save(state);
    this.busy.add(state.session);
    try {
      await sess.prompt(text);
    } catch (err: any) {
      this.pause(state, "prompt-failed", String(err?.message ?? err));
    } finally {
      this.busy.delete(state.session);
    }
  }

  /** 「改了没提交」时补一句话，不算新的一轮（`fix.nudged` 记着已经补过）。 */
  private async nudgeCommit(state: AutoState, round: AutoRound, partly: boolean): Promise<void> {
    const sess = this.host.session(state.session);
    if (!sess) return;
    const at = nowIso();
    if (round.fix) round.fix.promptAt = at;
    this.busy.add(state.session);
    // 「已经提交了一部分」要说清：不然 agent 以为自己已经交过差了，不知道还剩着半截。
    const what = partly ? "还有改动没有提交（上一部分已经提交了，剩下的还没）" : "还有改动没有提交";
    try {
      await sess.prompt(
        `${AUTO_MARK} 自动评审 · 第 ${round.n} 轮：${what}\n把剩下的改动也提交（\`fix(review): …\`），不要改代码本身。提交完就停。`,
      );
    } catch (err: any) {
      this.pause(state, "prompt-failed", String(err?.message ?? err));
    } finally {
      this.busy.delete(state.session);
    }
  }

  /** 签收：要么直接结束，要么进合并那一步。 */
  private settle(state: AutoState): void {
    // 按停之后即使两家刚好签收，也不合 PR：停止优先于自动合并。
    if (state.stopping) {
      this.stopNow(state);
      return;
    }
    const pr = state.config.mode === "pr" ? state.config.pr : 0;
    // 内存闸：签收也先停，别自动合 PR；但要把「继续就合并」记在 wait 上，
    // 否则 continue() 会当成轮次空档去开下一轮（到上限就永远合不了）。
    if (state.pauseAfterRound) {
      if (!state.config.autoMerge || !pr) {
        // 没有合并这一步：签收本来就是终点，不用再为内存停一次。
        state.status = "signed";
        state.wait = "";
        this.finish(state);
        return;
      }
      state.wait = "merge";
      state.merge.state = "waiting";
      this.pause(state, "memory-2x", MEMORY_NO_MERGE);
      return;
    }
    if (!state.config.autoMerge || !pr) {
      state.status = "signed";
      state.wait = "";
      this.finish(state);
      return;
    }
    state.wait = "merge";
    state.merge.state = "waiting";
    // 合并那句话要过审批闸：授权必须**在**（pause / finish 才收）。
    this.host.grant(state.session, {
      pr,
      repo: state.config.cwd,
      branch: state.config.branch,
      slug: state.config.slug,
    });
    this.save(state);
    void this.beginMerge(state);
  }

  private async beginMerge(state: AutoState): Promise<void> {
    // 合并那句话已经发过（接管 / 暂停之后再「继续」）：不再发第二遍 —— gh 会报错，
    // 更糟的是「它其实已经合了」时又发一次。接着等 `prState` 就够（tick 里的 `stepMerge`），
    // 真没合上会在那里暂停并说清状态。
    if (state.merge.at) return;
    const pr = state.config.pr;
    this.busy.add(state.session);
    try {
      const checks = await this.host.prChecks(state.config, state.session);
      if (state.status !== "running") return;
      if (!checks.ok) {
        this.pause(state, "checks", checks.note || "checks 没绿");
        return;
      }
      const sess = this.host.session(state.session);
      if (!sess) {
        this.pause(state, "session-gone", "会话没在运行，没法让它合并");
        return;
      }
      state.merge.at = nowIso();
      this.save(state);
      await sess.prompt(
        mergePrompt({
          pr,
          rounds: state.rounds.length,
          models: [state.config.models.a, state.config.models.b]
            .map((m) => m.label || `${m.provider}/${m.model}`)
            .join(" / "),
          cwd: state.config.cwd,
          branch: state.config.branch,
          repo: state.config.repo,
          created: state.config.created,
          conv: state.config.conv,
        }),
      );
    } catch (err: any) {
      // 那句话没发出去（会话刚停 / 压缩超时）：把「发过了」撤回，否则之后「继续」会以为已经发过、
      // 永远不再重发，只能在 stepMerge 里反复查出一个「没合」。
      state.merge.at = "";
      this.pause(state, "merge-failed", String(err?.message ?? err));
    } finally {
      this.busy.delete(state.session);
    }
  }

  // ------------------------------------------------------------------ 收尾与工具

  /** 一轮结束后的两道闸：按停 > 内存暂停。命中就处理掉并告诉调用方「别再往下走」。 */
  private holdAfterRound(state: AutoState, memoryReason: string, nextWait: "" | "fix" = ""): boolean {
    if (state.stopping) {
      this.stopNow(state);
      return true;
    }
    if (state.pauseAfterRound) {
      // 这一轮已经收尾了：把 wait 改成下一步该做的事，点「继续」才不会重跑 / 跳步。
      state.wait = nextWait;
      this.pause(state, "memory-2x", memoryReason);
      return true;
    }
    return false;
  }

  private pause(state: AutoState, code: string, reason: string): void {
    if (state.status === "stopped" || state.status === "signed" || state.status === "merged") return;
    // 已经按了停止：任何路径都不该再把状态落回 paused（那会让「停止」永远等不到收口）。
    if (state.stopping) {
      this.stopNow(state);
      return;
    }
    state.status = "paused";
    state.reasonCode = code;
    state.reason = reason;
    state.stopping = false;
    state.pauseAfterRound = false;
    state.summary = summaryText(state);
    // 暂停就把授权收回去：「继续」会重新给 —— 授权跟着「正在跑」而不是跟着会话。
    this.host.grant(state.session, null);
    this.save(state);
    this.host.log(`auto-review pause ${state.session.slice(0, 8)} · ${code} · ${reason}`);
  }

  /** 用户按停后的统一收口：父状态 stopped + 把还挂在 running 上的轮次一起收掉。 */
  private stopNow(state: AutoState): void {
    state.status = "stopped";
    state.reason = "你按了停止";
    state.reasonCode = "user-stopped";
    this.finish(state);
  }

  private finish(state: AutoState): void {
    state.endedAt = nowIso();
    // 父状态已经收了，轮次还挂在 running 上（老版本的手动停止 / 进程消失）：按父状态补收。
    // 暂停不在这里处理 —— 暂停的轮次要等「继续」同号重跑。
    if (state.status === "stopped" || state.status === "failed") {
      for (const round of state.rounds) {
        if (round.status !== "running") continue;
        round.status = state.status;
        if (!round.note) round.note = state.status === "stopped" ? "user-stopped" : "failed";
        if (!round.finishedAt) round.finishedAt = state.endedAt;
        if (state.status === "failed" && !round.errorCode) round.errorCode = state.reasonCode || "";
      }
    }
    state.wait = "";
    state.stopping = false;
    state.pauseAfterRound = false;
    state.summary = summaryText(state);
    this.host.grant(state.session, null);
    this.save(state);
    const marks: { repo: string; session: string; key: string; mark: ReviewMark }[] = [];
    for (const round of state.rounds)
      for (const m of round.marks ?? [])
        marks.push({ repo: state.config.repo, session: state.session, key: m.key, mark: m.mark });
    try {
      this.host.finish(state, state.summary, marks);
    } catch (err: any) {
      this.host.log(`auto-review finish hook failed: ${String(err?.message ?? err)}`);
    }
  }

  private save(state: AutoState): void {
    state.tokens = state.rounds.reduce((sum, r) => sum + (r.tokens || 0), 0);
    state.summary = summaryText(state);
    try {
      writeAuto(state);
    } catch (err: any) {
      this.host.log(`auto-review save failed: ${String(err?.message ?? err)}`);
    }
    this.host.emit(state);
  }

  private resumedAt(state: AutoState): number {
    return this.enteredAt.get(state.session) ?? 0;
  }

  private roundOf(state: AutoState): AutoRound | null {
    return state.rounds.find((r) => r.n === state.cur) ?? null;
  }

  /** 这一轮全部的 run：单家一条，两家同评两条（第二家没起来时只剩主的那条）。 */
  private runIdsOf(round: AutoRound): string[] {
    return [round.runId, round.twin?.runId].filter(Boolean) as string[];
  }

  private findingsFor(state: AutoState, round: AutoRound): ReviewFinding[] {
    // 两家并行时并起来（D477）：同一件事只修一次。口径在 `frames.mergeTwinFindings()` 里，
    // 页面画轮次详细窗用的是同一份 —— 不一致时会出现「详细窗 2 条、只修 1 条」。
    const ids = this.runIdsOf(round);
    const [main = [], twin = []] = ids.map((id) => this.host.findings(state.config.repo, state.session, id) ?? []);
    return mergeTwinFindings(main, twin);
  }

  /** 这一轮漏了几个文件没人交代（单家：就是那家的；两家：两家都没交代的才算）。 */
  private coverOf(state: AutoState, round: AutoRound): number {
    const ids = this.runIdsOf(round);
    const covers = ids.map((id) => this.host.coverage?.(state.config.repo, state.session, id) ?? null);
    if (covers.length === 1) return Math.max(0, Number(covers[0]?.notReported ?? 0));
    const [a, b] = covers;
    // 交集：两家都有 missing 名单时，才算「这个文件没人评」。名单拿不到就退回取大者（宁可多等一轮）。
    if (a?.missing && b?.missing) {
      const other = new Set(b.missing);
      return a.missing.filter((p) => other.has(p)).length;
    }
    return Math.max(0, Number(a?.notReported ?? 0), Number(b?.notReported ?? 0));
  }

  /** 取消这一轮的 run（两家都在时两条一起取消）。 */
  private cancelRound(state: AutoState, round: AutoRound): void {
    for (const id of this.runIdsOf(round)) {
      this.host.cancel(state.config.repo, state.session, id);
    }
  }

  /**
   * 前几轮判过的（D476）：只用**有回执**的轮次 —— 回执里才有「误报 / 不值得改 + 为什么」。
   *
   * 只带「已经判过」的：修复轮本身改了什么，后面那轮的 diff 里看得到，不必再写一遍。
   * 意见原文从那一轮的 run 里按 path + 行号配回来，让下一家看到的是同一条意见，而不是干巴巴一句判定。
   */
  private historyFor(state: AutoState): ReviewHistoryItem[] {
    const judged = state.rounds.filter((r) => r.status !== "running" && r.verdicts.length);
    const out: ReviewHistoryItem[] = [];
    // 只带最近三轮：再往前就是上一版代码上的结论，留着只会挤占这次要评的 diff。
    // 从新往旧排：`sanitizeHistory` 超 24 条是从尾部砍，排反了会把刚判完、最该交接的挤掉。
    for (const round of judged.slice(-3).reverse()) {
      const findings = this.findingsFor(state, round);
      for (const v of round.verdicts) {
        const hit =
          findings.find(
            (f) =>
              f.path === v.path &&
              v.line >= Math.min(f.startLine, f.endLine) &&
              v.line <= Math.max(f.startLine, f.endLine) + 1,
          ) ?? findings.find((f) => f.path === v.path);
        out.push({
          path: v.path,
          line: v.line,
          category: hit?.category ?? "",
          content: hit?.content ?? "",
          verdict: v.verdict,
          why: v.why,
          round: round.n,
        });
      }
    }
    return sanitizeHistory(out);
  }

  /** 包一层：同一个会话同一时刻只让一个动作进来。 */
  private act(session: string, state: AutoState, fn: () => boolean): AutoResult {
    this.states.set(session, state);
    let ok = false;
    try {
      ok = fn();
    } catch (err: any) {
      return { ok: false, code: "failed", error: String(err?.message ?? err), state };
    }
    if (!ok) return { ok: false, code: "noop", error: "现在没有可做的", state };
    return { ok: true, code: "", error: "", state };
  }
}
