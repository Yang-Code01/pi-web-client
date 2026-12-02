/**
 * 子代理（D170 / D172 / D187）：会话自己已经 settle，派出去的 runner 还在跑。前台派活
 * （`async:false`）是例外 —— 它还在同一轮里，卡片只是为了让人看得见它在干什么。
 *
 * pi 只在 `tool_execution_end` 的 `details` 里承认一次「有这么个 run」：
 *
 *   acp_delegate   {kind:"delegate", runId, agent, task}
 *   subagent       {mode, runId, asyncDir}       + args {agent, task}
 *
 * **建卡要过三道闸**（D172 的教训：只靠结果文本判「刚开跑」会把读文档的 sed 当成派活）：
 * 工具是这两者之一、有结构性开始信号（`kind:"delegate"` / `asyncDir`）、`runId` 像真的
 * （`del_*` / `call_*` / UUID —— 文档里的示例值 `…` 不算）。agent/task 优先取 `details`，
 * 其次取 `args`（模型写的那一份原话），最后才是 runner 文本里的固定写法。
 *
 * 完成信号有两条：acp 是 runner 注入回会话的那条消息（`noteText()`，从 steering 或
 * `message_start` 进来）；pi-subagents 读 `<asyncDir>/status.json` 的 `state`（`prune()` 里，
 * 30 秒一次）。都没有的 run 在 `SILENT_DEAD_MS` 后判死。
 *
 * 读盘只碰白名单里的两处根（`%TEMP%` 下的 `acp-delegate` 与 `pi-subagents-*`），且只读尾巴
 * （见 `tail()`）。
 *
 * **前台派活也算一张卡**（D187）：`async:false` 的并行/工作流从来不会出现在结果 details 里，
 * 所以它在 `tool_execution_start` 就按工具调用 id 立卡，过程从孩子各自的 `status.json` 现拼，
 * 最终答复从结果文本的 `Return: {…}` 取。
 */

import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** runner 的痕迹目录（acp_delegate 把 `<runId>.activity` / `.out` / `.session.jsonl` 都写在这里）。 */
const ACP_DIR = join(tmpdir(), "acp-delegate");
const TASK_LINE = /^Task:[ 	]*(.+)$/m;
const LIVE_LOG = /Live activity is streaming to `([^`]+)`/;
/** pi-subagents 的 async 目录：`<tmpdir>/pi-subagents-<scope>/async-subagent-runs/<id>/`。 */
const SUBAGENTS_PREFIX = "pi-subagents-";
const SUBAGENTS_TMP = join(tmpdir(), SUBAGENTS_PREFIX);
/**
 * 扫前台孩子时按 mtime 跳过旧目录的宽容量（毫秒）。Windows 上文件 mtime 用的是系统滔答时钟，
 * 实测比写前的 `Date.now()` 落后最多六七毫秒；不留余量，派活那一瞬间落盘的 status.json 会被当成历史跳过。
 * 这个过滤只是少解析几个文件的优化，真正认孩子靠 `parentWorkflowRunId`，所以宽一点不会认错。
 */
const FG_MTIME_SLACK_MS = 2000;
/**
 * 只有这两个工具会「派一个后台子代理」。别的工具结果里出现同样的句子（读文档、看日志、
 * `grep` 到 D170 自己那段说明）不算 —— D172 的幽灵任务就是这么造出来的。
 */
const DISPATCH = new Set(["acp_delegate", "subagent"]);
/** 真的 runId 长这样：`del_…`（acp）、UUID / `call_…`（pi-subagents）。`…` 这种示例值不算。 */
const ID_OK = /^(del_[A-Za-z0-9_]+|call_[A-Za-z0-9_]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** 一个还在跑（或刚跑完）的后台子代理（D170 的叫法：不用「后台任务」指代它，那个还包括 `!` 与构建）。 */
export interface BgRun {
  id: string;
  /** 发起这次 dispatch 的父会话工具调用 id，用它把 run 节点挂回 timeline。 */
  toolCallId?: string;
  /** 谁起的是两种实现：痕迹和完成通知都不一样。 */
  source: "acp" | "subagents";
  agent: string;
  /** 派出去的原话（`details.task`；没有就从结果文本的 `Task:` 行取）。点开看详情时显示这一句。 */
  task: string;
  startedAt: number;
  state: "running" | "done" | "failed";
  endedAt?: number;
  /** runner 自己的活动记录。只记落在 `%TEMP%\acp-delegate\` 或 `%TEMP%\pi-subagents-*\` 里的
   * （也只读那里，见 `readLog`）。 */
  logPath?: string;
  /** 跑完的最终答复（acp 是同目录的 `.out`，pi-subagents 是 `subagent-log-<id>.md`）。 */
  outPath?: string;
  /** pi-subagents 的 async 目录：`status.json` 在它底下，判活/判死读它（不出桥）。 */
  dir?: string;
  /** 派的是一个 workflow（`subagent({workflow:…})`）。它的痕迹不长在 `outputFile` / 完成态摘要上：
   * 过程 = 同目录的 `events.jsonl`，最终答复 = `status.json` 的 `workflow.value.children[]`（D185）。 */
  workflow?: boolean;
  /** 派活时就是前台的（`async:false`）：没有 `asyncDir`、没有父 run 目录。卡片按工具调用 id 立起来，
   * 孩子从各自 `status.json` 的 `parentWorkflowRunId` 认出来（D187）。 */
  foreground?: boolean;
  /** 前台派活的孩子清单（`prune()` 里扫出来）：过程记录就靠它现拼。 */
  children?: FgChild[];
  /** 前台跑完的答复：结果文本里那坨 `Return: {…}` 的 `children[].output`（D187）。 */
  outText?: string;
  /** 失败原因：工具结果 / 完成通知里的一小段（`clipError`）。前台派活失败时 runner 的报错
   * 只存在于那条工具结果里 —— `workflow: true` 而消息里没有 ```js 块就是这么挂的：
   * 卡片会写「失败 · 0:00」，任务原文和过程都是空的，不说为什么。 */
  error?: string;
}

