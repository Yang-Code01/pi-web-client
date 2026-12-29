/**
 * 帧词表：桥与页面之间那条 WebSocket 上跑的全部消息类型，以及其中最要命的 9 个帧的载荷。
 *
 * 契约：**这个文件是叶子** —— 只有类型、字符串常量与**不 import 任何东西的纯函数**（帧构造器、
 * 两侧必须认同一个口径的判据，例如 `#741` 的 `tipTargetOf` / `isRunOutdated`）。`app.ts` 会 import
 * 它，而桥的 `index.ts` 末行会调 `main()`：谁往这里加 import，两侧就有一侧编不过。
 *
 * 用法：两侧那两条大 switch 的**判据**写成 `msg.type as ClientFrameType` /
 * `msg.type as ServerFrameType`，case 标签不在表里当场 TS2678（"not comparable"）。两个方向分开列
 * —— `manage`、`presence` 这种双向同名、含义不同的帧合表会立刻变成假合同；臂里的载荷不逐个收窄
 * （几百处 `as` 只换来帧内字段名检查，而 `msg.foo` 本来就是 `any`）。要收窄哪个帧，就给它一个
 * 接口，再把 Arm 搬进页面的帧表。
 */
/** e2e 用例库的帧（D559）：名字只在 `e2e.` 后面写一遍。名字自带点，模板字面量照样拼得出联合。 */
type E2eName<S extends string> = `e2e.${S}`;
/** 桥 → 页面：列表 / 一条用例 / 存完 / 删完 / 改名完 / 跑起来了 / 被拦 / 记完 / 发布完 / 出错。 */
type E2eServerFrame = E2eName<
  "case" | "deleted" | "error" | "library" | "published" | "ran" | "recorded" | "renamed" | "run.blocked" | "saved"
>;
/** 页面 → 桥：列表 / 读一条 / 存 / 删 / 改组名 / 跑 / 记结果 / 批量发布。 */
type E2eClientFrame = E2eName<"delete" | "group.rename" | "list" | "publish" | "read" | "record" | "run" | "save">;
type NoteName<S extends string> = `notes.${S}`;
type NoteClientFrame = NoteName<"asset.remove" | "delete" | "folder.delete" | "folder.save" | "life" | "list" | "move">;
type NoteClientFrame2 = NoteName<"pin" | "purge" | "save" | "shot" | "shot.remove" | "status" | "tags">;
// ── 下行：桥 → 页面 ─────────────────────────────────────────────────────────────

