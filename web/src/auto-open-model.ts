/**
 * 待答自动呼出（#1119 / #1115 M-AO5）前端纯逻辑：帧解析、深链清理、摘要与落地判定。
 * 不碰 DOM / WebSocket，便于 `node --experimental-strip-types` 直接单测。
 */

export interface AutoOpenState {
  enabled: boolean;
  mutedDay: string | null;
  explainNever: boolean;
  explainMutedDay: string | null;
  effectiveEnabled: boolean;
  effectiveExplain: boolean;
  today: string;
}

export interface AutoOpenShow {
  sessionId: string;
  itemId: string;
  kind: "ask" | "approval";
  sessionName?: string;
  preview?: string;
  questionCount?: number;
}

export interface AutoOpenActionMsg {
  type: "auto.open.set";
  enabled?: boolean;
  action?:
    "mute-today" | "resume-today" | "explain-mute-today" | "explain-never" | "explain-resume-today" | "explain-reset";
}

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

export const LANDING_TIMEOUT_MS = 8000;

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

function pickBool(
  primary: Record<string, unknown>,
  fallback: Record<string, unknown>,
  key: string,
  def: boolean,
): boolean {
  if (typeof primary[key] === "boolean") return primary[key] === true;
  return typeof fallback[key] === "boolean" ? fallback[key] === true : def;
}

function pickDay(cfg: Record<string, unknown>, top: Record<string, unknown>, key: string): string | null {
  const c = cfg[key];
  if (typeof c === "string" && c) return c;
  const t = top[key];
  return typeof t === "string" && t ? t : null;
}

function pickDerived(
  top: Record<string, unknown>,
  cfg: Record<string, unknown>,
  key: string,
  computed: boolean,
): boolean {
  if (typeof top[key] === "boolean") return top[key] === true;
  if (typeof cfg[key] === "boolean") return cfg[key] === true;
  return computed;
}

export function localDayString(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 兼容 `auto.open.state` 平铺与 `config` 嵌套两种快照形状。 */
export function parseAutoOpenState(raw: unknown): AutoOpenState | null {
  const top = recordOf(raw);
  if (top?.type !== "auto.open.state") return null;
  const cfg = recordOf(top.config) ?? top;
  const enabled = pickBool(cfg, top, "enabled", true);
  const mutedDay = pickDay(cfg, top, "mutedDay");
  const explainNever = pickBool(cfg, top, "explainNever", false);
  const explainMutedDay = pickDay(cfg, top, "explainMutedDay");
  const rawToday = typeof top.today === "string" && top.today ? top.today : cfg.today;
  const today = typeof rawToday === "string" && rawToday ? rawToday : localDayString(new Date());
  return {
    enabled,
    mutedDay,
    explainNever,
    explainMutedDay,
    effectiveEnabled: pickDerived(top, cfg, "effectiveEnabled", enabled && mutedDay !== today),
    effectiveExplain: pickDerived(top, cfg, "effectiveExplain", !explainNever && explainMutedDay !== today),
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
  if (here && (input.sawItem || input.sawSnapshot)) return { action: "quiet" };
  if (input.elapsedMs >= LANDING_TIMEOUT_MS) return { action: "fallback" };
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