/** 会话快照 / `SessionState.bg` 里那一小块：前端只画「N 个 · 谁 · 从什么时候」。 */
export interface BgView {
  /** 还在跑的。0 = 只剩「刚跑完、还能点开看」的那几条。 */
  n: number;
  agent?: string;
  /** 最早那条还在跑的什么时候开始（`n > 0` 时给）。 */
  since?: number;
  /** 刚跑完、还没被扫掉、点开还能看最终输出的条数。 */
  recent?: number;
  /** 最近一条跑完的时刻，它一共跑了多久（`recent > 0` 时给）。 */
  finishedAt?: number;
  lastMs?: number;
}

/** 线上形状（`bg.list` 的 `runs[]`）：绝对路径不出桥，只告诉前端「有没有可看的」。 */
export interface BgRunView {
  id: string;
  toolCallId?: string;
  source: "acp" | "subagents";
  agent: string;
  task: string;
  startedAt: number;
  state: "running" | "done" | "failed";
  endedAt?: number;
  hasLog: boolean;
  hasOut: boolean;
  /** 失败原因（`failed` 时可能有）。原文照抄，前端原样显示。 */
  error?: string;
}

/** 一个从没报过完成、也没再被 `details` 提过的 run 判死的期限。给得很宽：真跑几小时的任务
 * 不该被界面判失败，而 kill 掉的 run 迟早会被会话关闭或桥重启带走。
 */
const SILENT_DEAD_MS = 6 * 60 * 60 * 1000;
/** 跑完的 run 留一阵子：提示条要从「运行中」翻成「点开看结果」，用户也得有时间真的去点。 */
const KEEP_DONE_MS = 10 * 60 * 1000;
const SWEEP_MS = 30 * 1000;