/** 桥能发给页面的全部帧。与 `bridge/src/index.ts`、`bridge/src/sessions.ts` 的 `emitWs` 对齐。 */
export type ServerFrameType =
  | "approval.add"
  | "approval.remove"
  | "ask.add"
  | "ask.remove"
  | "attendance.reminder"
  | "auth.done"
  | "auth.event"
  | "auth.prompt"
  | "auth.prompt.cancel"
  | "auth.providers"
  | "auth.started"
  | "copilotAccounts.state"
  | "copilotAccounts.usage.result"
  | "copilotAccounts.oauth.started"
  | "copilotAccounts.oauth.done"
  | "copilotAccounts.oauth.start.error"
  | "copilotAccounts.action.result"
  | "customProvider.delete.result"
  | "customProvider.fetchModels.result"
  | "customProvider.get.result"
  | "customProvider.save.result"
  | "bash.delta"
  | "bg.list"
  | "bg.log"
  | "branch.result"
  | "bug.done"
  | "bug.progress"
  | "catalog"
  | "commands"
  | "context.policy"
  | "copilot"
  | "ctxlog"
  | "delete.result"
  | "delta"
  | E2eServerFrame
  | "editor.set"
  | "error"
  | "exec.child.delta"
  | "exec.child.snapshot"
  | "exec.child.unavailable"
  | "ext.changed"
  | "ext.error"
  | "ext.inventory"
  | "ext.op"
  | "ext.store"
  | "ext.ui"
  | "ext.updates"
  | "failures"
  | "failures.reminded"
  | "failures.reviewed"
  | "failures.saved"
  | "filesearch.result"
  | "filesearch.status"
  // GitHub 通道：`github.pr` = 壳看见 `gh pr create` 成功（页面顺手把面板推开）；
  // `github.seen` = 输出里有链接但不是新建（面板开着就刷新一下）。
  | "github.pr"
  | "github.seen"
  // 装 gh / 登录 gh（D428）：status 是只读探测，event 是安装/登录的逐行进度；
  // 设备码只在发起那条连接上出现（由 index.ts 的 send 单播）。
  | "gh.setup.event"
  | "gh.setup.status"
  | "handoff.state"
  | "hello"
  | "history"
  | "import.result"
  | "item.add"
  | "item.remove"
  | "item.replace"
  | "items"
  | "lockext"
  | "mail.confirm"
  | "manage"
  | "market.changed"
  | "market.favorites"
  | "market.git.config"
  | "market.list"
  | "market.op"
  | "market.progress"
  | "market.sources"
  | "mcp.index"
  | "mcp.store"
  | "mkdir.result"
  | "mkfile.result"
  | "models.refresh.result"
  | "need-stepup"
  | "notes"
  | "notes.saved"
  | "notes.shot"
  | "notice"
  | "notify"
  | "passphrase"
  | "passphrase.changed"
  | "passphrase.error"
  | "passphrase.suggest"
  | "permission.applied"
  | "permission.defaults"
  | "pi.status"
  | "pi.update.status"
  | "pi.version"
  | "picli.done"
  | "picli.out"
  | "picli.start"
  | "plan"
  | "preview.open"
  | "purge.result"
  | "queue"
  | "queue.restore"
  | "reminder.toast"
  | "reminders"
  | "restore.result"
  | "review.auto"
  | "review.install.done"
  | "review.install.log"
  | "review.ocr"
  | "review.pinned"
  | "review.prinfo"
  | "review.prs"
  | "review.progress"
  | "review.started"
  | "review.state"
  | "rules"
  | "rules.saved"
  | "runtime.sleepAll"
  | "runtime.stats"
  | "session"
  | "session.gone"
  | "session.state"
  | "sessions.list"
  | "settings"
  | "settings.error"
  | "scratch.shot"
  | "scratch.shot.ask"
  | "scratch.shot.error"
  | "scratch.prompts"
  | "scratch.prompts.error"
  | "share.done"
  | "share.progress"
  | "skill.install.done"
  | "skill.installed"
  | "skill.remove.done"
  | "skill.source"
  | "skill.store"
  | "skill.store.meta"
  | "skills"
  | "stats"
  | "stepup-ok"
  | "subagents.acp"
  | "subagents.acp.error"
  | "subagents.agents"
  | "term.data"
  | "term.error"
  | "term.exit"
  | "term.gone"
  | "term.list"
  | "term.opened"
  | "term.replay"
  | "tool"
  | "trash"
  | "tree"
  | "trust"
  | "tunnel"
  | "ui"
  | "usage"
  | "workflows"
  | "workspaces"
  | "ws.created"
  | "ws.delete.result"
  | "ws.resolved"
  | "ssh.monitor";
