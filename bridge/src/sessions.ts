import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { countRunning } from "./runningcount.ts";
import fs from "node:fs";
import path from "node:path";
import { RpcChild } from "./rpc.ts";
import { brainLink } from "./brainlink.ts";
import {
  displayUserText,
  loadEntries,
  loadEntryImage,
  listSessionFiles,
  normalizeUserText,
  readMeta,
  titleFromUserText,
  typedSkill,
  type SessionEntry,
  type SessionFileMeta,
} from "./sessionfile.ts";
import { skillCompatText } from "./skillcompat.ts";
import { CopilotTally, fetchCopilotAccount, type CopilotAccountView, type CopilotView } from "./copilot-credits.ts";
import {
  approvalAddFrame,
  approvalRemoveFrame,
  askAddFrame,
  askRemoveFrame,
  copilotFrame,
  ctxlogFrame,
  piStatusFrame,
  statsFrame,
  usageFrame,
} from "./frames.ts";
import {
  BASH_KEEP,
  currentBranch,
  customMessageItem,
  entriesToItems,
  skillItemFor,
  summarizeToolArgs,
  withSkillItems,
  type BashItem,
  type Item,
  type ToolItem,
  type UserItem,
} from "./items.ts";
import { fileURLToPath } from "node:url";
import { piModule } from "./pimods.ts";
import { describeLaunch, launchArgs, readLaunch, writeLaunch, type LaunchOptions } from "./launch.ts";
import { lessonFile } from "./lessons.ts";
import { DELIVERY_HINT, PLAN_HINT } from "./delivery.ts";
import { forgetSession } from "./artifacts.ts";
import { clearWorkflowHint, workflowHintFile, writeWorkflowHint } from "./workflowhint.ts";
import { ensureGithubBin } from "./github.ts";
import {
  agentDir,
  ensureDir,
  quarantineStateFile,
  scratchCwd,
  scratchSessionsDir,
  sessionsRoot,
  sessionsRootInfo,
  statePath,
  readJson,
  readJsonChecked,
  writeJson,
} from "./paths.ts";
import { fetchModels, type ModelInfo } from "./pi.ts";
import { Manage } from "./manage.ts";
import { Workspaces, groupId, normalizePath, type PlaceContext, type WsGroup } from "./workspaces.ts";
import { dayKey } from "./wsorder.ts";
import { rankSkills, scanSkillEntries, scanSkills, type SkillEntry, type SkillInfo } from "./skills.ts";
import { matchDialog, parseQuestionnaire, replyFor, type QuestionnaireQuestion } from "./questionnaire.ts";
import { lifecycle, gcTickMs, capProtectMs, type Lifecycle, type LifecycleThresholds } from "./lifecycle.ts";
import { absentFor } from "./presence.ts";
import { sampleMemory } from "./runtime.ts";
import { defaultPermission } from "./permissiondefault.ts";
import { BgRuns, type BgRun, type BgRunView, type BgView } from "./bgruns.ts";
import { BrowserWatch, readEvidence, saveEvidence, type BrowserEvidence } from "./browser-watch.ts";
import { isProtocolWidgetLines } from "./extwidgets.ts";
import { itemsFrame, type SessionHistory } from "./history.ts";
import { planReplayFromEntries, planFromToolResult, type PlanSnapshot } from "./execplan.ts";
import {
  compactionEnabledFrom,
  contextFromSettings,
  parsePercent,
  policyView,
  resolveContext,
  validateContext,
  type ContextError,
  type ContextPolicyView,
  type ContextSettings,
} from "./context-policy.ts";
import { readSettings, trustInfo } from "./pisettings.ts";
import { reviewRunningCount } from "./review.ts";
import { renumberCtxLog } from "./ctxlog-seq.ts";

/**
 * 启动期 get_state 的等待窗口：过了就把 `starting` 翻下去、交出启动期排队的消息（D178），
 * 不让页面一直挂「启动中」。窗口过了 pi 还没答，模型 / 思考档位改由 `syncStateAfterBoot` 继续等。
 * 环境变量只给测试压短用（`bridge/tests/boot-slow-state.mjs`）。
 */
const BOOT_STATE_MS = Number(process.env.PI_WEB_BOOT_STATE_MS) || 30_000;

/**
 * 一条 prompt 等 pi 回执的窗口。pi 收到 prompt 通常几十毫秒就回 `disposition`，等满这么久说明它
 * 已经卡住 —— 这一条有没有排进去、只有 pi 自己知道。环境变量只给测试压短用。
 */
const PROMPT_ACK_MS = Number(process.env.PI_WEB_PROMPT_ACK_MS) || 60_000;

/** 帧写进了管道、却没等到 pi 回执时交给人的那句话。别在这里加上「点重试」—— 命运未卜，重发就是两条。 */
const PROMPT_UNCONFIRMED = "这条消息没等到 pi 确认，说不准排进去了没有：先看右栏的队列，在里面就等着，不在再发一次。";

/** The approval gate ships next to the bridge sources, not inside dist. */
function approvalGatePath(): string {
  return (
    process.env.PI_WEB_GATE ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ext", "approval-gate.ts")
  );
}

/** #224：`open_preview` 只属于网页会话 —— 它做的事就是把文件交给网页的预览面板。 */
function previewToolPath(): string {
  return (
    process.env.PI_WEB_PREVIEW_TOOL ??
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ext", "open-preview.ts")
  );
}

/** #815：term_run 四件套，命令跑在网页终端的 AI 标签里（不开桌面窗口）。只在网页会话里挂。 */
function webTerminalToolPath(): string {
  return (
    process.env.PI_WEB_TERMINAL_TOOL ??
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ext", "web-terminal.ts")
  );
}

/** D208：写入前留原文。和预览工具一样只在网页会话里挂 —— 终端里的 pi 没有这个弹窗。 */
function artifactToolPath(): string {
  return (
    process.env.PI_WEB_ARTIFACT_TOOL ??
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ext", "artifact-snapshot.ts")
  );
}

/** #357：计划收尾核对（`agent_before_settle`），开关在设置里，默认关。 */
function planNudgePath(): string {
  return (
    process.env.PI_WEB_PLAN_NUDGE_EXT ??
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ext", "plan-nudge.ts")
  );
}

/** 提问兜底：正文里提问、没走 `ask_user_question` 就拉回来重问（`agent_before_settle`），默认开。 */
function askNudgePath(): string {
  return (
    process.env.PI_WEB_ASK_NUDGE_EXT ??
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ext", "ask-nudge.ts")
  );
}

/** 邮箱工具（`mail_*`）：和预览工具一样只挂网页会话 —— 终端里的 pi 没有邮箱面板可确认。 */
function mailToolPath(): string {
  return (
    process.env.PI_WEB_MAIL_TOOL ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ext", "mail.ts")
  );
}

/** 工作流合约：每轮把「现在在哪一步」注入系统提示词，并在收尾前做一次软纠偏。 */
function workflowGuardPath(): string {
  return (
    process.env.PI_WEB_WORKFLOW_GUARD ??
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ext", "workflow-guard.ts")
  );
}

/** #384：Context 面板的数据源（`context_with_system`），每次 LLM 调用前把六类组成估算落盘。模板里的
 * `__LOG_DIR__` 占位在 ensureContextLogExt() 里填成真实状态目录，`-e` 指向那个安装副本。 */
function ensureContextLogExt(): string {
  const override = process.env.PI_WEB_CONTEXT_LOG_EXT;
  if (override) return override;
  const template = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ext", "context-log.ts");
  const source = fs.readFileSync(template, "utf8");
  if (!source.includes('"__LOG_DIR__"')) throw new Error("context-log.ts 模板缺少 __LOG_DIR__ 占位");
  const file = statePath("ext", "context-log.ts");
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, source.replace('"__LOG_DIR__"', JSON.stringify(contextLogDir())));
  return file;
}

/** #384：context-log 落盘目录（bridge 状态目录），前端若要直读也会用它。 */
export function contextLogDir(): string {
  return statePath("ctxlog");
}

/**
 * GitHub 壳（#661）：把壳目录插到 pi 子进程 PATH 的最前面。两条兜底都是被评审点出来的：
 *  ① 写壳是**同步写盘**。状态目录不可写 / 磁盘满时它一抱，本该只影响 gh 的故障会连带打挂所有会话
 *     —— 所以写不出来就只 warn，不给 PATH，会话照起。
 *  ② Windows 上 PATH 通常叫 `Path`。env 里再塞一个只有大小写不同的 `PATH`，系统取哪个由环境块
 *     顺序决定 —— 壳目录可能静默不生效，「账号由会话决定」当场退化成机器上的 active 账号。
 *     所以覆盖**已有的那个键名**，不新增一个。
 */
function githubPathEnv(): Record<string, string> {
  let dir: string;
  try {
    dir = ensureGithubBin();
  } catch (err) {
    console.warn(`[github] 壳目录没写出来，这个会话的 gh 会落到机器上的真 gh：${(err as Error)?.message ?? err}`);
    return {};
  }
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  return { [key]: `${dir}${path.delimiter}${process.env[key] ?? ""}` };
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  title: string;
  message: string;
  createdAt: number;
  deadline?: number;
}

/** What an approval was about, short enough to name it in a notice: the command it asked for. */
function summarizeApproval(approval: ApprovalRequest): string {
  const text = approval.message.replace(/\s+/g, " ").trim() || approval.title.trim();
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

// ---------------------------------------------------------------- ask-user
// The `question` / `questionnaire` extensions cannot run in rpc mode (no custom UI there), so the
// child POSTs the whole question to the bridge over loopback HTTP and the bridge holds the request
// open until somebody answers. This is the wire shape that travels both ways.
export interface AskOption {
  value: string;
  label: string;
  description?: string;
}

export interface AskQuestion {
  id: string;
  label?: string;
  prompt: string;
  options: AskOption[];
  allowOther?: boolean;
  /** 多选：答案带 `picks`（1 起的选项序号）和可选的 `text`。 */
  multiSelect?: boolean;
}

export interface AskAnswer {
  id: string;
  value: string;
  label: string;
  wasCustom?: boolean;
  index?: number;
  /** 多选题选中的选项序号（1 起）。 */
  picks?: number[];
  /** 多选题另外写的话。 */
  text?: string;
}

export interface AskRequest {
  id: string;
  sessionId: string;
  sessionName: string;
  questions: AskQuestion[];
  createdAt: number;
  /** Q-033：发问方给的超时（毫秒）。只作参考，卡片不会因此消失。 */
  timeoutMs?: number;
}

export interface AskOutcome {
  answers: AskAnswer[] | null;
  cancelled: boolean;
}

/** pi `get_commands` 回包里我们用到的那几列。 */
type PiCommand = { name: string; description: string; source: string };

/** 推给页面的命令行：技能行额外带「这份 SKILL.md 在不在盘上」（#799）。 */
type CommandRow = PiCommand & { viewable?: boolean };

interface PendingAsk extends AskRequest {
  resolve: (out: AskOutcome) => void;
}

/** D90: one `ask_user_question` call whose dialogs are answered from a single web ask. */
interface OpenQuestionnaire {
  askId: string;
  questions: QuestionnaireQuestion[];
  /** null until the user submits (or cancels) the web ask. */
  outcome: AskOutcome | null;
  /** Questions whose dialog already arrived. */
  taken: Set<string>;
  /** Dialogs that arrived before the answers did. */
  waiting: { uiId: string; req: any; question: QuestionnaireQuestion }[];
}

/** One running pi, as the runtime panel lists it (D120 / #77). */
export interface RuntimeSession {
  id: string;
  name: string;
  running: boolean;
  /** Since the last pi event — the same clock `sleepIdleSessions` reads, in milliseconds. */
  idleMs: number;
  /** Resident bytes, only when the sample was trustworthy and the table listed this pid. */
  bytes?: number;
}

/**
 * `runtime.stats`: who is running, what they cost, and whether that number is real. `totalBytes`
 * is `null` whenever nothing was measured (no running pi) or the reading failed (`unavailable`).
 */
export interface RuntimeStats {
  running: number;
  totalBytes: number | null;
  unavailable: boolean;
  /** Idle longest first. */
  sessions: RuntimeSession[];
  /**
   * The two thresholds in force, so the panel can show them and prove a change took (#78). Read on
   * every call, which is the same read the GC tick does — nothing is cached between ticks.
   * `abortGraceMs` stays inside: it is a test seam, not a number for the page.
   */
  lifecycle: LifecycleThresholds;
}

/** A session 「全部休眠」 had to leave alone (#80 / D120). `why` is a fixed id, not a sentence. */
export interface SleepSkipped {
  id: string;
  name: string;
  why: "running";
}

/**
 * D462：自动评审给生命周期规则的一张通行证。`active` 是「正在被自动评审看着」的会话，
 * `pauseForMemory` 是 2 倍水位那一下（只暂停编排，不取消当前轮）。桥把 AutoRunner 接在这里，
 * 会话管理器因此不必知道评审怎么跑。
 */
export interface AutoReviewLifecycle {
  active(): Set<string>;
  pauseForMemory(): number;
}

export interface SessionState {
  id: string;
  name: string;
  cwd: string;
  file: string | null;
  owned: boolean; // this bridge is the writer
  origin?: "web" | "disk"; // "web" = this bridge created it; "disk" = came from a pi session file
  /**
   * 随手问 (#86): not a session in the user's sense at all — it is hidden from every list, exempt
   * from the idle rule (it has its own longer one), exempt from the memory watermark and exempt from
   * auto-compaction. Its pi writes to its own session dir, so nothing ever scans it in. One flag,
   * read by all four rules, so they cannot drift apart.
   */
  scratch?: boolean;
  /** User-owned pause for 随手问 (#367); unlike ordinary sleep, opening it never wakes pi. */
  paused?: boolean;
  /** True while the pi child is still booting (extensions load there: ~8 s with a big set, D122). */
  starting?: boolean;
  running: boolean;
  /**
   * D162: the last turn finished and nothing has started since. Unlike the old "unread" flag this
   * survives opening the session, another device, a bridge restart and GC; agent_start, prompt(),
   * or the terminal writing the session file again clears it.
   */
  done: boolean;
  model?: string; // provider-scoped model id, e.g. "cn:deepseek-v4.1-flash"
  modelName?: string; // human name from pi, e.g. "Deepseek-V4.1-Flash · x0.11 · 1M"
  /**
   * Which provider serves `model`. 两个 provider 可以卖同一个 id（本机 wb2api 与 wb2_mac 都有一份
   * `cn:glm-5.4`），所以「这个会话用的是谁」离不开它：只给 id 的话，页面按目录里的第一个同 id
   * 还原出来的可能是另一个来源（评审被派到掉线网关上，D454）。取自 pi 的 `get_state.model.provider`。
   */
  provider?: string;
  thinkingLevel?: string;
  updatedAt: number;
  startedAt?: string;
  truncated?: boolean;
  approvals: number;
  asks?: number;
  /** First user message (title-normalized); lets the manager search what a session was about. */
  preview?: string;
  /** Sidebar arrangement (bridge-side state/manage.json), only filled in by list(). */
  pinned?: boolean;
  archived?: boolean;
  /** #484: 这个会话把任务交接给了哪个新会话（旧会话就停在那一刻，不再自动压缩/交接）。 */
  handoffTo?: string;
  /**
   * 工作区（一级分组 = 工程）的组 id，`list()` 与每一条会话帧都填（#72/#94、D355）。
   * 空串 = 没有 cwd，不属于任何工作区。
   */
  ws?: string;
  /** Tool permission mode the approval gate enforces (state/allow/<id>.json `mode`). */
  permission?: PermissionMode;
  /** Another process (the pi terminal) holds the lock, so this one is read-only and undeletable. */
  locked?: boolean;
  /**
   * D170: 派出去的后台子代理还在跑。会话自己的 `running` 已经落回 false —— 这正是要单列一块的原因，
   * 「继续」按钮和左栏徽标都靠它。纯内存态：桥重启就没了（会话文件里查不到 runner 的死活）。
   */
  bg?: BgView | null;
  /**
   * D453: 这个会话此刻在跑几条**评审记录**（0–2，跨仓库共用额度）。评审是 detached worker（D446），
   * 会话自己早就 settle 了，所以徽标不能只靠 `running` / `done` —— 有这一格才能说「评审中」。
   * 0 写 `null`（不是 `undefined`）：`undefined` 过 JSON 会被整条丢掉，页面就永远清不掉徽标。
   * 桥重启后由 `resumeReviewJobs()` 接回，所以它和「完成」一样跨重启可见。
   */
  review?: number | null;
  /** Launch options chosen when the session was created on the web (#28), as one line. */
  launch?: string;
}

export type WorkspaceDeleteReasonCode =
  | "workspace-not-found"
  | "confirmation-list-required"
  | "membership-changed"
  | "sessions-not-trashed"
  | "workspace-not-empty";

export interface RemoveReport {
  removed: string[];
  /** Ids left alone, with the reason the manager shows next to the name. */
  skipped: { id: string; name: string; reason: string }[];
  /** Ids that were running and got released on the way out (the page says so out loud). */
  released: string[];
  /** Ids of those that really landed in the bin; the rest had nothing on disk to keep. */
  binned: string[];
}

/** One deleted session, parked in the bridge's own bin until it is emptied for real. */
export interface TrashItem {
  id: string;
  name: string;
  /** Where the file lived; restore puts it back here. */
  file: string;
  cwd?: string;
  deletedAt: number;
  size: number;
  /** Workspace membership snapshot: restoring this session also restores its former group and order. */
  workspace?: { group: WsGroup; order: number };
}

/** Trash payloads live next to the bridge's state, never in pi's sessions dir. */
function trashPayload(id: string): string {
  return statePath("trash", `${id}.jsonl`);
}

/** rename() answers EXDEV when the agent dir sits on another volume than the bridge state dir. */
function moveFile(src: string, dst: string): void {
  ensureDir(path.dirname(dst));
  try {
    fs.renameSync(src, dst);
  } catch (err: any) {
    if (err?.code !== "EXDEV") throw err;
    fs.copyFileSync(src, dst);
    // A move must not look like a fresh write: D162 compares mtime with the finish mark.
    const st = fs.statSync(src);
    fs.utimesSync(dst, st.atime, st.mtime);
    fs.unlinkSync(src);
  }
}

/** 回收站文件读不出来且没能留档时为真：此时任何 writeTrash 都会拿空表覆盖原文件。 */
let trashBlocked = false;

function readTrash(): TrashItem[] {
  const file = statePath("trash.json");
  const res = readJsonChecked<{ items?: unknown }>(file, {});
  if (!res.ok) {
    const bak = quarantineStateFile(file);
    trashBlocked = !bak;
    console.warn(`trash.json 读失败（${res.error ?? "?"}）${bak ? `，已备份到 ${bak}` : "，备份失败，暂停写入回收站"}`);
    return [];
  }
  const items = Array.isArray(res.value.items) ? (res.value.items as TrashItem[]) : [];
  return items.filter((it) => it && typeof it.id === "string" && typeof it.file === "string");
}

function writeTrash(items: TrashItem[]): void {
  if (trashBlocked) return;
  writeJson(statePath("trash.json"), { items });
}

export type PermissionMode = "readonly" | "strict" | "ask" | "auto";
const PERMISSION_MODES: PermissionMode[] = ["readonly", "strict", "ask", "auto"];
const PERMISSION_LABEL: Record<PermissionMode, string> = {
  readonly: "只读",
  strict: "逐个确认",
  ask: "危险时确认",
  auto: "全自动",
};

export interface ExtUiState {
  status: { key: string; text: string }[];
  widgets: { key: string; lines: string[]; placement: "aboveEditor" | "belowEditor" }[];
  title: string | null;
}

/** Extensions style their text for the terminal; the page only wants the characters. */
export function stripAnsi(text: string): string {
  // CSI sequences, then OSC sequences (terminated by BEL or ST).
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
}

export interface TreeNode {
  /** Entry id of the user message. */
  id: string;
  /** Nearest earlier user message on its path, or null at the root. */
  parent: string | null;
  text: string;
  ts: string | null;
  /** On the branch pi would resume. */
  current: boolean;
}

/** pi's folder name for a cwd under the default sessions dir (session-manager.js getDefaultSessionDirPath). */
/** First line of a session file, parsed (or null). */
export function readHeader(file: string): { type?: string; version?: number; id?: string; cwd?: string } | null {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const line = buf.subarray(0, n).toString("utf8").split("\n")[0];
      const head = JSON.parse(line);
      return head?.type === "session" ? head : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function encodeCwd(cwd: string): string {
  return `--${path
    .resolve(cwd)
    .replace(/^[/\\]/, "")
    .replace(/[/\\:]/g, "-")}--`;
}

export function isPermissionMode(v: unknown): v is PermissionMode {
  return typeof v === "string" && (PERMISSION_MODES as string[]).includes(v);
}

/** Only these fields ever leave the bridge; `resolve` is nobody else's business. */
function publicAsk(ask: PendingAsk): AskRequest {
  return {
    id: ask.id,
    sessionId: ask.sessionId,
    sessionName: ask.sessionName,
    questions: ask.questions,
    createdAt: ask.createdAt,
    ...(ask.timeoutMs ? { timeoutMs: ask.timeoutMs } : {}),
  };
}

const IDLE_EVICT_MS = 10 * 60 * 1000;

/** Test seam for the age threshold; production keeps the established ten-minute eviction age. */
function idleEvictionAgeMs(): number {
  const value = Number(process.env.PI_WEB_GC_IDLE_MS);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : IDLE_EVICT_MS;
}

/** 模型目录的缓存寿命：models.json / 装的扩展很少在一次运行中间变，两段各自记一份。 */
const MODEL_TTL_MS = 10 * 60_000;

/** Rounded-up whole units for the watchdog's notices: the idle threshold in minutes, the abort grace in seconds (D120). */
const minutes = (ms: number): number => Math.max(1, Math.round(ms / 60_000));
const seconds = (ms: number): number => Math.max(1, Math.round(ms / 1000));

function lockPath(id: string): string {
  return statePath("locks", `${id}.lock`);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    // EPERM = the process exists but belongs to someone else; ESRCH = gone.
    return err?.code === "EPERM";
  }
}

function dropLockFile(id: string): void {
  try {
    fs.unlinkSync(lockPath(id));
  } catch {
    /* another process may have cleaned it first */
  }
}

/**
 * A lock only counts while its writer is alive. Dead locks used to hide their sessions
 * from the list forever after a bridge crash, so a stale one is pruned on read.
 */
function readLock(id: string): { pid: number; at: number } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(lockPath(id), "utf8")) as { pid?: number; at?: number };
    const pid = Number(raw?.pid);
    if (!Number.isFinite(pid) || pid <= 0) {
      dropLockFile(id);
      return null;
    }
    if (pid !== process.pid && !pidAlive(pid)) {
      dropLockFile(id);
      return null;
    }
    return { pid, at: Number(raw?.at) || 0 };
  } catch {
    return null;
  }
}

/**
 * #30: a terminal pi that runs the session-lock extension (bridge/ext/session-lock.ts) holds
 * `<locks>/<id>.tty.json` while the session is open there. Dead pids are pruned on read.
 */
export function readTtyLock(id: string): { pid: number } | null {
  const file = statePath("locks", `${id}.tty.json`);
  if (!fs.existsSync(file)) return null;
  try {
    const pid = Number(JSON.parse(fs.readFileSync(file, "utf8"))?.pid);
    if (Number.isFinite(pid) && pid > 0 && pid !== process.pid && pidAlive(pid)) return { pid };
  } catch {
    /* unreadable: treat as stale */
  }
  try {
    fs.unlinkSync(file);
  } catch {
    /* ignore */
  }
  return null;
}

function takeLock(id: string): boolean {
  const existing = readLock(id);
  if (existing && existing.pid !== process.pid) return false;
  ensureDir(path.dirname(lockPath(id)));
  fs.writeFileSync(lockPath(id), JSON.stringify({ pid: process.pid, at: Date.now() }));
  return true;
}

function releaseLock(id: string): void {
  const existing = readLock(id);
  if (existing && existing.pid !== process.pid) return;
  try {
    fs.unlinkSync(lockPath(id));
  } catch {
    /* ignore */
  }
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  // rpc events come in two shapes: a bare content array, or a ToolResult wrapping one. Extension
  // tools use the wrapped form, which used to render as an empty result in the transcript.
  const list = Array.isArray(content)
    ? content
    : Array.isArray((content as any)?.content)
      ? ((content as any).content as unknown[])
      : null;
  if (!list) return "";
  return list
    .map((c: any) => (c?.type === "text" ? String(c.text ?? "") : c?.type === "image" ? "[图片]" : ""))
    .filter(Boolean)
    .join("\n");
}

