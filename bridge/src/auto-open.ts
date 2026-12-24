/**
 * 待答自动呼出协调器（#1117 T1）：配置持久化、A/B 两层开关、WS 帧处理与呼出状态机。
 *
 * 纯逻辑与 IO 解耦：所有外部动作通过 `AutoOpenHost` 注入（`now` / `openPage` / `focusWindow` /
 * `clients` / `send` / `anyLocalPresent` 等），`focusWindow` 的真 Windows 置前脚本由 T2 提供。
 */
import { quarantineStateFile, readJsonChecked, writeJson } from "./paths.ts";
import {
  DEFAULT_AUTO_OPEN_CONFIG,
  applyAutoOpenSet,
  autoOpenDeepLink,
  effectiveAutoOpen,
  parseAutoOpenConfig,
  type AutoOpenConfig,
  type AutoOpenItemKind,
  type AutoOpenSetPatch,
  type AutoOpenStateSnapshot,
} from "./auto-open-protocol.ts";

export interface AutoOpenFrameCtx {
  send: (payload: Record<string, unknown>) => void;
  requireStepUp: () => Promise<boolean>;
  publicReq?: boolean;
}

export interface AutoOpenClient {
  readyState: number;
  publicReq?: boolean;
  send(data: string): void;
}

export interface AutoOpenFocusHint {
  itemId: string;
  sessionId: string;
}

export interface AutoOpenAskInput {
  id: string;
  sessionId: string;
  sessionName?: string;
  questions?: { prompt?: string }[];
}

export interface AutoOpenApprovalInput {
  id: string;
  sessionId: string;
  title?: string;
  message?: string;
}

interface FocusCandidate {
  sessionId: string;
  itemId: string;
  kind: AutoOpenItemKind;
  sessionName: string;
  preview: string;
  questionCount: number;
}

interface FocusJob {
  main: FocusCandidate;
  candidates: FocusCandidate[];
  timer: NodeJS.Timeout | null;
  finished: boolean;
}

export interface AutoOpenHost {
  configFile: string;
  /** 浏览器打开页面用的端口（有壳时是壳的公网口）。 */
  pagePort: () => number;
  now?: () => number;
  openPage: (url: string) => void;
  focusWindow: (hint: AutoOpenFocusHint) => Promise<boolean>;
  isMuted: (sessionId: string) => boolean;
  /** 网页可写（owned）且非随手问会话才呼出。 */
  canOpenSession: (sessionId: string) => boolean;
  isItemStillPending: (sessionId: string, itemId: string) => boolean;
  clients: () => readonly AutoOpenClient[];
  isLocalClient: (c: AutoOpenClient) => boolean;
  anyLocalPresent: () => boolean;
  lastPresentAt?: (c: AutoOpenClient) => number;
  send: (client: AutoOpenClient, frame: Record<string, unknown>) => void;
  broadcast: (frame: Record<string, unknown>) => void;
  sessionName?: (sessionId: string) => string | undefined;
  /** `PI_WEB_AUTO_OPEN=0`：强制禁用本次桥进程的自动呼出。 */
  forceDisabled?: boolean;
  /** 置前超时护栏（默认 8 秒，须大于脚本编译+轮询最坏墙钟时间，测试可调小）。 */
  focusTimeoutMs?: number;
}

const PUBLIC_WRITE_NOTICE = "自动呼出设置需在本机修改";
// 默认预算须覆盖 PowerShell 冷启动 + Add-Type C# 编译（约 0.5–2s）+ 脚本内 2500ms 轮询 + spawn kill 宽限，避免协调器先回退深链、随后旧窗口又被拉前
const DEFAULT_FOCUS_TIMEOUT_MS = 8_000;
/** seen 去重集合容量上限（FIFO 淘汰最旧项，防桥长期驻留无限累积）。 */
const SEEN_MAX = 5000;

function previewText(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 140);
}

function candidateAlive(host: AutoOpenHost, c: FocusCandidate): boolean {
  return (
    !host.isMuted(c.sessionId) && host.canOpenSession(c.sessionId) && host.isItemStillPending(c.sessionId, c.itemId)
  );
}

export class AutoOpen {
  private config: AutoOpenConfig;
  private readonly host: AutoOpenHost;
  private readonly seen = new Set<string>();
  private configReadBroken = false;
  private focusJob: FocusJob | null = null;
  private stopped = false;

  constructor(host: AutoOpenHost) {
    this.host = host;
    const read = readJsonChecked<unknown>(host.configFile, DEFAULT_AUTO_OPEN_CONFIG);
    if (!read.ok) {
      // 读失败先留档；只有留档成功才允许后续写入新配置（留档失败说明文件可能被锁，暂停写防覆盖真数据）
      const bak = quarantineStateFile(host.configFile);
      this.configReadBroken = bak === null;
      this.config = { ...DEFAULT_AUTO_OPEN_CONFIG };
      return;
    }
    this.config = parseAutoOpenConfig(read.value);
  }

  private nowMs(): number {
    return this.host.now ? this.host.now() : Date.now();
  }

  stateSnapshot(): AutoOpenStateSnapshot {
    return {
      ...this.config,
      ...effectiveAutoOpen(this.config, this.nowMs(), this.host.forceDisabled === true),
    };
  }

  onAsk(ask: AutoOpenAskInput): void {
    this.trigger({
      sessionId: ask.sessionId,
      itemId: ask.id,
      kind: "ask",
      sessionName: ask.sessionName ?? this.sessionNameOf(ask.sessionId),
      preview: previewText(ask.questions?.[0]?.prompt ?? ""),
      questionCount: ask.questions?.length ?? 1,
    });
  }