// ── 上行：页面 → 桥 ─────────────────────────────────────────────────────────────
/** 页面能发给桥的全部帧。与 `bridge/src/index.ts` 的 `switch (msg.type)` 对齐。 */
export type ClientFrameType =
  | "abort"
  | "abortBash"
  | "answer"
  | "approve"
  | "auth.answer"
  | "auth.cancel"
  | "auth.list"
  | "auth.login"
  | "auth.logout"
  | "copilotAccounts.list"
  | "copilotAccounts.usage"
  | "copilotAccounts.oauth.start"
  | "copilotAccounts.oauth.cancel"
  | "copilotAccounts.oauth.cancelAll"
  | "copilotAccounts.importCurrent"
  | "copilotAccounts.importToken"
  | "copilotAccounts.switch"
  | "copilotAccounts.remove"
  | "customProvider.delete"
  | "customProvider.fetchModels"
  | "customProvider.get"
  | "customProvider.save"
  | "bash"
  | "bg.list"
  | "bg.log"
  | "bug"
  | "claim"
  | "clearQueue"
  | "clone"
  | "close"
  | "commands"
  | "compact"
  | "context.policy.get"
  | "context.policy.set"
  | "create"
  | E2eClientFrame
  | "exec.child.subscribe"
  | "exec.child.unsubscribe"
  | "ext.inventory"
  | "ext.store"
  | "ext.toggle"
  | "ext.updates"
  | "failures.act"
  | "failures.commit"
  | "failures.get"
  | "failures.remind"
  | "failures.review"
  | "failures.undo"
  | "filesearch.pause"
  | "filesearch.query"
  | "filesearch.resume"
  | "filesearch.scan"
  | "filesearch.status"
  | "filesearch.volumes"
  | "fork"
  | "gh.setup.cancel"
  | "gh.setup.install"
  | "gh.setup.login"
  | "gh.setup.status"
  | "handoff.start"
  | "history.before"
  | "import"
  | "lang"
  | "lockext.get"
  | "lockext.set"
  | "mail.confirm.done"
  | "manage"
  | "market.delete"
  | "market.favorites.get"
  | "market.favorites.set"
  | "market.git.config"
  | "market.git.config.set"
  | "market.git.publish"
  | "market.install"
  | "market.list"
  | "market.publish"
  | "market.sources"
  | "market.uninstall"
  | "mcp.bump"
  | "mcp.install"
  | "mcp.store"
  | "mcp.toggle"
  | "mkdir"
  | "mkfile"
  | "models"
  | "models.refresh"
  | NoteClientFrame
  | NoteClientFrame2
  | "notify.set"
  | "open.script"
  | "passphrase.get"
  | "passphrase.set"
  | "passphrase.suggest"
  | "permission.applyDefault"
  | "permission.defaults"
  | "pi.update.check"
  | "picli"
  | "pkg.toggle"
  | "presence"
  | "preview.open.done"
  | "prompt"
  | "workflow.set"
  | "ssh.monitor"
  | "workflows.delete"
  | "workflows.list"
  | "workflows.save"
  | "reload"
  | "reminder.mute"
  | "reminder.read"
  | "reminder.set"
  | "rename"
  | "review.auto.get"
  | "review.auto.handover"
  | "review.auto.start"
  | "review.auto.stop"
  | "review.auto.update"
  | "review.auto.continue"
  | "review.auto.skip"
  | "review.cancel"
  | "review.clean"
  | "review.get"
  | "review.install"
  | "review.mark"
  | "review.pick"
  | "review.pin"
  | "review.prinfo.get"
  | "review.prs.get"
  | "review.run"
  | "rules.delete"
  | "rules.get"
  | "rules.reviewed"
  | "rules.set"
  | "runtime"
  | "runtime.settings"
  | "runtime.sleepAll"
  | "runtime.stats"
  | "scratch.clear"
  | "scratch.open"
  | "scratch.pause"
  | "scratch.resume"
  | "scratch.shot.get"
  | "scratch.shot.set"
  | "scratch.shot.test"
  | "auto.open.get"
  | "auto.open.set"
  | "scratch.prompts.get"
  | "scratch.prompts.add"
  | "scratch.prompts.delete"
  | "scratch.prompts.reset"
  | "setModel"
  | "setPermission"
  | "setThinking"
  | "settings.get"
  | "settings.set"
  | "share"
  | "skill.install"
  | "skill.installed"
  | "skill.remove"
  | "skill.source"
  | "skill.store"
  | "skillUsed"
  | "skills"
  | "stepup"
  | "subagents.acp.get"
  | "subagents.acp.set"
  | "subagents.acp.thinkingFix"
  | "subagents.agents"
  | "subscribe"
  | "term.attach"
  | "term.close"
  | "term.elevate"
  | "term.input"
  | "term.list"
  | "term.open"
  | "term.resize"
  | "tree"
  | "trust.get"
  | "trust.set"
  | "ui.set"
  | "unsubscribe";

