/**
 * 工作流页的「会话侧状态」（#964 从 app.ts 拆出）：页面只负责画，这里管存盘、证据与两处桥交互。
 *
 * - **状态**：`pi.workflow.<sessionId>` 存在页面 localStorage（选哪套 / 合约开关 / 手改 / 分叉 / 见过的技能）；
 * - **自动证据** = 聊天里已加载的条目 + 之前见过的（分页加载，只看已加载的会把进度算低）；
 * - **给桥的当前步**（`workflow.set`）：只有合约开着、页签没在设置里关掉时才发；
 * - **盘上装了哪些技能**（#964）：三态里的「装了但还没重新加载」靠它 —— 一帧 `skill.installed` 的往返，
 *   按会话缓存，答回来之前返回 null（页面只按 pi 的清单判）。
 *
 * 不碰 DOM；App 用 host 里那几个 getter 把状态与发送递进来。
 */

import { isPanelTabVisible, type PanelTabState } from "./panel-tabs.ts";
import { wfT, type SourcedWorkflow } from "./workflow-edit.ts";
import {
  defaultWorkflowState,
  evidenceChanged,
  mergeEvidence,
  normalizeSkill,
  parseWorkflowState,
  shouldSendWorkflowHint,
  skillEvidence,
  stepNextIds,
  workflowProgress,
  type WorkflowItemLike,
  type WorkflowState,
} from "./workflow.ts";

/** 技能清单帧（`skills` / `skill.installed`）多久没回就再要一次（与技能面板同一口径）。 */
const SKILL_FRAME_TTL_MS = 60_000;

/** App 那边要提供的那几样；全是 getter / 动作，这里不存 App 的引用。 */
export interface WorkflowSessionHost {
  sessionId(): string | null;
  /** 当前会话；盘上技能的根目录跟着 cwd 走。 */
  session(): { cwd: string; owned: boolean; running: boolean } | null;
  /** 聊天里已加载的条目（分页的，早的不在里面）。 */
  items(): readonly WorkflowItemLike[];
  hasOlderHistory(): boolean;
  panelTabs(): PanelTabState;
  workflowFor(id: string): SourcedWorkflow;
  send(msg: unknown): void;
  /** 状态存过盘之后通知桥（App 负责 diff 与发送）。 */
  syncHint(): void;
  /** 右栏现在画的是工作流页吗（决定轮末重扫要不要立刻发一帧）。 */
  visible(): boolean;
  /** 右栏要重画（换了会话不重画，盘上清单刚回来要重画）。 */
  repaint(): void;
}

export class WorkflowSession {
  private readonly host: WorkflowSessionHost;
  /** pi 报的技能清单（`skills` 帧）：按会话记，换会话就作废。 */
  private live: { sessionId: string; names: Set<string> } | null = null;
  /** 上次要 `skills` 帧的会话与时间：丢包时过 60 秒自己重试，别永久空着。 */
  private liveAskedFor = "";
  private liveAskedAt = 0;
  /** 盘上装了哪些技能；null = 这个会话还没要回来。 */
  private disk: { key: string; names: Set<string> } | null = null;
  private diskAsked = "";
  /** 上次要盘上清单的时间：发出去那条帧丢掉时过 60 秒自己重试，别让三态功能静默失效。 */
  private diskAskedAt = 0;

  constructor(host: WorkflowSessionHost) {
    this.host = host;
  }

  // ---------------------------------------------------------------- localStorage 里那份状态

  private storageKey(): string | null {
    const id = this.host.sessionId();
    return id ? `pi.workflow.${id}` : null;
  }

