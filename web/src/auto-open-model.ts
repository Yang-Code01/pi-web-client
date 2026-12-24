/**
 * 待答自动呼出（#1119 / #1115 M-AO5）前端纯逻辑：帧解析、深链清理、摘要与落地判定。
 * 不碰 DOM / WebSocket，便于 `node --experimental-strip-types` 直接单测。
 */
import { localDay, type AutoOpenSetPatch, type AutoOpenStateSnapshot } from "../../bridge/src/auto-open-protocol.ts";

export type AutoOpenState = AutoOpenStateSnapshot;

export interface AutoOpenShow {
  sessionId: string;
  itemId: string;
  kind: "ask" | "approval";
  sessionName?: string;
  preview?: string;
  questionCount?: number;
}

export type AutoOpenActionMsg = { type: "auto.open.set" } & AutoOpenSetPatch;

export interface DeepLinkTarget {
  itemId: string;
  sessionId: string;
  cleanHref: string;
}

export interface AskSummarySource {
  id: string;
  sessionName?: string;
  questions?: readonly { prompt?: string }[];
}

export interface ApprovalSummarySource {
  id: string;
  title?: string;
  message?: string;
}

export interface SummarySource {
  kind: "ask" | "approval";
  itemId: string;
  asks: readonly AskSummarySource[];
  approvals: readonly ApprovalSummarySource[];
  fallbackName: string;
  fallbackPreview: string;
  fallbackCount: number;
}

export interface ExplainSummary {
  kind: "ask" | "approval";
  questionCount: number;
  sessionName: string;
  preview: string;
}

export interface LandingInput {
  sessionId: string;
  itemId: string;
  currentId: string | null;
  queueIds: string[];
  sawSnapshot: boolean;
  sawItem: boolean;
  sessionGone: boolean;
  elapsedMs: number;
}

export type LandingDecision =
  { action: "land"; itemId: string } | { action: "quiet" } | { action: "fallback" } | { action: "wait" };

const LANDING_TIMEOUT_MS = 8000;
const LANDING_INITIAL_GRACE_MS = 1500;

export interface AutoOpenHost {
  send(msg: unknown): void;
  router: { add(handler: (msg: unknown) => boolean): () => void };
  currentId(): string | null;
  asks(): readonly AskSummarySource[];
  approvals(): readonly ApprovalSummarySource[];
  sessions(): readonly { id: string; name: string }[];
  openSessionChat(id: string): void;
  selectNeeds(): void;
  toast(text: string): void;
}

function recordOf(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
}

/** 按桥平铺的 `auto.open.state` 快照解析。 */
export function parseAutoOpenState(raw: unknown): AutoOpenState | null {
  const top = recordOf(raw);
  if (top?.type !== "auto.open.state") return null;
  const enabled = top.enabled !== false;
  const day = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
  const mutedDay = day(top.mutedDay);
  const explainNever = top.explainNever === true;
  const explainMutedDay = day(top.explainMutedDay);
  const today = typeof top.today === "string" && top.today ? top.today : localDay(Date.now());
  return {
    enabled,
    mutedDay,
    explainNever,
    explainMutedDay,
    effectiveEnabled: typeof top.effectiveEnabled === "boolean" ? top.effectiveEnabled : enabled && mutedDay !== today,
    effectiveExplain:
      typeof top.effectiveExplain === "boolean" ? top.effectiveExplain : !explainNever && explainMutedDay !== today,
    today,
  };
}

/** 还没拿到 state 时默认解释开启（B 层独立，不受 A 层 enabled 影响）。 */
export function effectiveExplainOf(state: AutoOpenState | null): boolean {
  return state ? state.effectiveExplain : true;
}

export function parseAutoOpenShow(raw: unknown): AutoOpenShow | null {
  const rec = recordOf(raw);
  if (rec?.type !== "auto.open.show") return null;
  if (typeof rec.sessionId !== "string" || !rec.sessionId || typeof rec.itemId !== "string" || !rec.itemId) return null;
  if (rec.kind !== "ask" && rec.kind !== "approval") return null;
  const out: AutoOpenShow = { sessionId: rec.sessionId, itemId: rec.itemId, kind: rec.kind };
  if (typeof rec.sessionName === "string") out.sessionName = rec.sessionName;
  if (typeof rec.preview === "string") out.preview = rec.preview;
  if (typeof rec.questionCount === "number" && rec.questionCount > 0) out.questionCount = rec.questionCount;
  return out;
}

export function extractAutoOpenDeepLink(href: string): DeepLinkTarget | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const itemId = url.searchParams.get("autoOpen");
  if (!itemId) return null;
  url.searchParams.delete("autoOpen");
  const hash = url.hash.replace(/^#\/?/, "");
  const rawSid = hash.startsWith("s/") ? hash.slice(2) : "";
  let sessionId: string;
  try {
    sessionId = decodeURIComponent(rawSid);
  } catch {
    sessionId = rawSid;
  }
  return { itemId, sessionId, cleanHref: `${url.pathname}${url.search}${url.hash}` };
}

export function normalizePreview(text: string, max = 140): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max) : clean;
}

export function buildExplainSummary(source: SummarySource): ExplainSummary {
  if (source.kind === "approval") {
    const approval = source.approvals.find((a) => a.id === source.itemId);
    const preview = approval?.message ?? source.fallbackPreview;
    return {
      kind: "approval",
      questionCount: 0,
      sessionName: source.fallbackName,
      preview: normalizePreview(preview),
    };
  }
  const ask = source.asks.find((a) => a.id === source.itemId);
  const count = ask?.questions?.length ?? (source.fallbackCount || 1);
  const prompt = ask?.questions?.[0]?.prompt?.trim() ?? source.fallbackPreview;
  return {
    kind: "ask",
    questionCount: count,
    sessionName: ask?.sessionName ?? source.fallbackName,
    preview: normalizePreview(prompt),
  };
}

export function evaluateLanding(input: LandingInput): LandingDecision {
  if (input.sessionGone) return { action: "fallback" };
  const here = input.currentId === input.sessionId;
  if (here && input.queueIds.includes(input.itemId)) return { action: "land", itemId: input.itemId };
  // 已到目标会话且收到快照却不见 itemId：目标已被答掉或从未有过，立即安静留在当前会话（不等超时）。
  if (here && (input.sawSnapshot || input.sawItem)) return { action: "quiet" };
  // 见过目标后用户自己切到别的会话：不打扰。
  if (!here && input.sawItem) return { action: "quiet" };
  // 深链首帧快照可能先于 init 漏接：currentId 已在目标会话时给 1.5s 队列同步宽限，仍无 itemId 则安静留下。
  if (here && input.elapsedMs >= LANDING_INITIAL_GRACE_MS) return { action: "quiet" };
  // 8 秒超时回退只留给从未进入目标会话（currentId !== sessionId）。
  if (!here && input.elapsedMs >= LANDING_TIMEOUT_MS) return { action: "fallback" };
  return { action: "wait" };
}

export function setActionForChoice(choice: string): AutoOpenActionMsg | null {
  switch (choice) {
    case "explain-today":
      return { type: "auto.open.set", action: "explain-mute-today" };
    case "explain-never":
      return { type: "auto.open.set", action: "explain-never" };
    case "mute-today":
      return { type: "auto.open.set", action: "mute-today" };
    case "disable-forever":
      return { type: "auto.open.set", enabled: false };
    default:
      return null;
  }
}