/** 结束类措辞。完成通知、`acp_delegate_wait` 回执、取消回执都落在这里面。 */
const ENDED = /\b(completed|FAILED|cancelled|canceled|finished)\b|\bexit \d+\b/i;
const FAILED = /\bFAILED\b|\bfailed\b|cancelled|canceled/i;
const RUN_ID = /runId\s*`([^`\s]+)`/g;
/**
 * 只认 runner 自己的两种写法：`Delegated to **worker** (runId …)`、`Async: researcher [id]`。
 * 以前这里有「任意 `**加粗**` 就当人名」的分支，于是文档里的小标题 `**问题：**` 会被读成 agent
 * （D172 现场：卡片头写着「问题：」）。猜错的代价比空着大 —— 空着前端写「子代理」。
 */
const AGENT = /Delegated to\s+(?:\*\*)?([\w.-]+)|Async:\s*([\w.-]+)\s*\[/;

function firstRunId(text: string): string | null {
  RUN_ID.lastIndex = 0;
  const m = RUN_ID.exec(text);
  return m ? m[1] : null;
}

/** 路径是不是在 `%TEMP%\pi-subagents-*\` 这个根下。`file` 为 true 时要求再深一层（不是根本身）。 */
function underSubagents(abs: string, file = false): boolean {
  if (!abs.startsWith(SUBAGENTS_TMP)) return false;
  const rest = abs.slice(SUBAGENTS_TMP.length);
  if (!rest || rest.startsWith("..")) return false;
  return file ? rest.includes(sep) : true;
}

function pathStartsWith(value: string, prefix: string): boolean {
  const candidate = process.platform === "win32" ? value.toLowerCase() : value;
  const expected = process.platform === "win32" ? prefix.toLowerCase() : prefix;
  return candidate.startsWith(expected);
}

function containsPath(root: string, candidate: string): boolean {
  const rest = relative(root, candidate);
  return rest !== "" && rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/** Resolve a child transcript only when its real file remains inside an approved temp subagent root. */
export function resolveChildSessionFile(file: string): string | undefined {
  try {
    const tempRoot = realpathSync.native(tmpdir());
    const realFile = realpathSync.native(file);
    const fromTemp = relative(tempRoot, realFile);
    if (!fromTemp || fromTemp === ".." || fromTemp.startsWith(`..${sep}`) || isAbsolute(fromTemp)) return undefined;

    const [rootName, ...rest] = fromTemp.split(sep);
    if (!rootName || rest.length === 0) return undefined;
    const acpRoot = process.platform === "win32" ? "acp-delegate".toLowerCase() : "acp-delegate";
    const actualRootName = process.platform === "win32" ? rootName.toLowerCase() : rootName;
    if (actualRootName !== acpRoot && !pathStartsWith(rootName, SUBAGENTS_PREFIX)) return undefined;

    const realRoot = realpathSync.native(join(tempRoot, rootName));
    const rootFromTemp = relative(tempRoot, realRoot);
    if (
      !rootFromTemp ||
      rootFromTemp === ".." ||
      rootFromTemp.startsWith(`..${sep}`) ||
      rootFromTemp.includes(sep) ||
      isAbsolute(rootFromTemp)
    )
      return undefined;
    if (!containsPath(realRoot, realFile)) return undefined;
    return realFile;
  } catch {
    return undefined;
  }
}

/**
 * `<dir>/<name>` 这份 JSON（默认 `status.json`，也可以是 `workflow-receipt.json`）。几十 KB，
 * 读一次解析一次；只在开卡 / 30 秒滴答 / 看详情时发生。
 */
function statusObject(dir: string, name = "status.json"): Record<string, unknown> | undefined {
  const file = resolve(join(dir, name));
  if (!underSubagents(file, true)) return undefined;
  try {
    const obj = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return obj && typeof obj === "object" ? (obj as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** `status.json` 里读一个字符串字段。 */
function statusField(dir: string, key: string): string | undefined {
  const v = statusObject(dir)?.[key];
  return typeof v === "string" ? v : undefined;
}

/**
 * 文件尾（最多 `limit` 字）。只允许 `ACP_DIR` 与 `%TEMP%\pi-subagents-*\` 底下 ——
 * 路径是从工具结果里拾来的，读前再卡一次。
 *
 * 只读尾巴：`.activity` / `output-0.log` 都能长到几 MB，而详情页 1.5 秒轮询一次；整文件读会把
 * 单线程的桥（所有会话）一起卡住。字节上限按 UTF-8 最坏情况放宽到 `limit * 4`，再按行首对齐、按字截断。
 */
function tail(file: string, limit: number): string | undefined {
  const abs = resolve(file);
  if (!abs.startsWith(ACP_DIR + sep) && !underSubagents(abs, true)) return undefined;
  let fd: number | null = null;
  try {
    fd = openSync(abs, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - limit * 4);
    const buf = Buffer.alloc(size - start);
    if (buf.length) readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString("utf8");
    if (start > 0) {
      // 从半个字 / 半行开始：丢掉第一行残片，前面补一个省略号。
      const nl = text.indexOf("\n");
      text = `…\n${nl >= 0 ? text.slice(nl + 1) : ""}`;
    }
    return text.length > limit ? `…\n${text.slice(-limit)}` : text;
  } catch {
    // 还没写出来 / 已经被删：详情里少一段，不当错误报。
    return undefined;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // 关不掉也只是少一段。
      }
    }
  }
}

// ---------------------------------------------------------------- workflow（`subagent({workflow:…})`）

/** 一个孩子：谁在跑（`agent`）+ 派给它的原话（`task`）。 */
interface Child {
  agent: string;
  task: string;
}

/** 前台派活的孩子：它的 `status.json` 就是过程记录（没有父 run 的 `events.jsonl` 可 tail）。 */
interface FgChild {
  /** 孩子的 run 目录名（UUID）。 */
  id: string;
  /** `workflowKey`（`task-1` …），派活列表里的序号。 */
  key: string;
  agent: string;
  /** `steps[0].sessionName` 去掉 `agent: ` 前缀 —— 只在缺任务原文时兜底用（runner 截过）。 */
  task?: string;
  state: string;
  startedAt?: number;
  endedAt?: number;
}

/** 非空字符串才算数（`""` / 空白 / 非字符串都当没有）。 */
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

/**
 * `subagent({ workflow: "parallel", args: { tasks: [{ agent, task }] } })` 的派活原话在
 * `args.args.tasks[]` 里：顶层既没有 `agent` 也没有 `task`，只认顶层的话卡片永远写
 * 「（任务原文没传到桥）」（D185 现场）。`tasks` 也可能直接放在 `args` 上，两个位置都认。
 */
function taskList(a: Record<string, unknown>): Child[] {
  const inner = a.args && typeof a.args === "object" ? (a.args as Record<string, unknown>) : {};
  const raw = Array.isArray(a.tasks) ? a.tasks : inner.tasks;
  return Array.isArray(raw) ? pickChildren(raw as unknown[]) : [];
}

/**
 * 脚本式 workflow 没有 `args.tasks`，但 `details.workflowChildren.children[]` 里有每个孩子的
 * `agent` 和 `sessionName`（`researcher: <任务原话>`，pi-subagents 落盘时截断过）。
 */
function childList(d: Record<string, unknown>): Child[] {
  const wf =
    d.workflowChildren && typeof d.workflowChildren === "object" ? (d.workflowChildren as Record<string, unknown>) : {};
  const raw = Array.isArray(wf.children) ? (wf.children as unknown[]) : [];
  return pickChildren(raw, true);
}

/**
 * `sessionNameAsTask`：清单里没有 `task` 字段（workflow 的孩子清单就是这种），才拿
 * `sessionName` 去掉 `agent: ` 前缀当原话。
 */
function pickChildren(raw: unknown[], sessionNameAsTask = false): Child[] {
  const out: Child[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const agent = typeof c.agent === "string" ? c.agent.trim() : "";
    const name =
      sessionNameAsTask && typeof c.sessionName === "string" ? c.sessionName.replace(/^[^:]+:\s*/, "").trim() : "";
    const task = typeof c.task === "string" ? c.task.trim() : name;
    if (agent || task) out.push({ agent, task });
  }
  return out;
}

/**
 * 多个孩子合成卡片上的两行：agent 去重，任务按原顺序逐条编号（原文是给人看的，一个字不改）。
 * 64 路并行时不能把整段任务列表全画出来，留前 12 条 + 余量。
 */
function summarizeChildren(kids: Child[]): Child {
  const agents = [...new Set(kids.map((k) => k.agent).filter(Boolean))];
  const tasks = kids.map((k) => k.task).filter(Boolean);
  const more = tasks.length > 12 ? `\n… (+${tasks.length - 12})` : "";
  return {
    agent: agents.length > 3 ? `${agents.slice(0, 3).join(" + ")} +${agents.length - 3}` : agents.join(" + "),
    task:
      tasks.length === 1
        ? tasks[0]
        : tasks
            .slice(0, 12)
            .map((t, i) => `${i + 1}. ${t}`)
            .join("\n") + more,
  };
}

/**
 * workflow 的 `status.json` 没有 `outputFile`（那是单 run / parallel 的 `output-<n>.log`），
 * 也没有完成态摘要 `subagent-log-<id>.md`；但同一目录里 pi-subagents 自己写着 `events.jsonl`
 * —— 它就是 workflow 的过程记录。
 */
function workflowEvents(dir: string): string | undefined {
  const file = resolve(join(dir, "events.jsonl"));
  return underSubagents(file, true) && existsSync(file) ? file : undefined;
}

/**
 * 过程记录在哪：单 run / parallel 是 `status.json.outputFile`，workflow 没有这个字段，
 * 退到同目录的 `events.jsonl`（D185）。还没落盘就返回 undefined，由 `prune()` / `readLog()` 再补。
 */
function logPathFor(dir: string, workflow: boolean): string | undefined {
  return statusField(dir, "outputFile") ?? (workflow ? workflowEvents(dir) : undefined);
}

/**
 * 脚本式 workflow 跑完时 runner 会在同目录写 `workflow-receipt.json`：`workflowChildren.children[]`
 * 带 `agent` 与 `sessionName`。**但它只在跑完那一刻写**（实测开跑 17:24:14、receipt 17:27:03），
 * 跑着的那几分钟里读不到 —— 想在那时回填 task 用 `statusChildren`。
 */
function receiptChildren(dir: string): Child[] {
  const wf = statusObject(dir, "workflow-receipt.json")?.workflowChildren;
  const raw = wf && typeof wf === "object" ? (wf as Record<string, unknown>).children : undefined;
  return Array.isArray(raw) ? pickChildren(raw as unknown[], true) : [];
}

/**
 * 盘上记着的孩子清单，依次退：`workflow-receipt.json` → `status.json.workflowChildren.children[]`
 * → `status.json.steps[].sessionName`。
 * 后两者都比 receipt 早得多（`steps` 从开跑 ~1 秒起就有），是跑着的那几分钟里唯一能读到任务的
 * 地方（原文仍在 `options.script` 里，桥不读它）。
 * `sessionName` 是 runner 截断过的（`reviewer: Code review: STANDARDS axis only, do not modif...`）：
 * 比「（任务原文没传到桥）」强，但仍不是原文 —— 全文只有子会话 transcript 里有。
 */
function recordedChildren(dir: string): Child[] {
  // receipt 是独立的文件：没有 status.json 也要读它（实测 receipt 比 status.json 晚一分钟多才写，
  // 但别因为 status.json 缺一眼就把 receipt 里已经有的清单丢掉）。
  const receipt = receiptChildren(dir);
  if (receipt.length) return receipt;
  const obj = statusObject(dir);
  if (!obj) return [];
  const inv = obj.workflowChildren;
  const kids = inv && typeof inv === "object" ? (inv as Record<string, unknown>).children : undefined;
  if (Array.isArray(kids) && kids.length) return pickChildren(kids, true);
  return Array.isArray(obj.steps) ? pickChildren(obj.steps, true) : [];
}

/**
 * 失败原因取前面几行：runner 的报错常有引用块、换行，整段塞进卡片会把它撑成一堵墙。
 * 不加工文字，只截断。
 */
function clipError(text: string): string | undefined {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return undefined;
  const head = lines.slice(0, 3).join("\n");
  return head.length > 600 ? `${head.slice(0, 600)}…` : head;
}

/**
 * agent / task 的回填：几处读盘的地方（建卡、`bg.log`、prune 滴答）都顺手补一眼。
 * 返回是否改过 —— `prune()` 靠它决定要不要推一次快照。
 */
function backfillNames(run: BgRun): boolean {
  if (run.source !== "subagents" || !run.dir || (run.agent && run.task)) return false;
  const summary = summarizeChildren(recordedChildren(run.dir));
  let changed = false;
  if (!run.agent && summary.agent) {
    run.agent = summary.agent;
    changed = true;
  }
  if (!run.task && summary.task) {
    run.task = summary.task;
    changed = true;
  }
  return changed;
}

/**
 * `events.jsonl` 里既有骨架也有整份孩子答复（`child_settled` 带 `result`），原样 tail 给页面
 * 等于甩一坨被截断的 JSON。这里投影成「相对第 0 秒，谁在什么时候开始 / 完事」。
 *
 * `started` / `completed` 这些 token 是 runner 的事件名，不翻译 —— 跟 `.activity` 原样展示
 * 同一个层级，界面文案不在这里。
 */
function workflowTimeline(file: string, limit: number): string | undefined {
  // 先多读一点再投影：骨架行远小于原始事件行，按字节上限截断会丢掉更早的骨架。
  const raw = tail(file, Math.max(limit * 4, 32_000));
  if (!raw) return undefined;
  const lines: string[] = [];
  let base = 0;
  for (const line of raw.split("\n")) {
    const brace = line.indexOf("{");
    if (brace < 0) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line.slice(brace)) as Record<string, unknown>;
    } catch {
      continue; // tail 从半行开始：第一行残片、以及正在写的那一行
    }
    const ts = typeof ev.ts === "number" ? ev.ts : 0;
    if (!base) base = ts;
    const stamp = base && ts ? clock(ts, base) : "      ?s";
    const type = String(ev.type ?? "");
    if (type === "subagent.workflow.trace") continue; // 累积快照，下面三条骨架已经覆盖
    if (type === "subagent.child-status") {
      lines.push(`${stamp}  ${[ev.childId ?? ev.workflowKey, ev.agent, ev.status].filter(Boolean).join(" ")}`);
    } else if (type === "subagent.workflow.child_settled") {
      lines.push(`${stamp}  ${[ev.childKey, ev.outcome].filter(Boolean).join(" ")}`);
    } else if (type === "subagent.workflow.started" || type === "subagent.workflow.completed") {
      const what = type.slice(type.lastIndexOf(".") + 1);
      lines.push(`${stamp}  workflow ${what}${typeof ev.state === "string" ? ` (${ev.state})` : ""}`);
    } else {
      lines.push(`${stamp}  ${type.replace(/^subagent\./, "")}`);
    }
  }
  if (!lines.length) return undefined;
  const text = lines.join("\n");
  return text.length > limit ? `…\n${text.slice(-limit)}` : text;
}

/** 时间线的一列：相对 `base` 的秒数，右对齐 7 位（`    8.6s`），两条时间线共用。 */
function clock(at: number, base: number): string {
  return `${(Math.max(0, at - base) / 1000).toFixed(1).padStart(7)}s`;
}

/**
 * 几个孩子的答复拼成「最终输出」：每个孩子一段 `## key · agent` + `output`。
 * 总长可能几十 KB，取开头（结论都在前面），末尾标省略。
 */