  private save(state: WorkflowState): void {
    const key = this.storageKey();
    if (!key) return;
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      // 隐私模式存不了：这次页面里仍然能点，只是刷新后回到自动判定。
    }
  }

  read(): WorkflowState {
    const key = this.storageKey();
    if (!key) return defaultWorkflowState();
    try {
      return parseWorkflowState(JSON.parse(localStorage.getItem(key) ?? "null"));
    } catch {
      return defaultWorkflowState();
    }
  }

  write(state: WorkflowState): void {
    this.save(state);
    this.host.syncHint();
  }

  /**
   * 自动证据 = 已加载条目 + 之前见过的。合并出新东西就顺手记回 localStorage：
   * 只写盘、不触发同步，免得与 `syncHint` 互相调用。
   */
  evidence(state: WorkflowState): Map<string, number> {
    const merged = mergeEvidence(state.seen, skillEvidence(this.host.items()));
    if (evidenceChanged(state.seen, merged)) {
      state.seen = Object.fromEntries(merged);
      this.save(state);
    }
    return merged;
  }

  // ---------------------------------------------------------------- 给桥的当前步

  /**
   * 扩展在下一轮 `before_agent_start` 读它。只有用户打开了「告诉模型」、且页签没在设置里关掉时才发；
   * 否则 App 会发 null，桥删掉 hint 文件 —— 没碰过工作流的会话不能被注入「当前步没完成前不要写代码」。
   */
  hint(): Record<string, unknown> | null {
    if (!this.host.sessionId()) return null;
    const state = this.read();
    if (!shouldSendWorkflowHint(state, isPanelTabVisible("workflow", this.host.panelTabs()))) return null;
    const workflow = this.host.workflowFor(state.selected);
    const evidence = this.evidence(state);
    const progress = workflowProgress(workflow, evidence, state.overrides[workflow.id], state.choices);
    const row = progress.current >= 0 ? progress.steps[progress.current] : null;
    if (!row) return null;
    return {
      workflow: workflow.id,
      workflowName: wfT(workflow, workflow.name),
      stepId: row.step.id,
      stepLabel: wfT(workflow, row.step.label),
      done: progress.done,
      total: progress.total,
      // 更早的记录还没加载：自动判定可能偏低，让模型以用户说的为准。
      partial: this.host.hasOlderHistory(),
      next: stepNextIds(workflow, row.step)
        .map((id) => workflow.steps.find((step) => step.id === id))
        .filter((step): step is NonNullable<typeof step> => Boolean(step))
        .map((step) => ({ id: step.id, label: wfT(workflow, step.label) })),
    };
  }

  // ---------------------------------------------------------------- pi 现在认哪些技能（#964）

  /**
   * pi 现在认的技能名（`/skill:` 能用的）。只认**这个会话**的 `skills` 帧：App 里那份 `this.skills`
   * 换会话不清空，拿来当「当前会话认得的」会把别的会话的清单当成权威。
   * 还没收到就发一帧去要，并返回 null —— 空集是「pi 一个都不认」，跟「还没读到」是两回事，
   * 混在一起会把盘上已有、pi 也认得的技能全报成「待重载」。
   */
  liveSkills(): ReadonlySet<string> | null {
    const id = this.host.sessionId();
    if (!id) return null;
    if (this.live?.sessionId === id) return this.live.names;
    const now = Date.now();
    // 只发一次不够：那一帧若落在断线 / 重连的空档里就再也收不到，技能全会被当成「待重载」。
    if (this.liveAskedFor !== id || now - this.liveAskedAt > SKILL_FRAME_TTL_MS) {
      this.liveAskedFor = id;
      this.liveAskedAt = now;
      this.host.send({ type: "skills", sessionId: id });
    }
    return null;
  }

  /** 盘上装着的技能名；还没要回来时 null（页面只按 pi 的清单判，不把「没读到」误报成「没装」）。 */
  installedOnDisk(): ReadonlySet<string> | null {
    const key = this.diskKey();
    if (!key) return null;
    if (this.disk?.key === key) return this.disk.names;
    this.ask();
    return null;
  }

  /** 缓存键＝会话 + cwd：技能根目录跟着 cwd 走，cwd 一变（会话数据刚到 / 换了目录）就得重问。 */
  private diskKey(): string | null {
    const id = this.host.sessionId();
    return id ? `${id}|${this.host.session()?.cwd ?? ""}` : null;
  }

  private ask(): void {
    // 会话数据还没到（`this.session` 为空）：此时发出去的扫描只含全局技能根，
    // 回帧会被当成这个会话的权威结果，项目 `.pi/skills` 里的技能全被判成没装。等它到了再问。
    if (!this.host.session()) return;
    const key = this.diskKey();
    if (!key) return;
    // 和 liveSkills 同口径：那条帧若在发送瞬间丢了，不能就此永远当作「还不知道」。
    const now = Date.now();
    if (this.diskAsked === key && now - this.diskAskedAt <= SKILL_FRAME_TTL_MS) return;
    this.diskAsked = key;
    this.diskAskedAt = now;
    const cwd = this.host.session()?.cwd;
    this.host.send({ type: "skill.installed", ...(cwd ? { cwd } : {}) });
  }

  /**
   * 这一轮可能刚装完技能：先把缓存作废。只有真在用工作流页（问过盘上清单）且此刻开着，才立刻重要一帧
   * —— 没用过这个页签的会话不该每轮替它扫一次盘；切回来时 `installedOnDisk()` 自己会补。
   */
  rescan(): void {
    if (!this.host.sessionId()) return;
    const used = this.disk !== null || this.diskAsked !== "";
    this.disk = null;
    this.diskAsked = "";
    if (used && this.host.visible()) this.ask();
  }

  /** `skills` / `skill.installed` 帧：两份技能清单。返回 false —— 技能商店那边还要用，别认领。 */
  note(msg: unknown): boolean {
    const frame = msg as {
      type?: unknown;
      sessionId?: unknown;
      cwd?: unknown;
      items?: unknown;
      commands?: unknown;
      error?: unknown;
    } | null;
    // pi 的技能清单（`skills` 帧，桥在重启 / reload 之后会补推）：按会话记下来 ——
    // 换会话后 App 里那份 `this.skills` 还是旧的，不能拿来判三态。
    if (frame?.type === "skills") return this.noteCommands(frame);
    const id = this.host.sessionId();
    if (frame?.type !== "skill.installed" || !id) return false;
    // 别的会话（cwd 不同）的扫描结果不算：技能根目录按 cwd 算，不共享。
    if (!sameSessionCwd(frame.cwd, this.host.session()?.cwd)) return false;
    // 桥扫不动（带 error / items 缺失）不能当成「盘上一个技能都没装」：留着 null（面板此时什么都不报），
    // 下一次 rescan 再要。`diskAsked` 不清，避免每次重画都重发一条注定失败的请求。
    if (frame.error || !Array.isArray(frame.items)) {
      this.disk = null;
      return false;
    }
    const key = this.diskKey();
    if (!key) return false;
    this.disk = { key, names: skillNamesFrom(frame.items) };
    if (this.host.visible()) this.host.repaint();
    return false;
  }

  /** `skills` 帧：记下这个会话 pi 认的技能；别的会话的帧不盖自己的。 */
  private noteCommands(frame: { sessionId?: unknown; commands?: unknown }): boolean {
    const sessionId = typeof frame.sessionId === "string" ? frame.sessionId : "";
    if (!sessionId || sessionId !== this.host.sessionId()) return false;
    this.live = { sessionId, names: skillNamesFromCommands(frame.commands) };
    if (this.host.visible()) this.host.repaint();
    return false;
  }

  // ---------------------------------------------------------------- 会话动作

  owned(): boolean {
    return this.host.session()?.owned === true;
  }

  running(): boolean {
    return this.host.session()?.running === true;
  }

  reload(): void {
    const id = this.host.sessionId();
    if (id) this.host.send({ type: "reload", sessionId: id });
  }
}