// ---------------------------------------------------------------------------
// #651 代码评审：桥与页面共用的形状
//
// 两侧都要认它（桥落盘 / 页面画），所以住在这个叶子里 —— 和在各自文件里各抄一份相比，
// 抄的那份已经在 `OcrStatus.error` 上漂过一次（一边必填、一边可选）。
// ---------------------------------------------------------------------------

import type {
  ReviewCategory,
  ReviewFinding,
  ReviewMark,
  ReviewMode,
  ReviewPick,
  ReviewRunStatus,
  ReviewSeverity,
  ReviewSkip,
} from "./review-types.ts";
export type {
  ReviewCategory,
  ReviewFinding,
  ReviewMark,
  ReviewMode,
  ReviewPick,
  ReviewRunStatus,
  ReviewSeverity,
  ReviewSkip,
};

/** 工具结束帧与工具条目只带结果开头这么多字符；页面按它判断尾部被截掉了没有（#1183）。 */
export const TOOL_RESULT_KEEP = 20_000;

/** 两家同评时并意见（D477）：「同一处」的行号容差。桥端发修复提示词、页面画轮次详细窗共用。 */
export const MERGE_LINES = 2;

/** 一轮里两家的意见并在一次（D477）：先按 key 认，第二家再按「同文件同类别、行号差 ≤ MERGE_LINES」并掉。 */
const SEVERITY_RANK: Record<ReviewSeverity, number> = { critical: 4, high: 3, medium: 2, low: 1 };

/** 同一处只剩一条时留哪个：级别高的那条。主评审在附近报 low、第二家报 high 时，不能因为先到就把高的丢了。 */
const weightOf = (f: ReviewFinding): number => SEVERITY_RANK[f.severity] ?? 0;

/** 「同一处」的判据：两边都定位得到行，同文件同类别、行号差 ≤ MERGE_LINES。行号 0（定位不到）一律不算。 */
function nearSamePlace(a: ReviewFinding, b: ReviewFinding): boolean {
  const la = Number(a.startLine) || 0;
  const lb = Number(b.startLine) || 0;
  if (la <= 0 || lb <= 0) return false;
  return a.path === b.path && a.category === b.category && Math.abs(la - lb) <= MERGE_LINES;
}

/**
 * 把一轮里两家的意见并在一次：先按 key 认，第二家再按「同一处」（`nearSamePlace`）并掉，留级别高的那条。
 *
 * 为什么放在这个叶子文件里：桥端 `findingsFor()` 与页面 `autoRoundRun()` 必须用同一套口径，
 * 各写一份就会漂 —— 页面显示 2 条、实际只修 1 条。
 */
export function mergeTwinFindings(main: readonly ReviewFinding[], twin: readonly ReviewFinding[]): ReviewFinding[] {
  const out: ReviewFinding[] = [];
  const seen = new Set<string>();
  const keyOf = (f: ReviewFinding): string => String(f.key ?? "") || `${f.path}:${f.startLine}`;
  for (const f of main) {
    const k = keyOf(f);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
  }
  for (const f of twin) {
    const k = keyOf(f);
    // 并掉的也记成「见过」：同一个 key 再来一条（换了行号）不能再进结果。
    if (seen.has(k)) continue;
    seen.add(k);
    const at = out.findIndex((x) => nearSamePlace(x, f));
    if (at < 0) {
      out.push(f);
      continue;
    }
    // 同一处只留一条：留严重的那条，否则「附近一条 low」会把第二家的 high 挤掉、整轮误判成干净。
    if (weightOf(f) > weightOf(out[at])) out[at] = f;
  }
  return out;
}