function formatChildren(raw: unknown[], limit: number): string | undefined {
  const parts: string[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const out = typeof c.output === "string" ? c.output.trim() : "";
    if (!out) continue;
    const head = [c.key, c.agent].filter((v) => typeof v === "string" && v).join(" · ");
    parts.push(head ? `## ${head}\n${out}` : out);
  }
  if (!parts.length) return undefined;
  const text = parts.join("\n\n");
  return text.length > limit ? `${text.slice(0, limit)}\n…` : text;
}

/** workflow 跑完的答复不落成单个文件：它在 `status.json` 的 `workflow.value.children[]` 里。 */
function workflowOutput(dir: string, limit: number): string | undefined {
  const wf = statusObject(dir)?.workflow;
  const value = wf && typeof wf === "object" ? (wf as Record<string, unknown>).value : undefined;
  const kids =
    value && typeof value === "object" && Array.isArray((value as Record<string, unknown>).children)
      ? ((value as Record<string, unknown>).children as unknown[])
      : [];
  return formatChildren(kids, limit);
}

// ---------------------------------------------------------------- 前台派活（`async:false`，D187）

/** `%TEMP%\pi-subagents-*` 这几个根（一台机器上可能有多个 scope，比如带用户名后缀的）。 */
function subagentRoots(): string[] {
  const roots: string[] = [];
  try {
    for (const name of readdirSync(tmpdir())) {
      if (!name.startsWith(SUBAGENTS_PREFIX)) continue;
      const root = join(tmpdir(), name);
      if (existsSync(join(root, "async-subagent-runs"))) roots.push(root);
    }
  } catch {
    // 读不到就是没有：卡片上少一栏过程记录，不影响别的。
  }
  return roots;
}

