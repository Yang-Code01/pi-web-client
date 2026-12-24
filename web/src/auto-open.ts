/**
 * 待答自动呼出（#1115 / #1119 M-AO5）页面端 Host 模块。
 *
 * 由 `main.ts` 在 App 创建后 `initAutoOpen(app.autoOpenHost)` 挂载：
 * - `msgRouter.add` 认领 `auto.open.show`，订阅 `auto.open.state`，观察 remove/gone/hello（返回 false 不拦截）；
 * - 处理 `?autoOpen=<itemId>#/s/<sessionId>` 深链：抹掉 query 参数 → 打开会话 → 落地宽限；
 * - 落地：优先在当前 DOM 找可见 `[data-reminder-id]`（找不到且仍在队列才切「需要你」）→ scrollIntoView + 2 秒 `.ao-highlight`
 *   → 按 B 层 `effectiveExplain`（500ms 快照宽限）决定是否弹变体 A 解释弹窗。
 */
import "./auto-open.css";
import { tr } from "./i18n/index.ts";
import { openExplainDialog, type ExplainDialogHandle } from "./auto-open-dialog.ts";
import {
  buildExplainSummary,
  effectiveExplainOf,
  evaluateLanding,
  extractAutoOpenDeepLink,
  parseAutoOpenShow,
  parseAutoOpenState,
  setActionForChoice,
  type AutoOpenActionMsg,
  type AutoOpenHost,
  type AutoOpenShow,
  type AutoOpenState,
  type ExplainSummary,
} from "./auto-open-model.ts";

export type { AutoOpenHost } from "./auto-open-model.ts";

interface PendingTarget {
  sessionId: string;
  itemId: string;
  kind: "ask" | "approval";
  fallbackName: string;
  fallbackPreview: string;
  fallbackCount: number;
  startedAt: number;
  sawSnapshot: boolean;
  sawItem: boolean;
  sessionGone: boolean;
}

export type AutoOpenSettingsRenderer = (container: HTMLElement, ctx: AutoOpenSettingsContext) => (() => void) | void;

export interface AutoOpenSettingsContext {
  getState(): AutoOpenState | null;
  onState(listener: (state: AutoOpenState | null) => void): () => void;
  send(msg: AutoOpenActionMsg): void;
  sendGet(): void;
}

export interface AutoOpenController {
  getState(): AutoOpenState | null;
  onState(listener: (state: AutoOpenState | null) => void): () => void;
  send(msg: AutoOpenActionMsg): void;
  settingsContext(): AutoOpenSettingsContext;
  dispose(): void;
}

const HIGHLIGHT_MS = 2000;
const POLL_MS = 120;
const STATE_TIMEOUT_MS = 500;

function queueIds(host: AutoOpenHost): string[] {
  return [...host.asks().map((a) => a.id), ...host.approvals().map((a) => a.id)];
}

function visibleCard(itemId: string, asks: readonly { id: string }[]): HTMLElement | null {
  for (const node of document.querySelectorAll<HTMLElement>("[data-reminder-id]")) {
    if (node.dataset.reminderId === itemId && node.getClientRects().length > 0) return node;
  }
  if (asks[0]?.id === itemId) {
    // 排除 .ask-lost（未答完关闭的草稿块，也带 .ask-slot 类且插在真实待答块之前）
    for (const slot of document.querySelectorAll<HTMLElement>(".ask-slot:not(.ask-lost)")) {
      if (slot.getClientRects().length > 0) return slot;
    }
  }
  return null;
}

function findSessionName(host: AutoOpenHost, sessionId: string): string {
  return host.sessions().find((s) => s.id === sessionId)?.name ?? "";
}

class AutoOpenLandingController {
  private state: AutoOpenState | null = null;
  private pending: PendingTarget | null = null;
  private dialog: ExplainDialogHandle | null = null;
  private lastHighlightedEl: HTMLElement | null = null;
  private disposed = false;
  private readonly stateListeners = new Set<(state: AutoOpenState | null) => void>();
  private readonly stateWaiters = new Set<() => void>();
  private readonly highlightTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly offRouter: () => void;
  private readonly pollTimer: ReturnType<typeof setInterval>;

  private readonly host: AutoOpenHost;