/** 一次评审把文件分成几组、每组跑完没有 —— 详情窗的分段进度全靠它。 */
export interface ReviewGroupPlan {
  /** 从 1 开始。 */
  index: number;
  files: number;
  /** 这一组出了几条意见。 */
  findings: number;
  state: "pending" | "running" | "done" | "failed";
  startedAt: string;
  finishedAt: string;
}

export interface ReviewRun {
  id: string;
  status: ReviewRunStatus;
  startedAt: string;
  finishedAt: string;
  mode: ReviewMode;
  /** 从哪评：`range` 的对照分支、`pr` 的 `origin/<base>`、`commit` 为空。 */
  from: string;
  /** 评到哪：`range` 的目标分支、`pr` 的 `refs/pi-web/pr-N`、`commit` 的 sha、`workspace` 的 HEAD。 */
  to: string;
  mergeBase: string;
  /** `pr` 模式下是哪个 PR（0 = 不是 PR 模式）；三态只跟同一个 PR 比。 */
  pr: number;
  /** PR 的标题与两条分支（「交给 agent」那段话要带上它们）。老记录里没有，按空串处理。 */
  prTitle: string;
  prHead: string;
  prBase: string;
  /** `worktree` 模式评的是哪份本地检出（绝对路径）；老记录里没有，按空串处理。 */
  worktree: string;
  /**
   * 这一条是**自动评审**里的一轮（D462 第 7 条）：面板下面的记录列表不画它，
   * 它只出现在自动评审卡的时间线上；`RUN_KEEP` 也单独算一份预算。
   */
  auto?: boolean;
  /** 这次用的模型（目录里的 id，例如 `cn:glm-5.4`）。 */
  model: string;
  /** 模型属于哪个 provider（老记录里没有这一项，按空串处理）。 */
  provider: string;
  lang: string;
  findings: ReviewFinding[];
  /** 上一次有、这一次没有的那几条（key + path，面板要能说出是哪个文件）。 */
  resolved: string[];
  resolvedPaths: string[];
  skipped: ReviewSkip[];
  reviewedFiles: number;
  totalFiles: number;
  tokens: number;
  error: string;
  errorCode: string;
  /** 这一次的时间线（进度帧走完就没了，所以完成时也落一份进记录）。 */
  log: ReviewLogLine[];
  /** 分组计划（老记录没有；没有就按「一条时间线」展示）。 */
  plan?: ReviewGroupPlan[];
  /**
   * 这一次评到的**那个提交**（#741）：收尾时 `git rev-parse <to>` 的结果。老记录没有。
   *
   * 为什么要单独存：`pr` 模式的 `to` 是 ref 名 `refs/pi-web/pr-N`，下一次评同一个 PR 就把它
   * 挪到新提交上 —— 除了这里，没有第二处还能说出「当时评的是什么」。
   */
  headSha?: string;
  /**
   * `to` 就是 `HEAD` 时，那个 `HEAD` 当时在哪条分支上（#741）。
   *
   * 不记这一项的话，「换个分支」会被当成「有新提交」：`HEAD` 当然指向别处了，可被评的那个
   * 提交并没有变，而「重新评审」读的也是另一份代码。核对时只在**同一条分支**上比（见 D447）。
   * 老记录没有这一项：那边没有 `headSha`，本来就判不了。
   */
  headRef?: string;
}

export interface ReviewLogLine {
  at: number;
  text: string;
  /** 属于第几组（准备阶段的那些没有组号）。 */
  group?: number;
}

/**
 * 这是不是一个完整的提交号（40 位 sha1 / 64 位 sha256）。
 *
 * 桥侧有三处要把「git 输出的那一行」认成提交号（本地 `rev-parse`、`ls-remote` 的每一行、
 * 以及页面收到的 tip）：正则各写一遍，改一处漏一处，就会把带换行 / 多对象的输出当成 sha 用，
 * 直接误报「有新提交」。所以认它只在这里认一次。
 */
export function isCommitSha(value: unknown): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(String(value ?? "").trim());
}