/**
 * 扫出这次派活的孩子。前台没有父 run 目录，但每个孩子自己的 `status.json` 记着
 * `parentWorkflowRunId` = 派活那次工具调用的 id，按它筛比按时间猜稳。
 *
 * 只解析 `since` 之后新写过的 `status.json`：历史目录几十个，绝大多数一眼跳过。
 */
function fgChildren(parentId: string, since: number): FgChild[] {
  const out: FgChild[] = [];
  for (const root of subagentRoots()) {
    const base = join(root, "async-subagent-runs");
    let names: string[];
    try {
      names = readdirSync(base);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const dir = join(base, name);
      try {
        if (statSync(join(dir, "status.json")).mtimeMs < since - FG_MTIME_SLACK_MS) continue;
      } catch {
        continue;
      }
      const obj = statusObject(dir);
      if (!obj || obj.parentWorkflowRunId !== parentId) continue;
      const step = Array.isArray(obj.steps) ? (obj.steps[0] as Record<string, unknown> | undefined) : undefined;
      const raw = typeof step?.sessionName === "string" ? step.sessionName.replace(/^[^:]+:\s*/, "") : "";
      out.push({
        id: name,
        key: typeof obj.workflowKey === "string" ? obj.workflowKey : "",
        agent: typeof step?.agent === "string" ? step.agent : "",
        ...(raw ? { task: raw } : {}),
        state: typeof obj.state === "string" ? obj.state : "",
        ...(typeof obj.startedAt === "number" ? { startedAt: obj.startedAt } : {}),
        ...(typeof obj.endedAt === "number" ? { endedAt: obj.endedAt } : {}),
      });
    }
  }
  return out.sort((a, b) => (a.key || a.id).localeCompare(b.key || b.id, "en"));
}

/**
 * 前台派活没有 `events.jsonl`（父 run 根本不落盘），过程记录由孩子自己的 `status.json` 现拼：
 * 谁在第几秒开始、谁什么时候完事。与 workflow 的时间线同一个格式。
 */
function fgTimeline(run: BgRun, limit: number): string | undefined {
  const kids = run.children ?? [];
  if (!kids.length) return undefined;
  const rows: { at: number; text: string }[] = [];
  for (const k of kids) {
    const who = [k.key || k.id.slice(0, 8), k.agent].filter(Boolean).join(" ");
    rows.push({ at: k.startedAt ?? run.startedAt, text: `${who} started` });
    if (k.endedAt) rows.push({ at: k.endedAt, text: `${who} ${k.state}` });
  }
  rows.sort((a, b) => a.at - b.at);
  // 孩子可能比派活那刻早一两秒落盘（时钟粒度 / 派发顺序），负数没有意义，底到 0。
  const text = rows.map((r) => `${clock(Math.max(0, r.at), run.startedAt)}  ${r.text}`).join("\n");
  return text.length > limit ? `…\n${text.slice(-limit)}` : text;
}

/** 结果文本里 `marker` 之后那坨 JSON（前台 workflow 的答复就在 `Return: {…}` 的 `children[].output`）。 */
function jsonAfter(text: string, marker: string): Record<string, unknown> | undefined {
  const at = text.indexOf(marker);
  if (at < 0) return undefined;
  const start = text.indexOf("{", at + marker.length);
  if (start < 0) return undefined;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1)) as unknown;
          return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