  constructor(host: AutoOpenHost) {
    this.host = host;
    this.host.send({ type: "auto.open.get" });
    this.offRouter = host.router.add((raw) => this.onFrame(raw));
    this.pollTimer = setInterval(() => this.tick(), POLL_MS);
    this.consumeDeepLink();
  }

  getState(): AutoOpenState | null {
    return this.state;
  }

  onState(listener: (state: AutoOpenState | null) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private setState(next: AutoOpenState): void {
    this.state = next;
    for (const fn of [...this.stateListeners]) fn(this.state);
    for (const wake of [...this.stateWaiters]) wake();
    this.stateWaiters.clear();
  }

  private waitForExplainState(): Promise<boolean> {
    if (this.state) return Promise.resolve(effectiveExplainOf(this.state));
    this.host.send({ type: "auto.open.get" });
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.stateWaiters.delete(finish);
        resolve(effectiveExplainOf(this.state));
      };
      const timer = setTimeout(finish, STATE_TIMEOUT_MS);
      this.stateWaiters.add(finish);
    });
  }

  private summaryFor(target: PendingTarget): ExplainSummary {
    const asks = this.host.asks();
    const approvals = this.host.approvals();
    const kind: "ask" | "approval" = approvals.some((a) => a.id === target.itemId)
      ? "approval"
      : asks.some((a) => a.id === target.itemId)
        ? "ask"
        : target.kind;
    return buildExplainSummary({
      kind,
      itemId: target.itemId,
      asks: asks.map((a) => ({ id: a.id, sessionName: a.sessionName, questions: a.questions })),
      approvals: approvals.map((a) => ({ id: a.id, title: a.title, message: a.message })),
      fallbackName: target.fallbackName || findSessionName(this.host, target.sessionId),
      fallbackPreview: target.fallbackPreview,
      fallbackCount: target.fallbackCount,
    });
  }

  private flashCard(el: HTMLElement): void {
    this.lastHighlightedEl = el;
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    el.classList.add("ao-highlight");
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    const timer = setTimeout(() => {
      el.classList.remove("ao-highlight");
      this.highlightTimers.delete(timer);
    }, HIGHLIGHT_MS);
    this.highlightTimers.add(timer);
  }

  private showOrUpdateDialog(target: PendingTarget): void {
    const summary = this.summaryFor(target);
    if (this.dialog?.isOpen()) {
      this.dialog.update(summary, target.itemId);
      return;
    }
    const returnFocus = this.lastHighlightedEl?.isConnected ? this.lastHighlightedEl : undefined;
    this.dialog = openExplainDialog({
      itemId: target.itemId,
      summary,
      returnFocus,
      onAction: (choice) => {
        const msg = setActionForChoice(choice);
        if (msg) this.host.send(msg);
        this.dialog?.close();
      },
      onClose: () => {
        this.dialog = null;
      },
    });
  }

  private async landNow(target: PendingTarget): Promise<void> {
    let card = visibleCard(target.itemId, this.host.asks());
    if (!card && queueIds(this.host).includes(target.itemId)) {
      this.host.selectNeeds();
      await new Promise((r) => setTimeout(r, 60));
      card = visibleCard(target.itemId, this.host.asks());
    }
    if (card) this.flashCard(card);
    if (this.dialog?.isOpen()) {
      this.dialog.update(this.summaryFor(target), target.itemId);
      return;
    }
    const allowed = this.state ? effectiveExplainOf(this.state) : await this.waitForExplainState();
    if (!allowed || this.disposed) return;
    if (this.host.currentId() !== target.sessionId || !queueIds(this.host).includes(target.itemId)) return;
    this.showOrUpdateDialog(target);
  }

  private tick(): void {
    const target = this.pending;
    if (!target || this.disposed) return;
    const currentId = this.host.currentId();
    const ids = queueIds(this.host);
    if (currentId === target.sessionId && ids.includes(target.itemId)) target.sawItem = true;
    const decision = evaluateLanding({
      sessionId: target.sessionId,
      itemId: target.itemId,
      currentId,
      queueIds: ids,
      sawSnapshot: target.sawSnapshot,
      sawItem: target.sawItem,
      sessionGone: target.sessionGone,
      elapsedMs: Date.now() - target.startedAt,
    });
    if (decision.action === "wait") return;
    this.pending = null;
    if (decision.action === "land") void this.landNow(target);
    else if (decision.action === "fallback") {
      location.hash = "#/";
      this.host.toast(tr("要打开的提问已不存在或会话不可访问"));
    }
  }

  private startLanding(show: AutoOpenShow): void {
    this.pending = {
      sessionId: show.sessionId,
      itemId: show.itemId,
      kind: show.kind,
      fallbackName: show.sessionName ?? "",
      fallbackPreview: show.preview ?? "",
      fallbackCount: show.questionCount ?? 1,
      startedAt: Date.now(),
      // 不能因为 currentId 已等于目标就把快照当成已到（深链首屏路由同步设了 currentId，
      // 但 subscribe 快照还在路上），必须等 observeSessionFrame 收到 session 帧才置 true。
      sawSnapshot: false,
      sawItem: false,
      sessionGone: false,
    };
    this.host.openSessionChat(show.sessionId);
    this.tick();
  }

  private onFrame(raw: unknown): boolean {
    if (!raw || typeof raw !== "object") return false;
    const rec = raw as Record<string, unknown>;
    if (rec.type === "auto.open.show") {
      const show = parseAutoOpenShow(rec);
      if (show) this.startLanding(show);
      return Boolean(show);
    }
    if (rec.type === "auto.open.state") {
      const parsed = parseAutoOpenState(rec);
      if (parsed) this.setState(parsed);
      return false;
    }
    if (rec.type === "hello") this.host.send({ type: "auto.open.get" });
    else if (typeof rec.type === "string") this.observeLifecycle(rec.type, rec);
    return false;
  }

  private observeLifecycle(type: string, rec: Record<string, unknown>): void {
    if (type === "ask.remove" || type === "approval.remove") {
      if (this.dialog && rec.id === this.dialog.itemId) this.dialog.close();
      return;
    }
    if (type === "session" || type === "session.gone" || type === "error") this.observeSessionFrame(type, rec);
    else if (type === "ask.add" || type === "approval.add") queueMicrotask(() => this.tick());
  }

  private observeSessionFrame(type: string, rec: Record<string, unknown>): void {
    const p = this.pending;
    if (!p) return;
    if (type === "session" && rec.sessionId === p.sessionId) {
      p.sawSnapshot = true;
      queueMicrotask(() => this.tick());
    } else if (type === "session.gone" && Array.isArray(rec.ids) && rec.ids.includes(p.sessionId)) {
      p.sessionGone = true;
    } else if (type === "error" && rec.code === "session_not_found" && rec.sessionId === p.sessionId) {
      p.sessionGone = true;
    }
  }

  private consumeDeepLink(): void {
    const link = extractAutoOpenDeepLink(location.href);
    if (!link) return;
    history.replaceState(null, "", link.cleanHref);
    // link.sessionId 已在 extractAutoOpenDeepLink 里安全解码；缺失时从剩余 hash 带保护地兜底
    let hashSession = "";
    if (location.hash.startsWith("#/s/")) {
      try {
        hashSession = decodeURIComponent(location.hash.slice(4));
      } catch {
        hashSession = location.hash.slice(4);
      }
    }
    const sessionId = link.sessionId || hashSession;
    if (sessionId) this.startLanding({ sessionId, itemId: link.itemId, kind: "ask" });
  }

  settingsContext(): AutoOpenSettingsContext {
    return {
      getState: () => this.getState(),
      onState: (fn) => this.onState(fn),
      send: (msg) => this.host.send(msg),
      sendGet: () => this.host.send({ type: "auto.open.get" }),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.offRouter();
    clearInterval(this.pollTimer);
    for (const t of this.highlightTimers) clearTimeout(t);
    this.highlightTimers.clear();
    this.dialog?.close();
  }
}

export function initAutoOpen(host: AutoOpenHost): AutoOpenController {
  const inner = new AutoOpenLandingController(host);
  return {
    getState: () => inner.getState(),
    onState: (fn) => inner.onState(fn),
    send: (msg) => host.send(msg),
    settingsContext: () => inner.settingsContext(),
    dispose: () => inner.dispose(),
  };
}
