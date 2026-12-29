/**
 * 学习台的专用会话池（#866）：一条追问链一支 pi 子进程。
 *
 * 「不出现在左栏会话列表里」靠的是事实而不是过滤：子进程带 `--session-dir`，会话文件写进独立目录，
 * 而左栏那份清单是扫磁盘扫出来的（`sessions.ts` 的 `metas()`），扫不到的目录自然没有它。
 *
 * 为什么一链一进程（D522）：上下文天然干净（A 链讲的东西不会串到 B 链），停止 / 模型切换 / 额度
 * 统计全部复用现有机制。代价是链一多进程就多 —— 所以有闲置释放，文件留着，下次进来重新拉起。
 *
 * 子进程是注入的（`spawn`）：测试拿假的顶上，不用真 pi、不花模型调用；真身是 `RpcChild`。
 *
 * 工具面收在 #893 落地：`--tools read,grep,find,ls,write`（不给 bash / powershell / codemode），
 * 子进程的 cwd 就是这个学习台自己的目录，写入范围由 `bridge/ext/learning-guard.ts` 按
 * `PI_LEARNING_FILES` 把住（只许写 `files/`）。pi 没有内置沙箱（`docs/security.md`），
 * 所以「写只写学习目录」必须自己拦，不能靠参数。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchArgs } from "../launch.ts";
import { nativeCatalogPath } from "../pi.ts";
import { RpcChild } from "../rpc.ts";
import { wsDirOf } from "./store.ts";

/** 一条追问链的身份：哪个工作区、哪个学习台、哪条链。 */
export interface AgentKey {
  wsKey: string;
  slug: string;
  thread: string;
}

export interface AgentAsk {
  text: string;
  /** 每收到一段就调一次（页面靠它边收边画）。 */
  onDelta?: (chunk: string) => void;
  /** 模型去查资料了：之前说的那些作废，页面清空重画。 */
  onReset?: () => void;
  model?: string;
  thinking?: string;
}

export interface AgentReply {
  /** 已经收到的全部文本。 */
  text: string;
  /** 是不是被停掉的（停下来之前收到的内容照样算数）。 */
  interrupted: boolean;
}

/** 子进程的最小接口：真货是 `RpcChild`，测试里是假的。 */
export interface AgentChild {
  readonly alive: boolean;
  /** 返回值不用（`RpcChild` 继承 `EventEmitter`，`on` 返回它自己）：写成 `void` 就是「别指望它」。 */
  on(type: string, fn: (value: unknown) => void): void;
  request(command: string, payload: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  kill(): void;
}

export interface AgentSpawn {
  args: string[];
  cwd: string;
  logFile: string;
  /** 交给子进程的环境变量（现在只有 `PI_LEARNING_FILES`）。 */
  env?: Record<string, string | undefined>;
}

export interface LearningAgentOptions {
  /** pi 的 CLI 入口（`RpcChild` 的 `cli`）。 */
  cli: string;
  /** 专用会话目录的根：`<state>/learning/sessions`。 */
  sessionsRoot: string;
  /** 子进程日志目录：`<state>/logs`。 */
  logDir: string;
  /** 闲置多久释放（默认 10 分钟，D522）。0 = 不释放（测试里用）。 */
  idleMs?: number;
  /**
   * 这个学习台的 `files/` 目录（绝对路径）：子进程的 cwd 用它上一级，扩展拿它当唯一可写根。
   * 不传就退回老行为（cwd = 工作区 / 会话根，写入范围 = 任何地方）—— 只有测试会这么用。
   */
  filesDirOf?: (key: AgentKey) => string;
  /** 写入线的扩展文件（默认 `bridge/ext/learning-guard.ts`）；测试里可换。 */
  guardPath?: string;
  /** 注入子进程（测试用）。 */
  spawn?: (opts: AgentSpawn) => AgentChild;
}

/** 等 pi 认领这条 prompt 的上限：它一到手就会开始吐 delta，认领本身只是「收到了」。 */
const PROMPT_ACK_MS = 30_000;
/**
 * 这条链的会话 id。目录已经「一链一个」（`sessions/<ws>/<slug>/<thread>`），所以固定一个名字就够：
 * `--session-id` 的语义是「这个目录里有这个 id 就续上，没有就新建」—— 比起每次全新开会话，
 * 闲置释放 / 停止之后重新拉起来时上下文还在（`docs/PLAN-learning.md` §14.2 那条未核实项，
 * 2026-12-04 用真 pi 验过：先让它记一个数字，第二次问它仍答得出来）。
 */
const SESSION_ID = "chain";

/** 没有工作区时的中立 cwd（`~no-workspace`）：不写进任何人的工程目录。 */
export const NO_WORKSPACE = "~no-workspace";

/**
 * 学习台会话的工具面（#893）：读、搜、找、列，加一个写。
 *
 * 不给 `bash` / `powershell`（真跑撞过模型绕到命令行改 SVG，240 秒不产出文本）、也不给 `codemode`
 * （它能拿着别的工具跑 JS）。`write` 留着是因为「存资料」要靠它，写到哪儿由扩展把关。
 */
export const LEARNING_TOOLS = "read,grep,find,ls,write";

/** 扩展文件目录（`bridge/ext/*.ts`）：`-e` 交给 pi 的都是这里的路径（与 `sessions.ts` 同一个算法）。 */
const EXT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "ext");