/** 前台 workflow 的最终答复：工具结果文本里 `Return: {ok, children:[{key, agent, output}]}`。 */
function foregroundOutput(text: string, limit: number): string | undefined {
  const kids = jsonAfter(text, "Return: ")?.children;
  return Array.isArray(kids) ? formatChildren(kids as unknown[], limit) : undefined;
}

/**
 * 一个会话的后台子代理表。变化时只喊 `onChange`，喊不喊、多久喊一次由调用方决定 ——
 * 这里不碰 ws，也不认识 `SessionState`。
 */
export class BgRuns {
  private readonly runs = new Map<string, BgRun>();
  private sweep: NodeJS.Timeout | null = null;

  private readonly onChange: () => void;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  /**
   * 工具开始。前台并行/工作流（`async:false`）不会在 `tool_execution_end` 的 `details` 里承认
   * 「有这么个 run」—— 等结果回来任务早就结束了，卡片永远来不及出现。所以这一类在开始时
   * 按工具调用 id 立卡（D187），`agent` / `task` 直接读模型的 `args`。
   */
  noteToolStart(tool: string, args: unknown, callId: string): void {
    if (tool !== "subagent" || !ID_OK.test(callId) || this.runs.has(callId)) return;
    const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
    // `subagent({action:"status"|"guide"|…})` 是查询，不是派活。
    if (typeof a.action === "string") return;
    // 只有显式 `async:false` 才是前台；缺省 / `true` 是后台，它在 `tool_execution_end` 自己建卡
    // （这里再建一张就是双卡，而且没有任何完成信号能收掉它，得等 `SILENT_DEAD_MS`）。
    if (a.async !== false) return;
    const kids = taskList(a);
    const workflow = Boolean(a.workflow);
    // 单跑的前台调用不立卡：会话本来就没 settle，操作行已经在显示它了（可改，见 D187 代价）。
    if (!workflow && kids.length < 2) return;
    const summary = summarizeChildren(kids);
    const run: BgRun = {
      id: callId,
      toolCallId: callId,
      source: "subagents",
      agent: str(a.agent) ?? summary.agent,
      task: str(a.task) ?? summary.task,
      startedAt: Date.now(),
      state: "running",
      foreground: true,
      children: [],
    };
    if (workflow) run.workflow = true;
    this.runs.set(callId, run);
    this.arm();
    this.onChange();
  }

  /**
   * 工具结束。`details` 是 pi 转述的 runner 字段；老版本或别的工具可能没有，
   * 那时退回结果文本里的 `` runId `…` ``（`acp_delegate` 的结果一定会写一个）。
   */
  noteToolEnd(tool: string, details: unknown, text: string, args?: unknown, callId?: string, failed = false): void {
    const d = (details && typeof details === "object" ? details : {}) as Record<string, unknown>;
    const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
    const id = (typeof d.runId === "string" && d.runId) || firstRunId(text) || (callId ?? "");
    if (!id) return;
    const known = this.runs.get(id);
    if (known?.foreground) {
      // 前台派活：工具结束就是跑完（没有第二个完成信号），答复在结果文本的 `Return: {…}` 里。
      const out = foregroundOutput(text, 20_000);
      if (out) known.outText = out;
      known.children = fgChildren(id, known.startedAt);
      // 失败时 runner 的报错只在这条工具结果里（`workflow: true` 但同一条消息没写 ```js 块
      // 就是这么挂的）。不存下来的话，卡片只有「失败 · 0:00」和两行占位字。
      // `??=` 而不是赋值：与完成通知那条（`noteText`）同一个语义 —— 只补空位。
      if (failed && !known.outText) known.error ??= clipError(text);
      this.end(id, failed ? "failed" : "done");
      return;
    }
    // `acp_delegate_wait` / `_cancel` / 取消回执：同一个 runId 的结束信号，不是新任务。
    if (this.runs.has(id)) {
      if (ENDED.test(text) && !/Running in the background/.test(text))
        this.end(id, FAILED.test(text) ? "failed" : "done");
      return;
    }
    // 只有派活的工具才可能开一条新任务：一次 `sed` 出来的文档里也有 `Running in the background`，
    // 而那句文档正是 D170 写的示例 —— 文本特征不能当「刚开跑」的判据（D172）。
    if (!DISPATCH.has(tool)) return;
    const looksStart = d.kind === "delegate" || typeof d.asyncDir === "string";
    if (!looksStart || !ID_OK.test(id)) return;
    const source: "acp" | "subagents" = d.kind === "delegate" || tool === "acp_delegate" ? "acp" : "subagents";
    const workflow = d.mode === "workflow";
    // agent / task 优先取结构化字段：details 是 runner 转述的，args 是模型写的那一份
    // （pi-subagents 落盘时把任务原文打成 `[prompt redacted]`，只有 args 里还是原话）。
    const fromText = AGENT.exec(text);
    // workflow 的派活把原文藏在 `args.args.tasks[]` / `details.workflowChildren.children[]` 里，
    // 顶层两个字段都是空的（D185）。脚本式 workflow 两者都没有（脚本在 `options.script` 里），
    // 所以再加一步：`status.json` 已经在的话，从它里面读孩子。
    const dir = source === "subagents" ? str(d.asyncDir) : undefined;
    const inside = dir && underSubagents(resolve(dir)) ? dir : undefined;
    let kids: Child[] = [];
    if (source === "subagents") {
      kids = taskList(a);
      if (!kids.length) kids = childList(d);
      if (!kids.length && inside) kids = recordedChildren(inside);
    }
    const childSummary = summarizeChildren(kids);
    const agent = (str(d.agent) ?? str(a.agent) ?? fromText?.[1] ?? fromText?.[2] ?? childSummary.agent ?? "").trim();
    const task = (
      str(d.task) ??
      str(a.task) ??
      (source === "acp" ? TASK_LINE.exec(text)?.[1] : undefined) ??
      childSummary.task ??
      ""
    ).trim();
    const run: BgRun = {
      id,
      source,
      agent,
      task,
      startedAt: Date.now(),
      state: "running",
      ...(callId ? { toolCallId: callId } : {}),
    };
    if (workflow) run.workflow = true;
    const live = LIVE_LOG.exec(text)?.[1];
    if (source === "acp") {
      run.logPath = live ?? join(ACP_DIR, `${id}.activity`);
      run.outPath = join(ACP_DIR, `${id}.out`);
    } else {
      // pi-subagents 的 asyncDir 布局是公开契约（它自己的 docs/observability.md「Async run artifacts」）：
      // `status.json` 的 `outputFile` 就是实时过程记录，`subagent-log-<id>.md` 是完成态摘要。
      // workflow 两者都没有：过程记录退到 `events.jsonl`，最终答复由 `workflowOutput()` 现拼。
      if (inside) {
        run.dir = inside;
        const out = logPathFor(inside, workflow);
        if (out) run.logPath = out;
        if (!workflow) run.outPath = join(inside, `subagent-log-${id}.md`);
      }
    }
    this.runs.set(id, run);
    this.arm();
    this.onChange();
  }

