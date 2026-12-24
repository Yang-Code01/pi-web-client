/**
 * 执行轮次的统计快照落盘（localStorage，按 sessionId 分开）。从 app.ts 末尾搬出，
 * 给 app.ts 的体积棘轮腾位置；只有 app.ts 用。
 */
import type { ExecRoundStats, ExecStatsSnapshot } from "./exec-view.ts";

export function isExecStatsSnapshot(value: unknown): value is ExecStatsSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  const finiteOrNull = (number: unknown) => number === null || (typeof number === "number" && Number.isFinite(number));
  if (!finiteOrNull(snapshot.cost) || !finiteOrNull(snapshot.contextTokens) || !finiteOrNull(snapshot.contextWindow))
    return false;
  if (snapshot.tokens === null) return true;
  if (!snapshot.tokens || typeof snapshot.tokens !== "object" || Array.isArray(snapshot.tokens)) return false;
  return ["input", "output", "cacheRead", "cacheWrite", "total"].every((key) => {
    const number = (snapshot.tokens as Record<string, unknown>)[key];
    return number === undefined || (typeof number === "number" && Number.isFinite(number));
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readSnapshot(value: unknown): ExecStatsSnapshot | null {
  return value === null || isExecStatsSnapshot(value) ? value : null;
}

function readRound(value: unknown): ExecRoundStats | null {
  if (!isRecord(value)) return null;
  if (!("baseline" in value) && !("final" in value)) return null;
  return { baseline: readSnapshot(value.baseline), final: readSnapshot(value.final) };
}

export function readExecRoundStats(sessionId: string): Record<string, ExecRoundStats> {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(`pi.execRoundStats.${encodeURIComponent(sessionId)}`) ?? "null",
    );
    if (!isRecord(raw)) return {};
    const records: Record<string, ExecRoundStats> = {};
    for (const [id, value] of Object.entries(raw)) {
      const record = readRound(value);
      if (record) records[id] = record;
    }
    return records;
  } catch {
    return {};
  }
}

export function saveExecRoundStats(sessionId: string, records: Record<string, ExecRoundStats>): void {
  if (!sessionId) return;
  try {
    localStorage.setItem(`pi.execRoundStats.${encodeURIComponent(sessionId)}`, JSON.stringify(records));
  } catch {
    // Quota/private mode can disable persistence; in-memory metrics still work.
  }
}