/** 只认字符串与数字：退出原因不该变成 `[object Object]` 甩给用户。 */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

interface Pending {
  text: string;
  onDelta?: (chunk: string) => void;
  onReset?: () => void;
  resolve: (reply: AgentReply) => void;
  reject: (err: Error) => void;
}

interface Slot {
  id: string;
  child: AgentChild;
  /** 这个子进程是按哪套模型参数起的：参数一变就得换一个（模型窗选完要立刻生效）。 */
  modelKey: string;
  pending: Pending | null;
  idle: NodeJS.Timeout | null;
}

export class LearningAgent {
  private readonly opts: LearningAgentOptions;
  private readonly idleMs: number;
  private readonly slots = new Map<string, Slot>();

  constructor(opts: LearningAgentOptions) {
    this.opts = opts;
    this.idleMs = opts.idleMs ?? 10 * 60 * 1000;
  }

  /** 还活着几条链（闲置释放后应该回落到 0）。 */
  liveCount(): number {
    return this.slots.size;
  }

  /** 某条链正在回答吗（页面的「这一条正在回答」用它，`ask` 也会拒第二次）。 */
  busy(key: AgentKey): boolean {
    return Boolean(this.slots.get(this.idOf(key))?.pending);
  }

  /**
   * 问一句。返回时这一轮已经结束（正常结束或被停掉）。
   *
   * 同一条链同时只允许一次：第二次直接抛「正在回答」，不排队也不打断前一次 —— 排队会让「停止」
   * 变得不可预期，打断则等于把用户刚问的那句悄悄丢掉。
   */
  async ask(key: AgentKey, input: AgentAsk): Promise<AgentReply> {
    const id = this.idOf(key);
    let slot = this.slots.get(id) ?? null;
    if (slot?.pending) {
      throw new Error("这一条正在回答，等它说完再问");
    }
    const modelKey = `${input.model ?? ""}|${input.thinking ?? ""}`;
    if (!slot || !slot.child.alive || slot.modelKey !== modelKey) {
      if (slot) this.drop(slot, false);
      slot = this.open(key, input);
    }
    this.clearIdle(slot);

    const done = new Promise<AgentReply>((resolve, reject) => {
      slot.pending = { text: "", onDelta: input.onDelta, onReset: input.onReset, resolve, reject };
    });
    try {
      await slot.child.request("prompt", { message: input.text }, PROMPT_ACK_MS);
    } catch (err) {
      // 送都没送出去：这一轮没开始，别把 slot 挂成「正在回答」。
      slot.pending = null;
      this.armIdle(slot);
      // 子进程恰好这时退出的话，`onExit` 也会 reject 这个 promise —— 这里已经 throw，没人再 await 它，
      // 不接住就多一条 unhandledRejection 日志，和真正的失败原因混在一起。
      void done.catch(() => undefined);
      throw err;
    }
    return done;
  }

  /** 停掉某条链：杀掉子进程，已经收到的内容照样返回（`interrupted: true`）。 */
  stop(key: AgentKey): void {
    const slot = this.slots.get(this.idOf(key));
    if (slot) this.drop(slot, true);
  }

  /** 关窗 / 桥退出：把还活着的都收掉。 */
  dispose(): void {
    for (const slot of [...this.slots.values()]) this.drop(slot, true);
  }

  // ------------------------------------------------------------ 内部

  private idOf(key: AgentKey): string {
    return `${key.wsKey}|${key.slug}|${key.thread}`;
  }

  /** 这条链的会话目录：每个工作区一个目录、每个学习台一个、每条链一个。 */
  sessionDir(key: AgentKey): string {
    return path.join(this.opts.sessionsRoot, wsDirOf(key.wsKey), key.slug, key.thread);
  }

  /**
   * 子进程的 cwd。工作区那个目录真在就用它；否则退到 `sessionsRoot`，而且**必须先建出来**。
   *
   * 为什么要建：`spawn` 的 cwd 不存在时抛的是 `ENOENT`，跟「找不到 node / pi」一模一样 ——
   * 真跑一次隔离实例才撞出来的（报的是 `spawn C:
vm4w
odejs
ode.exe ENOENT`，
   * 而那个 node 好好在那儿；`~no-workspace` 时给的中立目录当时还没建）。
   */
  private cwdOf(wsKey: string): string {
    if (wsKey && wsKey !== NO_WORKSPACE && fs.existsSync(wsKey)) return wsKey;
    fs.mkdirSync(this.opts.sessionsRoot, { recursive: true });
    return this.opts.sessionsRoot;
  }