/**
 * 现在这些 ref 各指向哪个提交（#741）：key 是记录里的 `to`，value 是此刻的 sha。
 *
 * 它是「这一眼看到的事实」，不是历史 —— 所以**不放进 `ReviewState`**（那是盘上的形状），
 * 而是作为 `review.state` 帧的兄弟字段发一次。缺某个 key = 核对不了（ref 删了 / 离线 /
 * `ls-remote` 超时 / 没登录），不是「没变」；空串永远不用来表示「不知道」。
 */
export type ReviewTips = Record<string, string>;

/**
 * 这条记录该不该核对 tip、核哪个 ref（#741）：两侧共用 —— 桥靠它决定问哪些，页面靠它决定标不标。
 *
 * 工作区改动（存一次盘就变）与单提交（钉死一个 sha）不参与；失败 / 停止 / 被桥重启打断的
 * 也没有「评到了什么」可言；老记录没记 `headSha` 就判不了。
 * `pr > 0` 表示这个 ref 只在远端（要一次 `ls-remote`），否则本地 `git rev-parse` 就够。
 */
export function tipTargetOf(run: ReviewRun): { ref: string; pr: number } | null {
  if (run?.status !== "done") return null;
  if (run.mode !== "range" && run.mode !== "pr") return null;
  const ref = String(run.to ?? "").trim();
  const sha = String(run.headSha ?? "").trim();
  if (!ref || !sha) return null;
  const pr = run.mode === "pr" ? Number(run.pr) || 0 : 0;
  // `pr` 模式却没有号（老记录 / 坏数据）：`refs/pi-web/pr-0` 什么也指不到，判不了 ——
  // 也不能让它走「本地 ref」那条路，更不该在卡上长出一颗点了没反应的「重新评审」。
  if (run.mode === "pr" && pr <= 0) return null;
  // `range` 却没记对照分支也一样：判得了「过时」也重评不了（「评什么」缺一半，开不了跑）。
  if (run.mode === "range" && !String(run.from ?? "").trim()) return null;
  return { ref, pr };
}

/**
 * 这条记录的「现在的 tip」——**快照比这条记录旧的时候给空串**。
 *
 * `tips` 是某一刻拍的一张快照，`tipsAt` 是那一刻。比这条记录收尾还早的快照不能拿来判：
 * 那之后才跑完的那一轮，记下的 `headSha` 本来就可能比快照新 —— 拿旧快照一比，就成了
 * 「刚跑完就说它过时」，点一下重评等于把同一份代码再评一遍（#743 复审）。
 * 反过来（快照之后才有人推提交）只会漏报，那是安全的那一边。
 */
export function tipForRun(run: ReviewRun, tips: ReviewTips | undefined, tipsAt = 0, tipsBranch = ""): string {
  const target = tipTargetOf(run);
  if (!target) return "";
  const finished = Date.parse(run.finishedAt ?? "") || 0;
  if (tipsAt > 0 && finished > tipsAt) return "";
  // `to` 是 `HEAD` 的记录只能跟**同一条分支**比：`HEAD` 的意思是「现在这条分支的头」，
  // 换到别的分支之后它当然指向别处，那不是「有新提交」，重评读的也是另一份代码。
  // 这条判据必须在**每条记录**上做：tips 按 ref 共享，同一个 `HEAD` 底下可能躺着好几条
  // 别的分支留下来的记录，拿「最新那条当时在哪条分支」去代表它们，就会把那些记录误标。
  if (isHeadTarget(run) && String(run.headRef ?? "").trim() && tipsBranch && String(run.headRef).trim() !== tipsBranch)
    return "";
  return String((tips ?? {})[target.ref] ?? "").trim();
}

/** `to` 是不是那个会随风漂的 `HEAD`（`HEAD` / `head` 都算，盘上是 ocr 回显的原文）。 */
function isHeadTarget(run: ReviewRun): boolean {
  return (
    String(run.to ?? "")
      .trim()
      .toUpperCase() === "HEAD"
  );
}