  onApproval(approval: AutoOpenApprovalInput): void {
    this.trigger({
      sessionId: approval.sessionId,
      itemId: approval.id,
      kind: "approval",
      sessionName: this.sessionNameOf(approval.sessionId),
      preview: previewText(approval.message ?? approval.title ?? ""),
      questionCount: 1,
    });
  }

  private sessionNameOf(sessionId: string): string {
    return this.host.sessionName?.(sessionId) ?? sessionId;
  }

  /** 判定顺序：A 层生效 → 会话限制（静音/随手问/非 owned）→ 去重 → anyLocalPresent（不记 seen）→ 记 seen 呼出。 */
  private trigger(cand: FocusCandidate): void {
    if (this.stopped) return;
    if (!this.stateSnapshot().effectiveEnabled) return;
    if (this.host.isMuted(cand.sessionId) || !this.host.canOpenSession(cand.sessionId)) return;
    if (this.seen.has(cand.itemId)) return;
    if (this.host.anyLocalPresent()) return;
    this.seen.add(cand.itemId);
    if (this.seen.size > SEEN_MAX) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }

    // 置前任务在途时新候选一律合并进去（即便本机客户端中途全断开，也交给 settleFocus 统一结算回退深链），
    // 避免「trigger 立即开深链 + settleFocus 又为旧目标再开一次」连弹两个窗口。
    if (this.focusJob) {
      if (!this.focusJob.candidates.some((c) => c.itemId === cand.itemId)) this.focusJob.candidates.push(cand);
      return;
    }
    if (this.localClients().length === 0) {
      this.openDeepLink(cand);
      return;
    }
    this.startFocus(cand);
  }

  private localClients(): AutoOpenClient[] {
    return this.host.clients().filter((c) => this.host.isLocalClient(c) && c.readyState === 1);
  }

  private openDeepLink(cand: FocusCandidate): void {
    this.host.openPage(autoOpenDeepLink(this.host.pagePort(), cand.itemId, cand.sessionId));
  }

  private startFocus(main: FocusCandidate): void {
    const job: FocusJob = { main, candidates: [], timer: null, finished: false };
    this.focusJob = job;
    const timeoutMs = this.host.focusTimeoutMs ?? DEFAULT_FOCUS_TIMEOUT_MS;
    job.timer = setTimeout(() => this.settleFocus(job, false), timeoutMs);
    job.timer.unref?.();
    void Promise.resolve(this.host.focusWindow({ itemId: main.itemId, sessionId: main.sessionId })).then(
      (ok) => this.settleFocus(job, Boolean(ok)),
      () => this.settleFocus(job, false),
    );
  }

  private settleFocus(job: FocusJob, focusOk: boolean): void {
    if (job.finished) return;
    job.finished = true;
    if (job.timer) clearTimeout(job.timer);
    if (this.focusJob === job) this.focusJob = null;
    if (this.stopped || !this.stateSnapshot().effectiveEnabled) return;

    // 合并候选按设计只落到第一个存活目标（规格 M-AO2 / Story 28：不做连续跳题向导，其余靠待答角标，避免连弹刷屏）
    const pool = [job.main, ...job.candidates].filter((c) => candidateAlive(this.host, c));
    const target = pool[0];
    if (!target) return;

    if (focusOk) {
      const locals = this.localClients();
      const picked = locals.length > 0 ? this.pickClient(locals) : null;
      if (picked) {
        this.host.send(picked, { type: "auto.open.show", ...target });
        return;
      }
    }
    this.openDeepLink(target);
  }

  private pickClient(locals: AutoOpenClient[]): AutoOpenClient {
    let best = locals[0];
    if (!this.host.lastPresentAt) return best;
    let bestAt = this.host.lastPresentAt(best);
    for (const c of locals.slice(1)) {
      const at = this.host.lastPresentAt(c);
      if (at > bestAt) {
        best = c;
        bestAt = at;
      }
    }
    return best;
  }

  handleFrame(msg: Record<string, unknown>, ctx: AutoOpenFrameCtx): Promise<boolean> | boolean {
    if (msg.type === "auto.open.get") {
      ctx.send({ type: "auto.open.state", ...this.stateSnapshot() });
      return true;
    }
    if (msg.type !== "auto.open.set") return false;
    if (ctx.publicReq) {
      ctx.send({ type: "notice", level: "warn", text: PUBLIC_WRITE_NOTICE });
      return true;
    }
    return this.applySet(msg, ctx);
  }

  private async applySet(msg: Record<string, unknown>, ctx: AutoOpenFrameCtx): Promise<boolean> {
    if (!(await ctx.requireStepUp())) return true;
    const patch: AutoOpenSetPatch = {
      ...(typeof msg.enabled === "boolean" ? { enabled: msg.enabled } : {}),
      ...(typeof msg.action === "string" ? { action: msg.action as AutoOpenSetPatch["action"] } : {}),
    };
    if (this.configReadBroken) {
      ctx.send({ type: "notice", level: "warn", text: "自动呼出配置文件暂不可写，已保留原文件未改动" });
      return true;
    }
    const next = applyAutoOpenSet(this.config, patch, this.nowMs());
    try {
      writeJson(this.host.configFile, next);
    } catch {
      ctx.send({ type: "notice", level: "warn", text: "自动呼出配置写入失败，未生效" });
      return true;
    }
    this.config = next;
    this.host.broadcast({ type: "auto.open.state", ...this.stateSnapshot() });
    return true;
  }

  stop(): void {
    this.stopped = true;
    if (this.focusJob?.timer) clearTimeout(this.focusJob.timer);
    if (this.focusJob) this.focusJob.finished = true;
    this.focusJob = null;
  }
}