const WRITE_TOOLS = new Set(["write", "edit", "multiedit", "apply_patch", "create_file", "str_replace"]);
/** Chained / redirected / substituted commands are never remembered (the gate refuses them too). */
const COMPOUND = /[;&|`<>\r\n]|\$\(/;

/**
 * What "本会话允许这类" remembers. A write is pinned to its exact path; a shell command to its
 * leading program (+ subcommand), and only when the command is a single plain command.
 */
/** Same list as bridge/ext/approval-gate.ts SHELL_TOOLS. */
const SHELL_TOOL_NAMES = new Set(["bash", "powershell", "shell", "run_command", "execute", "exec", "terminal"]);

function derivePattern(message: string): string | null {
  const arrow = message.indexOf("→");
  if (arrow < 0) return null;
  const tool = message.slice(0, arrow).trim().toLowerCase();
  const detail = message.slice(arrow + 1).trim();
  if (!detail) return null;
  if (WRITE_TOOLS.has(tool)) return detail;
  // #29: strict mode also asks for tools the gate knows nothing about (MCP, extensions). For those
  // "always" means the tool itself — its arguments are JSON, not a command line with a prefix.
  if (!SHELL_TOOL_NAMES.has(tool)) return `tool:${tool}`;
  if (COMPOUND.test(detail)) return null;
  const tokens = detail.split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const second = tokens[1] ?? "";
  return second && !second.startsWith("-") ? `${tokens[0]} ${second}` : tokens[0];
}

/** Remembered approvals are per session, matching the button's promise. */
function allowFile(id: string): string {
  return statePath("allow", `${id}.json`);
}

/**
 * D161: the file also says where its mode came from. `from: "default"` means nobody ever chose it
 * by hand — that is the only kind of session 「应用到现有会话」 may rewrite later.
 */
interface PermissionFile {
  mode: PermissionMode;
  from: "default" | null;
}

function readPermissionFile(id: string): PermissionFile | null {
  if (!id) return null;
  const file = allowFile(id);
  if (!fs.existsSync(file)) return null;
  const data = readJson<{ mode?: unknown; from?: unknown }>(file, {});
  const mode = data?.mode;
  return { mode: isPermissionMode(mode) ? mode : "ask", from: data?.from === "default" ? "default" : null };
}

/** Cwds compare the way the platform does: case-insensitive on Windows, trailing separator ignored. */
function normalizeDir(dir: string): string {
  if (!dir) return "";
  const abs = path.resolve(dir).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

/** The gate re-reads this file on every tool call, so a change applies to the very next call. */
function readPermission(id: string): PermissionMode {
  return readPermissionFile(id)?.mode ?? "ask";
}

/** `from: "default"` marks a pinned default; a manual pick (no third argument) clears the marker. */
function writePermission(id: string, mode: PermissionMode, from: "default" | null = null): void {
  const file = allowFile(id);
  const data = readJson<Record<string, unknown>>(file, {});
  const next: Record<string, unknown> = { ...(data && typeof data === "object" ? data : {}), mode };
  if (from) next.from = from;
  else delete next.from;
  writeJson(file, next);
}

/**
 * #484: 一个会话自己的上下文阈值覆盖，`{compactPercent, handoffEnabled, handoffPercent}`，
 * 缺键 = 跟随项目/全局。旧的 `budget.json`（一个全局绝对 token 数）已删：100 万的预算在 200K 窗口上
 * 永远等不到，这正是「自动压缩从没生效」的原因。
 */
function contextFile(id: string): string {
  return statePath("context", `${id}.json`);
}

function readContextOverride(id: string): ContextSettings {
  const raw = readJson<{ compactPercent?: unknown; handoffEnabled?: unknown; handoffPercent?: unknown }>(
    contextFile(id),
    {},
  );
  const out: ContextSettings = {};
  const compact = Number(raw?.compactPercent);
  if (Number.isFinite(compact) && compact !== 0) out.autoCompactPercent = Math.round(compact);
  if (typeof raw?.handoffEnabled === "boolean") out.autoHandoffEnabled = raw.handoffEnabled;
  const handoff = Number(raw?.handoffPercent);
  if (Number.isFinite(handoff) && handoff !== 0) out.autoHandoffPercent = Math.round(handoff);
  return out;
}

function writeContextOverride(id: string, settings: ContextSettings): void {
  try {
    writeJson(contextFile(id), {
      compactPercent: settings.autoCompactPercent ?? null,
      handoffEnabled: settings.autoHandoffEnabled ?? null,
      handoffPercent: settings.autoHandoffPercent ?? null,
    });
  } catch {
    /* an unwritable state dir only costs persistence */
  }
}

/** 旧会话 → 接棒会话。侧栏的「已交接」徽标与那条「已交给 …」靠它，桥重启后还在。 */
function handoffFile(): string {
  return statePath("handoff.json");
}

function readHandoffTo(id: string): string | null {
  const raw = readJson<Record<string, unknown>>(handoffFile(), {});
  const value = raw?.[id];
  return typeof value === "string" && value ? value : null;
}

function writeHandoffTo(id: string, to: string): void {
  try {
    const raw = readJson<Record<string, unknown>>(handoffFile(), {});
    raw[id] = to;
    writeJson(handoffFile(), raw);
  } catch {
    /* persistence is a nicety: the in-memory state still carries it */
  }
}

/**
 * #484: 交接文档是唯一允许在只读模式下写的文件。路径写进闸门每次工具调用都会重读的那份 allow
 * 文件里，所以只放行这一个目标，别的写入照旧拦。
 */
function writeHandoffPath(id: string, file: string | null): void {
  try {
    const p = allowFile(id);
    const data = readJson<Record<string, unknown>>(p, {});
    const next: Record<string, unknown> = { ...(data && typeof data === "object" ? data : {}) };
    if (file) next.handoffPath = file;
    else delete next.handoffPath;
    writeJson(p, next);
  } catch {
    /* the gate falls back to plain permissions: the handoff then fails loudly instead of writing anywhere */
  }
}

/**
 * Sidebar names this bridge owns: `{"<sessionId>": {"name": "…", "at": 1699999999999}}`.
 * Only used when the session is not ours to rename through pi (read-only disk session) or as
 * a fallback when the pi process already died — the bridge never appends to a session file.
 */
type NameOverride = { name: string; at: number };

function namesFile(): string {
  return statePath("names.json");
}

let nameOverrides: Record<string, NameOverride> | null = null;

function readNameOverrides(): Record<string, NameOverride> {
  if (nameOverrides) return nameOverrides;
  const raw = readJson<Record<string, { name?: unknown; at?: unknown }>>(namesFile(), {});
  const out: Record<string, NameOverride> = {};
  for (const [id, value] of Object.entries(raw ?? {})) {
    if (typeof value?.name === "string" && value.name.trim()) {
      out[id] = { name: value.name.trim().slice(0, 120), at: Number(value.at) || 0 };
    }
  }
  nameOverrides = out;
  return out;
}

function writeNameOverride(id: string, name: string): void {
  const all: Record<string, NameOverride> = { ...readNameOverrides(), [id]: { name, at: Date.now() } };
  nameOverrides = all;
  try {
    writeJson(namesFile(), all);
  } catch {
    /* an unwritable state dir only costs persistence */
  }
}

/** Drop a deleted session's label so a future session with the same id cannot inherit it. */
export function forgetName(id: string): void {
  const all = { ...readNameOverrides() };
  if (!(id in all)) return;
  delete all[id];
  nameOverrides = all;
  try {
    writeJson(namesFile(), all);
  } catch {
    /* an unwritable state dir only costs persistence */
  }
}

/**
 * D162: 「最后一轮已完成」是会话的状态，不是某个页面的未读 —— 打开、换设备、桥重启、GC 回收
 * 都不该抹掉它；下一轮运行、网页发消息，或终端又把会话文件写长了才清。存成
 * `{"<sessionId>": <finishedAt>}`，与 names.json 同一种「桥自己拥有、写失败只损失持久化」的口径。
 * 存时间戳而不是布尔：以后要在卡片上写「完成于 …」时不用再改文件格式。
 */
function finishedFile(): string {
  return statePath("finished.json");
}

let finishedAt: Record<string, number> | null = null;

function readFinishedMap(): Record<string, number> {
  if (finishedAt) return finishedAt;
  const raw = readJson<Record<string, unknown>>(finishedFile(), {});
  const out: Record<string, number> = {};
  for (const [id, value] of Object.entries(raw ?? {})) {
    const at = Number(value);
    if (id && Number.isFinite(at) && at > 0) out[id] = at;
  }
  finishedAt = out;
  return out;
}

function readFinishedAt(id: string): number | null {
  if (!id) return null;
  return readFinishedMap()[id] ?? null;
}

function writeFinishedAt(id: string, at: number | null): void {
  if (!id) return;
  const all = { ...readFinishedMap() };
  if (at) {
    all[id] = at;
  } else {
    if (!(id in all)) return;
    delete all[id];
  }
  finishedAt = all;
  try {
    writeJson(finishedFile(), all);
  } catch {
    /* an unwritable state dir only costs persistence */
  }
}

/** Drop a deleted session's completion mark so a future id cannot inherit it. */
export function forgetFinished(id: string): void {
  writeFinishedAt(id, null);
}

/** A file's mtime can lag the moment we recorded the finish (or the filesystem rounds it). */
const FINISHED_SKEW_MS = 1000;

/** D162: the session file was written after the finish was recorded — that 完成 is stale. */
function finishedIsStale(finishedAt: number | null, mtime: number | undefined): boolean {
  return Boolean(finishedAt && mtime && mtime > finishedAt + FINISHED_SKEW_MS);
}

/** Newest rename wins: a pi-side session_info newer than our override takes the card back. */
function preferredName(id: string, name: string | null, nameAt: string | null): string | null {
  const override = readNameOverrides()[id];
  if (!override) return name;
  const fileAt = nameAt ? Date.parse(nameAt) : NaN;
  if (Number.isFinite(fileAt) && override.at < fileAt) return name;
  return override.name;
}

/**
 * Sessions this bridge created. The file itself does not say who started it, and the sidebar must
 * tell web sessions from terminal (pi CLI) ones even after a bridge restart.
 */
let webOrigins: Set<string> | null = null;

function readWebOrigins(): Set<string> {
  if (webOrigins) return webOrigins;
  const raw = readJson<unknown>(statePath("web-sessions.json"), []);
  webOrigins = new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  return webOrigins;
}

function setWebOrigin(id: string, on: boolean): void {
  const all = readWebOrigins();
  if (all.has(id) === on) return;
  if (on) all.add(id);
  else all.delete(id);
  try {
    writeJson(statePath("web-sessions.json"), [...all]);
  } catch {
    /* an unwritable state dir only costs persistence */
  }
}

export function forgetOrigin(id: string): void {
  setWebOrigin(id, false);
}

function originOf(id: string): "web" | "disk" {
  return readWebOrigins().has(id) ? "web" : "disk";
}

const DEFAULT_NAME = "新会话";

/**
 * 「新开 / 续接」这一对参数只看文件**真的存在**。pi 对不存在的 `--session <路径>` 不会报错，
 * 它当场 `_setSessionFile` → `newSession()` 造一个新会话，用的是**自己生成的 id**，却仍然写在你
 * 给的那个文件名里。桥的 id 与文件头的 id 从此分叉：换脑后 `ensure()` 按 id 找不到文件，
 * 历史读不出来（items 空、「之前聊的都丢了」）、名字回落成「新会话」、同一份文件在列表里列两次。
 * D20 说的本来就是「已有文件」。
 */
export function sessionOpenArgs(resume: boolean, file: string | null | undefined, id: string): string[] {
  return resume && file && usableSessionFile(file) ? ["--session", file] : ["--session-id", id];
}

/** 这个路径上真的有一份能续的文件：存在且不是空的。空文件 pi 也会当成新会话（换 id、重写头）。 */
function usableSessionFile(file: string): boolean {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}

/** uuidv4 / v7 那个形状（pi 与桥都用这个；终端里自定义的 id 也长这样或与文件头一致）。 */
const SESSION_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 会话文件**名字里**那个 id。pi 只会写成 `<时间戳>_<id>.jsonl`（`SessionManager` 里
 * `${fileTimestamp}_${sessionId}.jsonl`，时间戳只把 `:` / `.` 换成 `-`），而 id 一律是
 * `crypto.randomUUID()` / `uuidv7()` 形的东西 —— 所以「`_` 后面那段看起来像 id」时它没有歧义。
 *
 * 为什么需要它：`--session` 指到一个还不存在的路径时，pi 不报错，它保留那个文件名、自己另生成一个 id
 * 写进去（见 `sessionOpenArgs`）。这种「分叉过的会话」里，**文件名里的 id 才是桥一直用的那个**（
 * 侧栏的 ★ / 改名 / 归档 / 完成标记、产物目录全是按它存的），文件头的 id 只有 pi 知道。
 *
 * 形状不像 id 就不认（例如 `/import` 重名时补 `-1` 的那种文件名）：那种情况下退回文件头的 id，
 * 跟这批改动之前的行为一样，不会把条目挂到一个从没人用过的 id 上。
 */
export function idFromSessionFile(file: string): string | null {
  const base = path.basename(String(file ?? ""));
  const tail = ".jsonl";
  if (!base.endsWith(tail)) return null;
  const cut = base.indexOf("_");
  if (cut <= 0) return null;
  const id = base.slice(cut + 1, -tail.length);
  return SESSION_ID_SHAPE.test(id) ? id : null;
}

/** 随手问 (#86): what it is called, and the only tools it ever gets. Not user-settable — the point
 * of the fixed list is that a write tool cannot be talked into existing. */
const SCRATCH_NAME = "随手问";
/**
 * 读本机文件 + 联网查，仍然不写、不改、不跑命令。
 *
 * 联网那几个由 `pi-web-access` 扩展提供；没装的时候写在这里也无害 —— 实测 pi 对 `--tools`
 * 里不存在的名字只当没写，不会起不来（.scratch/tool-name-probe.mjs 验过）。
 */
const SCRATCH_TOOLS = "read,grep,find,ls,web_search,fetch_content,source_check,get_search_content";
/** 随手问的问题通常一句两句就说完：默认关思考，省 token 也快（按模型能力由 pi 自行 clamp）。 */
const SCRATCH_THINKING = "off";

/**
 * #197 / #200：启动窗口期收下、还没交给 pi 的一条消息。气泡已经落地（`pending: "booting"`），
 * 消息本体留在桥里；失败后原件挪进 `bootFailed`，重试时按原顺序送回队首。
 */
/**
 * `unsure`：这一条发到 pi 了、回执没等到 —— 它可能已经排进队列，也可能没进去。这种条目不进
 * `bootFailed`（重试会双发），而是带着这个记号留在 `bootQueue` 里，让撤回 / 退出 / 读回磁盘都还
 * 认得出它；泵走到它就停，等一个真信号（`resumeBootQueue`）再放下。
 */
type BootEntry = {
  id: string;
  text: string;
  images?: { data: string; mimeType: string }[];
  behavior: "steer" | "followUp";
  unsure?: boolean;
};

/** #200：失败的原因决定那句人话怎么说 —— 界面不出现 exit code 这类内部话术。 */
type BootFailure = "boot" | "stopped" | "refused";

/**
 * 帧已经写进管道、却没等到 pi 的回执：这一条到底排没排进去只有 pi 知道。
 * 和「pi 明确拒收」（`success: false`）必须分开 —— 后者可以安心让人点「重试」，前者一点重发就是两条。
 */
class PromptUnconfirmed extends Error {}

/**
 * #198：交下一条之前等「这一轮真的开始」的上限。等不到就裸发 —— 宁可让 pi 自己开一轮，也不能
 * 让用户盯着一个气泡干等（第一条可能被 `disposition: "handled"` 就地吃掉，压根没有 agent_start）。
 */
const BOOT_RUN_WAIT_MS = 10_000;

/** `session` 帧的载荷：一条会话可画的全部内容（#219 起 `session` 帧里的 `items` 只装末尾一页）。 */
export interface SessionSnapshot {
  state: SessionState;
  items: Item[];
  approvals: ApprovalRequest[];
  asks: AskRequest[];
  /** #484: 三层阈值解析后的样子（不带预算：绝对 token 数已经删了）。 */
  policy: ContextPolicyView | null;
  ext: ExtUiState;
  queue: { steering: string[]; followUp: string[] };
  plan: PlanSnapshot | null;
  /** Copilot 积分：这一帧自带最近一份（见 `copilotView`），订阅 / 换页就不用另等一条 `copilot` 帧。 */
  copilot: CopilotView | null;
}

/** #384：context-log 扩展落盘的一行（见 bridge/ext/context-log.ts）。六类行共用一个 seq：
 *  request（七类组成估算 + 条目快照）/ body（浏览器展开正文）/ usage（provider 用量）/
 *  event（压缩、换模型、注入）/ activity（工具、文件、命令）。这里只负责搬运，字段按 kind 取用，
 *  向前兼容 PR #386 初版的旧行。 */
export interface CtxLine {
  seq: number;
  ts?: number;
  v?: number;
  kind?: string;
  [key: string]: any;
}

/**
 * 会话的 pi 进程关了（让回终端、休眠、重载、删除、桥退出都走 `Session.close`）：发 `closed`（会话 id）。
 * 终端靠它作废这个会话的管理员授权（#816 / D496）。
 */
export const sessionLifecycle = new EventEmitter();

export class Session extends EventEmitter {
  readonly state: SessionState;
  items: Item[] = [];
  plan: PlanSnapshot | null = null;
  /** 技能清单按 cwd 缓存：会话文件变一次就要重放一遍，不能每次再扫一次盘。 */
  private skillScanCache: { cwd: string | null; at: number; list: SkillEntry[] } | null = null;
  rpc: RpcChild | null = null;
  readonly approvals = new Map<string, ApprovalRequest>();
  readonly asks = new Map<string, PendingAsk>();
  /** D90：还没结束的 `ask_user_question` 问卷，按 toolCallId。 */
  private questionnaires = new Map<string, OpenQuestionnaire>();
  /** Handed to the child in PI_WEB_LOOPBACK_TOKEN so only our own pi can call back into the bridge. */
  readonly loopbackToken = crypto.randomUUID();
  /** Set by SessionManager: loopback origin the child posts to (asks, preview opens). */
  loopbackUrl: string | null = null;

  /** #484: 三层阈值由 manager 注入（要读两份 settings.json，Session 自己不碰盘）。 */
  contextPolicyView: (() => Promise<ContextPolicyView>) | null = null;
  /** 最近一次 get_session_stats 的用量与窗口；两者都有才知道自己离哪条线还有多远。 */
  private lastContextTokens: number | null = null;
  /** #484：刚压过、用量又没明显降下来时先冷却，别每轮都压一次同样没用的东西。 */
  private lastCompactAt = 0;
  private lastCompactTokens: number | null = null;
  private lastContextWindow: number | null = null;
  /** #484: 最近一次解析出来的策略；快照帧与 `context.policy.get` 都读它，免得每次都等两份设置。 */
  lastPolicy: ContextPolicyView | null = null;
  /** 交接进行中：别让下一次 stats 再触发一遍。 */
  handoffPending = false;
  /** 上一次自动交接失败的时刻：5 分钟内不再重试，不然每条消息都弹一次同样的错。 */
  private handoffFailedAt = 0;
  /** #384：ctxlog 增量基线（已推给前端的行数；null = 还没推过全量）。 */
  private ctxBaseline: number | null = null;
  /** Copilot 积分：增量扫会话 JSONL 的读书指针 + 它盯的是哪个文件。 */
  private copilotTally: CopilotTally | null = null;
  private copilotFile: string | null = null;
  /**
   * 最近一次推出去的积分视图。`session` 帧要带它 —— 本轮次之前 subscribe（重连 / 切会话 /
   * stepup 重同步）会把前端那份清空，而 `copilot` 帧只在 boot 与轮末发，中间那几分钟面板是空的。
   */
  private copilotView: CopilotView | null = null;
  /** 账号额度的最近一份快照与它的抓取时刻；30 秒内不重复问 GitHub。 */
  private copilotAccount: CopilotAccountView | null = null;
  private copilotAccountAt = 0;
  private copilotAccountInflight = false;
  /** One auto-compaction per turn; the next agent_start re-arms it. */
  private autoCompactUsed = false;
  /** get_commands results, refreshed every couple of minutes. */
  private skillsCache: { at: number; list: SkillInfo[] } | null = null;
  /** D357：启动窗口里给过磁盘清单，等 pi 答得动那一下补推权威版（一次启动只排一份）。 */
  private pendingBootPush: Promise<void> | null = null;

  private lastActivity = Date.now();
  /**
   * #81: when the watchdog aborted this run. Set once the abort is out, so the following ticks only
   * wait out `abortGraceMs` before ending the process; null while no abort is pending.
   */
  private stuckAbortedAt: number | null = null;
  /** One notice per silent run: the tick fires every minute, and none of them would be news. */
  private stuckNoticed = false;
  private tailTimer: NodeJS.Timeout | null = null;
  private tailSig = "";
  /** 上一次读会话文件失败的原因；null = 上次读成功了。同一句错只通知一次。 */
  private readError: string | null = null;
  /** D170：后台子代理。变化只往 `state.bg` 写一小块摘要（see `publishBg`）。 */
  private readonly bgRuns = new BgRuns(() => this.publishBg());
  /** D330：工具在跑时看 pi 子进程底下有没有拉起浏览器 / 连上调试端口。 */
  private readonly browserWatch = new BrowserWatch({
    rootPid: () => (process.env.PI_WEB_BROWSER_WATCH === "0" ? null : this.pid),
    onEvidence: (toolCallId, evidence) => this.noteBrowserEvidence(toolCallId, evidence),
  });

  /**
   * D170: 后台子代理只有两件事会变 —— 又起了一个、结束了一个。折成 `state.bg` 的一小块再广播；
   * 秒数由前端自己滴答，不走桥。
   */
  private publishBg(): void {
    const next = this.bgRuns.view();
    const cur = this.state.bg;
    // 字段会随「只剩刚跑完的」增减，逐个比不如比串形（见 `BgView`：n/since/recent/finishedAt/lastMs）。
    if (JSON.stringify(cur ?? null) === JSON.stringify(next ?? null)) return;
    // touch:false —— 后台跑着不算「这个会话有新动静」，左栏的时间别跟着跳。
    // 显式 `null` 而不是 `undefined`：`undefined` 过 JSON 会被整条丢掉，页面就永远清不掉提示条。
    this.setState({ bg: next ?? null }, { touch: false });
  }

  /** D170 详情：这个会话的后台任务（含刚跑完的）。没接过手的会话返回空。 */
  bgList(): BgRunView[] {
    return this.bgRuns.list();
  }

  /**
   * D453: 评审条数变了（起跑、收尾、取消收尾、换脑接回）—— 折成会话状态的一小格再广播。
   * 与 `publishBg` 同一个口径：`touch:false`（评审在跑不算「这个会话有新动静」），
   * 0 写显式 `null`（`undefined` 过 JSON 会被丢掉，页面的「评审中」就永远清不掉）。
   * 没变就不发帧：ticker 每 500ms 一轮，别让它每秒推两份同样的状态。
   */
  setReviewCount(n: number): void {
    const next = n > 0 ? n : null;
    if ((this.state.review ?? null) === next) return;
    this.setState({ review: next }, { touch: false });
  }

  /** #484: 交接前不再追踪这些子代理（真进程随 abort / 会话关闭走，桥只负责别再统计它们）。 */
  dropBackground(): void {
    this.bgRuns.reset();
    this.publishBg();
  }

  /** 交接时提示「终止了几个」用；只是计数，不阻塞流程。 */
  backgroundRuns(): BgRunView[] {
    return this.bgRuns.list();
  }

  /** Internal child-session subscription data; never send `sessionFile` to the browser. */
  bgChildSession(
    runId: string,
  ): { run: Pick<BgRun, "id" | "toolCallId" | "agent" | "task" | "state">; sessionFile?: string } | undefined {
    const run = this.bgRuns.get(runId);
    if (!run) return undefined;
    const sessionFile = this.bgRuns.childSessionFile(runId);
    return {
      run: { id: run.id, toolCallId: run.toolCallId, agent: run.agent, task: run.task, state: run.state },
      ...(sessionFile ? { sessionFile } : {}),
    };
  }

  /** D170 详情：一个 run 的活动记录尾 + 最终答复（只读临时目录里的痕迹文件）。 */
  bgLog(runId: string, limit?: number): { run?: BgRun; log?: string; out?: string } {
    return this.bgRuns.readLog(runId, limit);
  }
  private draftCounter = 0;
  /** Set while close() is taking pi down on purpose: its exit and shutdown noise are expected. */
  private closing = false;
  private closeQuietly = false;
  /** When our own pi last exited: writes up to then are ours, not a terminal's (see openLive D8). */
  ownExitAt = 0;
  private draftId: string | null = null;
  /**
   * 流式那条 assistant 消息的「开口时间」，message_start 打一次、message_end 沿用。
   * 页面抬头写的是「模型名 · 时间」，实时这条以前压根没有 ts，于是抬头上只剩一个悬空的「 · 」；
   * 重放的历史条目用的是 pi 自己的 `entry.timestamp`（≈ message_start 那一刻），这里对齐它 ——
   * 刷新一次页面时间不许变（D309）。
   */
  private draftTs: string | null = null;
  private userCounter = 0;
  /**
   * 刚发出、pi 还没写进会话文件的用户图片（`user:N` → 原图）。文件里的 `user` 消息是 pi 展开过的
   * 明文版，气泡要能立刻点开看原图，就只能在这儿留一份；只留最近 40 条。
   */
  private promptImages = new Map<string, { data: string; mimeType: string }[]>();
  /**
   * Open while pi is compacting (ours or its own threshold/overflow run). pi throws on any prompt
   * submitted in that window (agent-session.js: "Cannot submit a prompt while compaction is in
   * progress"), so prompt() waits on it instead of bouncing the user's message.
   */
  private compaction: { done: Promise<void>; resolve: () => void } | null = null;

  /**
   * 这一轮是「⚡ 自动复盘」开的（D164 延伸）：复盘本来就在谈失败，D169 的当场叫住再插一嘴就是噪音。
   * 由 `failures.review` 置上、prompt 结束时落下；只影响 `failures.remind` 一个入口。
   */
  reviewing = false;
  /** User items sent while a run was active, i.e. sitting in pi's queue until delivered or cleared. */
  private queuedUser: { id: string; text: string }[] = [];
  /**
   * #197 / D178: 启动窗口期（`starting` 为真）收到的消息。气泡已经落地并广播，消息本身留在这里等
   * pi 起来 —— 只在桥内存里，桥重启就没了（代价见 D178）。就绪时按到达顺序交出去。
   */
  private bootQueue: BootEntry[] = [];
  /**
   * #200：启动期没交出去的那几条，等用户点「重试」。和 `bootQueue` 分开是因为它们不再排队等就绪
   * —— 它们在等一个人来点一下；点下去才回到队首（先拉起 pi，再按原顺序补发）。
   */
  private bootFailed: BootEntry[] = [];
  /**
   * #202 / D183: 启动窗口里敲下的 `!` 命令。bash 走 RPC，pi 没起来就没有通道，所以先排在这里，
   * 就绪后由 `flushBootBash` 逐条跑。已经发出去的 `!` 不随撤回退回（见 D183 的取舍）。
   */
  private bootBash: { itemId: string; command: string; excludeFromContext: boolean }[] = [];
  /** 补发泵一次只跑一条：并发跑会把顺序搅乱，也会把「这一轮开始了吗」的判断搞坏。 */
  private flushingBoot = false;
  /**
   * 泵里有一条「帧发出去了、却没等到回执」时置真：它可能已经排进 pi 的队列，后面几条这时送出去就是
   * 从它前头插队（还可能每一条都烧掉一个回执窗口）。只有真的信号 —— `agent_start`、`agent_settled`、
   * `get_state` 落地、用户点「重试」 —— 才把这个闸放下（`resumeBootQueue`）。
   */
  private bootHold = false;
  /** 启动窗口里的 `!` 同理，一次只跑一条。 */
  private flushingBash = false;
  /** #198：泵挂在等 `agent_start` 的时候放这里，`agent_start` / 进程退出时把它叫醒。 */
  private bootRunWait: { resolve: () => void; timer: NodeJS.Timeout } | null = null;
  /** pi's queue as of the last queue_update, so a page opened mid-run sees it too (#14). */
  private queue: { steering: string[]; followUp: string[] } = { steering: [], followUp: [] };
  /** The `!cmd` running right now; pi streams its output as bash_execution_update (#16). */
  private bashRun: { itemId: string; output: string } | null = null;
  private bashCounter = 0;
  /**
   * What extensions put on screen with ctx.ui.setStatus / setWidget / setTitle. These are
   * fire-and-forget in RPC (no response), so the bridge keeps the latest state for late joiners.
   */
  private extStatus = new Map<string, string>();
  private extWidgets = new Map<string, { lines: string[]; placement: "aboveEditor" | "belowEditor" }>();
  private extTitle: string | null = null;

  private cli: string;

  constructor(cli: string, meta: SessionFileMeta | null, opts: { id?: string; name?: string } = {}) {
    super();
    this.cli = cli;
    const id = opts.id ?? meta?.id ?? "";
    const onDiskName = preferredName(id, meta?.name ?? null, meta?.nameAt ?? null);
    const finished = readFinishedAt(id);
    // D162: 桥停机期间终端续写过这个会话（文件比完成标记新），旧的「完成」已经过期。
    const finishedStale = finishedIsStale(finished, meta?.mtime);
    if (finishedStale) writeFinishedAt(id, null);
    this.state = {
      id,
      name: opts.name ?? onDiskName ?? meta?.firstUserText?.slice(0, 40) ?? DEFAULT_NAME,
      cwd: meta?.cwd ?? process.cwd(),
      file: meta?.file ?? null,
      owned: false,
      origin: id ? originOf(id) : "disk",
      running: false,
      done: Boolean(finished) && !finishedStale,
      // #484：已经交接过的会话，桥重启后也要记得 —— 否则归档的旧会话被点开会重新武装。
      handoffTo: readHandoffTo(id) ?? undefined,
      // D162: 打开一个老会话不是新活动 —— 时间停在文件最后一次真正被写的时刻，
      // 否则列表会在点开的一瞬间从「39分钟前」跳成「刚刚」。
      updatedAt: Math.round(meta?.mtime ?? Date.now()),
      // Creation time is the sidebar's sort key, so a web-born session needs one too.
      startedAt: meta?.startedAt ?? new Date().toISOString(),
      approvals: 0,
      asks: 0,
      permission: readPermission(id),
      ...(meta?.firstUserText ? { preview: meta.firstUserText } : {}),
    };
    const launch = id ? describeLaunch(readLaunch(id)) : "";
    if (launch) this.state.launch = launch;
    if (meta) this.loadFromFile();
  }

  get live(): boolean {
    return Boolean(this.rpc?.alive);
  }

  /** The pi child's pid while it is alive — what the runtime panel samples memory for (D120 §2). */
  get pid(): number | null {
    return this.rpc?.pid ?? null;
  }

  /**
   * D161: pin the default permission the first time the bridge ever looks at this session.
   *
   * 「第一次看见」 is creation, opening, or the startup scan — first one wins, and an existing file
   * is never touched again: a manual pick, or an earlier pin, is a decision already made. The
   * resolved value (project → global → ask) is written with `from: "default"` so 「应用到现有会话」
   * later knows which sessions are still nobody's choice.
   */
  async pinPermission(): Promise<void> {
    const id = this.state.id;
    if (!id) return;
    if (fs.existsSync(allowFile(id))) {
      // Already decided elsewhere: make sure a session built before the file existed agrees with it.
      const file = readPermissionFile(id);
      if (file && file.mode !== this.state.permission) this.applyPermission(file.mode);
      return;
    }
    let mode: PermissionMode = "ask";
    try {
      mode = (await defaultPermission(this.cli, this.state.cwd)).mode;
    } catch {
      /* 读设置失败不该挡住开关会话：退回 ask，下一次开会话再试 */
    }
    writePermission(id, mode, "default");
    this.applyPermission(mode);
  }

  /** D162: 完成过期 —— 新一轮开始，或会话文件被 tail 之外的东西续写。 */
  private clearFinished(): void {
    if (this.state.done) this.setState({ done: false }, { touch: false });
    writeFinishedAt(this.state.id, null);
  }

  applyPermission(mode: PermissionMode): void {
    if (this.state.permission === mode) return;
    this.setState({ permission: mode }, { touch: false });
    this.emitWs({
      type: "notice",
      sessionId: this.state.id,
      text: `权限模式已切换为「${PERMISSION_LABEL[mode]}」，下一次工具调用起生效`,
      level: mode === "auto" ? "warn" : "info",
    });
  }

  private emitWs(payload: any): void {
    this.emit("ws", payload);
  }

  private touch(): void {
    this.lastActivity = Date.now();
    this.state.updatedAt = Date.now();
  }

  private setState(patch: Partial<SessionState>, opts: { touch?: boolean } = {}): void {
    Object.assign(this.state, patch);
    if (opts.touch !== false) this.touch();
    this.emit("state", this.state);
  }

  // ---------------------------------------------------------------- file view
  /**
   * 读盘的结果只有两种：读到了（`true`），或者没读到（`false`，内存里的对话保持原样）。
   * 读失败绝不能写成 `items = []` —— 前端收到一次 `items: []` 就会清屏，而磁盘上的会话好好的，
   * 用户看到的是「对话没了」。第一次读失败没内容可保，也要说一句为什么。
   */
  /** D330：运行时看到了浏览器 —— 记到工具卡上、落盘、推给页面。 */
  private noteBrowserEvidence(toolCallId: string, evidence: BrowserEvidence): void {
    saveEvidence(this.state.id, toolCallId, evidence);
    const at = this.items.findIndex((it) => it.kind === "tool" && it.toolCallId === toolCallId);
    if (at >= 0) this.items[at] = { ...(this.items[at] as ToolItem), browser: evidence };
    this.emitWs({ type: "tool", phase: "browser", sessionId: this.state.id, toolCallId, browser: evidence });
  }

  /** 重读会话文件后，把存过的浏览器证据补回工具卡。 */
  private decorateBrowserEvidence(): void {
    const saved = readEvidence(this.state.id);
    if (!Object.keys(saved).length) return;
    this.items = this.items.map((it) =>
      it.kind === "tool" && saved[it.toolCallId] ? { ...it, browser: saved[it.toolCallId] } : it,
    );
  }

  private loadFromFile(): boolean {
    if (!this.state.file) return true;
    try {
      const res = loadEntries(this.state.file);
      // 回放计划快照供当前计划区与每条 todo 卡片的历史快照共用。
      const planReplay = planReplayFromEntries(res.entries);
      this.plan = planReplay.plan;
      this.items = this.keepUnsentBubbles(
        withSkillItems(
          entriesToItems(res.entries, planReplay.toolResults),
          this.skillsHere(),
          this.state.cwd || undefined,
        ),
      );
      this.decorateBrowserEvidence();
      this.state.truncated = res.truncated;
      this.readError = null;
      return true;
    } catch (err) {
      const reason = (err as Error)?.message ?? String(err);
      // 同一句错只报一次：刷新是 400ms 一次，重试期间不能每 tick 刷一条通知。
      if (reason !== this.readError) {
        this.readError = reason;
        this.notice(`读不到会话文件：${reason}；恢复后会自动重新加载`, "error", {
          code: "session_file_unreadable",
          params: { p1: reason },
        });
      }
      return false;
    }
  }

  refreshFromFile(): void {
    if (!this.state.file || this.live) return;
    try {
      const stat = fs.statSync(this.state.file);
      const sig = `${stat.size}:${Math.round(stat.mtimeMs)}`;
      if (sig === this.tailSig) return;
      // D162: 第一次读盘只是「打开」，不是一次活动 —— updatedAt 取文件自己的 mtime。
      // 之后文件真变了才 touch；终端里继续写也意味着上一轮完成状态过期了。
      const first = !this.tailSig;
      const before = this.items;
      const previousPlan = this.plan;
      // 读失败就不推进 tailSig：下一 tick 拿同一个签名再比一次、再读一次，文件恢复的那一刻自己接上。
      if (!this.loadFromFile()) return;
      if (JSON.stringify(previousPlan) !== JSON.stringify(this.plan)) {
        this.emitWs({ type: "plan", sessionId: this.state.id, plan: this.plan });
      }
      this.tailSig = sig;
      if (first) {
        this.state.updatedAt = Math.round(stat.mtimeMs);
        // D162: a write while we were not tailing (terminal, or the bridge was stopped) expires
        // an older 完成; a file at or before the mark is just the run we already recorded.
        if (finishedIsStale(readFinishedAt(this.state.id), stat.mtimeMs)) this.clearFinished();
      } else {
        this.touch();
        this.clearFinished();
      }
      // Usually the file only grew, so the old transcript is a prefix of the new one. A branch
      // switch in the terminal (/tree, then a new message) replaces part of it: resend everything.
      const prefix = before.length <= this.items.length && before.every((it, i) => it.id === this.items[i].id);
      if (!prefix) {
        // #221: 分支切换换掉的是整条对话 —— 与首帧同一个规矩，只推末尾一页 + `history`。
        this.emitWs({ type: "items", sessionId: this.state.id, ...this.frame() });
      } else {
        // Same ids can still carry new content: a tool card gets its result from a later line.
        for (let i = 0; i < before.length; i++) {
          if (JSON.stringify(before[i]) !== JSON.stringify(this.items[i])) {
            this.emitWs({ type: "item.replace", sessionId: this.state.id, id: before[i].id, item: this.items[i] });
          }
        }
        for (const item of this.items.slice(before.length))
          this.emitWs({ type: "item.add", sessionId: this.state.id, item });
      }
    } catch {
      /* ignore */
    }
  }

  startTail(): void {
    if (this.tailTimer) return;
    this.refreshFromFile();
    this.tailTimer = setInterval(() => this.refreshFromFile(), 400);
  }

  /**
   * #201: 读回磁盘历史会把「还在桥这儿、pi 还没收到」的气泡冲掉 —— 它们本来就不在文件里。
   * 接管一个只读会话时正是这种局面（先是气泡，然后才拉起 pi 重读文件）：不接回来，用户刚打的
   * 那句会凭空消失，而消息其实还排在队列里，一会儿又交出去了。
   *
   * `bootFailed` 里的也算：它们是「没发出去、等重试」的那几条，重试会重新排队 —— 气泡要是先被
   * 读文件冲掉，重试时就找不到东西可标了。
   *
   * 顺序按 `this.items` 里原来的先后，接在历史后面 —— 那也正是它们被发出去的顺序。
   */
  private keepUnsentBubbles(items: Item[]): Item[] {
    if (!this.bootQueue.length && !this.bootFailed.length) return items;
    const unsent = new Set([...this.bootQueue, ...this.bootFailed].map((q) => q.id));
    const have = new Set(items.map((it) => it.id));
    const keep = this.items.filter((it) => unsent.has(it.id) && !have.has(it.id));
    return keep.length ? [...items, ...keep] : items;
  }

  stopTail(): void {
    if (this.tailTimer) clearInterval(this.tailTimer);
    this.tailTimer = null;
    // D162: a resumed tail is not new activity — without this the first read after stop/sleep
    // looks like an external write and would drop 完成.
    this.tailSig = "";
  }

  /** Name learned from the file (e.g. a terminal `/name`); it is not a local edit. */
  adoptName(name: string): void {
    if (name === this.state.name) return;
    this.setState({ name }, { touch: false });
  }

  /**
   * Rename from the sidebar. A live session renames through pi (`set_session_name` appends a
   * `session_info` entry, so the terminal sees it too); a read-only disk session only gets a
   * bridge-side label — appending to a file pi may still be writing is the one thing D31 forbids.
   */
  async rename(raw: string): Promise<void> {
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name) throw new Error("名字不能是空的");
    if (name.length > 120) throw new Error("名字太长了（最多 120 字）");
    writeNameOverride(this.state.id, name);
    this.setState({ name }, { touch: false });
    if (!this.live) return;
    try {
      await this.rpc!.request("set_session_name", { name }, 15000);
    } catch (err: any) {
      this.emitWs({
        type: "notice",
        sessionId: this.state.id,
        text: `pi 没把这个名字写进会话文件：${err?.message ?? err}`,
        level: "warn",
      });
    }
  }

  // ---------------------------------------------------------------- live (RPC)
  /**
   * 把一个 RpcChild 接到这个会话上：事件分流与退出清理。`startLive` 与 `adopt` 共用这一段，
   * 两者的差别只在「进程从哪来」—— 一个是壳里新开的，一个是换脑前就在跑的。
   */
  private wireRpc(rpc: RpcChild, id: string): void {
    rpc.on("event", (ev: any) => this.onPiEvent(ev));
    rpc.on("ui_request", (req: any) => this.onUiRequest(req));
    rpc.on("stderr", () => this.touch());
    rpc.on("log", (line: string) => this.emitWs({ type: "notice", sessionId: id, text: line, level: "warn" }));
    rpc.on("exit", (reason: string) => {
      const closing = this.closing;
      const quiet = this.closeQuietly;
      this.closing = false;
      this.closeQuietly = false;
      this.ownExitAt = Date.now();
      this.state.owned = false;
      // A pi that died while still booting must not leave the page on 「正在启动…」 forever.
      this.setState({ running: false, starting: false });
      // 进程没了，等「这一轮开始」的那条路也断了：先放它下来，它自己会看到 rpc 已死并标红剩下的。
      this.wakeRunStart();
      // #197 / D178: 启动期收下的消息跟着这个进程一起没戏了 —— 气泡标红、给一句人话，不静默吞掉。
      // 命运未卜的那几条也算在这批里：进程都死了，pi 那边的队列跟着没，宁可标红让人决定要不要再发。
      this.bootHold = false;
      const lost = this.bootQueue.splice(0);
      if (lost.length) this.failBoot(lost, closing ? "stopped" : "boot");
      releaseLock(id);
      this.clearApprovals();
      this.clearAsks();
      this.endCompaction();
      // The extensions that drew these live in the process that just ended.
      this.resetExtUi();
      this.setQueue([], []);
      this.bashRun = null;
      // #202 / D183: 排着还没跑的 `!` 也随这个进程作废，否则卡片会一直停在「等待 pi 启动」。
      for (const b of this.bootBash.splice(0)) this.failBash(b.itemId, "pi 进程退出了，这条命令没有跑");
      // A stop the user asked for is not news; only an exit nobody asked for is worth the stderr tail.
      if (closing) {
        if (!quiet)
          this.emitWs({
            type: "notice",
            sessionId: id,
            text: "已停止运行，历史留在磁盘，发消息会自动接管。",
            level: "info",
          });
      } else {
        // #200 AC6 / D183: 退出原因里的 exit code / signal 是给日志看的，界面只留人话。
        console.log(`[exit] ${id} pi 进程退出：${reason}`);
        this.emitWs({
          type: "notice",
          sessionId: id,
          text: "pi 进程意外退出了（可能有别的终端占着这个会话）。历史留在磁盘，发消息会重新接管。",
          level: "warn",
        });
      }
      // A deliberately paused 随手问 has no external writer and keeps its live transcript snapshot.
      // Other closed sessions still tail the file so terminal updates remain visible.
      if (!(this.state.scratch && this.state.paused)) this.startTail();
    });
  }

  /**
   * 换脑后接管一个壳里还在跑的进程（D407）。不发消息、不开新进程：壳里没有这个会话的子进程就
   * 什么都不做 —— 页面上宁可显示「只读预览」，也不能凭空多出第二个写者。
   */
  async adopt(): Promise<boolean> {
    if (this.live) return true;
    const link = brainLink();
    const id = this.state.id;
    if (!link || !id) return false;
    if (!takeLock(id)) return false;
    this.stopTail();
    this.state.owned = true;
    const rpc = new RpcChild({
      cli: this.cli,
      args: [],
      cwd: this.state.cwd,
      sessionId: id,
      link,
      // 只认领壳里现成的那个；没有就失败，不许顺手起一个新的。
      adoptOnly: true,
      logPath: statePath("logs", `${id}.log`),
    });
    this.rpc = rpc;
    this.wireRpc(rpc, id);
    rpc.start();
    // 故意不推 `items`：页面上这一轮的文字在它自己的 DOM 里（owned 一直没翻成 false，它就没重画）。
    // 这里推一份从磁盘读的帧，反而会把正在写的那段顶掉。
    // **running 也要跟着壳走**：不然页面以为这一轮结束了 —— 「思考中」消失、「重讲」亮起来，
    // 再发一句 pi 会回「Agent is already processing」。
    this.setState({ starting: false, running: link.turnActive(id) });
    // attach 是异步的：壳里没有这个会话、attach 超时、连接断了都要等认领落地才知道。
    // 先别报「接管了」—— 等它真的拿到 pid，换脑日志才不会说一套、exit 日志说另一套。
    const claimed = await rpc.whenLinked();
    if ("error" in claimed) {
      // 认领失败时 rpc 的 exit 清理已经把 tail 接回去、锁也放了；这里补一句人能看懂的，
      // 别让页面只剩一句「pi 进程意外退出」——那是给所有退出用的通用文案。
      this.emitWs({
        type: "notice",
        sessionId: id,
        text: `换脑时没能接管这个会话（${claimed.error.message}）。历史还在磁盘上，发消息会重新接管。`,
        level: "warn",
      });
      return false;
    }
    // 换脑只把管道接回来，状态不跟过来：model / thinkingLevel 只在 pi 的 get_state 里。
    // 不问这一次，输入框下的模型 chip 就一直是「模型 · –」，点开面板也认不出当前那个。
    // touch:false —— 接管不是用户动作，别把一排会话的「最近活动」一起顶到左栏最前。
    void rpc
      .request<any>("get_state", {}, BOOT_STATE_MS)
      .then((st) => {
        if (this.rpc === rpc) this.absorbState(st, { touch: false });
      })
      .catch(() => void this.syncStateAfterBoot({ touch: false }));
    return true;
  }

  async startLive(opts: { resume: boolean; cwd?: string; name?: string; ws?: string }): Promise<void> {
    if (this.live) return;
    // A pi we are just spawning counts as activity on this session's clock: the watermark's
    // protection window (#79) starts here, whether or not pi has said anything yet.
    this.touch();
    this.stopTail();
    const id = this.state.id || crypto.randomUUID();
    this.state.id = id;

    if (!takeLock(id)) {
      throw new Error("这个会话正被另一个进程写入（可能是终端里的 pi）。请先退出那边的会话。");
    }
    this.state.owned = true;
    // Provenance, not current writer path: a web-born session stays "web" after it is closed and reclaimed.
    if (!opts.resume) {
      this.state.origin = "web";
      setWebOrigin(id, true);
    }

    const args = ["--mode", "rpc"];
    if (process.env.PI_WEB_NO_EXT === "1") args.push("-ne");
    args.push("-e", approvalGatePath());
    args.push("-e", previewToolPath());
    args.push("-e", webTerminalToolPath());
    args.push("-e", artifactToolPath());
    // #357：计划收尾核对。总是挂上，开不开由它每次自己读全局设置 `web.planNudge`（默认关）。
    args.push("-e", planNudgePath());
    // 提问兜底：正文提问没走表单就续跑一次。开关 `web.askNudge`，默认开。
    args.push("-e", askNudgePath());
    // #384：Context 面板组成数据。每次 LLM 调用前写一行 JSONL（估算），面板读它画六类组成。
    args.push("-e", ensureContextLogExt());
    // 邮箱：读、写、发用户的邮箱。发送前的确认由桥推给正在看这个会话的页面，不走审批弹窗。
    args.push("-e", mailToolPath());
    // 工作流合约：始终挂上；没有 hint 文件时它什么都不做（终端会话 / 没开工作流的网页会话）。
    args.push("-e", workflowGuardPath());
    const cwd = opts.cwd || this.state.cwd || process.cwd();
    // D370: RPC 里 ask 等同 never，网页又弹不了提示 —— 没保存决定的目录会被静默丢掉项目配置。
    // 这里把网页的语义统一成「未决定 = 信任」：只对这类目录补 --approve，显式保存的决定
    // （信任/不信任）和全局 never 都不碰，子进程照旧自己读 trust.json。
    const trust = await trustInfo(this.cli, cwd).catch((err) => {
      // 回退成「不信任」安全，但不能静默：否则新 CLI 改了 trustInfo 形状就会重演 #21 的静默丢配置。
      console.error(`[trust] 读不到 ${cwd} 的信任状态，按未信任处理：`, err);
      return null;
    });
    if (trust && trust.needed && !trust.saved && trust.fallback === "ask") args.push("--approve");
    // #28: the flags chosen at creation, every time this session's pi starts (resume included).
    const launch = readLaunch(id);
    args.push(...launchArgs(launch));
    // D164 延伸：这个工作区的老毛病跟着 spawn 一起进系统提示词（`PI_WEB_LESSONS=0` 可关）。
    // 传文件而不是长文本：用户手填的那段自己就能占 20000 字，命令行塞不下两条这么长的。
    // ws 由调用方（SessionManager）算：它手里才有工作区表，Session 自己不知道 cwd 属于哪个组。
    if (process.env.PI_WEB_LESSONS !== "0" && opts.ws) {
      const lessons = lessonFile(opts.ws);
      if (lessons) args.push("--append-system-prompt", lessons);
    }
    // #226 / D191：告诉模型它跑在网页客户端里，附交付礼仪（`PI_WEB_HINT=0` 可关）。
    // 与上面那段各自追加：pi 的 `--append-system-prompt` 可重复，两个开关互不影响，谁关了都不顶掉另一个。
    // 顺序是「用户手填 → 工作区教训 → 交付提示 → 计划提示」：事实在前、这次会话的规矩在后（离对话最近）。
    if (process.env.PI_WEB_HINT !== "0") args.push("--append-system-prompt", DELIVERY_HINT);
    // #339 / D229：执行面板的计划列表只有 todo 一个数据源，不更新就永远停创建时（`PI_WEB_PLAN_HINT=0` 可关）。
    // 第三个开关，同样不顶掉前两段：谁知道哪个模型听哪句话呢，关一个只关它自己那条。
    if (process.env.PI_WEB_PLAN_HINT !== "0") args.push("--append-system-prompt", PLAN_HINT);
    this.state.launch = describeLaunch(launch) || undefined;
    args.push(...sessionOpenArgs(opts.resume, this.state.file, id));
    // 随手问 (#86): pi writes into its own throwaway session dir, outside the root that every
    // listing scans — that is what makes "no record" a fact rather than a filtered display.
    if (this.state.scratch) args.push("--session-dir", scratchSessionsDir());
    if (opts.name && !opts.resume) args.push("--name", opts.name);
    this.rpc = new RpcChild({
      cli: this.cli,
      args,
      cwd,
      // 有壳：这个 id 用来向壳认领管道（attach / stdin / kill 都带它）。没壳时无副作用。
      sessionId: id,
      link: brainLink(),
      logPath: statePath("logs", `${id}.log`),
      env: {
        PI_WEB_ALLOW_FILE: allowFile(id),
        // #357：plan-nudge 扩展读这份全局设置看开关；桥和子进程对 agentDir 的认定以桥为准。
        PI_WEB_SETTINGS_FILE: path.join(agentDir(), "settings.json"),
        // 工作流页签写的「当前在哪一步」；扩展每轮重读，不靠 prompt 携带。
        PI_WEB_WORKFLOW_FILE: workflowHintFile(id),
        // The ask-user / preview extensions post here instead of opening a dialog (see PLAN-ask.md).
        ...(this.loopbackUrl ? { PI_WEB_LOOPBACK: this.loopbackUrl, PI_WEB_LOOPBACK_TOKEN: this.loopbackToken } : {}),
        // GitHub 通道：PATH 前面插一个只装着 `gh` 壳的目录 —— 模型照旧敲 `gh pr create`，壳去问桥
        // 「这个会话是谁」，于是账号由会话决定，而不是机器上的 active 账号。只影响桥起的 pi 子进程，
        // 用户的登录 shell 里没有这一层。
        ...githubPathEnv(),
      },
    });

    this.wireRpc(this.rpc, id);

    this.rpc.start();

    // 不把调用方（新建会话对话框）卡在 pi 的启动上：带着一整套扩展冷启实测要 8 秒（本机 12 个 npm
    // 扩展 + 5 个本地扩展；机器忙时 15 秒），而那几秒里页面唯一能做的就是盯着「启动中…」。
    // get_state 照旧发，回来之后补上 model / file；`starting` 只是让页面知道「还没好」。
    this.setState({ starting: true }, { touch: false });
    const bootAt = Date.now();
    void this.rpc
      .request<any>("get_state", {}, BOOT_STATE_MS)
      .then((st) => this.absorbState(st))
      .catch(() => {
        // 机器忙时 pi 冷启实测过 137 秒：窗口过了不等于 pi 没了。不接着问，model / thinkingLevel
        // 就永远是空的，输入框下的模型 chip 只剩「模型 · –」。
        void this.syncStateAfterBoot();
      })
      .finally(() => {
        // 这一行是「新会话为什么慢」的唯一可观测出口：桥日志里能直接看到每次冷启花了多久。
        console.log(`[boot] ${id} pi 启动完成 ${Date.now() - bootAt} ms`);
        this.setState({ starting: false }, { touch: false });
        // #197 / D178: 启动窗口期收下的消息在这里交出去（`get_state` 回来了 = 真信号，泵若在闸上就放行）。
        this.resumeBootQueue();
        // #202 / D183: 启动窗口里敲的 `!` 同理，等通道通了再跑。
        this.flushBootBash();
      });
    // A resumed session starts with the transcript pi already wrote to disk.
    if (opts.resume) this.loadFromFile();
    // #221: 唤醒续接同样只推末尾一页，不然休眠一个大会话再叫醒，页面又要等整段。
    this.emitWs({ type: "items", sessionId: id, ...this.frame() });
    void this.refreshStats();
    void this.refreshCopilot();
    void this.emitContextLog(true);
  }

  // ---------------------------------------------------------------- #384 Context 面板数据

  /** #384：context-log 扩展写的 per-session JSONL；不存在 = 面板没有组成数据可画。 */
  contextLogFile(): string | null {
    // 会话 id 由桥分配，扩展落盘时只用它，所以这里拼回同一路径。
    const id = this.state.id;
    if (!/^[0-9a-f-]{6,}$/i.test(id)) return null;
    return path.join(contextLogDir(), id.slice(0, 8), `${id}.ctx.jsonl`);
  }

  /** 读整个组成日志（启动时/面板全量刷新）；坏行跳过，从不抛。 */
  readContextLog(): CtxLine[] {
    const file = this.contextLogFile();
    if (!file) return [];
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      return [];
    }
    const out: CtxLine[] = [];
    for (const line of text.split("\n")) {
      const s = line.trim();
      if (!s) continue;
      try {
        const obj = JSON.parse(s);
        if (
          obj &&
          typeof obj === "object" &&
          typeof obj.seq === "number" &&
          (typeof obj.kind === "string" || obj.cats)
        ) {
          if (!obj.kind && obj.cats) obj.kind = "request"; // PR #386 初版的日志没有 kind
          out.push(obj);
        }
      } catch {
        /* 半行（正在写）下次再收 */
      }
    }
    // 旧扩展每次 session_start 都从 seq 1 重数，同一文件里会撞号；见 ctxlog-seq.ts。
    return renumberCtxLog(out);
  }

  /**
   * #384：把组成日志推给前端（增量）。`full` 时先推全部，供面板初始化。
   * 在 agent_end / agent_settled 后和 stats 一起走，不用 fs.watch —— 写入节奏和请求一致，够了。
   */
  async emitContextLog(full = false): Promise<void> {
    if (!full && this.ctxBaseline === null) return;
    const lines = this.readContextLog();
    const base = this.ctxBaseline ?? 0;
    if (!full && lines.length <= base) return;
    this.ctxBaseline = lines.length;
    this.emitWs(ctxlogFrame(this.state.id, { full, total: lines.length, lines: full ? lines : lines.slice(base) }));
  }

  /** Token/context numbers for the composer HUD and new subscribers; best effort, never throws. */
  async refreshStats(): Promise<void> {
    if (!this.rpc?.alive) return;
    try {
      const stats = await this.rpc.request<any>("get_session_stats", {}, 15000);
      const tokens = stats?.contextUsage?.tokens;
      const window = stats?.contextUsage?.contextWindow;
      this.lastContextTokens = typeof tokens === "number" ? tokens : null;
      this.lastContextWindow = typeof window === "number" && window > 0 ? window : null;
      // #484: the policy read is cached in the manager (1.5 s) — this stays a cheap call.
      const policy = await (this.contextPolicyView?.() ?? Promise.resolve(null));
      if (policy) this.lastPolicy = policy;
      this.emitWs(
        statsFrame(this.state.id, {
          tokens: stats?.tokens ?? null,
          cost: stats?.cost ?? null,
          context: stats?.contextUsage ?? null,
          policy,
        }),
      );
      this.maybeContextAction(policy);
    } catch {
      /* stats are decoration; the chat still works without them */
    }
  }

  /**
   * Copilot 积分：按字节 offset 增量读会话 JSONL（只读，不碰 pi 的 RPC），
   * 把 copilot 请求的 `usage.cost × 100` 加成积分；账号额度另由 `refreshCopilotAccount` 拉。
   * 其它 provider 的会话也走这里，`hasCopilot` 为 false 前端就不显示。
   */
  async refreshCopilot(): Promise<void> {
    const file = this.state.file;
    if (!file) return;
    try {
      if (this.copilotFile !== file || !this.copilotTally) {
        this.copilotTally = new CopilotTally();
        this.copilotFile = file;
        this.copilotView = null;
        this.copilotAccount = null;
        this.copilotAccountAt = 0;
      }
      const view: CopilotView = this.copilotTally.read(file);
      this.emitCopilot(view);
      // 30 秒内不重复问 GitHub（决策 23）；额度是装饰，拉不到就不拉。
      if (view.hasCopilot && Date.now() - this.copilotAccountAt > 30_000) void this.refreshCopilotAccount();
    } catch {
      /* 积分是装饰：读不到就当没有，不要影响对话 */
    }
  }

  /** 拉一份账号额度并合进面板数据。同一时刻只允许一个请求在飞。 */
  private async refreshCopilotAccount(): Promise<void> {
    if (this.copilotAccountInflight) return;
    this.copilotAccountInflight = true;
    try {
      const account = await fetchCopilotAccount();
      if (!account || !this.copilotTally) return;
      this.copilotAccount = account;
      this.copilotAccountAt = Date.now();
      this.emitCopilot(this.copilotTally.acceptAccount(account));
    } catch {
      /* 没凭据 / 断网 / 形状变了：面板显示「—」 */
    } finally {
      this.copilotAccountInflight = false;
    }
  }

  private emitCopilot(view: CopilotView): void {
    // 账号额度是另一次异步抓的，合在这里一次，顺带留一份给 `session` 帧（`snapshot()`）。
    const merged: CopilotView = { ...view, account: view.account ?? this.copilotAccount };
    this.copilotView = merged;
    this.emitWs(copilotFrame(this.state.id, merged));
  }

  /**
   * 启动窗口里 get_state 超时后的补课：同一个 pi 还活着就接着问，直到它答为止。
   * pi 挂了 / 换了（request 不是因超时失败，或 this.rpc 已经不是它）就停，由新的启动流程接手。
   */
  private async syncStateAfterBoot(opts: { touch?: boolean } = {}): Promise<void> {
    const rpc = this.rpc;
    for (let i = 0; i < 10 && rpc && this.rpc === rpc; i++) {
      try {
        const st = await rpc.request<any>("get_state", {}, Math.max(BOOT_STATE_MS, 60_000));
        if (this.rpc === rpc) this.absorbState(st, opts);
        return;
      } catch (err: any) {
        if (!/^timeout after/.test(String(err?.message ?? ""))) return;
      }
    }
  }

  private absorbState(st: any, opts: { touch?: boolean } = {}): void {
    if (!st || typeof st !== "object") return;
    const model = st.model?.id ?? st.modelId ?? st.model ?? undefined;
    if (typeof st.model?.name === "string") this.state.modelName = st.model.name;
    const provider = typeof st.model?.provider === "string" ? st.model.provider : undefined;
    const thinking = st.thinkingLevel ?? st.thinking ?? undefined;
    const file = st.sessionFile ?? st.sessionPath ?? st.file ?? undefined;
    // 分叉过的会话：pi 手里的 id 和我们不一样。至少留一行日志 —— 否则将来它表现为「换脑后
    // 历史全没了」，还得从文件名倒推（#换脑丢失历史）。
    const sid = typeof st.sessionId === "string" ? st.sessionId : "";
    if (sid && this.state.id && sid !== this.state.id) {
      console.log(`[session] ${this.state.id} 的 pi 会话 id 是 ${sid}，按文件名认领这份历史`);
    }
    this.setState(
      {
        model: typeof model === "string" ? model : this.state.model,
        provider: provider ?? this.state.provider,
        thinkingLevel: typeof thinking === "string" ? thinking : this.state.thinkingLevel,
        file: typeof file === "string" ? file : this.state.file,
        cwd: typeof st.cwd === "string" ? st.cwd : this.state.cwd,
      },
      opts,
    );
  }

  private onPiEvent(ev: any): void {
    this.touch();
    switch (ev.type) {
      case "session_start":
      case "session_info_changed": {
        if (typeof ev.sessionFile === "string") {
          this.setState({ file: ev.sessionFile });
          // 文件这一刻才知道；续接的老会话要立刻把历史里的积分读出来，别等第一轮跑完。
          void this.refreshCopilot();
        }
        if (typeof ev.name === "string") this.setState({ name: ev.name });
        break;
      }
      case "agent_start":
        this.setState({ running: true, done: false });
        this.clearFinished();
        this.autoCompactUsed = false;
        // A new run is a new verdict: a previous abort's grace clock must not carry over (#81).
        this.stuckAbortedAt = null;
        this.stuckNoticed = false;
        this.emitWs(piStatusFrame(this.state.id, true));
        // #197 / #200: 这一轮真的开始了，启动期（或失败重试）剩下没交出去的消息现在可以按插话送。
        // #198: 泵可能正挂在等这个信号 —— 先叫醒它（它在等的时候占着 `flushingBoot`）。
        this.wakeRunStart();
        this.resumeBootQueue();
        break;
      case "agent_end":
        // Not the end of the run: retries, overflow recovery, compaction, steering and follow-ups
        // can all carry on after it (docs/rpc.md "Run lifecycle"). Only agent_settled is idle.
        void this.refreshStats();
        void this.refreshCopilot();
        void this.emitContextLog();
        break;
      case "agent_settled": {
        // Whatever was queued has been delivered or cleared by now.
        this.queuedUser = [];
        this.setQueue([], []);
        // #198: 一轮结束还没等到下一轮的开始信号？泵在等的就是「有没有这一轮」，放它走。
        this.wakeRunStart();
        // The run answered its abort (or ended on its own): nothing left for the watchdog to end (#81).
        this.stuckAbortedAt = null;
        this.stuckNoticed = false;
        this.setState({ running: false, done: true });
        // #357：这一轮里别的工具带动了「计划之后又调了几次工具」，工具结束时不推（一轮几十次），
        // 停下来这一刻推一次 —— 页面只在空闲时才拿它判「可能过期」。
        if (this.plan?.sinceUpdate) this.emitWs({ type: "plan", sessionId: this.state.id, plan: this.plan });
        // D162: 完成状态跟着会话走：桥重启、GC 回收、换设备都还能看到，直到下一次运行。
        writeFinishedAt(this.state.id, Date.now());
        this.emitWs(piStatusFrame(this.state.id, false));
        // #200: 泵在「第一条开出的那一轮」里等过 agent_start；这一轮已经结束而队里还有东西（那条
        // 正好没赶上插话），就当下一轮的开头送出去 —— 别让它们等在一条再也不会出现的启动信号上。
        this.resumeBootQueue();
        void this.refreshStats();
        void this.refreshCopilot();
        void this.emitContextLog();
        break;
      }
      case "message_start": {
        if (ev.message?.role === "assistant") {
          this.draftCounter += 1;
          this.draftId = `draft:${this.draftCounter}`;
          this.draftTs = new Date().toISOString();
          const item = {
            id: this.draftId,
            ts: this.draftTs,
            kind: "assistant",
            text: "",
            thinking: "",
            model: ev.message?.model,
          } as any;
          this.emitWs({ type: "item.add", sessionId: this.state.id, item });
        } else if (ev.message?.role === "user" || ev.message?.role === "custom") {
          // D170: runner 的完成通知也可能直接把空闲会话唤醒（不进队列）—— 这一条也要收。
          // `custom` 是扩展 `pi.sendMessage()` 注进来的那条；不一起认，就只剩 queue_update 一条路。
          this.bgRuns.noteText(contentText(ev.message?.content));
        }
        break;
      }
      case "message_update": {
        const stev = ev.assistantMessageEvent;
        if (!this.draftId || !stev) break;
        const type = String(stev.type ?? "");
        if (type === "text_delta" && stev.delta) {
          this.emitWs({
            type: "delta",
            sessionId: this.state.id,
            id: this.draftId,
            field: "text",
            text: String(stev.delta),
          });
        } else if (type === "thinking_delta" && stev.delta) {
          this.emitWs({
            type: "delta",
            sessionId: this.state.id,
            id: this.draftId,
            field: "thinking",
            text: String(stev.delta),
          });
        }
        break;
      }
      case "message_end": {
        if (ev.message?.role === "custom") {
          // An extension's pi.sendMessage(): shown like the TUI shows it (display:true only), #31.
          const item = customMessageItem(`custom:${Date.now()}`, new Date().toISOString(), ev.message);
          if (item) {
            this.upsert(item);
            this.emitWs({ type: "item.add", sessionId: this.state.id, item });
          }
          break;
        }
        if (ev.message?.role !== "assistant") break;
        const msg = ev.message;
        let text = "";
        let thinking = "";
        const calls: any[] = [];
        for (const c of Array.isArray(msg.content) ? msg.content : []) {
          if (!c) continue;
          if (c.type === "text") text += String(c.text ?? "");
          else if (c.type === "thinking") thinking += String(c.thinking ?? "");
          else if (c.type === "toolCall") calls.push(c);
        }
        const draft = this.draftId;
        // 这条消息是流式长出来的：时间仍取 message_start 那一下，刷新后和重放的历史对得上。
        const ts = this.draftTs ?? new Date().toISOString();
        const item: Item = {
          id: `live:${this.draftCounter}`,
          ts,
          kind: "assistant",
          text,
          thinking,
          model: msg.model,
          stopReason: msg.stopReason,
          ...(typeof msg.errorMessage === "string" && msg.errorMessage ? { errorMessage: msg.errorMessage } : {}),
        };
        if (draft) {
          this.emitWs({ type: "item.replace", sessionId: this.state.id, id: draft, item });
          this.upsert(item, draft);
        } else {
          this.emitWs({ type: "item.add", sessionId: this.state.id, item });
          this.upsert(item);
        }
        this.draftId = null;
        this.draftTs = null;
        if (msg.usage) {
          this.emitWs(usageFrame(this.state.id, msg.usage));
          // 壳记账：换代之后这些数字还得在（D407）。
          brainLink()?.usage(this.state.id, msg.usage);
        }
        void this.refreshStats();
        // 长任务一轮里可能调几十次工具、跑十几分钟；如果等到 agent_end 才读 JSONL，整轮期间
        // 面板都不会出现 Copilot 积分块（或数字僵在上一轮）。增量读只扫新增字节，开销极小（D339）。
        void this.refreshCopilot();
        for (const call of calls) {
          // D199：模型自己 read 了某个 SKILL.md 就是隐式触发 —— 在它那张 read 卡之前立一张技能卡。
          const card = skillItemFor(
            this.items,
            this.skillsHere(),
            { name: String(call.name ?? ""), args: call.arguments },
            this.state.cwd || undefined,
          );
          if (card) {
            const item: Item = { ...card, id: `live-skill:${String(call.id ?? "")}`, ts: new Date().toISOString() };
            this.emitWs({ type: "item.add", sessionId: this.state.id, item });
            this.upsert(item);
          }
          const tool: ToolItem = {
            id: `live-tool:${call.id}`,
            // 跟这条助手消息同一时刻：重放历史时工具条目也取所在消息的时间，工作流按时间窗归属产物要靠它。
            ts,
            kind: "tool",
            toolCallId: String(call.id ?? ""),
            name: String(call.name ?? "tool"),
            args: call.arguments,
            status: "running",
          };
          this.emitWs({ type: "item.add", sessionId: this.state.id, item: tool });
          this.upsert(tool);
        }
        break;
      }
      case "tool_execution_start": {
        if (ev.toolName === "ask_user_question") this.openQuestionnaire(String(ev.toolCallId ?? ""), ev.args);
        // D187: 前台派活（`async:false`）的 run 不会出现在结果 details 里，卡片得在开始这刻立。
        this.bgRuns.noteToolStart(String(ev.toolName ?? ""), ev.args, String(ev.toolCallId ?? ""));
        this.browserWatch.start(String(ev.toolCallId ?? ""));
        this.emitWs({
          type: "tool",
          phase: "start",
          sessionId: this.state.id,
          toolCallId: ev.toolCallId,
          name: ev.toolName,
          args: ev.args,
          summary: summarizeToolArgs(ev.args),
        });
        break;
      }
      case "tool_execution_update": {
        this.emitWs({
          type: "tool",
          phase: "update",
          sessionId: this.state.id,
          toolCallId: ev.toolCallId,
          partial: contentText(ev.partialResult).slice(0, 8000),
        });
        break;
      }
      case "tool_execution_end": {
        this.closeQuestionnaire(String(ev.toolCallId ?? ""));
        this.browserWatch.end(String(ev.toolCallId ?? ""));
        const at = this.items.findIndex((it) => it.kind === "tool" && it.toolCallId === String(ev.toolCallId));
        const seen = at >= 0 ? (this.items[at] as ToolItem) : undefined;
        const resultDetails = (ev.result as any)?.details;
        this.plan = planFromToolResult(
          this.plan,
          ev.toolName ?? seen?.name,
          resultDetails,
          [...this.items].reverse().find((item) => item.kind === "user")?.id ?? null,
        );
        if (ev.toolName === "todo" || seen?.name === "todo") {
          this.emitWs({ type: "plan", sessionId: this.state.id, plan: this.plan });
        }
        // D170: pi 只在结果里承认一次「有这么个 run」（`details.runId`）。
        // D172: `args` 里是模型写的那份原文（pi-subagents 落盘时把 task 打成 [prompt redacted]）。
        this.bgRuns.noteToolEnd(
          String(ev.toolName ?? ""),
          (ev.result as any)?.details,
          contentText(ev.result),
          seen?.args,
          String(ev.toolCallId ?? ""),
          Boolean(ev.isError),
        );
        {
          if (at >= 0) {
            const prev = this.items[at] as ToolItem;
            const next: ToolItem = {
              ...prev,
              status: ev.isError ? "error" : "ok",
              isError: Boolean(ev.isError),
              result: contentText(ev.result).slice(0, 20000),
              durationMs: ev.durationMs,
              ...(prev.name === "todo" ? { plan: this.plan } : {}),
            };
            this.items[at] = next;
            this.emitWs({ type: "item.replace", sessionId: this.state.id, id: prev.id, item: next });
          }
        }
        this.emitWs({
          type: "tool",
          phase: "end",
          sessionId: this.state.id,
          toolCallId: ev.toolCallId,
          isError: Boolean(ev.isError),
          result: contentText(ev.result).slice(0, 20000),
          durationMs: ev.durationMs,
        });
        break;
      }
      case "queue_update": {
        // D170: 完成通知是 steering，不是普通消息 —— 从这儿把对应的 run 结束掉。
        this.bgRuns.noteText([...(ev.steering ?? []), ...(ev.followUp ?? [])].map(String).join("\n"));
        this.setQueue(ev.steering, ev.followUp);
        break;
      }
      case "bash_execution_update": {
        const run = this.bashRun;
        if (!run || typeof ev.delta !== "string") break;
        run.output = (run.output + ev.delta).slice(-BASH_KEEP);
        this.emitWs({ type: "bash.delta", sessionId: this.state.id, id: run.itemId, text: ev.delta });
        break;
      }
      case "compaction_start":
        this.beginCompaction();
        this.emitWs({ type: "notice", sessionId: this.state.id, text: "开始压缩上下文…", level: "info" });
        break;
      case "compaction_end":
        // A compaction that will be retried is still in progress for prompt()'s purposes.
        if (!ev.willRetry) this.endCompaction();
        if (!ev.aborted && !ev.errorMessage && typeof ev.result?.summary === "string" && ev.result.summary.trim()) {
          // Same card the file view draws for a compaction entry (#31): the summary is what the model now sees.
          const before =
            typeof ev.result.tokensBefore === "number"
              ? `（压缩前约 ${Math.round(ev.result.tokensBefore / 1000)}K token）`
              : "";
          const item: Item = {
            id: `compaction:${Date.now()}`,
            ts: new Date().toISOString(),
            kind: "summary",
            variant: "compaction",
            title: `上下文已压缩${before}`,
            text: ev.result.summary,
          };
          this.upsert(item);
          this.emitWs({ type: "item.add", sessionId: this.state.id, item });
          break;
        }
        this.emitWs({
          type: "notice",
          sessionId: this.state.id,
          text: ev.aborted ? "压缩被中止" : ev.errorMessage ? `压缩失败：${ev.errorMessage}` : "上下文已压缩",
          level: ev.errorMessage ? "error" : "info",
        });
        break;
      case "extension_error":
        // Shutting down mid-turn trips pi's own turn_end boundary; that is noise, not an extension bug.
        if (this.closing) break;
        this.emitWs({ type: "notice", sessionId: this.state.id, text: `扩展错误：${ev.error}`, level: "error" });
        break;
      case "auto_retry_start": {
        const attempt = Number(ev.attempt);
        const max = Number(ev.maxAttempts);
        const delay = Number(ev.delayMs);
        const count = Number.isFinite(attempt) && Number.isFinite(max) && max > 0 ? `（第 ${attempt}/${max} 次）` : "";
        const wait = Number.isFinite(delay) && delay > 0 ? `${Math.round(delay / 1000)} 秒后` : "";
        const why = typeof ev.errorMessage === "string" && ev.errorMessage ? `：${ev.errorMessage.slice(0, 300)}` : "";
        this.emitWs({
          type: "notice",
          sessionId: this.state.id,
          text: `请求失败${why}。${wait}重试${count}…`,
          level: "warn",
        });
        break;
      }
      case "auto_retry_end":
        if (ev.success)
          this.emitWs({ type: "notice", sessionId: this.state.id, text: "重试成功，继续。", level: "info" });
        else
          this.emitWs({
            type: "notice",
            sessionId: this.state.id,
            text: `重试后仍失败${typeof ev.finalError === "string" && ev.finalError ? `：${ev.finalError.slice(0, 500)}` : ""}`,
            level: "error",
          });
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------------- approvals
  private onUiRequest(req: any): void {
    const id = String(req.id ?? "");
    if (!id) return;
    // Fire-and-forget methods: pi does not wait for (or expect) a response to these.
    if (this.onExtUi(req)) return;
    // select / input / editor are questions, not approvals (e.g. ask_user_question's rpc fallback
    // walks its questionnaire with them). They go through the ask drawer and are answered with
    // `{value}`; answering them with `{confirmed}` made pi read every reply as a dismissal.
    if (req.method === "select" || req.method === "input" || req.method === "editor") {
      // Q-033: 记下发问方给的时长（不再采用），下次排查「题目自己消失」时有据可查。
      this.logUiTimeout(String(req.method), req.timeout);
      if (this.fillFromQuestionnaire(id, req)) return;
      this.askViaDialog(id, req);
      return;
    }
    if (req.method === "confirm") {
      const approval: ApprovalRequest = {
        id,
        sessionId: this.state.id,
        title: String(req.title ?? "需要确认"),
        message: String(req.message ?? req.prompt ?? ""),
        createdAt: Date.now(),
        deadline: typeof req.timeout === "number" ? Date.now() + req.timeout : undefined,
      };
      this.approvals.set(id, approval);
      this.state.approvals = this.approvals.size;
      this.emitWs(approvalAddFrame(this.state.id, approval));
      this.emit("approval", approval);
      return;
    }
    // Unsupported dialog (custom UI etc.) — cancel so the agent never hangs.
    this.rpc?.uiRespond({ id, cancelled: true });
  }

  /** Q-032: 把「为什么没发生」写进用户正在看的那段聊天，而不是默默失败。`code` 让界面按语言重写。 */
  notice(
    text: string,
    level: "info" | "warn" | "error" = "info",
    i18n?: { code: string; params?: Record<string, string> },
  ): void {
    this.emitWs({ type: "notice", sessionId: this.state.id, text, level, ...i18n });
  }

  private logUiTimeout(method: string, timeout: unknown): void {
    const ms = typeof timeout === "number" && timeout > 0 ? timeout : null;
    if (ms !== null)
      this.notice(`ui.${method} 请求带了 ${Math.round(ms / 1000)} 秒超时，已忽略（提问不设上限）`, "info");
  }

  /**
   * D90: the whole `ask_user_question` questionnaire goes to the page as one ask the moment the
   * tool starts; the walker's one-question-at-a-time dialogs are then answered from it.
   */
  private openQuestionnaire(toolCallId: string, args: unknown): void {
    if (!toolCallId || this.questionnaires.has(toolCallId)) return;
    const questions = parseQuestionnaire(args);
    if (!questions) return;
    const { id, outcome } = this.ask(
      questions.map(({ key: _key, ...q }) => q),
      "ask_user_question",
    );
    const open: OpenQuestionnaire = { askId: id, questions, outcome: null, taken: new Set(), waiting: [] };
    this.questionnaires.set(toolCallId, open);
    void outcome.then((out) => {
      open.outcome = out;
      for (const w of open.waiting.splice(0)) this.replyFromQuestionnaire(open, w.uiId, w.req, w.question);
    });
  }

  /** The tool is over (answered, cancelled, aborted): an ask still on screen has nobody to answer. */
  private closeQuestionnaire(toolCallId: string): void {
    const open = this.questionnaires.get(toolCallId);
    if (!open) return;
    this.questionnaires.delete(toolCallId);
    if (this.asks.has(open.askId)) this.cancelAsk(open.askId, "提问已结束");
  }

  /** True when the dialog belongs to an open questionnaire and will be answered from it. */
  private fillFromQuestionnaire(uiId: string, req: any): boolean {
    const title = String(req.title ?? req.message ?? req.prompt ?? "");
    for (const open of this.questionnaires.values()) {
      const question = matchDialog(open.questions, title, open.taken);
      if (!question) continue;
      // The walker asks each question once; a second dialog for it (e.g. a reply it did not
      // accept) is asked on its own instead of answered with the same reply again.
      open.taken.add(question.id);
      if (open.outcome) this.replyFromQuestionnaire(open, uiId, req, question);
      else open.waiting.push({ uiId, req, question });
      return true;
    }
    return false;
  }

  private replyFromQuestionnaire(
    open: OpenQuestionnaire,
    uiId: string,
    req: any,
    question: QuestionnaireQuestion,
  ): void {
    const out = open.outcome!;
    if (out.cancelled || !out.answers) {
      this.rpc?.uiRespond({ id: uiId, cancelled: true });
      return;
    }
    const answer = out.answers.find((a) => a.id === question.id);
    const lines = Array.isArray(req.options) ? req.options.map(String) : [];
    const value = answer ? replyFor(question, answer, String(req.method), lines) : null;
    if (value === null) this.askViaDialog(uiId, req);
    else this.rpc?.uiRespond({ id: uiId, value });
  }

  /**
   * Q-033: a question waits forever — `req.timeout` is logged, never obeyed. pi 那边到点会自己
   * 结算（`uiRespond` 变成空操作），所以这里再按它的时长把卡片撤掉只会丢题；晚到的回答由
   * `answerAsk()` 的 no-op 兜住。
   */
  private askViaDialog(uiId: string, req: any): void {
    const options = req.method === "select" && Array.isArray(req.options) ? req.options.map(String) : [];
    const prompt = String(req.title ?? req.message ?? req.prompt ?? "").trim() || "请回答";
    const question: AskQuestion = {
      id: "q1",
      prompt,
      options: options.map((o: string) => ({ value: o, label: o })),
      allowOther: true,
    };
    const { outcome } = this.ask([question], `ui.${req.method}`, req.timeout);
    void outcome.then((out) => {
      const value = out.answers?.[0]?.value;
      if (out.cancelled || typeof value !== "string") this.rpc?.uiRespond({ id: uiId, cancelled: true });
      else this.rpc?.uiRespond({ id: uiId, value });
    });
  }

  answerApproval(id: string, decision: "approve" | "reject" | "cancel" | "always"): void {
    const req = this.approvals.get(id);
    if (!req) return;
    if (decision === "always") {
      const pattern = derivePattern(req.message);
      if (pattern) {
        const file = allowFile(this.state.id);
        const data = readJson<{ patterns: string[] }>(file, { patterns: [] });
        if (!Array.isArray(data.patterns)) data.patterns = [];
        if (!data.patterns.includes(pattern)) {
          data.patterns.push(pattern);
          writeJson(file, data);
        }
        this.emitWs({
          type: "notice",
          sessionId: this.state.id,
          text: `已记住「${pattern}」，本会话内这一类不再问你`,
          level: "info",
        });
      } else {
        this.emitWs({
          type: "notice",
          sessionId: this.state.id,
          text: "这是复合命令，只批准了这一次，不会记住",
          level: "info",
        });
      }
    }
    this.approvals.delete(id);
    this.state.approvals = this.approvals.size;
    if (decision === "approve" || decision === "always") this.rpc?.uiRespond({ id, confirmed: true });
    else if (decision === "reject") this.rpc?.uiRespond({ id, confirmed: false });
    else this.rpc?.uiRespond({ id, cancelled: true });
    this.emitWs(approvalRemoveFrame(this.state.id, id, decision));
    this.emit("approval-resolved", this.state.id, id, decision);
  }

  clearApprovals(): void {
    for (const id of [...this.approvals.keys()]) this.answerApproval(id, "cancel");
  }

  // ------------------------------------------------------------------ asks
  /** Register a question and stay pending until answered, cancelled, or this session dies. No timeout on purpose (Q-033). */
  ask(questions: AskQuestion[], tool: string, timeoutMs?: unknown): { id: string; outcome: Promise<AskOutcome> } {
    const asked = typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : 0;
    const ask: PendingAsk = {
      id: `ask_${crypto.randomUUID().slice(0, 8)}`,
      sessionId: this.state.id,
      sessionName: this.state.name,
      questions,
      createdAt: Date.now(),
      ...(asked ? { timeoutMs: asked } : {}),
      resolve: () => {},
    };
    const pending = new Promise<AskOutcome>((resolve) => {
      ask.resolve = resolve;
    });
    this.asks.set(ask.id, ask);
    this.state.asks = this.asks.size;
    this.emitWs(askAddFrame(this.state.id, publicAsk(ask), tool));
    this.emit("ask", publicAsk(ask), tool);
    return { id: ask.id, outcome: pending };
  }

  answerAsk(id: string, answers: AskAnswer[]): void {
    const ask = this.asks.get(id);
    if (!ask) return;
    const clean: AskAnswer[] = [];
    for (const q of ask.questions) {
      const got = answers.find((a) => a.id === q.id);
      if (!got) continue;
      if (q.multiSelect) {
        const picks = [...new Set((got.picks ?? []).map(Number))]
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= q.options.length)
          .sort((a, b) => a - b);
        const text = q.allowOther === false ? "" : String(got.text ?? "").trim();
        if (!picks.length && !text) continue;
        const label = [...picks.map((n) => q.options[n - 1].label), ...(text ? [text] : [])].join("、");
        clean.push({ id: q.id, value: label, label, picks, ...(text ? { text } : {}) });
        continue;
      }
      // Values must come from the offered options unless the question allowed free text.
      const known = q.options.find((o) => o.value === got.value);
      if (known)
        clean.push({
          id: q.id,
          value: known.value,
          label: known.label,
          wasCustom: false,
          index: q.options.indexOf(known) + 1,
        });
      else if (q.allowOther !== false)
        clean.push({ id: q.id, value: String(got.value), label: String(got.label ?? got.value), wasCustom: true });
    }
    if (clean.length !== ask.questions.length) {
      this.emitWs({ type: "notice", sessionId: this.state.id, text: "答案不完整，仍等你作答", level: "warn" });
      return;
    }
    this.asks.delete(id);
    this.state.asks = this.asks.size;
    this.emitWs(askRemoveFrame(this.state.id, id, { status: "answered", answers: clean }));
    this.emit("ask-resolved", this.state.id, id, "answered");
    ask.resolve({ answers: clean, cancelled: false });
  }

  cancelAsk(id: string, reason = "用户取消"): void {
    const ask = this.asks.get(id);
    if (!ask) return;
    this.asks.delete(id);
    this.state.asks = this.asks.size;
    this.emitWs(askRemoveFrame(this.state.id, id, { status: "cancelled", reason }));
    this.emit("ask-resolved", this.state.id, id, "cancelled");
    ask.resolve({ answers: null, cancelled: true });
  }

  clearAsks(): void {
    this.questionnaires.clear();
    for (const id of [...this.asks.keys()]) this.cancelAsk(id, "这一轮结束了");
  }

  /** 网页工作流页签推进时调用：只写合约文件，下一轮扩展自己读。 */
  setWorkflowHint(hint: unknown): void {
    if (!this.state.id) return;
    writeWorkflowHint(this.state.id, hint);
  }

  // ---------------------------------------------------------------- commands
  /**
   * `clientId` is the id the sending page gave its optimistic bubble: the broadcast carries it so
   * that page adopts the bubble instead of drawing a second one, and every other page draws it.
   */
  async prompt(
    text: string,
    images?: { data: string; mimeType: string }[],
    clientId?: string,
    behavior: "steer" | "followUp" = "steer",
  ): Promise<void> {
    if (!this.rpc?.alive) throw new Error("会话没在运行");
    // D162: 发消息就是开始下一轮 —— 完成徽标在消息发出的这一刻让位，不必等 pi 的 agent_start。
    this.clearFinished();
    // pi throws on a prompt submitted mid-compaction: hold it until the compaction is over.
    if (this.compaction) {
      this.emitWs({
        type: "notice",
        sessionId: this.state.id,
        text: "正在压缩上下文，这条消息会在压缩完成后发出。",
        level: "info",
      });
      await this.compaction.done;
      if (!this.rpc?.alive) throw new Error("会话已经停止，这条消息没有发出");
    }
    // #197 / D178 + #202 / D183: `starting` 或补发泵还没把队列清空时都收 —— 后者表示更早的消息
    // 还在桥里等着交给 pi，新消息必须排到队尾，否则会插到它们前面。
    const booting = this.state.starting === true || this.bootQueue.length > 0;
    const userId = this.landUserPrompt(text, images, clientId, booting);
    // #197 / D178: 启动窗口期到此为止。交给 pi 得等它把扩展加载完（get_state 回来），否则这一句会
    // 撞上一个还没准备好的进程；消息先进桥自己的队列，气泡已经落地（带 `pending: "booting"`）。
    if (booting) {
      this.bootQueue.push({ id: userId, text, images, behavior });
      return;
    }
    // D487: `Call the Skill tool …` 在 pi 里没有这个工具 —— 交给 pi 的那一份在末尾补一句真实的
    // SKILL.md 路径。气泡、队列与撤回都仍用原文（`skillCompatText` 只改出门的那一份）。
    const message: any = { type: "prompt", message: skillCompatText(this.state.cwd ?? null, text) };
    // pi rejects a bare prompt while a run is active; queue it instead. `running` spans
    // agent_start … agent_settled, so retries and overflow recovery count as running too.
    // Like the terminal: Enter steers the current task, Alt+Enter waits until it is done (#14).
    if (this.state.running) message.streamingBehavior = behavior === "followUp" ? "followUp" : "steer";
    if (images?.length) {
      message.images = images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
    }
    if (message.streamingBehavior) this.queuedUser.push({ id: userId, text });
    const res = await this.sendPrompt(message, userId, text, behavior);
    // #198: 它带着插话标记却没进队列 = 那一轮在送出去的瞬间已经结束，pi 单开了新一轮。
    // 这一条就不在队列里了，右栏不能说它还排着。
    if (message.streamingBehavior && res?.disposition !== "queued") this.unqueueUser(userId);
  }

  /**
   * 把一帧 prompt 交给 pi；pi 说「还在跑」时改按插话重发。
   *
   * pi 的 RPC 在 `session.prompt()` 抛错时回的是 `success:false`（rpc-mode.js 把抛错原样变成
   * `success:false` 的 response），桥的 `RpcChild.request` 因此是 **reject**，不是
   * `{ disposition: "handled", error }`。早先的兜底只认后一种，永远轮不到，于是桥的 `running`
   * 一旦落后于 pi（换脑接管、接手别的进程起的一轮、`agent_start` 落在两次连接之间），人只会收到
   * 一句 `Agent is already processing…` 的英文，消息也没排进去。
   */
  private async sendPrompt(
    message: any,
    userId: string,
    text: string,
    behavior: "steer" | "followUp",
    rpc: RpcChild | null = this.rpc,
  ): Promise<any> {
    if (!rpc?.alive) throw new Error("会话没在运行");
    try {
      return await this.promptOnce(rpc, message);
    } catch (err) {
      const said = String((err as Error)?.message ?? err);
      // 帧已经写进管道，pi 却没回执：这条可能已经在它队列里。重发就是两条，所以不在这里重发。
      if (/^timeout after /.test(said)) throw new PromptUnconfirmed(PROMPT_UNCONFIRMED);
      if (!/already processing/i.test(said) || message.streamingBehavior) throw err;
      return await this.retryAsSteer(rpc, message, userId, text, behavior);
    }
  }

  /** 发一帧 prompt、回 pi 给的 `disposition`；pi 在成功响应里夹着的错误照旧按失败抛。 */
  private async promptOnce(rpc: RpcChild, message: any): Promise<any> {
    const res = await rpc.request<any>("prompt", { ...message }, PROMPT_ACK_MS);
    // 防御：要是哪天 pi 改成「就地报错」，也走同一条重发路。
    if (res?.disposition === "handled" && res?.error) throw new Error(String(res.error));
    return res;
  }

  /**
   * pi 说它还在跑：把状态纠正过来，这条按发送时按下的那个键（Enter / Alt+Enter）重发一次。
   */
  private async retryAsSteer(
    rpc: RpcChild,
    message: any,
    userId: string,
    text: string,
    behavior: "steer" | "followUp",
  ): Promise<any> {
    this.setState({ running: true });
    // 重发就是一条插话：先登记，steer 途中进程退出时才会走既有的排队失败路径。
    this.queuedUser.push({ id: userId, text });
    try {
      const retry = await this.promptOnce(rpc, { ...message, streamingBehavior: behavior });
      // 没进 pi 的队列（那一轮在送出的瞬间结束了，pi 单开了一轮）：撤回时别再把它算进去。
      if (retry?.disposition !== "queued") this.unqueueUser(userId);
      return retry;
    } catch (again) {
      const why = String((again as Error)?.message ?? again);
      // 60 秒没等到应答不等于 pi 没收到：帧已经写进管道，steer 可能已经进了它的队列。
      // 这时把人从 queuedUser 里删掉再报「失败」，右栏与撤回都会和 pi 的真实状态对不上。
      if (/^timeout after /.test(why)) throw new PromptUnconfirmed(PROMPT_UNCONFIRMED);
      this.unqueueUser(userId);
      // 极少见：重发时 pi 又说还在跑。别把第二句英文丢给人。
      if (/already processing/i.test(why))
        throw new Error("pi 还在忙这一轮，这条消息没能排进去；等它这一轮结束后再发一次");
      throw again;
    }
  }

  /**
   * 把一枚用户消息落地：upsert + 广播 + 命名，返回它在 items 里的 id。
   *
   * #201: 广播这一步不能藏在 `prompt()` 里 —— 只读会话的第一句得**先于**拉着 pi 的握手出去，
   * 所以「落地」与「交给 pi」拆成两件事。`booting` 决定气泡上带不带待发标记。
   */
  private landUserPrompt(
    text: string,
    images: { data: string; mimeType: string }[] | undefined,
    clientId: string | undefined,
    booting: boolean,
  ): string {
    const userId = `user:${++this.userCounter}`;
    // A `/skill:x` send is marked right away so the bubble does not swap styles when pi's expanded
    // copy lands in the file (~400 ms); the tooltip's path only comes with the file read.
    const typed = typedSkill(text);
    const userItem: Item = {
      id: userId,
      kind: "user",
      text,
      images: (images ?? []).map((i) => ({ mimeType: i.mimeType })),
      ...(typed ? { skill: typed } : {}),
      ...(booting ? { pending: "booting" as const } : {}),
      ts: new Date().toISOString(),
    };
    this.upsert(userItem);
    if (images?.length) {
      this.promptImages.set(userId, images);
      while (this.promptImages.size > 40) {
        const oldest = this.promptImages.keys().next().value;
        if (oldest === undefined) break;
        this.promptImages.delete(oldest);
      }
    }
    // Other pages watching this session (phone + desktop) only learn about the message from here.
    this.emitWs({ type: "item.add", sessionId: this.state.id, item: userItem, ...(clientId ? { clientId } : {}) });
    // A web-born session has no title until it says something; the terminal would show the first
    // message too. Sidebar-only: nothing is appended to the session file.
    if (this.state.name === DEFAULT_NAME || !this.state.preview) {
      const title = titleFromUserText(text);
      if (title) {
        const patch: Partial<SessionState> = {};
        if (!this.state.preview) patch.preview = title;
        if (this.state.name === DEFAULT_NAME) patch.name = title.slice(0, 40);
        this.setState(patch, { touch: false });
      }
    }
    return userId;
  }

  /**
   * 一枚用户消息图片的字节（`itemId` 里第 `index` 张图片）。刚发出的气泡还在内存里（`user:N`，
   * 文件里暂时只有 pi 的明文版），先查那份；老会话的条目 id 则直接流式读文件。
   */
  async imageOf(itemId: string, index: number): Promise<{ mimeType: string; data: Buffer } | null> {
    const own = this.promptImages.get(itemId)?.[index];
    if (own) return { mimeType: own.mimeType, data: Buffer.from(own.data, "base64") };
    if (!this.state.file) return null;
    return loadEntryImage(this.state.file, itemId, index);
  }

  /**
   * #201: 只读会话（磁盘上有、pi 没在跑）里发消息 = 自动接管。调用方接着去 `openLive()`，但气泡
   * 必须**在那之前**就广播出去 —— 拉起 pi、等 get_state 是几秒的事，让刚打的字跟着一起等最难受。
   *
   * 返回气泡的 item id（接管没成时要靠它标红）；会话已经在跑就返回 null，那时调用方照常走
   * `prompt()`（启动窗口由 `prompt()` 自己收）。
   */
  acceptBeforeBoot(
    text: string,
    images: { data: string; mimeType: string }[] | undefined,
    clientId: string | undefined,
    behavior: "steer" | "followUp",
  ): string | null {
    if (this.live) return null;
    const userId = this.landUserPrompt(text, images, clientId, true);
    this.bootQueue.push({ id: userId, text, images, behavior });
    return userId;
  }

  /**
   * #201: `acceptBeforeBoot` 收下的消息没等到 pi —— 接管被拒（终端里的 pi 还开着、会话 20 秒前还在
   * 被写、进程起不来）。从队列里摘掉、把气泡标红，原件挪进 `bootFailed`：和启动期失败的那几条
   * 一样，「重试」会先拉起 pi 再按原顺序补发（#200）。
   *
   * 不在这里补 notice：拒的原因本来就是 WS 那一层抛出来的错、它自己会说一句，这里再说一遍就是同一
   * 件事说两遍。
   */
  failBeforeBoot(id: string): void {
    const at = this.bootQueue.findIndex((q) => q.id === id);
    if (at < 0) return;
    const [entry] = this.bootQueue.splice(at, 1);
    if (!this.bootFailed.some((f) => f.id === entry.id)) this.bootFailed.push(entry);
    this.markUserPending(id, "failed");
  }

  /**
   * #197: `starting` 翻假 = pi 的 get_state 回来了（扩展已经加载完），这时候才把启动期收下的
   * 消息按到达顺序交给它 —— 桥自己排队，所以这一段不必等页面重发。第一条开一轮；后面的等这一轮
   * 真的开始（`agent_start`）再逐条插话，因为 pi 只在正在流式输出时才认 `streamingBehavior`，
   * 塞不进这一轮的自然变成下一轮（合并是尽力而为，见 D178）。
   * #200 的「重试」走同一条泵：失败项回到队首，再跑一遍就是「拉起 pi 后按原顺序补发」。
   */
  private flushBootQueue(): void {
    if (this.flushingBoot || !this.bootQueue.length) return;
    const rpc = this.rpc;
    if (!rpc?.alive) {
      this.failBoot(this.bootQueue.splice(0), "boot");
      return;
    }
    this.flushingBoot = true;
    void this.pumpBootQueue(rpc).finally(() => {
      this.flushingBoot = false;
      // 泵可能在 `agent_start` 刚到、运行态还没翻过来的那一瞬收工；队里还有就再走一遍，
      // 别把消息押在一个已经过去了的信号上。
      // `bootHold` 例外：那条命运未卜的消息可能已经在 pi 的队列里，这里趁 `running` 为真接着送，
      // 后面几条就插到它前面去了 —— 等真的信号（见 `resumeBootQueue`）。
      if (this.state.running && !this.bootHold) this.flushBootQueue();
    });
  }

  /**
   * 真的信号来了：放下 `bootHold` 那道闸，把剩下没交的接着按序送。
   *
   * 命运未卜的那几条这时退出队列：信号说明 pi 动过，它们要么已经在那边的队列里（随后会以
   * `queue_update` / 历史的形式出现），要么根本没送到 —— D488 的取舍是宁可不重发，所以不给重试。
   */
  private resumeBootQueue(): void {
    this.bootHold = false;
    const unsure = this.bootQueue.filter((q) => q.unsure);
    if (unsure.length) {
      this.bootQueue = this.bootQueue.filter((q) => !q.unsure);
      for (const q of unsure) this.markUserPending(q.id, "sent");
    }
    this.flushBootQueue();
  }

  /**
   * 一条一条地交。发完一条就看运行态：还在跑就接着插下一条，没在跑就停下来等 `agent_start`
   * （那才是「这一轮开始了」的信号）。
   */
  private async pumpBootQueue(rpc: RpcChild): Promise<void> {
    while (this.bootQueue.length && rpc === this.rpc && rpc.alive) {
      // 命运未卜的那条压在队首（见下面的 `PromptUnconfirmed`）：后面几条这时送出去就是从它前头插队。
      if (this.bootQueue[0].unsure) return;
      const next = this.bootQueue.shift() as BootEntry;
      const message: any = { type: "prompt", message: skillCompatText(this.state.cwd ?? null, next.text) };
      if (this.state.running) message.streamingBehavior = next.behavior === "followUp" ? "followUp" : "steer";
      if (next.images?.length)
        message.images = next.images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
      if (message.streamingBehavior) this.queuedUser.push({ id: next.id, text: next.text });
      this.markUserPending(next.id, "sent");
      let res: any;
      try {
        res = await this.sendPrompt(message, next.id, next.text, next.behavior, rpc);
      } catch (err) {
        if (!rpc.alive || rpc !== this.rpc) {
          // 交出去的那一刻 pi 死了：这一条和后面的一起算没发出去，人可以点「重试」再来一遍。
          this.failBoot([next, ...this.bootQueue.splice(0)], "boot");
          return;
        }
        if (err instanceof PromptUnconfirmed) {
          // 命运未卜：不能按「pi 没收下」标红（那句「点重试会重新发一次」会让人发两条），也不能
          // 接着送后面几条（它们会排到这条前面去）。这条放回队首、打上 `unsure`：撤回会把它退回
          // 输入框，pi 退出时它跟着整队转进 `bootFailed`，读回磁盘也吞不掉它（`keepUnsentBubbles`）
          // —— 一次都没送到时，这段文本只剩这几条路能回来。
          next.unsure = true;
          this.bootQueue.unshift(next);
          this.bootHold = true;
          this.markUserPending(next.id, "unconfirmed");
          this.emitWs({ type: "notice", sessionId: this.state.id, text: err.message, level: "warn" });
          return;
        }
        // pi 起来了但不收这一条（比如模型那头拒了）：同样的失败路 —— 保留、标红、可重试。
        this.failBoot([next], "refused");
        continue;
      }
      if (res?.disposition === "handled") {
        // #198: pi 把这条就地处理掉了、一轮都没开 —— 别再等 `agent_start`，下一条裸发让它自己开一轮。
        continue;
      }
      if (message.streamingBehavior && res?.disposition !== "queued") {
        // #198: 它带着插话标记却没进队列 = 那一轮在送出去的瞬间已经结束，pi 单开了新一轮。
        // 这一条就不在队列里了，右栏不能说它还排着。
        this.unqueueUser(next.id);
      }
      // 第一条开出这一轮，但 `agent_start` 还没到（运行态还是假的）：剩下的等它再送（#198 的上限
      // 是 10 秒，等不到就裸发，不让气泡干等）。
      if (!this.state.running) await this.waitRunStart();
    }
  }

  /** #198: 等这一轮开始。等不到（10 秒上限）也算 —— 裸发兜底，不让气泡干等。 */
  private waitRunStart(): Promise<void> {
    if (this.state.running) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.wakeRunStart(), BOOT_RUN_WAIT_MS);
      this.bootRunWait = { resolve, timer };
    });
  }

  /** #198: 放下等待（`agent_start` 来了、或进程退出）。重复调用无害。 */
  private wakeRunStart(): void {
    const wait = this.bootRunWait;
    if (!wait) return;
    this.bootRunWait = null;
    clearTimeout(wait.timer);
    wait.resolve();
  }

  /** 这一条不在 pi 的队列里了（送出去时那一轮已结束），右栏与撤回都别再把它算进去。 */
  private unqueueUser(id: string): void {
    this.queuedUser = this.queuedUser.filter((q) => q.id !== id);
  }

  /**
   * #200：把失败的那几条放回队首并标回「启动中」，然后走一次泵。点「重试」时桥已经先把 pi 拉
   * 起来了（`claim` 的接管路径：重新 spawn、钉权限、锁检查），这里只负责把消息重新排上。
   */
  retryBootMessages(): void {
    const retry = this.bootFailed.splice(0);
    if (!retry.length) return;
    // 排在前面：它们比窗口期之后收下的那几条发得更早，顺序不能倒。
    this.bootQueue.unshift(...retry);
    for (const entry of retry) this.markUserPending(entry.id, "booting");
    // 刚 spawn 的那一瞬 pi 连扩展都没加载完（`starting`）：等 get_state 落地后的那一次 flush。
    // 人已经点了「重试」，泵若停在「没等到回执」那道闸上也该放行。
    if (!this.state.starting) this.resumeBootQueue();
  }

  /**
   * #197 / #200: 启动期收下的消息没能交给 pi。气泡留着（不删），改成标红，再给一句人话；
   * 原件进 `bootFailed`，等用户点「重试」。
   */
  private failBoot(entries: BootEntry[], cause: BootFailure): void {
    if (!entries.length) return;
    for (const entry of entries) {
      if (!this.bootFailed.some((f) => f.id === entry.id)) this.bootFailed.push(entry);
      this.markUserPending(entry.id, "failed");
    }
    const what = entries.length > 1 ? "这几条消息" : "这条消息";
    const why = cause === "refused" ? "pi 没收下" : cause === "stopped" ? "pi 已经停了" : "pi 没能起来";
    const next = cause === "refused" ? "点「重试」会重新发一次。" : "点「重试」会先拉起 pi，再按原顺序补发。";
    this.emitWs({
      type: "notice",
      sessionId: this.state.id,
      text: `${what}没有发出去：${why}。${next}`,
      level: "error",
    });
  }

  /** 改气泡上的待发标记并发 `item.replace`：这是别的标签页唯一能看见它的途径。 */
  private markUserPending(id: string, pending: NonNullable<UserItem["pending"]>): void {
    const at = this.items.findIndex((it) => it.id === id);
    if (at < 0) return;
    const item = { ...(this.items[at] as UserItem), pending };
    this.items[at] = item;
    this.emitWs({ type: "item.replace", sessionId: this.state.id, id, item });
  }

  abort(): void {
    this.clearApprovals();
    this.clearAsks();
    const rpc = this.rpc;
    if (!rpc?.alive) return;
    // `abort` alone leaves queued messages in place and pi runs them as soon as it is idle
    // (docs/rpc-commands.md clear_queue). Clear first: pi handles clear_queue synchronously, and
    // commands are dispatched in arrival order, so the queue is empty before abort starts.
    const withdrawn = this.withdrawQueue();
    // Fire and forget: abort's response can stall while a dialog is pending.
    try {
      rpc.fire("abort", {});
    } catch {
      /* ignore */
    }
    void withdrawn;
  }

  /**
   * Take everything out of pi's queue and hand the text back to the editor (`queue.restore`),
   * dropping the bubbles of those messages: they were never sent. Used by stop and by the queue
   * bar's 撤回 button (#9, #14).
   *
   * #199: the same frame also empties the bridge's own `bootQueue` — during the boot window (#197)
   * that IS the queue, and clearing only one of the two would either drop bubbles whose text comes
   * back (`half cleared`) or leave messages that get delivered after the human withdrew them.
   * #200 / D183: `bootFailed`（没发出去、只在等「重试」的那批）同样退回 —— 「重试」是选择，不是唯一出路。
   */
  async withdrawQueue(): Promise<number> {
    const rpc = this.rpc;
    // Splice first, synchronously: flushBootQueue can only run between microtasks, so from here on
    // it cannot find these messages any more. The order kept here is the order they were typed in.
    // 失败的那批发得更早（启动期整批失手或补发被拒），退回文本里排在 bootQueue 前面。
    const failed = this.bootFailed.splice(0);
    const booted = this.bootQueue.splice(0);
    this.bootHold = false;
    const bootTexts = [...failed, ...booted].map((q) => q.text);
    const bootIds = [...failed, ...booted].map((q) => q.id);
    // 进程已经没了：pi 那边没有队列可清，但桥自己记着的这两批仍然要还给人（#202 AC）。
    if (!rpc?.alive) {
      if (!bootTexts.length) return 0;
      this.restoreWithdrawn(bootTexts, bootIds, []);
      return bootTexts.length;
    }
    const cleared = rpc.request<{ steering?: unknown[]; followUp?: unknown[] }>("clear_queue", {}, 10000);
    // Snapshot now: agent_settled may be processed before this response's promise callback runs.
    const queued = this.queuedUser.slice();
    let data: { steering?: unknown[]; followUp?: unknown[] };
    if (this.state.starting) {
      // A booting pi has not taken over its stdin yet: waiting for this answer would tie the
      // withdrawal to the boot again (that is the wait #197 removed). The command still goes out —
      // commands are dispatched in order, and pi's own queue is empty while prompts land in
      // `bootQueue` — but the answer is not on the human's path.
      void cleared.catch(() => {});
      data = {};
    } else {
      try {
        data = await cleared;
      } catch {
        // an old pi without clear_queue: the boot-window part was never with pi, so still hand it back
        data = {};
      }
    }
    // pi expands the command before it queues it, so `clear_queue` hands back the whole SKILL.md;
    // fold it back on the way to the editor, and compare the same way the bubbles were recorded.
    const piTexts = [...(data?.steering ?? []), ...(data?.followUp ?? [])]
      .map((t) => normalizeUserText(String(t)))
      .filter((t) => t.trim());
    // 命运未卜那条如果其实排进了 pi 的队列，`clear_queue` 会把它再交一遍 —— 正文只还一次。
    const once = new Set(booted.filter((q) => q.unsure).map((q) => normalizeUserText(q.text)));
    for (let i = piTexts.length - 1; i >= 0; i -= 1) {
      if (!once.delete(piTexts[i])) continue;
      piTexts.splice(i, 1);
    }
    const texts = [...bootTexts, ...piTexts];
    if (!texts.length) return 0;
    this.restoreWithdrawn(texts, bootIds, queued);
    return texts.length;
  }

  /**
   * #199 / #200: 把撤回的文本退给编辑器、删掉对应气泡。`bootIds` 是桥能按 id 认出的那批；
   * pi 队列里的只带回文本，按文本匹配（`queued` 是发送时刻的快照）。
   */
  private restoreWithdrawn(texts: string[], bootIds: string[], queued: { id: string; text: string }[]): void {
    // Same as the terminal's Esc / Alt+Up: the queued text goes back to the editor.
    this.emitWs({ type: "queue.restore", sessionId: this.state.id, texts });
    const ids = [...bootIds];
    const pool = [...queued];
    for (const text of texts.slice(bootIds.length)) {
      const at = pool.findIndex((q) => normalizeUserText(q.text) === text);
      if (at >= 0) ids.push(pool.splice(at, 1)[0].id);
    }
    this.queuedUser = this.queuedUser.filter((q) => !ids.includes(q.id));
    this.applyWithdraw(ids, texts.length);
  }

  private setQueue(steering: unknown, followUp: unknown): void {
    // pi queues prompts it has already expanded: the bar shows what the human typed.
    const list = (v: unknown) => (Array.isArray(v) ? v.map((t) => displayUserText(String(t))) : []);
    const next = { steering: list(steering), followUp: list(followUp) };
    if (JSON.stringify(next) === JSON.stringify(this.queue)) return;
    this.queue = next;
    this.emitWs({ type: "queue", sessionId: this.state.id, ...next });
  }

  /** `!cmd` (`!!cmd` = excludeFromContext): pi's RPC bash, streamed into a card of its own (#16). */
  async bash(command: string, excludeFromContext: boolean): Promise<void> {
    const rpc = this.rpc;
    if (!rpc?.alive) throw new Error("会话没在运行");
    // #202 / D183: 启动窗口里不再拒绝 —— 卡片先落地（queued），命令进 `bootBash`，就绪后按顺序跑。
    // 票面 AC 要的是「不被拦下、pi 起来后执行」：晚几秒跑只改变时机，命令本身一个字不动。
    if (this.state.starting) {
      const item = this.landBash(command, excludeFromContext, "queued");
      this.bootBash.push({ itemId: item.id, command, excludeFromContext });
      return;
    }
    if (this.bashRun) throw new Error("上一条 ! 命令还在跑，等它结束或先停掉它");
    const item = this.landBash(command, excludeFromContext, "running");
    await this.runBash(item, command, excludeFromContext);
  }

  /** 落地一枚 bash 卡片（upsert + 广播）；启动期先标 `queued`，跑起来时再换成 `running`。 */
  private landBash(command: string, excludeFromContext: boolean, status: BashItem["status"]): BashItem {
    const item: BashItem = {
      id: `bash:${++this.bashCounter}`,
      kind: "bash",
      command,
      output: "",
      excludeFromContext,
      status,
      ts: new Date().toISOString(),
    };
    this.upsert(item);
    this.emitWs({ type: "item.add", sessionId: this.state.id, item });
    return item;
  }

  /** 通道检查之后的那一段：真跑一条 `!`，把输出流进卡片。`bash()` 与 `flushBootBash()` 共用。 */
  private async runBash(item: BashItem, command: string, excludeFromContext: boolean): Promise<void> {
    const rpc = this.rpc;
    if (!rpc?.alive) throw new Error("会话没在运行");
    if (this.bashRun) throw new Error("上一条 ! 命令还在跑，等它结束或先停掉它");
    if (item.status !== "running") {
      item = { ...item, status: "running" };
      this.upsert(item, item.id);
      this.emitWs({ type: "item.replace", sessionId: this.state.id, id: item.id, item });
    }
    const run = { itemId: item.id, output: "" };
    this.bashRun = run;
    let done: BashItem;
    try {
      // A shell command can run for a long time; pi answers when it exits or is aborted.
      const r = await rpc.request<any>(
        "bash",
        { command, ...(excludeFromContext ? { excludeFromContext: true } : {}) },
        24 * 3600 * 1000,
      );
      done = {
        ...item,
        output: String(r?.output ?? run.output).slice(-BASH_KEEP),
        exitCode: typeof r?.exitCode === "number" ? r.exitCode : null,
        cancelled: Boolean(r?.cancelled),
        truncated: Boolean(r?.truncated),
        ...(typeof r?.fullOutputPath === "string" ? { fullOutputPath: r.fullOutputPath } : {}),
        status: "done",
      };
    } catch (err: any) {
      done = { ...item, output: run.output, status: "done", error: String(err?.message ?? err) };
    } finally {
      if (this.bashRun === run) this.bashRun = null;
    }
    this.upsert(done, item.id);
    this.emitWs({ type: "item.replace", sessionId: this.state.id, id: item.id, item: done });
  }

  /**
   * #202 / D183: pi 就绪之后把启动窗口里排下的 `!` 按顺序跑完。一条接一条（bash 一次只能跑一条），
   * 中途失败只作废那一条，后面的照跑。
   */
  private flushBootBash(): void {
    if (this.flushingBash || !this.bootBash.length) return;
    this.flushingBash = true;
    void (async () => {
      try {
        while (this.bootBash.length) {
          const next = this.bootBash.shift() as { itemId: string; command: string; excludeFromContext: boolean };
          const item = this.items.find((it) => it.id === next.itemId);
          if (!item || item.kind !== "bash") continue;
          if (!this.rpc?.alive) {
            this.failBash(next.itemId, "pi 没能起来，这条命令没有跑");
            continue;
          }
          try {
            await this.runBash(item, next.command, next.excludeFromContext);
          } catch (err: any) {
            this.failBash(next.itemId, String(err?.message ?? err));
          }
        }
      } finally {
        this.flushingBash = false;
      }
    })();
  }

  /** 一条 `!` 彻底没跑成：卡片停在「失败」，别让它一直挂着「等待 pi 启动」。 */
  private failBash(itemId: string, message: string): void {
    const item = this.items.find((it) => it.id === itemId);
    if (!item || item.kind !== "bash") return;
    const done: BashItem = { ...item, status: "done", error: message };
    this.upsert(done, itemId);
    this.emitWs({ type: "item.replace", sessionId: this.state.id, id: itemId, item: done });
  }

  abortBash(): void {
    if (this.bashRun) this.rpc?.fire("abort_bash", {});
  }

  private applyWithdraw(ids: string[], count: number): void {
    if (ids.length) {
      const drop = new Set(ids);
      this.items = this.items.filter((it) => !drop.has(it.id));
      // Targeted removal, not a full `items` resend: that would also wipe the live draft mid-run.
      this.emitWs({ type: "item.remove", sessionId: this.state.id, ids });
    }
    this.emitWs({
      type: "notice",
      sessionId: this.state.id,
      text: `已撤回 ${count} 条排队中的消息，放回了输入框。`,
      level: "info",
    });
  }

  /** Compaction is long (minutes on a big context); its events, not a short timeout, bound it. */
  /** `instructions` = what `/compact <text>` adds in the terminal: what the summary must keep. */
  async compact(instructions?: string): Promise<void> {
    const rpc = this.rpc;
    if (!rpc?.alive) return;
    this.beginCompaction();
    try {
      await rpc.request("compact", instructions ? { customInstructions: instructions } : {}, 30 * 60 * 1000);
    } finally {
      this.endCompaction();
    }
    void this.refreshStats();
  }

  /**
   * 「清空」 for 随手问 (#86): pi starts a fresh session **inside the same process** — no cold start,
   * and the context and token count go back to zero. The old file is deleted, so 「不落盘」 stays
   * true after the first clear as well; the page replaces its own timeline with an empty one.
   *
   * The bridge-side id deliberately stays put: everything the page holds is keyed by it, and pi's
   * new id is internal. Only `state.file` follows pi, because that is what a later wake-up resumes.
   */
  async scratchClear(): Promise<void> {
    if (!this.state.scratch) throw new Error("这个会话不是随手问");
    const before = this.state.file;
    if (this.state.paused) {
      if (before) {
        try {
          fs.rmSync(before, { force: true });
        } catch {
          /* the next explicit resume writes a fresh session; no old content is kept in memory */
        }
      }
      this.items = [];
      this.autoCompactUsed = false;
      this.setState({ file: null, truncated: false }, { touch: false });
      this.emitWs({
        type: "items",
        sessionId: this.state.id,
        items: [],
        history: { hasMore: false, total: 0, turns: [] },
      });
      this.emitWs({ type: "session.state", session: this.state });
      this.touch();
      return;
    }
    const rpc = this.rpc;
    if (!rpc?.alive) throw new Error("随手问没有在运行");
    const res = await rpc.request<any>("new_session", {}, 60_000);
    if (res?.cancelled) throw new Error("pi 取消了新会话");
    let file: string | null = null;
    try {
      const st = await rpc.request<any>("get_state", {}, 15_000);
      if (typeof st?.sessionFile === "string") file = st.sessionFile;
      else if (typeof st?.sessionPath === "string") file = st.sessionPath;
    } catch {
      /* the next wake-up just starts a new file again */
    }
    this.items = [];
    this.autoCompactUsed = false;
    this.setState({ file, truncated: false }, { touch: false });
    this.emitWs({
      type: "items",
      sessionId: this.state.id,
      items: [],
      history: { hasMore: false, total: 0, turns: [] },
    });
    this.touch();
    if (before && before !== file) {
      try {
        fs.rmSync(before, { force: true });
      } catch {
        /* a leftover file only costs disk; the next startup wipes the whole dir anyway */
      }
    }
    void this.refreshStats();
  }

  private beginCompaction(): void {
    if (this.compaction) return;
    let resolve = () => {};
    const done = new Promise<void>((r) => {
      resolve = r;
    });
    this.compaction = { done, resolve };
  }

  private endCompaction(): void {
    const current = this.compaction;
    this.compaction = null;
    current?.resolve();
  }

  /**
   * Skills pi knows about (via get_commands), with a disk fallback for sessions with no rpc child.
   *
   * D357：pi 刚 spawn 的那几秒它答不了 get_commands —— 得先把所有扩展加载完（本机实测 4.9 秒，忙时
   * 更久），而磁盘扫描只要 27 毫秒。启动窗口里先给磁盘那份，别让 `/` 菜单和技能面板空着；等 pi 答得
   * 动了再把权威清单推回去（`queueCommandsPush`）：扩展自带的技能与扩展命令只有它知道。
   */
  async skills(): Promise<SkillInfo[]> {
    if (this.skillsCache && Date.now() - this.skillsCache.at < 120_000) return this.skillsCache.list;
    if (this.startingNow()) {
      this.queueCommandsPush();
      return this.diskSkills();
    }
    const fromPi = await this.piCommands();
    if (fromPi?.length) {
      const ranked = this.skillInfos(fromPi);
      if (ranked.length) {
        this.skillsCache = { at: Date.now(), list: ranked };
        return ranked;
      }
    }
    // Only pi's own answer is worth keeping; a fallback list is retried on the next open.
    this.skillsCache = null;
    return this.diskSkills();
  }

  /** 盘上的技能（pi 还没答得动时先顶上）；名字与计数器都按扫描来的算。 */
  private diskSkills(): SkillInfo[] {
    return rankSkills(scanSkills(this.state.cwd || process.cwd()));
  }

  /**
   * 盘上技能名集合：能不能看只有这一把尺 —— #462 的技能面板（`skillInfos`）与 #799 的 `/` 菜单
   * （`commandRows`）都从这里取，别在两处各算一遍 `skillsHere()`。
   */
  private onDiskNames(): Set<string> {
    return new Set(this.skillsHere().map((s) => s.name));
  }

  /** pi 报的技能清单；「查看」能不能点按盘上的同一份扫描算（#462）。 */
  private skillInfos(all: PiCommand[]): SkillInfo[] {
    // #462：pi 的清单里也有盘上没有文件的（扩展自己带进来的技能）。两边认的是同一个名字（frontmatter
    // 的 `name:`，没有就用目录名），对得上就能开它那份 SKILL.md。
    const onDisk = this.onDiskNames();
    const list: SkillInfo[] = [];
    for (const c of all) {
      if (c.source !== "skill") continue;
      const name = c.name.replace(/^skill:/, "");
      if (!name) continue;
      list.push({ name, description: c.description, source: "user", uses: 0, lastUsed: 0, viewable: onDisk.has(name) });
    }
    return rankSkills(list);
  }

  /**
   * D357：pi 刚起来时先给页面磁盘那份清单，启动完成后再把 pi 的权威版推过去。只在启动窗口里排一次；
   * 页面那边收到 `commands` / `skills` 帧会自己重画，不用它再问一遍。
   */
  private queueCommandsPush(): void {
    if (this.pendingBootPush || !this.startingNow()) return;
    this.pendingBootPush = this.waitBooted()
      .then(() => this.pushCommands())
      .catch(() => {})
      .finally(() => {
        this.pendingBootPush = null;
      });
  }

  /** `starting` 变 false（启动完成 / 进程没了）就返回；5 分钟后放弃，别留常驻监听。 */
  private waitBooted(): Promise<void> {
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.off("state", check);
        resolve();
      };
      const check = (state: SessionState): void => {
        if (!state.starting) finish();
      };
      const timer = setTimeout(finish, 5 * 60_000);
      this.on("state", check);
    });
  }

  private async pushCommands(): Promise<void> {
    const all = await this.piCommands();
    // 空清单就是把页面上的磁盘清单盖成「没有」—— 宁可不推。
    if (!all?.length) return;
    this.dropSkillCache();
    this.emitWs({ type: "commands", sessionId: this.state.id, commands: this.commandRows(all) });
    this.emitWs({ type: "skills", sessionId: this.state.id, commands: this.skillInfos(all) });
  }

  /**
   * #799：`/` 菜单的技能行也要能「查看」。能不能看跟技能面板同一把尺（`skillsHere()` 里有没有
   * 同名的那份 SKILL.md），这里算好一起推过去，别让页面自己猜。
   */
  private commandRows(all: PiCommand[]): CommandRow[] {
    const onDisk = this.onDiskNames();
    return all.map((c) => {
      if (c.source !== "skill") return c;
      const name = c.name.replace(/^skill:/, "");
      return { ...c, viewable: Boolean(name) && onDisk.has(name) };
    });
  }

  /** pi 的原始命令表；没有活进程或这一问没答上来就是 null（调用方退回磁盘清单）。 */
  private async piCommands(): Promise<PiCommand[] | null> {
    if (!this.rpc?.alive) return null;
    try {
      const res = await this.rpc.request<any>("get_commands", {}, 30000);
      return (res?.commands ?? [])
        .filter((c: any) => c && typeof c.name === "string" && c.name)
        .map((c: any) => ({
          name: String(c.name),
          description: String(c.description ?? ""),
          source: String(c.source ?? ""),
        }));
    } catch {
      return null;
    }
  }

  /**
   * D199：隐式技能卡用的清单（只要名字 / 描述 / 目录）。按 cwd 缓存 30s：会话文件每变一次就要重放
   * 一遍整卷 items，每次再扫一遍盘会把 tail 循环拖慢。
   */
  private skillsHere(): SkillEntry[] {
    const cwd = this.state.cwd ?? null;
    const cache = this.skillScanCache;
    if (cache && cache.cwd === cwd && Date.now() - cache.at < 30_000) return cache.list;
    const list = scanSkillEntries(cwd);
    this.skillScanCache = { cwd, at: Date.now(), list };
    return list;
  }

  /**
   * Everything `/` can reach in this session (#25): extension commands, prompt templates and skills,
   * as pi reports them (get_commands). Without a live pi only the skills on disk are known.
   *
   * D357：启动窗口里 pi 还没答得动，先给磁盘那份（几十毫秒），别让人对着「没有匹配的命令」干等 5 秒；
   * 启动完成后 `queueCommandsPush` 会把权威清单推回来。
   */
  async commands(): Promise<CommandRow[]> {
    if (this.startingNow()) {
      this.queueCommandsPush();
      return this.diskCommands();
    }
    // 页面也会主动问一次（`/` 菜单的缓存过期、换会话）：这条路径同样要把 `viewable` 算上，
    // 否则会把 `pushCommands()` 刚推过去的置灰信息盖成「都能看」。
    return this.commandRows((await this.piCommands()) ?? this.diskCommands());
  }

  private diskCommands(): CommandRow[] {
    // 磁盘清单本来就是扫出来的：每条都有 SKILL.md，`viewable` 恒真。
    return this.diskSkills().map((sk) => ({
      name: `skill:${sk.name}`,
      description: sk.description,
      source: "skill",
      viewable: true,
    }));
  }

  /** 有活进程但还在启动：清单只能靠磁盘，别去问一个答不了的进程（D357）。 */
  private startingNow(): boolean {
    return Boolean(this.rpc?.alive) && this.state.starting === true;
  }

  /** Called after a pick so the next list reflects the new usage count. */
  dropSkillCache(): void {
    this.skillsCache = null;
    this.skillScanCache = null;
  }

  /**
   * #484: 每次 stats 之后看一次策略。交接可以在一轮中间打断；压缩等这一轮结束 —— 趁 pi 跑着压
   * 没意义（下一句回答还会把它填回去），而交接必须当场停，否则任务会接着把窗口撞穿。
   */
  private maybeContextAction(view: ContextPolicyView | null): void {
    // 随手问 (#86) 从不被偷偷压缩：摘要恰好就是它要避开的上下文干扰；「清空」是唯一的重置。
    if (this.state.scratch || this.state.handoffTo || this.handoffPending) return;
    if (!view) return;
    const { used, window } = view;
    if (!used || !window) return;
    const decision = view.decision;
    if (decision.action === "handoff") {
      if (this.handoffFailedAt && Date.now() - this.handoffFailedAt < 5 * 60_000) return;
      this.emit("handoff", { used, window, percent: decision.percent });
      return;
    }
    if (decision.action !== "compact") return;
    if (this.autoCompactUsed || this.state.running || !this.rpc?.alive) return;
    // 压完窗口没怎么下来（典型：工具输出又长回去了），十分钟内不再试同一件事。
    if (
      this.lastCompactAt &&
      Date.now() - this.lastCompactAt < 10 * 60_000 &&
      this.lastCompactTokens !== null &&
      used >= this.lastCompactTokens * 0.95
    ) {
      return;
    }
    this.autoCompactUsed = true;
    this.lastCompactAt = Date.now();
    this.lastCompactTokens = used;
    this.emitWs({
      type: "notice",
      sessionId: this.state.id,
      text: `上下文 ${Math.round(used / 1000)}K 已到自动压缩线 ${decision.percent}%（${Math.round(decision.line / 1000)}K），自动压缩…`,
      level: "warn",
    });
    void this.compact().catch(() => {
      /* a failed compaction should not break the turn */
    });
  }

  /** 自动交接失败后由 manager 记下时间，5 分钟内不再自己重试。 */
  noteHandoffFailure(): void {
    this.handoffFailedAt = Date.now();
    this.handoffPending = false;
  }

  /** 阈值改了（或交接失败后重试）就给压缩一次新的机会；下一轮 `agent_start` 还会再清一次。 */
  rearmAutoCompact(): void {
    this.autoCompactUsed = false;
  }

  /** manager 读策略 / 建快照时要的那两个数。 */
  contextUsage(): { used: number | null; window: number | null } {
    return { used: this.lastContextTokens, window: this.lastContextWindow };
  }

  async setModel(provider: string, modelId: string): Promise<void> {
    const data = await this.rpc?.request<any>("set_model", { provider, modelId });
    const name = typeof data?.name === "string" ? data.name : undefined;
    this.setState({ model: modelId, provider, modelName: name ?? this.state.modelName });
    // pi may clamp the thinking level to what the new model supports.
    try {
      this.absorbState(await this.rpc?.request<any>("get_state", {}, 15000));
    } catch {
      /* best effort */
    }
  }

  /**
   * Settings a running pi can take without a restart (#26): queue delivery modes, automatic
   * compaction, automatic retry. Everything else in settings.json needs /reload.
   */
  async applyRuntime(r: {
    steeringMode?: string;
    followUpMode?: string;
    autoCompaction?: boolean;
    autoRetry?: boolean;
  }): Promise<string[]> {
    const rpc = this.rpc;
    if (!rpc?.alive) return [];
    const done: string[] = [];
    const mode = (m: unknown) => (m === "all" || m === "one-at-a-time" ? m : null);
    if (mode(r.steeringMode)) {
      await rpc.request("set_steering_mode", { mode: r.steeringMode }, 15000);
      done.push("引导消息处理方式");
    }
    if (mode(r.followUpMode)) {
      await rpc.request("set_follow_up_mode", { mode: r.followUpMode }, 15000);
      done.push("后续消息处理方式");
    }
    if (typeof r.autoCompaction === "boolean") {
      await rpc.request("set_auto_compaction", { enabled: r.autoCompaction }, 15000);
      done.push("自动压缩");
    }
    if (typeof r.autoRetry === "boolean") {
      await rpc.request("set_auto_retry", { enabled: r.autoRetry }, 15000);
      done.push("自动重试");
    }
    return done;
  }

  async setThinking(level: string): Promise<void> {
    await this.rpc?.request("set_thinking_level", { level } as any);
    this.setState({ thinkingLevel: level });
  }

  /** Keeps the in-memory transcript in step with what we broadcast, so late joiners see history. */
  private upsert(item: Item, replaceId?: string): void {
    const key = replaceId ?? item.id;
    const at = this.items.findIndex((it) => it.id === key);
    if (at >= 0) this.items[at] = item;
    else this.items.push(item);
    this.state.updatedAt = Date.now();
  }

  /** notify / setStatus / setWidget / setTitle / set_editor_text (docs/rpc-extension-ui.md). */
  private onExtUi(req: any): boolean {
    switch (req.method) {
      case "notify": {
        const kind = String(req.notifyType ?? "info");
        const level = kind === "error" ? "error" : kind === "warning" ? "warn" : "info";
        const text = stripAnsi(String(req.message ?? "")).trim();
        if (text) this.emitWs({ type: "notice", sessionId: this.state.id, text, level });
        return true;
      }
      case "setStatus": {
        const key = String(req.statusKey ?? "");
        const text = typeof req.statusText === "string" ? stripAnsi(req.statusText).trim() : "";
        if (!key) return true;
        if (text) this.extStatus.set(key, text.slice(0, 300));
        else this.extStatus.delete(key);
        this.emitExtUi();
        return true;
      }
      case "setWidget": {
        const key = String(req.widgetKey ?? "");
        if (!key) return true;
        if (Array.isArray(req.widgetLines)) {
          const lines = req.widgetLines.slice(0, 40).map((l: unknown) => stripAnsi(String(l ?? "")).slice(0, 400));
          // 扩展塞过来的协议载荷（pi-subagents 的 `PI_SUBAGENT_ASYNC_JSON:{…}`）当文本铺出来就是
          // 一坨被 400 字截断的原始 JSON，见 `extwidgets.ts`。「子代理在跑」另有 D170 的提示条。
          if (isProtocolWidgetLines(lines)) {
            if (this.extWidgets.delete(key)) this.emitExtUi();
            return true;
          }
          this.extWidgets.set(key, {
            lines,
            placement: req.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor",
          });
        } else this.extWidgets.delete(key);
        this.emitExtUi();
        return true;
      }
      case "setTitle": {
        const title = stripAnsi(String(req.title ?? "")).trim();
        this.extTitle = title ? title.slice(0, 200) : null;
        this.emitExtUi();
        return true;
      }
      case "set_editor_text":
        this.emitWs({ type: "editor.set", sessionId: this.state.id, text: String(req.text ?? "") });
        return true;
      default:
        return false;
    }
  }

  extUi(): ExtUiState {
    return {
      status: [...this.extStatus].map(([key, text]) => ({ key, text })),
      widgets: [...this.extWidgets].map(([key, w]) => ({ key, ...w })),
      title: this.extTitle,
    };
  }

  private emitExtUi(): void {
    this.emitWs({ type: "ext.ui", sessionId: this.state.id, ext: this.extUi() });
  }

  private resetExtUi(): void {
    if (!this.extStatus.size && !this.extWidgets.size && !this.extTitle) return;
    this.extStatus.clear();
    this.extWidgets.clear();
    this.extTitle = null;
    this.emitExtUi();
  }

  snapshot(): SessionSnapshot {
    return {
      state: this.state,
      items: this.items,
      approvals: [...this.approvals.values()],
      asks: [...this.asks.values()].map(publicAsk),
      policy: this.lastPolicy,
      ext: this.extUi(),
      queue: this.queue,
      plan: this.plan,
      copilot: this.copilotView,
    };
  }

  /**
   * #219：隧道连接的 `session` 帧只带末尾一页（本机 / 内网由 `frameFor` 换成整段，D215）。
   * `items` 仍然是这一页的原文，同帧用 `history` 说清还有没有更早的、整段一共多少条
   * —— 老前端不认 `history`，照旧只画这一页。
   * 随手问例外：它没有「载入更早」，整段下发（`itemsFrame`）。
   */
  pagedSnapshot(): SessionSnapshot & { history: SessionHistory } {
    return { ...this.snapshot(), ...this.frame() };
  }
  /**
   * 一帧整页历史的正文（`session` / `items` 帧共用的那两项）：默认末尾一页，`full` 要整段。
   * 分页只是隧道上的传输优化（D215），所以「这一帧要哪种形状」由调用方按**连接**决定；
   * 随手问永远整段 —— 它没有「载入更早」，切了页前面的话会在下一次唤醒时静默消失。
   * 三处整页帧（分支切换 / 唤醒续接 / 快照）与桥的 `frameFor` 都从这里取，别各拼一份。
   */
  frame(opts: { full?: boolean } = {}): { items: Item[]; history: SessionHistory } {
    return itemsFrame(this.items, {
      full: Boolean(opts.full) || Boolean(this.state.scratch),
      truncated: this.state.truncated === true,
    });
  }

  idleFor(): number {
    return Date.now() - this.lastActivity;
  }

  async close(opts: { quiet?: boolean } = {}): Promise<void> {
    sessionLifecycle.emit("closed", this.state.id);
    this.clearApprovals();
    this.clearAsks();
    this.stopTail();
    this.promptImages.clear();
    // D170: runner 是 pi 的子进程，跟着它走；表留着只会在重开的会话里挂一堆假任务。
    this.bgRuns.reset();
    if (this.rpc) {
      const rpc = this.rpc;
      this.closing = true;
      this.closeQuietly = Boolean(opts.quiet);
      // Ending stdin mid-turn kills pi before it persists the assistant message, and its turn_end
      // boundary then reports "could not resolve the persisted assistant entry ID". Abort first
      // and give the turn a moment to settle on disk.
      if (this.state.running && rpc.alive) {
        rpc.fire("abort");
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 5000);
          const check = () => {
            if (!this.state.running || !rpc.alive) {
              clearTimeout(t);
              this.off("state", check);
              resolve();
            }
          };
          this.on("state", check);
          check();
        });
      }
      rpc.kill();
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 2000);
        rpc.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
      this.rpc = null;
    }
    if (this.state.owned) releaseLock(this.state.id);
    this.state.owned = false;
    this.setState({ running: false, starting: false });
  }

  /**
   * #81 (D120): one watchdog step, called from the lifecycle tick. A `running` turn that has seen no
   * pi event for `cfg.idleMs` is stuck — unless something is in flight (`busy()`), in which case the
   * silence is expected and the run only gets one notice; a pending approval or question is a
   * person's call, not a hang. A stuck run is aborted first, so the turn still lands on disk, and the
   * process is ended only if it has not settled `cfg.abortGraceMs` later.
   */
  checkStuckRun(cfg: Lifecycle): void {
    if (!this.live || this.closing || !this.state.running) {
      // The run ended or the process went away on its own: whatever was pending is moot.
      this.stuckAbortedAt = null;
      this.stuckNoticed = false;
      return;
    }
    if (this.idleFor() <= cfg.idleMs) {
      // Still talking: a later silence gets its own verdict, and its own notice.
      if (this.stuckAbortedAt === null) this.stuckNoticed = false;
      return;
    }
    // A compaction is long and silent by nature ("minutes on a big context"): not a hang either.
    if (this.compaction) return;
    if (this.busy()) {
      // A tool or a `!cmd` in flight explains the silence; the decision to stop stays with the user.
      if (this.stuckNoticed) return;
      this.stuckNoticed = true;
      this.emitWs({
        type: "notice",
        sessionId: this.state.id,
        code: "stuck_run_busy",
        text: `这个会话好像卡住了：${minutes(cfg.idleMs)} 分钟没有任何事件，但还有工具或命令在跑。没有中止它 —— 要不要停由你定。`,
        params: { p1: minutes(cfg.idleMs) },
        level: "warn",
      });
      return;
    }
    if (this.approvals.size || this.asks.size) return;
    if (this.stuckAbortedAt !== null) {
      if (Date.now() - this.stuckAbortedAt < cfg.abortGraceMs) return;
      this.stuckAbortedAt = null;
      this.emitWs({
        type: "notice",
        sessionId: this.state.id,
        code: "stuck_run_ended",
        text: "中止了但一直没有回音，已关掉这个会话的 pi 进程。消息都在，发一条消息会重新启动它。",
        level: "warn",
      });
      this.endStuckProcess();
      return;
    }
    this.stuckAbortedAt = Date.now();
    this.stuckNoticed = true;
    this.emitWs({
      type: "notice",
      sessionId: this.state.id,
      code: "stuck_run_aborted",
      text: `这一轮 ${minutes(cfg.idleMs)} 分钟没有任何事件，也没有工具在跑，判定为卡住：已请求中止，${seconds(cfg.abortGraceMs)} 秒内还不结束就关掉进程。`,
      params: { p1: minutes(cfg.idleMs), p2: seconds(cfg.abortGraceMs) },
      level: "warn",
    });
    // The stop button's abort, minus the queue dance: give the turn its chance to land on disk.
    this.abort();
  }

  /** Is something actually working? A tool pi has not finished, or a `!cmd` still running (#81). */
  private busy(): boolean {
    return Boolean(this.bashRun) || this.items.some((it) => it.kind === "tool" && it.status === "running");
  }

  /**
   * #81: end a run that ignored its abort. `close()`'s bookkeeping, without the abort-and-wait: that
   * happened a grace period ago, and another five seconds of waiting buys nothing.
   */
  private endStuckProcess(): void {
    const rpc = this.rpc;
    if (!rpc?.alive) return;
    this.closing = true;
    this.closeQuietly = true;
    // The exit handler below already does the rest (running:false, lock, tail); this only keeps the
    // dead child from making the next close() wait for an exit that has already happened.
    rpc.once("exit", () => {
      if (this.rpc === rpc) this.rpc = null;
    });
    rpc.kill();
  }

  /**
   * The one sleep path for every reason (idle, memory cap, 「全部休眠」). Resolves once the process is
   * gone, which is what 「全部休眠」 needs: its receipt is followed by numbers that have already dropped.
   */
  sleep(): Promise<void> {
    if (this.state.running) return Promise.resolve();
    return this.sleepNow();
  }

  /**
   * #82/D120: the approval or the questionnaire on screen is waiting on nobody. Two clocks have to
   * agree before it is dropped — nobody has had a page in front for the whole threshold, *and* this
   * card has been hanging for the whole threshold itself. Without the second clock a card that pops
   * up an hour after you left would be thrown away on the very next tick, before you could even
   * come back. Expired ones get a line in the timeline saying which died; the session sleeps only
   * when nothing is left pending, and `close()` aborts first, so the interrupted turn still lands on
   * disk.
   */
  expireUnattended(cfg: Lifecycle): void {
    const now = Date.now();
    const hanging = (since: number) => now - since >= cfg.idleMs;
    for (const approval of [...this.approvals.values()]) {
      if (!hanging(approval.createdAt)) continue;
      const which = summarizeApproval(approval);
      this.answerApproval(approval.id, "cancel");
      this.notice(`「${which}」这条审批没有人看，已过期；那次工具调用已丢弃，需要的话重新发一次。`, "info", {
        code: "approval_expired",
        params: { p1: which },
      });
    }
    for (const ask of [...this.asks.values()]) {
      if (!hanging(ask.createdAt)) continue;
      this.cancelAsk(ask.id, "没有人看，已过期");
      this.notice("这个提问没有人看，已过期；这次提问已丢弃。", "info", { code: "ask_expired" });
    }
    // A card too young to expire is still somebody's to answer: taking the process down would drop
    // exactly the thing this rule exists to keep alive.
    if (this.approvals.size || this.asks.size) return;
    void this.sleepNow();
  }

  setScratchPaused(paused: boolean): void {
    if (!this.state.scratch) throw new Error("这个会话不是随手问");
    this.setState({ paused, starting: !paused }, { touch: false });
  }

  /** Stop 随手问 without discarding its transcript; only an explicit resume may start it again. */
  async pauseScratch(): Promise<void> {
    if (!this.state.scratch) throw new Error("这个会话不是随手问");
    if (this.state.running || this.state.starting) throw new Error("这一轮跑完才能暂停");
    if (this.state.paused) return;
    this.setState({ paused: true }, { touch: false });
    await this.close({ quiet: true });
    this.ownExitAt = Date.now();
    this.emitWs({ type: "session.state", session: this.state });
  }

  /** The process goes, messages and session file stay, the next message wakes it (D120). */
  private sleepNow(): Promise<void> {
    // Not re-entrant: the exit takes a while, and a second pass must not emit a second notice
    // (#79: the cap and 「全部休眠」 walk the same list the idle rule does).
    if (this.closing) return Promise.resolve();
    return this.close({ quiet: true }).then(() => {
      this.notice("会话已休眠（消息仍在，下次发消息会自动唤醒）", "info", { code: "session_slept" });
      this.emitWs({ type: "session.state", session: this.state });
    });
  }
}

export class SessionManager extends EventEmitter {
  private sessions = new Map<string, Session>();
  private gcTimer: NodeJS.Timeout | null = null;
  /** 有没有页面正在看某条会话（startGc 传进来的那条判断，D430 也用它）。 */
  private isWatched: (id: string) => boolean = () => false;
  private cache: { at: number; metas: SessionFileMeta[] } | null = null;
  private modelCache: { at: number; list: ModelInfo[] } | null = null;
  /** D150：`-ne` 的快速清单与带扩展的完整清单各自缓存、各自去重。 */
  private fastCache: { at: number; list: ModelInfo[] } | null = null;
  private fastLoading: Promise<ModelInfo[]> | null = null;
  private fullLoading: Promise<ModelInfo[]> | null = null;
  /** Pin / manual order / archive — the part of the sidebar the user owns (D46). */
  readonly manage = new Manage();
  /** 工作区 = 工程（一级分组），由 cwd 推导、拖过的用 override 钉死（#94）。 */
  readonly workspaces = new Workspaces();

  private cli: string;
  /** Loopback origin the child posts to; null disables the whole loopback channel. */
  private loopbackUrl: string | null;
  /** D462：自动评审的豁免名单与 2 倍水位动作，由 index.ts 在 AutoRunner 建好后接上。 */
  private autoReview: AutoReviewLifecycle | null = null;

  constructor(cli: string, loopbackUrl: string | null = null) {
    super();
    this.cli = cli;
    this.loopbackUrl = loopbackUrl;
  }

  /** Resolve the child that owns this token. Returns null for anything we did not spawn. */
  byLoopbackToken(token: string): Session | null {
    if (!token) return null;
    for (const s of this.sessions.values()) if (s.loopbackToken === token) return s;
    return null;
  }

  /**
   * The model catalog belongs to the pi install, not to a session, so it is fetched with a
   * throwaway rpc child and cached — models.json rarely changes mid-run.
   *
   * Two passes (D150). `modelsFast()` is the `-ne` child: 1–2 s, but it only knows the models the
   * pi install itself declares. `models()` is the full boot with extensions: 12–15 s here, and it
   * adds whatever extensions register (`qwen-pool/…`). The UI is handed the fast list first and
   * the full one when it lands, so a slow boot can no longer blank out the model sheet.
   */
  async modelsFast(force = false): Promise<ModelInfo[]> {
    if (!force && this.fastCache && Date.now() - this.fastCache.at < MODEL_TTL_MS) return this.fastCache.list;
    if (this.fastLoading) return this.fastLoading;
    this.fastLoading = fetchModels(this.cli, { fast: true })
      .then((list) => {
        this.fastCache = { at: Date.now(), list };
        return list;
      })
      .finally(() => {
        this.fastLoading = null;
      });
    return this.fastLoading;
  }

  async models(force = false): Promise<ModelInfo[]> {
    if (!force && this.modelCache && Date.now() - this.modelCache.at < MODEL_TTL_MS) return this.modelCache.list;
    if (this.fullLoading) return this.fullLoading;
    this.fullLoading = fetchModels(this.cli)
      .then((list) => {
        this.modelCache = { at: Date.now(), list };
        return list;
      })
      .finally(() => {
        this.fullLoading = null;
      });
    return this.fullLoading;
  }

  /** Session files on disk, cached briefly: reading 180+ headers on every message is wasteful. */
  private metas(): SessionFileMeta[] {
    const now = Date.now();
    if (this.cache && now - this.cache.at < 5000) return this.cache.metas;
    const metas = listSessionFiles(sessionsRoot());
    this.cache = { at: now, metas };
    this.syncNames(metas);
    return metas;
  }

  /** A newer `session_info` in the file (a terminal `/name`) beats a sidebar label this bridge owns. */
  private syncNames(metas: SessionFileMeta[]): void {
    const byId = new Map(metas.map((m) => [this.idOfFile(m), m]));
    for (const session of this.sessions.values()) {
      if (session.live) continue; // live sessions hear about it through pi's session_info_changed
      const meta = byId.get(session.state.id);
      if (!meta) continue;
      const name = preferredName(session.state.id, meta.name, meta.nameAt);
      if (name) session.adoptName(name);
    }
  }

  /**
   * 一份文件属于哪个会话。正常就是文件头的 id；分叉过的会话（见 `idFromSessionFile`）得用文件名里那个，
   * 否则侧栏的 ★ / 改名 / 归档 / 完成标记 / 工作区归位全对不上，`known()` 还会拒掉改名。
   */
  private idOfFile(meta: SessionFileMeta): string {
    return idFromSessionFile(meta.file) ?? meta.id;
  }

  /**
   * 按桥的 id 找它在磁盘上的那份文件：先认文件头，认不到再认文件名里的 id（精确相等，不是子串 ——
   * `locate("")` / `locate("1")` 这类没校验的 query 参数必须什么都拿不到，否则 404 守卫就失效了）。
   * 不认文件名，换一次脑就等于「历史全没了」。
   */
  private metaFor(id: string): SessionFileMeta | null {
    if (!id) return null;
    const metas = this.metas();
    return metas.find((m) => m.id === id) ?? metas.find((m) => this.idOfFile(m) === id) ?? null;
  }

  /** Disk sessions that no live process owns (read-only tail). */
  discover(): SessionFileMeta[] {
    return this.metas().filter((m) => !readLock(this.idOfFile(m)));
  }

  list(): SessionState[] {
    const seen = new Set<string>();
    // 同一份文件只出一条：id 分叉过的会话会以桥 id（live）和文件头 id（磁盘）各出现一次。
    const files = new Set<string>();
    const out: SessionState[] = [];
    const manage = this.manage.snapshot();
    // 工作区：override 优先，否则跟 cwd 的工程根走（只查缓存，不跑 git）。
    // #478：新组出现时按「组 → 最近活动天」插位，锚点是触发它的那个会话（R2/R5）；表惰性算一次。
    let days: Map<string, number> | null = null;
    const dayOf = (groupId: string) => (days ??= this.dayMap()).get(groupId) ?? -Infinity;
    // 「已交接」标记按 id 只解析一次 handoff.json（两个分支都要它，别各读一遍）。
    const handoffOf = (id: string): { handoffTo?: string } => {
      const to = readHandoffTo(id);
      return to ? { handoffTo: to } : {};
    };
    const flag = (id: string, cwd: string, updatedAt: number) => ({
      pinned: manage.pin.includes(id),
      archived: manage.archived.includes(id),
      ws: this.workspaces.groupFor(id, cwd, { anchorDay: dayKey(updatedAt), dayOf }),
    });
    /**
     * D453：徽标那一格「评审中」。两种会话都要填 —— 桥内存里的（接手过的）与盘上发现的。
     * 用计算值盖掉 `state.review`：会话休眠 / 重开之后那份内存态可能停在旧值，
     * 而 `active` 才是唯一真相。`null` 是「没有评审在跑」（不是 0，也不是不写）。
     */
    const review = (id: string): { review: number | null } => ({ review: reviewRunningCount(id) || null });
    /** 别人拿着这个会话吗：桥的 `.lock` 与终端的 `.tty.json` 都是按 id 存的（见下方调用处）。 */
    const lockedElsewhere = (id: string, fileId: string): boolean => {
      for (const key of new Set([id, fileId])) {
        const lock = readLock(key);
        if (lock && lock.pid !== process.pid) return true;
        if (readTtyLock(key)) return true;
      }
      return false;
    };
    for (const s of this.sessions.values()) {
      seen.add(s.state.id);
      if (s.state.file) files.add(s.state.file);
      // 随手问 is not one of the user's sessions (#86): it has no place in any listing, not even
      // for a moment. Defence in depth — its files already sit outside the scanned root.
      if (s.state.scratch) continue;
      const lock = readLock(s.state.id);
      // Copy: these flags must not leak into the live state a session broadcasts.
      out.push({
        ...s.state,
        ...flag(s.state.id, s.state.cwd, s.state.updatedAt),
        ...handoffOf(s.state.id),
        ...review(s.state.id),
        locked: Boolean((lock && lock.pid !== process.pid) || (!s.live && readTtyLock(s.state.id))),
      });
    }
    for (const meta of this.discover()) {
      const id = this.idOfFile(meta);
      if (seen.has(id) || files.has(meta.file)) continue;
      const finished = readFinishedAt(id);
      out.push({
        id,
        name: preferredName(id, meta.name, meta.nameAt) ?? meta.firstUserText?.slice(0, 40) ?? id.slice(0, 8),
        cwd: meta.cwd,
        file: meta.file,
        owned: false,
        running: false,
        // D162: 桥停机期间终端续写过（文件比完成标记新）就不算完成 —— 与 Session 构造同一判据。
        done: finished !== null && !finishedIsStale(finished, meta.mtime),
        updatedAt: Math.round(meta.mtime),
        startedAt: meta.startedAt,
        approvals: 0,
        asks: 0,
        origin: originOf(id),
        permission: readPermission(id),
        ...(meta.firstUserText ? { preview: meta.firstUserText } : {}),
        ...handoffOf(id),
        ...flag(id, meta.cwd, Math.round(meta.mtime)),
        ...review(id),
        // 锁有两种键：桥自己的 `<id>.lock`（桥 id）与 session-lock 扩展的 `<id>.tty.json`（pi 的 id）。
        // 分叉过的会话两者不同，两个都查 —— 漏了就变成“看着能写、其实终端还在写”。
        ...(lockedElsewhere(id, meta.id) ? { locked: true } : {}),
      });
    }
    // Pinned first, then the hand-made order, then the new ones by creation time (D45 + D46).
    out.sort((a, b) => this.manage.compare(a, b));
    return out;
  }

  /**
   * 换脑后接管壳里还活着的会话（D407）。壳的 snapshot 是唯一真相：里面有子进程的才算数 ——
   * 宁可让页面显示「只读预览」，也不能凭空多出一个写者。
   */
  async adoptLinked(ids: string[]): Promise<void> {
    if (!brainLink() || !ids.length) return;
    // 并行认领：attach 是异步的，串行时一条卡住的会话会把后面的都堵在 15 秒超时里。
    const results = await Promise.all(
      ids.map(async (id) => {
        const s = this.ensure(id);
        return { id, ok: s.live ? true : await s.adopt() };
      }),
    );
    for (const { id, ok } of results) {
      console.log(`[adopt] ${id} ${ok ? "接管了壳里的进程" : "没接管（锁在别处、壳里没有这个子进程，或认领失败）"}`);
    }
  }

  /** 换脑前把锁交出去（D407）：子进程还活着，新脑要能立刻接上。**不碰进程。** */
  releaseLocks(): void {
    for (const s of this.sessions.values()) {
      if (s.state.owned) releaseLock(s.state.id);
      s.state.owned = false;
    }
  }

  /** 真在跑一轮的会话数（热部署对话框上的那个数字）。 **/
  liveRunning(): number {
    return countRunning(this.sessions.values());
  }

  /** Sessions that some other process owns (e.g. the terminal) — read-only. */
  lockedIds(): string[] {
    const out: string[] = [];
    for (const m of this.metas()) {
      const id = this.idOfFile(m);
      const lock = readLock(id);
      if (lock && lock.pid !== process.pid) out.push(id);
    }
    return out;
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  /**
   * 自动评审用：这个会话归不归这个桥管（D462）。
   *
   * 不建会话对象、只认名册：换脑开机时 `AutoRunner.resume()` 比 `activate` 早，那一刻壳里活着的
   * 会话还没被认领进来（`get()` 拿不到）。以前它只能 `get()`，拿不到就把每条 running 的自动评审
   * 都判成「会话没了」——「换脑接回」实际上从来没接回来过。
   */
  knownId(id: string): boolean {
    return this.known(id);
  }

  /** Where a session works and logs, whether or not it is loaded. */
  locate(id: string): { cwd: string; file: string | null; startedAt?: string } | null {
    const s = this.sessions.get(id);
    if (s) return { cwd: s.state.cwd, file: s.state.file, startedAt: s.state.startedAt };
    const meta = this.metaFor(id);
    return meta ? { cwd: meta.cwd, file: meta.file, startedAt: meta.startedAt } : null;
  }

  /** Skill list for a session, or for a plain cwd when no session object is loaded yet. */
  async skillsFor(id: string, cwd?: string): Promise<SkillInfo[]> {
    const session = this.sessions.get(id);
    if (session) return session.skills();
    return rankSkills(scanSkills(cwd || process.cwd()));
  }

  private wire(session: Session): void {
    session.on("ws", (payload: any) => this.emit("ws", this.stateFrameWithWs(payload)));
    session.loopbackUrl = this.loopbackUrl;
    // #484: 阈值要在桥这边读（页面关着也得能压、能交接），所以把「解析三层」绑给会话。
    session.contextPolicyView = () => this.contextPolicyFor(session.state.id);
    session.on("handoff", (trigger?: { used?: number; window?: number; percent?: number }) => {
      void this.startHandoff(session.state.id, { ...trigger }).catch(() => {
        /* startHandoff 自己通知并回滚 */
      });
    });
    session.on("state", (state: SessionState) => this.emitState(state));
    session.on("approval", (approval: ApprovalRequest) => this.emit("approval", approval));
    session.on("ask", (ask: AskRequest, tool: string) => this.emit("ask", ask, tool));
    session.on("ask-resolved", (sessionId: string, id: string, status: string) =>
      this.emit("ask-resolved", sessionId, id, status),
    );
    session.on("approval-resolved", (sessionId: string, id: string, decision: string) =>
      this.emit("approval-resolved", sessionId, id, decision),
    );
  }

  private ensure(id: string): Session {
    const existing = this.sessions.get(id);
    if (existing) return existing;
    const meta = this.metaFor(id);
    const session = new Session(this.cli, meta, { id });
    this.wire(session);
    if (!session.live) session.startTail();
    this.sessions.set(id, session);
    return session;
  }

  async create(
    cwd: string,
    name?: string,
    launch: LaunchOptions = {},
    opts: { scratch?: boolean } = {},
  ): Promise<Session> {
    let isDir = false;
    try {
      isDir = fs.statSync(cwd).isDirectory();
    } catch {
      /* reported below */
    }
    if (!isDir) throw new Error(`工作目录不存在：${cwd}`);
    const id = crypto.randomUUID();
    writeLaunch(id, launch);
    const session = new Session(this.cli, null, { id, name });
    session.state.cwd = cwd;
    // Before startLive: the spawn reads these (--session-dir, and the gate's allow file).
    if (opts.scratch) {
      session.state.scratch = true;
      session.state.permission = "readonly";
      writePermission(id, "readonly");
    }
    // D161: before startLive — the gate reads the allow file when pi spawns.
    await session.pinPermission();
    this.wire(session);
    this.sessions.set(id, session);
    // D355：`session.state` 在 `startLive()` 里就会发出来（页面靠它当场建出会话），而它会带
    // `ws` = 这个 cwd 的组 id，页面拿到后要去手里的工作区快照里找这个组 —— 组是刚建的就先
    // 把快照发出去，否则那一帧查不到组，第二排会闪一下空的置顶横排。
    const hadGroup = Boolean(this.workspaces.lookup(id, cwd));
    const ws = this.workspaces.groupFor(id, cwd, this.place());
    if (!hadGroup) this.emit("ws", { type: "workspaces", workspace: this.workspaces.snapshot() });
    await session.startLive({ resume: false, cwd, ws, name });
    // 随手问不是用户的会话（#86），不占置顶。
    if (!opts.scratch) this.pinNew(id);
    this.emitState(session.state);
    // 新会话可能开在一个 workspace 缓存里从没有的目录里：补缓存并广播新快照（见 refreshWorkspaces）。
    void this.refreshWorkspaces();
    return session;
  }

  /**
   * D349：新建即置顶 —— 不管从哪个入口建出来（开新会话面板的任一按钮、交给 agent、分叉 / 复制、
   * 导入、接棒），新会话都落到 pin 列表末尾（挨着横条的 ＋），并把排列广播给所有页面。
   * 只加不减：别的会话（包括分叉 / 接棒的原会话）的置顶一概不动。
   */
  private pinNew(id: string): void {
    this.manage.pinLast(id);
    this.emit("ws", { type: "manage", ...this.manageSnapshot() });
  }

  /**
   * 会话快照补上它所在的组（`ws`）。页面按会话反查工作区时有几条来源：override、
   * 列表条目的 `ws`、会话快照的 `ws`，最后才轮得到 `keys[cwd]`；`session.state` 这条帧是
   * 页面**当场建出会话**的唯一依据（新建、跑起来、改状态都走它），所以它必须自带 `ws`，
   * 否则新目录里的会话在页面里没有工作区 —— 横排的置顶会整条空掉，胶囊也丢工作区色点。
   *
   * 现算而不是缓存：拖动、改名、合并工作区之后旧值就是错的。查表用 `lookup()` 而不是
   * `groupFor()`：发帧是热读路径，不该顺手往工作区表里写组（`Workspaces.lookup` 的注释）。
   */
  stateWithWs<T extends { id: string; cwd?: string; ws?: string }>(state: T): T {
    const ws = this.workspaces.lookup(state.id, state.cwd ?? "");
    return ws ? { ...state, ws } : state;
  }

  /** 会话自己发出的帧里，只有 `session.state` 需要补 ws，其余原样转发。 */
  private stateFrameWithWs(payload: any): any {
    if (payload?.type !== "session.state" || !payload.session) return payload;
    return { ...payload, session: this.stateWithWs(payload.session) };
  }

  private emitState(state: SessionState): void {
    this.emit("ws", { type: "session.state", session: this.stateWithWs(state) });
  }

  /**
   * 补一次工作区缓存并广播（客户端连上、`ws.list`、新建会话之后都走这里，有改动才广播）。
   *
   * `keys` 是惰性补的（`resolve()` 跑 git 才知道 worktree 的真根），而 `resolve()` 原来只在
   * 客户端连上时跑一次：页面**先开着**、随后在新目录里开新会话，这个目录就既不在 `keys` 里、
   * 会话条目也没有 `ws` —— 页面的 `wsOf()` 三条来源全空，第二排的置顶随之清空。
   */
  async refreshWorkspaces(): Promise<void> {
    try {
      await this.refreshWorkspacesNow();
    } catch {
      /* 补缓存失败只影响分组精度，不影响会话本身 —— 随手调的补丁，不往上抛（D355）。 */
    }
  }

  private async refreshWorkspacesNow(): Promise<void> {
    if (!(await this.resolveWorkspaces())) return;
    this.emit("ws", { type: "workspaces", workspace: this.workspaces.snapshot() });
    this.emit("ws", { type: "sessions.list", sessions: this.list(), workspace: this.workspaces.snapshot() });
  }

  /** `manage` 帧的正文：置顶 / 归档 / 标签 + 工作区排列。桥里所有广播 manage 的地方共用这一份。 */
  manageSnapshot(): { manage: ReturnType<Manage["snapshot"]>; workspace: ReturnType<Workspaces["snapshot"]> } {
    return { manage: this.manage.snapshot(), workspace: this.workspaces.snapshot() };
  }

  // ------------------------------------------------------------ 随手问 (#86)

  /** The one live 随手问. Bridge-side only: nothing is persisted, so a restart forgets it. */
  private scratchId: string | null = null;
  /** Two tabs may toggle together; serialize lifecycle changes so close and resume cannot cross. */
  private scratchTransition: Promise<void> = Promise.resolve();

  private async serializeScratch<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.scratchTransition;
    let release!: () => void;
    this.scratchTransition = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  /**
   * 随手问 (#86): a session that is on no list, has its own longer idle rule and is never reaped by
   * the watermark. Opened lazily — the first click pays the cold start, nothing after it does — and
   * woken the ordinary way (resume) when it has slept.
   */
  async scratchSession(): Promise<Session> {
    if (this.scratchId) {
      const existing = this.sessions.get(this.scratchId);
      if (existing) {
        if (!existing.live && !existing.state.paused) await this.openLive(this.scratchId);
        return existing;
      }
      this.scratchId = null;
    }
    ensureDir(scratchCwd());
    ensureDir(scratchSessionsDir());
    const session = await this.create(
      scratchCwd(),
      SCRATCH_NAME,
      { tools: SCRATCH_TOOLS, thinking: SCRATCH_THINKING },
      { scratch: true },
    );
    this.scratchId = session.state.id;
    return session;
  }

  /** 「清空」: a fresh session inside the same pi process (#86), or an empty paused one (#367). */
  async clearScratch(): Promise<Session> {
    const session = await this.scratchSession();
    await session.scratchClear();
    return session;
  }

  async pauseScratch(): Promise<Session> {
    return this.serializeScratch(async () => {
      if (!this.scratchId) throw new Error("随手问还没有打开");
      const session = this.sessions.get(this.scratchId);
      if (!session) throw new Error("随手问还没有打开");
      await session.pauseScratch();
      return session;
    });
  }

  async resumeScratch(): Promise<Session> {
    return this.serializeScratch(async () => {
      if (!this.scratchId) throw new Error("随手问还没有打开");
      const session = this.sessions.get(this.scratchId);
      if (!session) throw new Error("随手问还没有打开");
      if (!session.state.paused) throw new Error("随手问没有暂停");
      session.setScratchPaused(false);
      try {
        await this.openLive(session.state.id);
      } catch (err) {
        session.setScratchPaused(true);
        throw err;
      }
      return session;
    });
  }

  isPausedScratch(id: string): boolean {
    const session = this.sessions.get(id);
    return Boolean(session?.state.scratch && session.state.paused);
  }

  /**
   * `/reload` (#26): pi re-reads settings, extensions, skills, templates and context files only at
   * startup over RPC, so the web's reload is a restart of this session's pi — history stays on disk.
   */
  async reload(id: string): Promise<Session> {
    const session = this.sessions.get(id);
    if (!session?.live) throw new Error("这个会话没有在运行，下次接管时自然就是最新的设置");
    if (session.state.running) throw new Error("这一轮还在跑，结束后再重新加载");
    await session.close({ quiet: true });
    session.ownExitAt = Date.now();
    return this.openLive(id);
  }

  // ------------------------------------------------------------ tree / fork / clone / import (#17)

  /**
   * The session's user messages as a tree: each one hangs under the nearest earlier user message
   * on its own path. `current` marks the branch pi would resume (D74). Read straight from the file,
   * so it works for read-only sessions too.
   */
  tree(id: string): { nodes: TreeNode[]; truncated: boolean } {
    const where = this.locate(id);
    if (!where?.file || !fs.existsSync(where.file)) return { nodes: [], truncated: false };
    const { entries, truncated } = loadEntries(where.file);
    const byId = new Map<string, SessionEntry>();
    for (const e of entries) if (e?.id) byId.set(e.id, e);
    const onBranch = new Set(currentBranch(entries).map((e) => e.id));
    const isUser = (e: SessionEntry | undefined) => e?.type === "message" && e.message?.role === "user";
    const nodes: TreeNode[] = [];
    for (const e of entries) {
      if (!isUser(e)) continue;
      let parent: string | null = null;
      const seen = new Set<string>();
      let cur = typeof e.parentId === "string" ? byId.get(e.parentId) : undefined;
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (isUser(cur)) {
          parent = cur.id;
          break;
        }
        cur = typeof cur.parentId === "string" ? byId.get(cur.parentId) : undefined;
      }
      const text = titleFromUserText(contentText(e.message.content)) ?? "（图片）";
      nodes.push({ id: e.id, parent, text: text.slice(0, 160), ts: e.timestamp ?? null, current: onBranch.has(e.id) });
    }
    return { nodes, truncated };
  }

  /**
   * `/fork` (before a user message: the history up to it becomes a new session and the message's
   * text comes back for the editor) and `/clone` (the current branch, whole).
   *
   * Done with pi's own SessionManager loaded from the installed package, in this process:
   * `open()` only reads the source and `createBranchedSession()` writes the *new* file exactly as
   * pi's /fork would (header with parentSession, labels, compaction re-chaining). A throwaway
   * `pi --mode rpc --session <file>` was tried first and rejected: opening a session runs model
   * resolution, which can append a thinking_level_change entry to the SOURCE file — a second
   * writer on a file a terminal may own (D8).
   */
  async branchOff(
    id: string,
    how: { entryId?: string; index?: number; text?: string } | "clone",
  ): Promise<{ sessionId: string; text: string | null }> {
    const where = this.locate(id);
    if (!where?.file || !fs.existsSync(where.file))
      throw new Error("这个会话还没有写到磁盘，发过一条消息之后才能分叉 / 复制");
    // open() migrates v1/v2 files by rewriting them in place: never do that to a file we do not own.
    const header = readHeader(where.file);
    if (header?.version !== 3) throw new Error("这个会话文件是旧格式，先在终端里用 pi 打开一次让它升级，再来分叉");
    const { SessionManager: PiSessions } = await this.piSessionModule();
    const sm = PiSessions.open(where.file, path.dirname(where.file));
    let targetLeafId: string | null;
    let text: string | null = null;
    if (how === "clone") {
      targetLeafId = sm.getLeafId();
      if (!targetLeafId) throw new Error("这个会话是空的，没有可复制的内容");
    } else {
      const isUser = (e: any) => e?.type === "message" && e.message?.role === "user";
      let entry = how.entryId ? sm.getEntry(how.entryId) : undefined;
      if (!isUser(entry) && typeof how.index === "number") {
        // Live items carry bridge ids, not entry ids: find the message among the current branch's.
        // Both sides go through normalizeUserText: the file holds `/skill:x` expanded, the web sends
        // the folded command back, so compare what a human would see, not the stored bytes.
        const users = (sm.getBranch(sm.getLeafId()) as any[]).filter(isUser);
        const byIndex = users[how.index];
        if (
          byIndex &&
          (!how.text || normalizeUserText(contentText(byIndex.message.content)) === normalizeUserText(how.text))
        )
          entry = byIndex;
        else if (how.text) {
          const want = normalizeUserText(how.text);
          entry = [...users].reverse().find((u) => normalizeUserText(contentText(u.message.content)) === want);
        }
      }
      if (!isUser(entry)) throw new Error("在会话文件里找不到这条消息（可能还没写盘），刷新后再试");
      targetLeafId = entry.parentId ?? null;
      text = displayUserText(contentText(entry.message.content));
    }
    if (targetLeafId) {
      const file = sm.createBranchedSession(targetLeafId);
      if (file && fs.existsSync(file)) {
        this.cache = null;
        const meta = readMeta(file);
        this.emit("ws", { type: "sessions.list", sessions: this.list(), workspace: this.workspaces.snapshot() });
        // 分叉写出的新文件按 pi 的规矩命名（`<时间>_<新 id>.jsonl`），名字里的 id 就是列表认的那个。
        const id = idFromSessionFile(file) ?? meta?.id ?? "";
        if (id) this.pinNew(id);
        return { sessionId: id, text };
      }
    }
    // Forking at the very first message leaves nothing to keep (pi writes no empty file either):
    // that is a new session in the same folder with the message back in the editor.
    let cwdOk = false;
    try {
      cwdOk = fs.statSync(where.cwd).isDirectory();
    } catch {
      /* reported below */
    }
    if (!cwdOk) throw new Error(`会话的工作目录已经不存在：${where.cwd}`);
    const fresh = await this.create(where.cwd);
    return { sessionId: fresh.state.id, text };
  }

  /** pi's session-manager module from the installed package (see pimods.ts). */
  private piSessionModule(): Promise<any> {
    return piModule(this.cli, "core/session-manager.js");
  }

  /**
   * `/import <path>`: what pi's importFromJsonl does — copy the file (never move, never overwrite)
   * into the session folder for its cwd, then it is an ordinary session on the list.
   */
  importFile(source: string): { sessionId: string } {
    const src = path.resolve(source.trim().replace(/^"(.*)"$/, "$1"));
    if (!src.endsWith(".jsonl") || !fs.existsSync(src) || !fs.statSync(src).isFile())
      throw new Error(`不是一个存在的 .jsonl 文件：${src}`);
    const meta = readMeta(src);
    if (!meta) throw new Error("文件第一行不是 pi 的会话头（type: session），不能导入");
    // 复制过来名字不变，列表认的就是这个名字里的 id（见 idFromSessionFile）；不是新发现一个 "-1" 会话。
    const id = idFromSessionFile(src) ?? meta.id;
    if (this.metaFor(id)) throw new Error(`会话 ${id} 已经在列表里了`);
    const root = sessionsRootInfo();
    // pi's layout: a custom session dir is flat; the default one has a folder per cwd.
    const dir =
      root.source === "default" || root.source === "PI_AGENT_DIR" ? path.join(root.dir, encodeCwd(meta.cwd)) : root.dir;
    fs.mkdirSync(dir, { recursive: true });
    const { name, ext } = path.parse(path.basename(src));
    let dest = path.join(dir, `${name}${ext}`);
    for (let n = 1; fs.existsSync(dest); n++) dest = path.join(dir, `${name}-${n}${ext}`);
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
    this.cache = null;
    this.emit("ws", { type: "sessions.list", sessions: this.list(), workspace: this.workspaces.snapshot() });
    this.pinNew(id);
    return { sessionId: id };
  }

  /** Only ids this bridge spawned or found on disk; anything else from a client is refused. */
  private known(id: string): boolean {
    return Boolean(id) && (this.sessions.has(id) || Boolean(this.metaFor(id)));
  }

  /** Sidebar rename. Live sessions also write the name into the session file through pi. */
  async rename(id: string, name: string): Promise<Session> {
    // Only rename sessions we can actually show: `ensure` would otherwise materialize a phantom.
    if (!this.known(id)) throw new Error("找不到这个会话");
    const session = this.ensure(id);
    await session.rename(name);
    this.emitState(session.state);
    return session;
  }

  /**
   * pi 自己的压缩是兜底（`窗口 − reserveTokens`，默认 16384）；这里读它两次：一次当 UI 的「上限」，
   * 一次当桥的压低线（见 `effectiveLine`）。没写的项目算「跟随全局」，两份都没写就是开。
   */
  async compactionEnabled(cwd: string | null): Promise<boolean> {
    return (await this.readContextSettings(cwd)).compaction;
  }

  // ------------------------------------------------------------ 上下文阈值 / 交接 (#484)

  /** readSettings 要读盘且是异步的；按 cwd 缓存 1.5 秒，每条消息刷新一次 stats 也不会变成慢查询。 */
  private settingsCache = new Map<
    string,
    { at: number; global: ContextSettings; project: ContextSettings; compaction: boolean }
  >();
  /** 每会话一把：同一时刻只允许一个交接流程。 */
  private handoffs = new Set<string>();

  /** settings.set 落盘后调用：否则改完要等缓存过期才生效。 */
  dropContextCache(): void {
    this.settingsCache.clear();
  }

  private async readContextSettings(cwd: string | null): Promise<{
    global: ContextSettings;
    project: ContextSettings;
    compaction: boolean;
  }> {
    const key = cwd ?? "";
    const hit = this.settingsCache.get(key);
    if (hit && Date.now() - hit.at < 1500) return hit;
    let compaction = true;
    let global: ContextSettings = {};
    let project: ContextSettings = {};
    try {
      const view = await readSettings(this.cli, "global", null);
      global = contextFromSettings(view.json);
      compaction = compactionEnabledFrom(view.json) ?? true;
    } catch {
      /* 读不到就按默认：开 */
    }
    if (cwd) {
      try {
        const view = await readSettings(this.cli, "project", cwd);
        project = contextFromSettings(view.json);
        compaction = compactionEnabledFrom(view.json) ?? compaction;
      } catch {
        /* 项目没有设置文件很常见 */
      }
    }
    const entry = { at: Date.now(), global, project, compaction };
    this.settingsCache.set(key, entry);
    return entry;
  }

  /** 会话 > 项目 > 全局，再乘上当前模型的窗口。窗口未知时两条线都是 null（不猜）。 */
  async contextPolicyFor(id: string): Promise<ContextPolicyView> {
    const session = this.sessions.get(id);
    const cwd = session?.state.cwd ?? this.metaFor(id)?.cwd ?? null;
    const layers = await this.readContextSettings(cwd);
    const usage = session?.contextUsage() ?? { used: null, window: null };
    return policyView({
      layers: { global: layers.global, project: layers.project, session: readContextOverride(id) },
      compactionEnabled: layers.compaction,
      window: usage.window,
      used: usage.used,
    });
  }

  /**
   * 会话级覆盖只钉它真改了的键；`null` 是「恢复跟随」。校验按 **解析后** 的两条线比（5–90、至少差 5 点），
   * 所以覆盖值与项目值撞车时会被拦下来，而不是静默改掉一个。
   */
  /**
   * #484：项目/全局的阈值是直接写进 pi settings.json 的（设置台那条路），保存前也得按「当时解析出来的
   * 两个生效值」校验一次 —— 否则两条相等只会在判定时被悄悄夹开，用户永远不知道自己设错了。
   */
  async validateLayerSettings(
    scope: "global" | "project",
    cwd: string | null,
    patch: Record<string, unknown>,
  ): Promise<ContextError | null> {
    const keys = ["web.autoCompactPercent", "web.autoHandoffEnabled", "web.autoHandoffPercent"];
    if (!keys.some((key) => key in patch)) return null;
    const layers = await this.readContextSettings(scope === "project" ? cwd : null);
    const draft: ContextSettings = { ...(scope === "project" ? layers.project : layers.global) };
    const percent = (value: unknown): number | null =>
      value === null || value === undefined ? null : parsePercent(value as any);
    if ("web.autoCompactPercent" in patch) {
      const value = percent(patch["web.autoCompactPercent"]);
      if (value === null) delete draft.autoCompactPercent;
      else draft.autoCompactPercent = value;
    }
    if ("web.autoHandoffEnabled" in patch) {
      const raw = patch["web.autoHandoffEnabled"];
      if (raw === null || raw === undefined) delete draft.autoHandoffEnabled;
      else draft.autoHandoffEnabled = raw === true || raw === "true";
    }
    if ("web.autoHandoffPercent" in patch) {
      const value = percent(patch["web.autoHandoffPercent"]);
      if (value === null) delete draft.autoHandoffPercent;
      else draft.autoHandoffPercent = value;
    }
    const resolved =
      scope === "project"
        ? resolveContext({ global: layers.global, project: draft, session: {} }, layers.compaction)
        : resolveContext({ global: draft, project: {}, session: {} }, layers.compaction);
    return validateContext(resolved);
  }

  async setContextPolicy(
    id: string,
    patch: ContextSettings,
  ): Promise<{ policy: ContextPolicyView; error: ContextError | null }> {
    if (!this.known(id)) throw new Error("找不到这个会话");
    const session = this.ensure(id);
    const next: ContextSettings = { ...readContextOverride(id) };
    for (const key of ["autoCompactPercent", "autoHandoffEnabled", "autoHandoffPercent"] as const) {
      if (!(key in patch)) continue;
      const value = patch[key];
      if (value === null || value === undefined) delete next[key];
      else (next as Record<string, unknown>)[key] = value;
    }
    const layers = await this.readContextSettings(session.state.cwd);
    const resolved = resolveContext(
      { global: layers.global, project: layers.project, session: next },
      layers.compaction,
    );
    let error = validateContext(resolved);
    // 自动交接一旦武装起来，每一次到线都会要求 `/handoff` 能展开：活着的会话当场查一次，别等触发才发现。
    if (!error && resolved.handoffOn && resolved.handoffPercent !== null && session.live) {
      if (!(await this.hasHandoffSkill(session))) error = { code: "skill" };
    }
    if (!error) {
      writeContextOverride(id, next);
      session.rearmAutoCompact();
    }
    const usage = session.contextUsage();
    const policy = policyView({
      layers: { global: layers.global, project: layers.project, session: next },
      compactionEnabled: layers.compaction,
      window: usage.window,
      used: usage.used,
    });
    if (!error) this.emit("ws", { type: "context.policy", sessionId: id, policy });
    return { policy, error };
  }

  /** 交接靠用户自己的 `/handoff` 技能（它 `disable-model-invocation`，模型不能主动跑它）。 */
  async hasHandoffSkill(session: Session): Promise<boolean> {
    try {
      const list = await session.commands();
      return list.some((c) => /^(?:skill:)?handoff$/i.test(c.name));
    } catch {
      return false;
    }
  }

  /** true = 确实停下来了；false = 超时还在跑（交接要按失败处理，别对着跑着的会话发提示）。 */
  private waitQuiet(session: Session, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (!session.state.running) return resolve(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      function finish(settled: boolean) {
        clearTimeout(timer);
        session.off("state", check);
        resolve(settled);
      }
      const check = (state: SessionState) => {
        if (!state.running) finish(true);
      };
      session.on("state", check);
    });
  }

  /** 文档写完才算数：出现过、够大、停在同一个大小 1.5 秒。5 分钟没等到就放弃。 */
  private async waitForDoc(session: Session, file: string, timeoutMs: number): Promise<boolean> {
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const started = Date.now();
    let lastSize = -1;
    let stableAt = 0;
    /** 这一轮结束时的那一秒：写文档的 Write 可能就落在最后一次轮询之后，结束时再多看几眼。 */
    let endedAt = 0;
    while (Date.now() - started < timeoutMs) {
      let size = -1;
      try {
        size = fs.statSync(file).size;
      } catch {
        /* 还没写 */
      }
      if (size > 200) {
        if (size !== lastSize) {
          lastSize = size;
          stableAt = Date.now();
        } else if (Date.now() - stableAt > 1500) {
          return true;
        }
      } else if (!session.state.running && Date.now() - started > 2000) {
        // 这一轮已经结束，文件却没长出来：不用傻等满 5 分钟。
        // 但 `running` 变 false 和文档落盘可能是同一毫秒的两件事（技能写完立刻收轮），
        // 直接判死会把已经写好的文档当成没写（真 e2e 里就撞上过：文档 22:33:57 落盘，
        // 同一秒判了失败）—— 所以先给它 3 秒的缓冲再看。
        if (!endedAt) endedAt = Date.now();
        else if (Date.now() - endedAt > 3000) return false;
      } else {
        endedAt = 0;
      }
      await pause(400);
    }
    return false;
  }

  /**
   * #484 交接：中断 → 让旧会话用 `/handoff` 把现场写进固定路径的文档 → 同 cwd 建 **全新空会话**
   * （只继承权限/模型/启动参数/会话级阈值）→ 让它先读文档再继续 → 旧会话停摆、归档、记下后继。
   *
   * 复制消息树会把上下文原样带过去，正好丢了交接的意义；所以这里就是「同目录的新会话」。
   * 失败只通知、不推进：旧会话还能接着用，5 分钟内不再自动重试（见 `maybeContextAction`）。
   */
  async startHandoff(
    id: string,
    opts: { manual?: boolean; used?: number | null; window?: number | null; percent?: number | null } = {},
  ): Promise<void> {
    // 磁盘上的会话（桥重启后还没打开过的）也要能交接，所以和 rename 一样 known + ensure。
    if (!this.known(id)) throw new Error("找不到这个会话");
    const session = this.ensure(id);
    if (this.handoffs.has(id) || session.handoffPending) return;
    // 先占位再等：openLive 要等 pi 起来，这期间每次 stats 都会再喊一次交接。
    this.handoffs.add(id);
    session.handoffPending = true;
    if (!session.live) {
      try {
        await this.openLive(id);
      } catch (error) {
        session.handoffPending = false;
        this.handoffs.delete(id);
        throw error;
      }
    }
    if (!(await this.hasHandoffSkill(session))) {
      session.handoffPending = false;
      this.handoffs.delete(id);
      throw new Error("没装 handoff 技能（/skill:handoff），交接没法生成文档");
    }
    const emitPhase = (phase: string, extra: Record<string, unknown> = {}) =>
      this.emit("ws", { type: "handoff.state", sessionId: id, phase, manual: Boolean(opts.manual), ...extra });
    const doc = statePath("handoff", `${id}-${Date.now()}.md`);
    // 新会话建出来之后才失败的，退出时把它收走：半成品接棒会话挂在列表里只会让人困惑。
    let created: Session | null = null;
    try {
      emitPhase("interrupting");
      // 正在跑的那一轮（以及它带的后台子代理）就地终止：交接要的是稳定的现场。
      if (session.state.running) {
        session.abort();
        if (!(await this.waitQuiet(session, 10_000))) {
          throw new Error("中断这一轮超时（10 秒还没停下来）；会话还在跑，交接没有开始。");
        }
      }
      const stopped = this.stopBackgroundOf(session);
      let why = "用户手动发起交接";
      if (!opts.manual) {
        const percent = opts.percent != null ? ` ${Math.round(opts.percent)}%` : "";
        const window = opts.window ? `（窗口 ${Math.round(opts.window / 1000)}K）` : "";
        why = `上下文到了自动交接线${percent}${window}`;
      }
      // 只读/需确认下唯一放行的写入：这一个文档。
      writeHandoffPath(id, doc);
      emitPhase("writing");
      await session.prompt(
        `/skill:handoff 把当前会话的交接文档写到这个绝对路径：${doc}\n` +
          `${why}；上一轮已被中断，后台子代理也被终止（${stopped} 个）。\n` +
          "只写这一个文件，不要改动工作区的其他文件。文档里写明：任务停在哪里、已经做完什么、" +
          "还有哪些没做、下一步该做什么。写完只回一句「交接文档已写好」，不要继续做事。",
      );
      const ready = await this.waitForDoc(session, doc, 5 * 60_000);
      if (!ready) throw new Error("5 分钟内没等到交接文档；这个会话还能继续用，什么也没改。");
      emitPhase("forking");
      const next = await this.create(session.state.cwd, `${session.state.name ?? "会话"}（接棒）`, readLaunch(id));
      created = next;
      const permission = readPermissionFile(id);
      if (permission) {
        writePermission(next.state.id, permission.mode, permission.from);
        next.applyPermission(permission.mode);
      }
      writeContextOverride(next.state.id, readContextOverride(id));
      emitPhase("starting", { newId: next.state.id });
      // 不等这一轮跑完：pi 的 prompt 响应可能到整轮结束才回来，盯着它会让「交接完成」迟到一整个
      // 任务（UI 卡在「交接进行中」，而新会话其实已经在干活了）。发出去就算交付，失败只提示。
      void next
        .prompt(
          `（来自${opts.manual ? "手动" : "自动"}交接）先读这份交接文档：${doc}
` + "然后按里面的「下一步」继续这个任务。文档里提到的文件与决定就是当前的现场，不要从头再来一遍。",
        )
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          this.emit("ws", {
            type: "notice",
            sessionId: next.state.id,
            text: `新会话没接上第一条消息：${reason}（交接文档在 ${doc}，可以直接让它读）`,
            level: "error",
          });
        });
      session.state.handoffTo = next.state.id;
      writeHandoffTo(id, next.state.id);
      // 接棒的会话已经在 create() 里置顶（D349），这里不再重复。
      this.emitState(session.state);
      // 先报完成，再收旧会话：归档回声会让页面「当前会话被归档 → 切邻居 / 回空态」，
      // 排在 done 前面的话，done 到达时页面已经不在旧会话上，看起来就是「交接完成了但页面空白」。
      emitPhase("done", { newId: next.state.id });
      // 旧会话到此为止：停 pi、归档。它不再自动压缩/交接，翻回去只是读历史。
      void session.close({ quiet: true }).catch(() => {});
      this.manage.setArchived([id], true);
      this.emit("ws", { type: "manage", manage: this.manage.snapshot() });
    } catch (error) {
      session.noteHandoffFailure();
      const message = error instanceof Error ? error.message : String(error);
      if (created) {
        void created.close({ quiet: true }).catch(() => {});
        this.manage.setArchived([created.state.id], true);
        this.emit("ws", { type: "manage", manage: this.manage.snapshot() });
      }
      const text = created
        ? `交接没有完成：${message}（交接文档在 ${doc}，新会话已收走；这个会话还能继续用）`
        : `交接没有完成：${message}`;
      this.emit("ws", { type: "notice", sessionId: id, text, level: "error" });
      emitPhase("failed", { message, doc });
    } finally {
      this.handoffs.delete(id);
      session.handoffPending = false;
      writeHandoffPath(id, null);
      this.emit("ws", { type: "context.policy", sessionId: id, policy: await this.contextPolicyFor(id) });
    }
  }

  /** 交接前把子代理卡片收干净：真正的子进程随 `abort`/会话关闭走，桥只能负责不再追踪它们。 */
  private stopBackgroundOf(session: Session): number {
    const runs = session.backgroundRuns().filter((r) => r.state === "running");
    session.dropBackground();
    if (runs.length) {
      this.emit("ws", {
        type: "notice",
        sessionId: session.state.id,
        text: `交接前终止了 ${runs.length} 个后台子代理`,
        level: "warn",
      });
    }
    return runs.length;
  }

  /** Composer permission button: persisted per session, picked up by the gate on the next tool call. */
  setPermission(id: string, mode: PermissionMode): Session {
    if (!this.known(id)) throw new Error("找不到这个会话");
    const session = this.ensure(id);
    writePermission(id, mode);
    session.applyPermission(mode);
    return session;
  }

  /**
   * D161: the startup scan. Every session on disk gets pinned on the run that first sees it, and
   * never again (the file exists after that) — so this is a one-time cost per session, not per boot.
   */
  async pinAll(): Promise<number> {
    let pinned = 0;
    for (const meta of this.metas()) {
      const id = this.idOfFile(meta);
      // The file is the whole point of the pin, and it is also the early exit: `ensure()` here would
      // give every never-opened session on disk a Session object plus its 400 ms tail timer.
      if (fs.existsSync(allowFile(id))) continue;
      try {
        const mode = (await defaultPermission(this.cli, meta.cwd)).mode;
        writePermission(id, mode, "default");
        // A session that happens to be live keeps its in-memory state in step; disk-only ones need
        // nothing beyond the file — the gate reads it at spawn time.
        this.sessions.get(id)?.applyPermission(mode);
        pinned++;
      } catch (err) {
        // One unwritable file must not stop the sweep, but it should be visible in the log.
        console.error(`[permission] 钉不住 ${id}：`, err);
      }
    }
    return pinned;
  }

  /**
   * Sessions still sitting on a pinned default (`from: "default"`, or no file at all). `cwd` limits
   * it to one project — the settings sheet asks for the scope it is editing.
   */
  permissionDefaultSessions(cwd: string | null): { total: number } {
    return { total: this.defaultPermissionSessions(cwd).length };
  }

  /** The sessions behind `permissionDefaultSessions`, with the cwd each one pins against. */
  private defaultPermissionSessions(cwd: string | null): { id: string; cwd: string }[] {
    // Live sessions may not have a file on disk yet (a fake pi never writes one), so walk both.
    // 随手问 is not the user's session (#86) and its readonly mode is not a pinned default.
    const where = new Map<string, string>();
    for (const meta of this.metas()) where.set(this.idOfFile(meta), meta.cwd ?? "");
    for (const s of this.sessions.values()) {
      if (s.state.scratch) continue;
      if (!where.has(s.state.id)) where.set(s.state.id, s.state.cwd ?? "");
    }
    const want = cwd ? normalizeDir(cwd) : "";
    const out: { id: string; cwd: string }[] = [];
    for (const [id, dir] of where) {
      if (want && normalizeDir(dir) !== want) continue;
      const file = readPermissionFile(id);
      if (file && file.from !== "default") continue;
      out.push({ id, cwd: dir });
    }
    return out;
  }

  /**
   * 「应用到现有会话」: rewrite every pinned default to today's default, each session against its own
   * cwd (project settings differ per project). Manual picks are never touched.
   */
  async applyDefaultPermission(cwd: string | null): Promise<number> {
    let applied = 0;
    for (const target of this.defaultPermissionSessions(cwd)) {
      let mode: PermissionMode;
      try {
        mode = (await defaultPermission(this.cli, target.cwd || null)).mode;
      } catch (err) {
        console.error(`[permission] 解析不了 ${target.id} 的默认权限：`, err);
        continue;
      }
      writePermission(target.id, mode, "default");
      // Same as pinAll: only a live session has state to nudge, and `ensure()` would create one.
      this.sessions.get(target.id)?.applyPermission(mode);
      applied++;
    }
    return applied;
  }

  /** Explicit takeover: the web becomes the single writer for a session file. */
  async claim(id: string): Promise<Session> {
    const session = await this.openLive(id);
    // #200: 接管也是「重试」的入口 —— pi 已经活着时 `openLive` 什么也不做，但失败的那几条还在
    // 等一个人点一下，所以直接沿这条现成的路径补发，不新增协议帧。
    session.retryBootMessages();
    this.emitState(session.state);
    return session;
  }

  /**
   * #201: 一个会话同时只拉起一次 pi。接管与发消息是两条独立的 WS 命令，而 `openLiveNow()` 在
   * `pinPermission()` 上要 await 一段 —— 用户点完「接管」接着打字时，后一条命令完全来得及看见
   * `!live` 再起一支 pi，后一支会把前一支顶掉（同一份会话文件两个写者）。后来的调用直接等那一次
   * 在飞的拉起，成为之后才删除自己的那一条。
   */
  private opening = new Map<string, Promise<Session>>();

  openLive(id: string): Promise<Session> {
    const inFlight = this.opening.get(id);
    if (inFlight) return inFlight;
    const opening: Promise<Session> = this.openLiveNow(id).finally(() => {
      if (this.opening.get(id) === opening) this.opening.delete(id);
    });
    this.opening.set(id, opening);
    return opening;
  }

  /**
   * #201: 只读会话发消息 = 自动接管。先把消息收进那个会话的待发队列（气泡当场广播），**再**去
   * `openLive()` —— 拉起 pi 再等 get_state 要几秒，不能让这句「刚打的字」跟着一起等。
   *
   * 返回气泡的 item id（接管没成时要靠它标红）；会话不认识就返回 null，让 `openLive()` 照常报
   * 「找不到这个会话」。
   */
  acceptBeforeOpen(
    id: string,
    text: string,
    images: { data: string; mimeType: string }[] | undefined,
    clientId: string | undefined,
    behavior: "steer" | "followUp",
  ): string | null {
    if (!this.known(id)) return null;
    return this.ensure(id).acceptBeforeBoot(text, images, clientId, behavior);
  }

  /**
   * 工作流 hint 在 `openLive()` 之前就要落盘：prompt 会先进 `acceptBeforeOpen` 的待发队列，
   * 等 pi 起来时 `before_agent_start` 已经要读文件了。会话还没起来时直接写状态目录，不 ensure。
   */
  setWorkflowHint(id: string, hint: unknown): void {
    if (!id) return;
    const live = this.sessions.get(id);
    if (live) {
      live.setWorkflowHint(hint);
      return;
    }
    if (this.known(id)) writeWorkflowHint(id, hint);
  }

  /** Opens an existing session as the live writer (resumes it if pi already wrote it). */
  private async openLiveNow(id: string): Promise<Session> {
    if (!this.known(id)) throw new Error("找不到这个会话");
    const session = this.ensure(id);
    if (session.state.scratch && session.state.paused) throw new Error("随手问已暂停");
    if (session.live) return session;
    // #30: a terminal pi with the session-lock extension says so explicitly — no guessing by mtime.
    const tty = readTtyLock(id);
    if (tty)
      throw new Error(`终端里的 pi（PID ${tty.pid}）正开着这个会话。先在那边退出（/quit）或换个会话，再在这里接管。`);
    // D8: a file that changed seconds ago probably still has a terminal writer — unless the last
    // write came from our own pi, which has exited since (stop → reclaim right away must work).
    const file = session.state.file;
    if (file) {
      try {
        const mtime = fs.statSync(file).mtimeMs;
        const ageMs = Date.now() - mtime;
        const ours = session.ownExitAt > 0 && mtime <= session.ownExitAt + 1000;
        if (ageMs < 20000 && !ours) {
          throw new Error("这个会话 20 秒前还在被写入——终端里的 pi 可能还开着。先退出那边的会话，再在这里继续。");
        }
      } catch (e: any) {
        if (String(e?.message ?? "").includes("20 秒前")) throw e;
      }
    }
    await session.pinPermission();
    await session.startLive({
      resume: Boolean(session.state.file),
      ws: this.workspaces.groupFor(id, session.state.cwd ?? "", this.place()),
    });
    // 用上了就重新计时（D430）：否则下一 tick 还会觉得它「归档已久」，刚起来的 pi 立刻又被收掉。
    this.manage.touchArchived(id, Date.now());
    this.emitState(session.state);
    if (session.state.origin !== "web") {
      // pi's TUI reads the session file once at startup: an open terminal will not see what the web adds.
      this.emit("ws", {
        type: "notice",
        sessionId: id,
        level: "warn",
        text: `网页已接管这个终端会话。终端里如果还开着它，那边不会同步网页里的对话，也不要在那边继续输入（会分叉）——请先在终端退出 pi。要回终端接着聊：点「让回终端」，再运行 pi --session ${id}`,
      });
    }
    return session;
  }

  /** The sidebar arrangement as a whole; the frontend sends what the DOM looks like after a drop. */
  arrange(pin: unknown, order: unknown): void {
    this.manage.arrange(pin, order);
  }

  /**
   * 工作区分组的地基（#94）：给缓存里还没有的 cwd 补一次工程根，worktree 在这就并回主仓。
   * 有改动返回 true —— 调用方必须广播 `sessions.list` / `workspaces`，否则页面还停在按 cwd
   * 分的临时组上。读路径（`list()`）永远只查缓存，不等这里的子进程。
   */
  async resolveWorkspaces(): Promise<boolean> {
    const cwds: string[] = [];
    for (const s of this.sessions.values()) if (!s.state.scratch) cwds.push(s.state.cwd);
    for (const m of this.metas()) cwds.push(m.cwd);
    // #478：启动时补出来的组按「它下面会话的最大活动日」定位（取不到就按启动当天）。
    return this.workspaces.resolve(cwds, { ...this.place(), cwdDay: (cwd) => this.cwdDay(cwd) });
  }

  /**
   * #478：按天插位要的两样东西 —— 今天（新建组的锚点）与「每个组最后活动的天」。
   * `dayOf` 在返回前就把 `dayMap()` 算成一回：`insertByDay` 会对 `order` 里每一项回调它，
   * 在回调里重算就是 O(n²) 次全量扫会话。
   */
  place(): PlaceContext {
    const days = this.dayMap();
    return { anchorDay: dayKey(Date.now()), dayOf: (groupId) => days.get(groupId) ?? -Infinity };
  }

  /**
   * #478「组 → 最近活动天」。给工作区按天插位用的口径，纯读：只查缓存，不建组、不跑 git
   * （`Workspaces` 的状态写会重放两遍，锚点查询必须两遍一致）。
   * 口径与左栏一致：可见会话（含子会话）里最新的那个 `updatedAt`；归档是全局分区、不进任何
   * 工作区（见 `tree.ts`），所以跳过；随手问本来就不在列表里。
   */
  dayMap(): Map<string, number> {
    const archived = new Set(this.manage.snapshot().archived);
    const ws = this.workspaces.snapshot();
    const known = new Set(ws.groups.map((g) => g.id));
    const groupOf = (id: string, cwd: string) => {
      const override = ws.overrides[id];
      if (override && known.has(override)) return override;
      return groupId(this.workspaces.keyOf(cwd));
    };
    const days = new Map<string, number>();
    const note = (id: string, cwd: string, updatedAt: number) => {
      if (archived.has(id)) return;
      const gid = groupOf(id, cwd);
      if (!gid) return;
      const key = dayKey(updatedAt);
      const seen = days.get(gid);
      if (seen === undefined || key > seen) days.set(gid, key);
    };
    for (const s of this.sessions.values()) {
      if (s.state.scratch) continue;
      note(s.state.id, s.state.cwd, s.state.updatedAt);
    }
    for (const meta of this.discover()) note(this.idOfFile(meta), meta.cwd, meta.mtime);
    return days;
  }

  /** #478：某个 cwd 下会话的最大活动日；一个会话都没有 = undefined（按最旧）。 */
  private cwdDay(cwd: string): number | undefined {
    const want = normalizePath(cwd).toLowerCase();
    let day: number | undefined;
    const note = (dir: string, updatedAt: number) => {
      if (normalizePath(dir).toLowerCase() !== want) return;
      const key = dayKey(updatedAt);
      if (day === undefined || key > day) day = key;
    };
    for (const s of this.sessions.values()) if (!s.state.scratch) note(s.state.cwd, s.state.updatedAt);
    for (const meta of this.discover()) note(meta.cwd, meta.mtime);
    return day;
  }

  /** Legacy empty-only operation: newer clients use deleteWorkspace after an explicit confirmation. */
  dropWorkspace(id: string): { ok: boolean; reason?: string } {
    return this.workspaces.drop(id, this.list().filter((session) => session.ws === id).length);
  }

  /** Move every session in a workspace to trash, then remove the now-empty group. */
  async deleteWorkspace(
    id: string,
    expectedIds: string[] | undefined,
  ): Promise<{ ok: boolean; deleted: boolean; reasonCode?: WorkspaceDeleteReasonCode; report?: RemoveReport }> {
    if (!this.workspaces.group(id)) return { ok: false, deleted: false, reasonCode: "workspace-not-found" };
    if (!Array.isArray(expectedIds)) {
      return { ok: false, deleted: false, reasonCode: "confirmation-list-required" };
    }
    const currentIds = this.list()
      .filter((session) => session.ws === id)
      .map((session) => session.id)
      .sort();
    const expected = [...new Set(expectedIds)].sort();
    if (expected.length !== expectedIds.length || expected.join("\n") !== currentIds.join("\n")) {
      return { ok: false, deleted: false, reasonCode: "membership-changed" };
    }
    const report = await this.trash(currentIds, { preserveEmpty: true });
    if (report.skipped.length) {
      return { ok: false, deleted: false, reasonCode: "sessions-not-trashed", report };
    }
    const remaining = this.list().filter((session) => session.ws === id).length;
    const dropped = this.workspaces.drop(id, remaining);
    if (!dropped.ok) {
      return {
        ok: false,
        deleted: false,
        reasonCode: dropped.reason === "这个工作区不在了" ? "workspace-not-found" : "workspace-not-empty",
        report,
      };
    }
    return { ok: true, deleted: true, report };
  }

  setArchived(ids: string[], on: boolean): void {
    this.manage.setArchived(ids, on);
  }

  /** D386：打开一条已归档的会话时把它请回来（取消归档 + 置顶到最前）。 */
  revive(id: string): void {
    this.manage.revive(id);
  }

  /**
   * Delete session files. The only destructive operation in the bridge.
   *
   * A running session is *released first*, not refused: the person asked to delete it, and a writer
   * still holding the file makes the move either fail (EBUSY) or park a copy that keeps growing in
   * the bin. `Session.close()` aborts the in-flight turn and waits for it to land on disk, so the
   * last messages are still inside the file that gets parked — the turn is not lost, just stopped.
   * The one case left alone is a session locked by the terminal: that pi is not our child, so there
   * is nothing here that could hand its lock back.
   *
   * Partial success on purpose: a session that cannot be released no longer cancels the whole batch.
   * It used to throw before any unlink, so the client cleared its selection, nothing was deleted, no
   * `session.gone` was broadcast, and the cards stayed on screen with no visible reason.
   *
   * Deleting only moves the file into the bin (`purge` is the one irreversible step). The file leaves
   * pi's sessions dir, which is why pi itself and the list stop showing it.
   */
  async trash(ids: string[], options: { preserveEmpty?: boolean } = {}): Promise<RemoveReport> {
    const listed = new Map(this.list().map((session) => [session.id, session]));
    const workspaceSnapshot = this.workspaces.snapshot();
    const workspaceGroups = new Map(workspaceSnapshot.groups.map((group) => [group.id, group]));
    const metas = new Map(this.metas().map((m) => [this.idOfFile(m), m]));
    const targets: {
      id: string;
      name: string;
      file: string | null;
      cwd?: string;
      workspace?: TrashItem["workspace"];
    }[] = [];
    const skipped: RemoveReport["skipped"] = [];
    for (const id of ids) {
      const session = this.sessions.get(id);
      const meta = metas.get(id);
      if (!session && !meta) continue;
      const name = session?.state.name ?? meta?.name ?? id.slice(0, 8);
      // 终端里的 pi 不是本桥的子进程：杀不掉，也不能替它交还写者身份。写者身份有两个来源 ——
      // 抢占用的 `<id>.lock`（别的桥实例）和 session-lock 扩展的 `<id>.tty.json`（终端 pi）。
      const lock = readLock(id);
      if ((lock && lock.pid !== process.pid) || readTtyLock(id)) {
        skipped.push({ id, name, reason: "终端正在使用" });
        continue;
      }
      const workspaceId = listed.get(id)?.ws;
      const group = workspaceId ? workspaceGroups.get(workspaceId) : undefined;
      const orderIndex = group ? (workspaceSnapshot.order?.indexOf(group.id) ?? -1) : -1;
      const workspace = group
        ? { group: { ...group }, order: orderIndex >= 0 ? orderIndex : workspaceSnapshot.groups.length }
        : undefined;
      targets.push({
        id,
        name,
        file: session?.state.file ?? meta?.file ?? null,
        cwd: session?.state.cwd ?? meta?.cwd,
        workspace,
      });
    }
    // 运行中的先交还写者，多个并行：一个卡住的 rpc 不该让整批按 7 秒一个排队等（close 的两次等待）。
    const held = targets.map((t) => this.sessions.get(t.id)).filter((s): s is Session => Boolean(s?.live));
    const released: string[] = [];
    const settled = await Promise.allSettled(held.map((s) => s.close({ quiet: true })));
    settled.forEach((r, i) => {
      const s = held[i];
      if (r.status === "fulfilled") released.push(s.state.id);
      else
        skipped.push({
          id: s.state.id,
          name: s.state.name,
          reason: `停止这个会话失败（${r.reason?.message ?? r.reason}）`,
        });
    });
    const blocked = new Set(skipped.map((s) => s.id));
    const binnedIds: string[] = [];
    const binned: TrashItem[] = [];
    const gone: string[] = [];
    for (const t of targets) {
      if (blocked.has(t.id)) continue;
      // 有没有文件，要等到释放之后再看：close() 会等在飞的那一轮落盘，文件可能就在这一小段里
      // 才出现。在释放之前算好，就会把「刚写完的会话」当成空会话 —— 移出列表却不搬文件，下一次
      // 扫描又把它扫回来（删了还复活）。普通删除可直接移除空会话；工作区删除需可回滚，
      // 因此 preserveEmpty 会先写入只有 session header 的文件，再走同一套垃圾箱移动流程。
      let file = t.file && fs.existsSync(t.file) ? t.file : null;
      if (!file && options.preserveEmpty) {
        if (!t.cwd) {
          skipped.push({ id: t.id, name: t.name, reason: "空会话缺少工作目录，无法移入垃圾箱" });
          continue;
        }
        const root = sessionsRootInfo();
        const dir =
          root.source === "default" || root.source === "PI_AGENT_DIR"
            ? path.join(root.dir, encodeCwd(t.cwd))
            : root.dir;
        file = path.join(dir, `${Date.now()}_${t.id}.jsonl`);
        let created = false;
        try {
          fs.mkdirSync(dir, { recursive: true });
          const fd = fs.openSync(file, "wx");
          created = true;
          try {
            const timestamp = new Date().toISOString();
            fs.writeFileSync(
              fd,
              `${JSON.stringify({ type: "session", version: 3, id: t.id, timestamp, cwd: t.cwd })}\n`,
            );
          } finally {
            fs.closeSync(fd);
          }
        } catch (err: any) {
          if (created) {
            try {
              fs.rmSync(file, { force: true });
            } catch {
              /* leave other sessions alone */
            }
          }
          skipped.push({ id: t.id, name: t.name, reason: `空会话无法移入垃圾箱（${err?.code ?? err}）` });
          continue;
        }
      }
      if (file) {
        try {
          const size = fs.statSync(file).size;
          moveFile(file, trashPayload(t.id));
          binnedIds.push(t.id);
          binned.push({
            id: t.id,
            name: t.name,
            file,
            cwd: t.cwd,
            deletedAt: Date.now(),
            size,
            ...(t.workspace ? { workspace: t.workspace } : {}),
          });
        } catch (err: any) {
          skipped.push({ id: t.id, name: t.name, reason: `文件移不进垃圾箱（${err?.code ?? err}）` });
          continue;
        }
      }
      gone.push(t.id);
      const session = this.sessions.get(t.id);
      if (session) {
        try {
          await session.close();
        } catch {
          /* closing a read-only tail cannot fail the move */
        }
        this.sessions.delete(t.id);
      }
      forgetName(t.id);
      // D162: 进垃圾箱不是删除 —— 完成标记留着，restore() 回来时还能显示「完成」。
      // 只有 purge()（永久删）才清 finished.json。
      forgetOrigin(t.id);
      this.manage.forget(t.id);
      // 会话没了，它被拖进某个工作区的那条 override 也要跟着走，否则留下悬空指向（#94）。
      this.workspaces.forget(t.id);
    }
    if (binned.length) {
      const ids = new Set(binned.map((b) => b.id));
      writeTrash([...readTrash().filter((it) => !ids.has(it.id)), ...binned]);
    }
    // The file scan is cached for a few seconds; a move must not be resurrected by it.
    this.cache = null;
    return { removed: gone, skipped, released, binned: binnedIds };
  }

  /** Newest first. Rows whose payload vanished are dropped instead of shown as dead entries. */
  trashList(): TrashItem[] {
    const items = readTrash();
    const alive = items.filter((it) => fs.existsSync(trashPayload(it.id)));
    if (alive.length !== items.length) writeTrash(alive);
    return alive.sort((a, b) => b.deletedAt - a.deletedAt);
  }

  /** Put files back where they came from. Locks and approvals do not apply: nothing is running. */
  restore(ids: string[]): { restored: string[]; skipped: { id: string; reason: string }[] } {
    const items = readTrash();
    const byId = new Map(items.map((it) => [it.id, it]));
    const restored: string[] = [];
    const skipped: { id: string; reason: string }[] = [];
    for (const id of ids) {
      const it = byId.get(id);
      if (!it) {
        skipped.push({ id, reason: "不在垃圾箱里" });
        continue;
      }
      let moved = false;
      try {
        moveFile(trashPayload(id), it.file);
        moved = true;
        if (it.workspace) this.workspaces.restoreSession(it.workspace.group, id, it.workspace.order);
        restored.push(id);
      } catch (err: any) {
        if (moved) {
          try {
            moveFile(it.file, trashPayload(id));
          } catch {
            /* Keep the original restore error; the next trash-list refresh will expose a missing payload. */
          }
        }
        skipped.push({ id, reason: `还原失败（${err?.code ?? err}）` });
      }
    }
    if (restored.length) {
      const back = new Set(restored);
      writeTrash(items.filter((it) => !back.has(it.id)));
      this.cache = null;
    }
    return { restored, skipped };
  }

  /** The one irreversible action. No ids empties the whole bin. */
  purge(ids?: string[]): { purged: string[] } {
    const items = readTrash();
    const want = ids?.length ? new Set(ids) : null;
    const purged: string[] = [];
    for (const it of items) {
      if (want && !want.has(it.id)) continue;
      try {
        fs.unlinkSync(trashPayload(it.id));
      } catch {
        /* already gone */
      }
      purged.push(it.id);
      // D162: 永久删除才丢完成标记；trash() 有意保留，restore() 后「完成」还在。
      forgetFinished(it.id);
      // D208: 产物基线跟着会话一起走，别在状态目录里留一堆没人认领的 .orig。
      forgetSession(it.id);
      // 工作流合约的 hint 文件同理：永久删除才清，放进回收站时保留（restore 后仍在同一步）。
      try {
        clearWorkflowHint(it.id);
      } catch {
        /* 删不掉不影响清回收站 */
      }
    }
    if (purged.length) {
      const gone = new Set(purged);
      writeTrash(items.filter((it) => !gone.has(it.id)));
    }
    return { purged };
  }

  snapshot(id: string) {
    if (!this.known(id)) throw new Error("找不到这个会话");
    // D162: handing a snapshot to a client no longer clears 完成 —— 打开只是看，不是新的一轮。
    const session = this.ensure(id);
    return session.snapshot();
  }

  /**
   * 会话里一枚图片的字节。会话已打开走 `Session.imageOf`（含刚发出的内存兜底）；没打开就直接按
   * 元数据里的文件流式读 —— 点一下缩略图不该把整个会话拉起来。
   */
  async image(id: string, itemId: string, index: number): Promise<{ mimeType: string; data: Buffer } | null> {
    const session = this.sessions.get(id);
    if (session) return session.imageOf(itemId, index);
    const where = this.locate(id);
    return where?.file ? loadEntryImage(where.file, itemId, index) : null;
  }

  /** #219: `session` 帧只带末尾一页，和老前端看到的整段是同一份数据的尾巴。 */
  pagedSnapshot(id: string) {
    if (!this.known(id)) throw new Error("找不到这个会话");
    return this.ensure(id).pagedSnapshot();
  }

  respond(id: string, approvalId: string, decision: "approve" | "reject" | "cancel" | "always"): void {
    this.sessions.get(id)?.answerApproval(approvalId, decision);
  }

  answerAsk(id: string, askId: string, answers: AskAnswer[]): void {
    this.sessions.get(id)?.answerAsk(askId, answers);
  }

  cancelAsk(id: string, askId: string, reason?: string): void {
    this.sessions.get(id)?.cancelAsk(askId, reason);
  }

  async close(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    const terminal = session.state.origin !== "web";
    await session.close({ quiet: terminal });
    session.startTail();
    if (terminal) {
      this.emit("ws", {
        type: "notice",
        sessionId: id,
        level: "info",
        text: `已让回终端。在终端运行 pi --session ${id} 打开它，就能看到网页里的全部对话（已经开着的旧 pi 窗口不会自己刷新，要重开）。`,
      });
    }
  }

  /** Dead writers' lock files leak when their session file is gone; sweep them on a timer. */
  sweepLocks(): void {
    let names: string[] = [];
    try {
      names = fs.readdirSync(statePath("locks"));
    } catch {
      return;
    }
    for (const name of names) {
      if (name.endsWith(".lock")) readLock(name.slice(0, -5));
    }
  }

  /**
   * Who is running and what the bridge's own pi children cost (D120 / #77). The pid set comes from
   * the `RpcChild` handles this manager holds and from nothing else, so no line of the process
   * table but ours can be counted. A reading that cannot be trusted is `null` + `unavailable`,
   * never an estimate: #79 will reap sessions with these numbers.
   *
   * Reusable rather than panel-specific: the watermark rule (#79) asks the same question on the
   * same tick. With no live pi it spawns nothing.
   */
  async runtimeStats(): Promise<RuntimeStats> {
    const live = [...this.sessions.values()].filter((s) => s.live);
    const pids: number[] = [];
    for (const s of live) if (s.pid !== null) pids.push(s.pid);
    const sample = await sampleMemory(pids);
    const sessions = live
      .map((s): RuntimeSession => {
        const pid = s.pid;
        const bytes = sample.failure === null && pid !== null ? sample.bytes.get(pid) : undefined;
        return {
          id: s.state.id,
          name: s.state.name,
          running: s.state.running,
          idleMs: s.idleFor(),
          ...(bytes === undefined ? {} : { bytes }),
        };
      })
      .sort((a, b) => b.idleMs - a.idleMs);
    const totalBytes =
      sample.failure === null && sessions.length ? [...sample.bytes.values()].reduce((sum, n) => sum + n, 0) : null;
    const cfg = lifecycle();
    return {
      running: sessions.length,
      totalBytes,
      unavailable: sample.failure !== null,
      sessions,
      // Only what the panel shows and may edit. The full `Lifecycle` also carries `abortGraceMs`,
      // which is a test seam (D120 §3): it is not sent to the page.
      lifecycle: {
        idleMs: cfg.idleMs,
        archiveIdleMs: cfg.archiveIdleMs,
        watermarkBytes: cfg.watermarkBytes,
        autoReviewExempt: cfg.autoReviewExempt,
      },
    };
  }

  /**
   * 「全部休眠」(#80): sleep every live session that is not mid-run, and name the ones that were
   * skipped so the page can say who is still working. A running turn is never touched — that is the
   * whole point of the button (no silent interruption of work), and it is also why nothing else here
   * overrides `sleep()`'s own guard. Resolves when the sleeping ones have really let go of their pi.
   */
  async sleepAll(): Promise<{ slept: string[]; skipped: SleepSkipped[] }> {
    const slept: string[] = [];
    const skipped: SleepSkipped[] = [];
    const pending: Promise<void>[] = [];
    for (const s of this.sessions.values()) {
      if (!s.live || s.state.scratch) continue;
      if (s.state.running) {
        skipped.push({ id: s.state.id, name: s.state.name, why: "running" });
        continue;
      }
      slept.push(s.state.id);
      pending.push(s.sleep());
    }
    await Promise.all(pending);
    return { slept, skipped };
  }

  /**
   * D462：接上自动评审。用 setter 而不是构造函数参数，是因为 AutoRunner 的 host 反过来要问
   * SessionManager 要会话 —— 两边同时构造会绕成一个环。
   */
  setAutoReviewLifecycle(hook: AutoReviewLifecycle): void {
    this.autoReview = hook;
  }

  /**
   * `isWatched` says whether some client is looking at a session right now. Read-only sessions
   * nobody watches are dropped after a while: each one holds its transcript and a 400ms file poll.
   */
  startGc(isWatched: (id: string) => boolean = () => false): void {
    this.isWatched = isWatched;
    if (this.gcTimer) return;
    this.sweepLocks();
    this.gcTimer = setInterval(() => {
      this.sweepLocks();
      void this.lifecycleTick();
      for (const [id, s] of this.sessions) {
        // 随手问只在桥重启时清空；即使已休眠，原会话对象仍是它唯一的转录入口。
        if (s.state.scratch) continue;
        // D162: done 不再是「未读」，不能拿它当免死金牌 —— 回收后 ensure 会从 finished.json 读回来。
        if (s.live || s.state.running) continue;
        if (s.approvals.size || s.asks.size) continue;
        // A web-born session with no file yet only exists in memory; evicting it would lose it.
        if (!s.state.file) continue;
        if (isWatched(id) || s.idleFor() < idleEvictionAgeMs()) continue;
        this.dropFromMemory(id, s);
      }
    }, gcTickMs());
    this.gcTimer.unref?.();
  }

  /** 把一条会话从桥里拿掉：停文件轮询、断开监听、从表里删掉（旧式 10 分钟 GC 与 D430 共用）。 */
  private dropFromMemory(id: string, s: Session): void {
    s.stopTail();
    s.removeAllListeners();
    this.sessions.delete(id);
  }

  /**
   * One pass of the process-lifecycle rules, always in the same order (D120): a stuck run first, so
   * the memory cap can never be what ends a session the watchdog was about to abort; idle reaping
   * before the cap, so the cheap reason wins and the cap only sees what is left.
   *
   * Async for the cap's one look at the process table (#79). That reading is also what the panel is
   * pushed with (#77), so a tick samples once, pushes once, and no timer exists for either.
   */
  private async lifecycleTick(): Promise<void> {
    const cfg = lifecycle();
    // D462：豁免开着时，正在自动评审的会话不进三把刀的候选名单。关掉就和改动前完全一样。
    const active = cfg.autoReviewExempt ? (this.autoReview?.active() ?? new Set<string>()) : new Set<string>();
    this.endStuckRuns(cfg);
    this.sleepIdleSessions(cfg, active);
    // 归档后释放（D430）：插在空闲之后、采样之前 —— 归档比空闲更确定，但奔跑的一轮、
    // 挂着的审批仍按各自的规则，采样那一套不该先花力气去量一条马上要走的会话。
    await this.releaseArchivedSessions(cfg, active);
    const stats = await this.runtimeStats();
    const totalAfterCap = this.sleepOverCap(cfg, stats, active);
    // 2 倍水位是最后一道保险：会话这边已经没有可睡的（或越睡越醒），只暂停自动评审的后续轮次，
    // 不取消正在跑的那一轮 —— 取消会把它变成「这一轮失败」，正是要避免的事。
    // 用 sleepOverCap 睡完之后的剩余量，别拿睡之前的旧读数误判。
    if (cfg.autoReviewExempt && !stats.unavailable && totalAfterCap > cfg.watermarkBytes * 2) {
      this.autoReview?.pauseForMemory();
    }
    this.emit("runtime", stats);
  }

  /** Watchdog for a `running` turn that stopped sending events — #81. */
  private endStuckRuns(cfg: Lifecycle): void {
    for (const s of this.sessions.values()) s.checkStuckRun(cfg);
  }

  /**
   * A finished run with no pi event for `idleMs` sleeps: the process goes, messages and session file
   * stay, and the next message wakes it (D120). Nobody watching counts as activity — a tab left open
   * unattended is exactly what this reaps. A pending approval or ask is the one thing that can hold
   * a session longer, and only while nobody is in front of a page *and* the card is itself that old
   * (#82) — a card cannot be expired by an absence that started before it existed.
   */
  private sleepIdleSessions(cfg: Lifecycle, active: Set<string>): void {
    // Whether a pending approval is still worth keeping is a fact about the person, not the session:
    // as long as some page is in front, nothing expires (#82).
    const unattended = absentFor();
    for (const s of this.sessions.values()) {
      if (!s.live) continue;
      if (s.approvals.size || s.asks.size) {
        // A pending approval means its turn is in flight, so this branch has to sit before the
        // `running` guard: that turn is exactly what sits there waiting on nobody (#82).
        // 随手问 is the exception (#365): a question parked in its dialog is not a reason to take
        // the process down — only the person pressing 暂停 ends it.
        // D462：自动评审会跳过下面的空闲回收，但审批 / ask 的过期是另一条规则，不能一起跳。
        if (s.state.scratch) continue;
        if (unattended > cfg.idleMs) s.expireUnattended(cfg);
        continue;
      }
      // D462：自动评审看上的会话，空闲回收不动它；评审自己的 worker 在跑，pi 只是等着。
      if (active.has(s.state.id)) continue;
      if (s.state.running) continue;
      // 随手问 gets its own, longer rule (#86): zero explicitly means never auto-sleep.
      const idleMs = s.state.scratch ? cfg.scratchIdleMs : cfg.idleMs;
      if (idleMs > 0 && s.idleFor() > idleMs) void s.sleep();
    }
  }

  /**
   * 归档后释放（D430）：归档过、安静超过 `cfg.archiveIdleMs` 的会话睡掉，并把桥内的会话对象
   * 交还给内存 —— 归档就是用户说「收起来」的时候，比空闲更确定，还少一份转录 + 400ms 文件轮询。
   * 三件事不做：奔跑的一轮不收（`sleep()` 自己不收，醒来后再问一次）、挂着的审批/问卷不收
   * （交给人，120 分钟那条规则管）、有人正看着的只睡不丢对象（页面还能翻到它的转录）。
   * 没有会话文件的（页面里新建、还没落盘）进程收掉、对象留着：丢了就真的什么都没有了。
   */
  private async releaseArchivedSessions(cfg: Lifecycle, active: Set<string>): Promise<void> {
    if (cfg.archiveIdleMs <= 0) return;
    const now = Date.now();
    const due: Session[] = [];
    for (const [id, s] of this.sessions) {
      if (active.has(id)) continue;
      if (s.state.scratch || !this.manage.isArchived(id)) continue;
      const since = this.manage.archivedSince(id);
      // 启动补写之前不会走到这里；没有戳就等于没有倒计时，别拿随便一个时间当起点。
      if (since === undefined) continue;
      if (now - since < cfg.archiveIdleMs) continue;
      if (s.approvals.size || s.asks.size) continue;
      if (s.state.running) continue;
      due.push(s);
    }
    await Promise.all(due.map((s) => this.releaseArchived(s)));
  }

  /** 睡掉一条到期的归档会话，然后把对象交还给内存（D430）。 */
  private async releaseArchived(s: Session): Promise<void> {
    const id = s.state.id;
    await s.sleep();
    // 睡的这几百毫秒里页面可能刚把它叫醒，或者又订阅了：那就留着，别把正在用的对象从手里抽走。
    if (this.sessions.get(id) !== s) return;
    if (s.live || s.state.running || s.approvals.size || s.asks.size) return;
    if (!s.state.file) return;
    if (this.isWatched(id)) return;
    this.dropFromMemory(id, s);
  }

  /**
   * Memory cap (#79): with every live pi together above `cfg.watermarkBytes`, the sessions that have been
   * silent longest sleep until the total is back under it — the same `sleep()`, and so the same
   * notice, as the idle rule. Three of them are never candidates: a session mid-turn, one still
   * inside the wake-up protection window, and one holding an approval or a question (a person's
   * decision, not a memory figure).
   *
   * `stats` is the tick's reading, and a reading that cannot be trusted reaps nobody (D120 §6):
   * the panel may say 「不可用」, the two rules next to this one do not need the numbers and still run.
   * One live pi always stays, so the bridge cannot reap its way to zero.
   */
  private sleepOverCap(cfg: Lifecycle, stats: RuntimeStats, active: Set<string>): number {
    // One live pi is always left standing, so with one (or none) this level may not touch anything.
    if (stats.running <= 1) return stats.totalBytes ?? 0;
    if (stats.unavailable || stats.totalBytes === null) {
      // D120 §6: a number we cannot trust is not a reason to guess. Say it and reap nobody.
      console.error("[lifecycle] 内存采样不可用：这一轮不按水位收会话");
      return stats.totalBytes ?? 0;
    }
    if (stats.totalBytes <= cfg.watermarkBytes) return stats.totalBytes;
    const protectMs = capProtectMs();
    let total = stats.totalBytes;
    let left = stats.running;
    // `stats.sessions` is longest-idle first, which is exactly the order to reap in.
    for (const row of stats.sessions) {
      if (total <= cfg.watermarkBytes || left <= 1) return total;
      const session = this.sessions.get(row.id);
      // No bytes means the table did not list this pid: reaping it would not move the total.
      if (!session?.live || row.bytes === undefined) continue;
      // D462：自动评审中的会话不吃水位这一刀；2 倍那一档由上面的 pauseForMemory 负责。
      if (active.has(row.id)) continue;
      if (row.running || session.approvals.size || session.asks.size) continue;
      // Never a candidate (#86): the memory figure does not get to decide this one's fate.
      if (session.state.scratch) continue;
      if (row.idleMs < protectMs) continue;
      session.sleep();
      total -= row.bytes;
      left -= 1;
    }
    return total;
  }

  async shutdown(): Promise<void> {
    if (this.gcTimer) clearInterval(this.gcTimer);
    await Promise.all([...this.sessions.values()].map((s) => s.close()));
  }
}