/**
 * 这条记录是不是已经跟不上代码了（#741）：**判得了的时候**才给 true。
 *
 * 没记 sha、或者 `tips` 里没有这个 ref 的（离线 / 超时 / 没登录 / 老桥 / 快照太旧）=
 * 不知道 = false，不要拿它当「没变」用。
 */
export function isRunOutdated(run: ReviewRun, tips: ReviewTips | undefined, tipsAt = 0, tipsBranch = ""): boolean {
  const tip = tipForRun(run, tips, tipsAt, tipsBranch);
  return Boolean(tip) && tip !== String(run.headSha ?? "").trim();
}

export interface ReviewState {
  repo: string;
  runs: ReviewRun[];
  marks: Record<string, ReviewMark>;

  /**
   * 面板上「评什么」那一格上次选的东西，按会话记住。
   *
   * 以前这五样只活在前端内存里：切到别的会话再切回来、刷新一次页面，PR 号就没了，
   * 「开始评审」按钮跟着变灰，而界面上一个字都不解释（用户就是这么被卡住的）。
   */
  pick?: ReviewPick;
}

export interface ReviewProgress {
  repo: string;
  runId: string;
  status: ReviewRunStatus;
  phase: "preview" | "fetch" | "rules" | "review" | "done";
  totalFiles: number;
  reviewedFiles: number;
  currentFile: string;
  tokens: number;
  startedAt: string;
  error: string;
  errorCode: string;
  /** 现在是第几组 / 一共几组（PR 与分支范围会分组跑）。 */
  group: number;
  groups: number;
  /** 每组跑了多少、跑没跑完。 */
  plan?: ReviewGroupPlan[];
  /** 跑的过程中已经出来的意见（拿不到就等结束那帧）。 */
  findings?: ReviewFinding[];
  /** 时间线：每件事一行，最多留 40 行（面板与详情 dialog 共用）。 */
  log: ReviewLogLine[];
}

export interface ReviewOcrStatus {
  installed: boolean;
  version: string;
  /** delegation 的 `--format json` 要 1.9.0 起。 */
  tooOld: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// 载荷：先给最要命的 9 个帧（审批 / 问卷 / 用量 / 上下文 / 运行状态）
// ---------------------------------------------------------------------------

/** 已经收窄载荷的 9 个帧。剩下的 119 个帧先只收名字，载荷仍是 `any`（见文件头「怎么用它」）。 */
export type TypedServerFrameType =
  | "approval.add"
  | "approval.remove"
  | "ask.add"
  | "ask.remove"
  | "usage"
  | "stats"
  | "copilot"
  | "ctxlog"
  | "pi.status";

/** `usage`：这一轮的 token 用量，页面拿 `output` 算每秒速率。 */
export interface UsageFrame {
  type: "usage";
  sessionId: string;
  usage: { output?: number; [k: string]: unknown } | null;
}

/** `stats`：会话累计的 token / cost / 上下文占用（页面只读这几个字段，其余原样透传）。 */
export interface StatsFrame {
  type: "stats";
  sessionId: string;
  tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number } | null;
  cost?: number | null;
  context?: { tokens?: number; contextWindow?: number; [k: string]: unknown } | null;
  /** `context.policy` 的当前值；`undefined` 表示这一帧没带（页面保留原值）。 */
  policy?: unknown;
}

/** `copilot`：copilot 用量视图。字段与 `bridge/src/copilot-credits.ts` / `web/src/copilot.ts` 的 `CopilotView` 同名，两处对象形状原样过去。 */
export interface CopilotFrame {
  type: "copilot";
  sessionId: string;
  hasCopilot: boolean;
  credits: number | null;
  requests: number;
  lastAt: string | null;
  estimated?: boolean;
  otherCost: number;
  /** 账号额度快照；形状由桥的 `CopilotAccountView` 定，页面自己断言。 */
  account: unknown;
  /** 对账结果；同上。 */
  reconcile: unknown;
}

