/**
 * 待答自动呼出浏览器（#1117，父规格 #1115）的前后端共享协议与纯规则。
 *
 * 这里只放纯类型、常量与无副作用函数（不碰 fs / process / DOM），页面端与桥端 import 同一份，
 * 避免字段名与派生口径各自漂移。
 */

export interface AutoOpenConfig {
  /** A 层永久开关（默认 false）。 */
  enabled: boolean;
  /** A 层「今日不再打开」当天日期（本地 yyyy-MM-dd），非当天即自动失效。 */
  mutedDay: string | null;
  /** B 层「以后不再提示解释」。 */
  explainNever: boolean;
  /** B 层「今日不再提示解释」当天日期（本地 yyyy-MM-dd）。 */
  explainMutedDay: string | null;
}

export interface AutoOpenStateSnapshot extends AutoOpenConfig {
  effectiveEnabled: boolean;
  effectiveExplain: boolean;
  /** 桥按本地时区算好的今天（yyyy-MM-dd）。 */
  today: string;
}

export type AutoOpenAction =
  "mute-today" | "resume-today" | "explain-mute-today" | "explain-never" | "explain-resume-today" | "explain-reset";

export interface AutoOpenSetPatch {
  enabled?: boolean;
  action?: AutoOpenAction;
}

export type AutoOpenItemKind = "ask" | "approval";

export interface AutoOpenShowPayload {
  sessionId: string;
  itemId: string;
  kind: AutoOpenItemKind;
  sessionName: string;
  preview: string;
  questionCount: number;
}

export interface AutoOpenShowFrame extends AutoOpenShowPayload {
  type: "auto.open.show";
}

export interface AutoOpenStateFrame extends AutoOpenStateSnapshot {
  type: "auto.open.state";
}

export const DEFAULT_AUTO_OPEN_CONFIG: AutoOpenConfig = {
  enabled: false,
  mutedDay: null,
  explainNever: false,
  explainMutedDay: null,
};

/** 本地自然日 yyyy-MM-dd（按机器本地时区，不用 UTC）。 */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 持久字段逐个校验，坏字段单独回退默认。 */
export function parseAutoOpenConfig(raw: unknown): AutoOpenConfig {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const day = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_AUTO_OPEN_CONFIG.enabled,
    mutedDay: day(obj.mutedDay),
    explainNever: typeof obj.explainNever === "boolean" ? obj.explainNever : DEFAULT_AUTO_OPEN_CONFIG.explainNever,
    explainMutedDay: day(obj.explainMutedDay),
  };
}

export function effectiveAutoOpen(config: AutoOpenConfig, nowMs: number, forceDisabled = false) {
  const today = localDay(nowMs);
  const effectiveEnabled = !forceDisabled && config.enabled && config.mutedDay !== today;
  return {
    effectiveEnabled,
    effectiveExplain: !config.explainNever && config.explainMutedDay !== today,
    today,
  };
}

/** 纯归约：应用一次 `auto.open.set` patch（enabled 与 action 互不覆盖其它字段）。 */
export function applyAutoOpenSet(config: AutoOpenConfig, patch: AutoOpenSetPatch, nowMs: number): AutoOpenConfig {
  const today = localDay(nowMs);
  const next: AutoOpenConfig = { ...config };
  if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
  switch (patch.action) {
    case "mute-today":
      next.mutedDay = today;
      break;
    case "resume-today":
      next.mutedDay = null;
      break;
    case "explain-mute-today":
      next.explainMutedDay = today;
      break;
    case "explain-never":
      next.explainNever = true;
      break;
    case "explain-resume-today":
      next.explainMutedDay = null;
      break;
    case "explain-reset":
      next.explainNever = false;
      next.explainMutedDay = null;
      break;
    default:
      break;
  }
  return next;
}

/** 深链：参数放 location.search，hash 走现有 `#/s/<sessionId>` 路由。 */
export function autoOpenDeepLink(port: number, itemId: string, sessionId: string): string {
  return `http://127.0.0.1:${port}/?autoOpen=${encodeURIComponent(itemId)}#/s/${encodeURIComponent(sessionId)}`;
}