  /**
   * 进入会话的文本：完成 / 失败通知、取消回执。只在「这个 runId 我们已经认识」时才动手，
   * 所以误判的代价最多是把一条还在跑的提示提前收掉，不会凭空造出任务。
   */
  noteText(text: string): void {
    if (!text || !this.runs.size || !ENDED.test(text)) return;
    let touched = false;
    RUN_ID.lastIndex = 0;
    for (const m of text.matchAll(RUN_ID)) {
      const run = this.runs.get(m[1]);
      if (!run || run.state !== "running") continue;
      run.state = FAILED.test(text) ? "failed" : "done";
      run.endedAt = Date.now();
      // 完成通知里那句「failed: …」往往是后端唯一的失败原因。
      if (run.state === "failed" && !run.outText) run.error ??= clipError(text);
      touched = true;
    }
    if (touched) this.onChange();
  }

  /** 还在跑的（判死的已经不在表里）。 */
  active(): BgRun[] {
    return [...this.runs.values()].filter((r) => r.state === "running");
  }

  /** 全部（含刚跑完的），给「看详情」的弹层用：按开始时间从早到晚。 */
  list(): BgRunView[] {
    return [...this.runs.values()]
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((r) => ({
        id: r.id,
        ...(r.toolCallId ? { toolCallId: r.toolCallId } : {}),
        source: r.source,
        agent: r.agent,
        task: r.task,
        startedAt: r.startedAt,
        state: r.state,
        ...(r.endedAt ? { endedAt: r.endedAt } : {}),
        hasLog: r.foreground ? Boolean(r.children?.length) : Boolean(r.logPath),
        // workflow 的答复在 `status.json` 里现拼：跑完才有，别在 running 时撒谎说「有输出」。
        hasOut: r.foreground ? Boolean(r.outText) : r.workflow ? r.state !== "running" : Boolean(r.outPath),
        ...(r.error ? { error: r.error } : {}),
      }));
  }

  get(id: string): BgRun | undefined {
    return this.runs.get(id);
  }