/** `ctxlog`：上下文面板的行。`full` 表示整份替换（否则按 `seq` 去重后追加）。 */
export interface CtxlogFrame {
  type: "ctxlog";
  sessionId: string;
  full?: boolean;
  total?: number;
  lines?: readonly unknown[];
}

/** `pi.status`：这一帧只说明「跑着没跑」，不看 `session.state`。 */
export interface PiStatusFrame {
  type: "pi.status";
  sessionId: string;
  running: boolean;
}

/** `approval.add`：一个新的工具审批请求。 */
export interface ApprovalAddFrame {
  type: "approval.add";
  sessionId: string;
  approval: unknown;
}

/** `approval.remove`：审批结束了。`decision` 是 `allow` / `deny` / 其它桥自己认的值。 */
export interface ApprovalRemoveFrame {
  type: "approval.remove";
  sessionId: string;
  id: string;
  decision?: unknown;
}

/** `ask.add`：一道新问卷。`ask` 是打码后的那份（`publicAsk`），`tool` 是发起它的工具名。 */
export interface AskAddFrame {
  type: "ask.add";
  sessionId: string;
  ask: unknown;
  tool?: unknown;
}

/** `ask.remove`：问卷结束。`status` 只有两种，页面据此决定要不要留一块「已答但没提交」的残影。 */
export interface AskRemoveFrame {
  type: "ask.remove";
  sessionId: string;
  id: string;
  status: "answered" | "cancelled";
  answers?: unknown;
  reason?: string;
}

/** 桥发给页面、且载荷已经收窄的那 9 帧。页面 `applyFrame()` 吃的就是这一个联合。 */
export type TypedServerFrame =
  | UsageFrame
  | StatsFrame
  | CopilotFrame
  | CtxlogFrame
  | PiStatusFrame
  | ApprovalAddFrame
  | ApprovalRemoveFrame
  | AskAddFrame
  | AskRemoveFrame;

// ---------------------------------------------------------------------------
// 构造器：桥侧只从这里拼帧，别各拼一份
// ---------------------------------------------------------------------------

/**
 * `hello.caps` 里的一条：桥认得这张词表。页面看到它就知道对面不会发自己不认识的新帧；
 * 看不到就按「老桥」处理（新帧相关的 UI 先不显示）。
 */
export const FRAMES_CAP = "frames.v1";

export function usageFrame(sessionId: string, usage: UsageFrame["usage"]): UsageFrame {
  return { type: "usage", sessionId, usage };
}

export function statsFrame(sessionId: string, p: Omit<StatsFrame, "type" | "sessionId">): StatsFrame {
  return { type: "stats", sessionId, ...p };
}

export function copilotFrame(sessionId: string, view: Omit<CopilotFrame, "type" | "sessionId">): CopilotFrame {
  return { ...view, type: "copilot", sessionId };
}

export function ctxlogFrame(
  sessionId: string,
  p: { full: boolean; total: number; lines: readonly unknown[] },
): CtxlogFrame {
  return { type: "ctxlog", sessionId, ...p };
}

export function piStatusFrame(sessionId: string, running: boolean): PiStatusFrame {
  return { type: "pi.status", sessionId, running };
}

export function approvalAddFrame(sessionId: string, approval: unknown): ApprovalAddFrame {
  return { type: "approval.add", sessionId, approval };
}

export function approvalRemoveFrame(sessionId: string, id: string, decision: unknown): ApprovalRemoveFrame {
  return { type: "approval.remove", sessionId, id, decision };
}

export function askAddFrame(sessionId: string, ask: unknown, tool: unknown): AskAddFrame {
  return { type: "ask.add", sessionId, ask, tool };
}

export function askRemoveFrame(
  sessionId: string,
  id: string,
  r: { status: "answered"; answers: unknown } | { status: "cancelled"; reason: unknown },
): AskRemoveFrame {
  return r.status === "answered"
    ? { type: "ask.remove", sessionId, id, status: "answered", answers: r.answers }
    : { type: "ask.remove", sessionId, id, status: "cancelled", reason: String(r.reason ?? "") };
}