/** 帧里带的 cwd 得和当前会话一致：技能根目录跟着 cwd 走，别的会话（或只有全局根的）扫描结果不能做权威。 */
function sameSessionCwd(from: unknown, mine: string | undefined): boolean {
  // 我们这边还没有会话数据：分不清是哪个 cwd 的根，不认。
  if (mine === undefined) return false;
  const frame = typeof from === "string" ? from : "";
  // 两边都是空串（rootless）算一致；帧里没写 cwd 而我们已有 cwd 时拒收。
  return frame === mine;
}

function skillNamesFrom(items: unknown): Set<string> {
  const out = new Set<string>();
  for (const item of Array.isArray(items) ? (items as unknown[]) : []) {
    const name = (item as { name?: unknown } | null)?.name;
    if (typeof name === "string" && name) out.add(name);
  }
  return out;
}

/** `skills` 帧里的 `commands`（`SkillInfo`，名字可能是 `skill:foo`）→ 技能名集合。 */
function skillNamesFromCommands(commands: unknown): Set<string> {
  const out = new Set<string>();
  for (const item of Array.isArray(commands) ? (commands as unknown[]) : []) {
    const raw = (item as { name?: unknown } | null)?.name;
    const name = normalizeSkill(typeof raw === "string" ? raw : "");
    if (name) out.add(name);
  }
  return out;
}