  /** The child transcript path is internal to the bridge and never appears in `BgRunView`. */
  childSessionFile(id: string): string | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    if (run.source === "acp") {
      const file = resolve(join(ACP_DIR, `${id}.session.jsonl`));
      const safeFile = resolveChildSessionFile(file);
      if (!safeFile) return undefined;
      try {
        return statSync(safeFile).isFile() ? safeFile : undefined;
      } catch {
        return undefined;
      }
    }
    if (!run.dir) return undefined;
    const steps = statusObject(run.dir)?.steps;
    if (!Array.isArray(steps)) return undefined;
    for (const step of [...steps].reverse()) {
      if (!step || typeof step !== "object") continue;
      const raw = (step as Record<string, unknown>).sessionFile;
      if (typeof raw !== "string" || !raw.trim()) continue;
      const file = resolveChildSessionFile(resolve(raw));
      if (!file) continue;
      try {
        if (statSync(file).isFile()) return file;
      } catch {
        // A step can advertise its session before pi creates the file; a later subscription can retry.
      }
    }
    return undefined;
  }

  /**
   * 一个 run 的痕迹:活动记录尾 + 跑完的最终答复。只读 `%TEMP%\acp-delegate\` 与
   * `%TEMP%\pi-subagents-*\` 里的文件 ——
   * 路径是从 pi 的工具结果里拾来的（那也是一段可能被写邪的文本），所以读前再校验一次落点，
   * 不让一次注入就变成任意文件读取。文件还没写出来、被删了、超过上限，都只是少一段内容。
   */
  readLog(id: string, limit = 8000): { run?: BgRun; log?: string; out?: string } {
    const run = this.runs.get(id);
    if (!run) return {};
    const view: { run?: BgRun; log?: string; out?: string } = { run };
    // 卡片刚立起来时 `status.json` 往往还没落盘（实测派活后 ~1.4 s），而 `prune()` 的滴答是
    // 30 秒 —— 脚本式 workflow 的孩子清单就落在那里面。`bg.log` 每 1.5 秒来一次，在这里顺手
    // 补一眼；不回写 `onChange()`：页面每个滴答本来就会再要一次 `bg.list`（同 `logPath` 的补法）。
    backfillNames(run);
    if (run.foreground) {
      // 前台派活没有可 tail 的文件：过程 = 孩子们 `status.json` 现拼的时间线。
      const text = fgTimeline(run, limit);
      if (text) view.log = text;
      if (run.outText) view.out = run.outText.length > limit ? `${run.outText.slice(0, limit)}\n…` : run.outText;
      return view;
    }
    if (run.workflow && !run.logPath && run.dir) {
      // 开卡时 `events.jsonl` 还没落盘，`prune()` 的 30 秒滴答之前不该一直说「桥还没接上」。
      const lit = workflowEvents(run.dir);
      if (lit) run.logPath = lit;
    }
    if (run.logPath) view.log = run.workflow ? workflowTimeline(run.logPath, limit) : tail(run.logPath, limit);
    if (run.workflow) {
      // workflow 没有单个输出文件：每个孩子的答复在 `status.json` 里，跑完之前这里是空的
      // （前端就不画「最终输出」那段）。
      const out = run.dir ? workflowOutput(run.dir, limit) : undefined;
      if (out) view.out = out;
    } else if (run.outPath) {
      view.out = tail(run.outPath, limit);
    }
    return view;
  }

  view(): BgView | undefined {
    const act = this.active();
    const done = [...this.runs.values()].filter((r) => r.state !== "running");
    if (!act.length && !done.length) return undefined;
    const view: BgView = { n: act.length };
    if (act.length) {
      // 提示条说「从什么时候开始」：取最早那条，免得后来的新手把钟拨回去。
      const first = act.reduce((a, b) => (a.startedAt <= b.startedAt ? a : b));
      if (first.agent) view.agent = first.agent;
      view.since = first.startedAt;
    }
    if (done.length) {
      // 跑完就收掉提示条的话，「最终输出」只有弹层恰好开着才看得到（D170 评审）。留一档：
      // 提示条翻成「已结束 · 点开看结果」，「继续」同时恢复正常。
      const last = done.reduce((a, b) => ((a.endedAt ?? a.startedAt) >= (b.endedAt ?? b.startedAt) ? a : b));
      const end = last.endedAt ?? last.startedAt;
      view.recent = done.length;
      view.finishedAt = end;
      view.lastMs = Math.max(0, end - last.startedAt);
    }
    return view;
  }

  /** 会话关闭：表和定时器一起收掉，别让 30 秒一跳的滴答挂着已死的对象。 */
  reset(): void {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
    if (this.runs.size) {
      this.runs.clear();
      this.onChange();
    }
  }

  private end(id: string, state: "done" | "failed"): void {
    const run = this.runs.get(id);
    if (!run || run.state !== "running") return;
    run.state = state;
    run.endedAt = Date.now();
    this.arm();
    this.onChange();
  }

  private arm(): void {
    if (this.sweep) return;
    this.sweep = setInterval(() => this.prune(), SWEEP_MS);
    // 子代理表不该是桥退不出去的原因（同 D133 的 unref 定时器）。
    this.sweep.unref?.();
  }

  private prune(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, run] of this.runs) {
      if (run.state === "running") {
        if (run.foreground) {
          // 前台派活：孩子是事后才落盘的，30 秒滴答里把它们扫出来，卡片才有过程可看。
          const kids = fgChildren(id, run.startedAt);
          if (JSON.stringify(kids) !== JSON.stringify(run.children ?? [])) {
            run.children = kids;
            changed = true;
          }
          if (!run.agent || !run.task) {
            // 前台没有父 run 可回填；孩子目录里只有被截断的 `sessionName`，但比空着强。
            const summary = summarizeChildren(kids.map((k) => ({ agent: k.agent, task: k.task ?? "" })));
            if (!run.agent && summary.agent) {
              run.agent = summary.agent;
              changed = true;
            }
            if (!run.task && summary.task) {
              run.task = summary.task;
              changed = true;
            }
          }
        }
        // pi-subagents 有权威状态：`status.json.state`。真值是 `complete`/`failed`/`stopped`/
        // `running`（实测 20 份产物全是 `complete`；文档里写的是 `completed`，两个都认）。
        // 它的完成通知写的是 `Async: researcher [id]`，桥的 `RUN_ID` 认不出来，所以读这一眼。
        if (run.source === "subagents" && run.dir) {
          if (!run.logPath) {
            // 派活那一刻 `status.json` 可能还没落盘（实测晚 ~1.4 s），过程记录要在这里补回来，
            // 否则 `hasLog` 会永久钉成 false，卡片一直说「桥还没接上」。workflow 补的是
            // `events.jsonl`：它的 `status.json` 里根本没有 `outputFile`（D185）。
            const out = logPathFor(run.dir, Boolean(run.workflow));
            if (out) run.logPath = out;
          }
          // 脚本式 workflow：派活那一刻 args 里没有 `tasks[]`（脚本在 `options.script`），
          // 而 receipt 要等跑完才写，所以名字与原文在这里按 `status.json` 补。
          if (backfillNames(run)) changed = true;
          const st = statusField(run.dir, "state");
          if (st === "complete" || st === "completed") {
            this.end(id, "done");
            continue;
          }
          if (
            st === "failed" ||
            st === "stopped" ||
            st === "cancelled" ||
            st === "canceled" ||
            st === "timeout" ||
            st === "error"
          ) {
            this.end(id, "failed");
            continue;
          }
        }
        if (now - run.startedAt < SILENT_DEAD_MS) continue;
        run.state = "failed";
        run.endedAt = now;
        changed = true;
      } else if (now - (run.endedAt ?? run.startedAt) > KEEP_DONE_MS) {
        this.runs.delete(id);
        changed = true;
      }
    }
    if (!this.runs.size && this.sweep) {
      clearInterval(this.sweep);
      this.sweep = null;
    }
    if (changed) this.onChange();
  }
}