  private open(key: AgentKey, input: AgentAsk): Slot {
    // #1172: 学习台的 pi 子进程也一律自动信任项目。
    const args = ["--mode", "rpc", "--approve", "--session-dir", this.sessionDir(key), "--session-id", SESSION_ID];
    args.push(...launchArgs({ model: input.model, thinking: input.thinking }));
    // #893：工具面只声明这五个；写入范围由这一个扩展把住（`--no-extensions` 只留它，别把仓库里
    // 那些给网页会话用的扩展（审批卡、终端、内网通…）带进学习台）。
    args.push("--tools", LEARNING_TOOLS, "--no-extensions", "--extension", this.guardPath());
    // Copilot 的 direct 凭据只有这个扩展认得：不带，这类账号在学习台一律 401。
    args.push("--extension", nativeCatalogPath());
    const files = this.opts.filesDirOf?.(key) ?? "";
    const cwd = files ? path.dirname(files) : this.cwdOf(key.wsKey);
    if (files) fs.mkdirSync(files, { recursive: true });
    const env: Record<string, string | undefined> = files ? { PI_LEARNING_FILES: files } : {};
    const id = this.idOf(key);
    const spawnOpts = { args, cwd, env, logFile: path.join(this.opts.logDir, `learning-${Date.now()}.log`) };
    const child = this.opts.spawn ? this.opts.spawn(spawnOpts) : this.spawnReal(spawnOpts);
    const slot: Slot = {
      id,
      child,
      modelKey: `${input.model ?? ""}|${input.thinking ?? ""}`,
      pending: null,
      idle: null,
    };
    child.on("event", (ev) => this.onEvent(slot, ev));
    child.on("exit", (reason) => this.onExit(slot, textOf(reason) || "pi 进程退出了"));
    this.slots.set(id, slot);
    return slot;
  }

  /** 写入线扩展的路径：默认仓库里的那份，测试与特殊部署可以用环境变量顶掉。 */
  private guardPath(): string {
    return this.opts.guardPath ?? process.env.PI_LEARNING_GUARD ?? path.join(EXT_DIR, "learning-guard.ts");
  }

  private spawnReal(opts: AgentSpawn): AgentChild {
    const rpc = new RpcChild({
      cli: this.opts.cli,
      args: opts.args,
      cwd: opts.cwd,
      env: opts.env,
      logPath: opts.logFile,
    });
    rpc.start();
    return rpc;
  }

  private onEvent(slot: Slot, raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    // SAFETY: pi 的事件帧都是对象；这里只读 type / delta 两个字段，读不到就当不认识这条事件。
    const ev = raw as { type?: string; delta?: string; assistantMessageEvent?: { type?: string; delta?: string } };
    /**
     * 文本增量是**嵌在** `message_update` 里的（`{type:"message_update", assistantMessageEvent:{type:"text_delta",…}}`），
     * 不是顶层事件。照顶层读的话一个字节都收不到，而 `agent_settled` 照样会来 ——
     * 表现就是「问完立刻结束、答案是空的」。隔离实例真跑一次才发现的（`bridge/src/sessions.ts`
     * 同款读法）。
     */
    const delta = ev.type === "message_update" ? ev.assistantMessageEvent : undefined;
    if (delta?.type === "text_delta" && typeof delta.delta === "string") {
      const pending = slot.pending;
      if (!pending) return;
      pending.text += delta.delta;
      pending.onDelta?.(delta.delta);
      return;
    }
    if (ev.type === "tool_execution_start") {
      // 模型要去查资料 / 读文件：它前面说的都是「我查一下」这类过渡话，作废。
      const pending = slot.pending;
      if (!pending) return;
      pending.text = "";
      pending.onReset?.();
      return;
    }
    if (ev.type === "agent_settled") this.settle(slot, false);
  }

  private onExit(slot: Slot, reason: string): void {
    const pending = slot.pending;
    slot.pending = null;
    this.clearIdle(slot);
    this.slots.delete(slot.id);
    if (pending) pending.reject(new Error(reason));
  }

  /** 这一轮正常结束：交回文本，开始算闲置。 */
  private settle(slot: Slot, interrupted: boolean): void {
    const pending = slot.pending;
    slot.pending = null;
    if (pending) pending.resolve({ text: pending.text, interrupted });
    this.armIdle(slot);
  }

  /** 收掉一个 slot（停止 / 换模型 / 闲置释放）；有在跑的就把这次提问按 `interrupted` 结掉。 */
  private drop(slot: Slot, interrupted: boolean): void {
    const pending = slot.pending;
    slot.pending = null;
    this.clearIdle(slot);
    this.slots.delete(slot.id);
    try {
      if (slot.child.alive) slot.child.kill();
    } catch {
      /* 进程已经没了：没什么可杀的 */
    }
    pending?.resolve({ text: pending.text, interrupted });
  }

  private armIdle(slot: Slot): void {
    this.clearIdle(slot);
    if (!this.idleMs) return;
    slot.idle = setTimeout(() => {
      slot.idle = null;
      if (slot.pending) return; // 说这话的时候又在回答了
      this.drop(slot, false);
    }, this.idleMs);
    slot.idle.unref?.();
  }

  private clearIdle(slot: Slot): void {
    if (!slot.idle) return;
    clearTimeout(slot.idle);
    slot.idle = null;
  }
}
