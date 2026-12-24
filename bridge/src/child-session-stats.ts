import type { SessionEntry } from "./sessionfile.ts";
import { copilotFromEntries } from "./copilot-credits.ts";

export interface ChildSessionStats {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number } | null;
  cost: number | null;
  /** Copilot 积分（真值）；会话里没有 copilot 记录时是 null。 */
  credits: number | null;
  /** 同一个会话里别的 provider 花的美元 —— 与 credits 分账，别混成一个数。 */
  otherCost: number | null;
  hasCopilot: boolean;
  contextTokens: null;
  contextWindow: null;
}

const USAGE_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function addUsage(
  usage: Record<string, unknown>,
  tokens: NonNullable<ChildSessionStats["tokens"]>,
): { sawTokens: boolean; cost: number | null } {
  let sawTokens = false;
  for (const key of USAGE_KEYS) {
    const value = num(usage[key]);
    if (value === null) continue;
    tokens[key] += value;
    sawTokens = true;
  }
  const reportedTotal = num(usage.totalTokens);
  tokens.total += reportedTotal ?? tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  if (reportedTotal !== null) sawTokens = true;
  const costObj = isRecord(usage.cost) ? usage.cost : null;
  return { sawTokens, cost: costObj ? num(costObj.total) : null };
}

/** Child session files have no live RPC stats endpoint, so derive cumulative usage from saved assistant entries. */
export function childSessionStats(entries: SessionEntry[]): ChildSessionStats {
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  let sawTokens = false;
  let cost = 0;
  let sawCost = false;
  for (const entry of entries) {
    if (entry.type !== "message" || !isRecord(entry.message) || entry.message.role !== "assistant") continue;
    const usage = entry.message.usage;
    if (!isRecord(usage)) continue;
    const added = addUsage(usage, tokens);
    if (added.sawTokens) sawTokens = true;
    if (added.cost !== null) {
      cost += added.cost;
      sawCost = true;
    }
  }
  const copilot = copilotFromEntries(entries);
  return {
    tokens: sawTokens ? tokens : null,
    cost: sawCost ? cost : null,
    credits: copilot.hasCopilot ? copilot.credits : null,
    otherCost: copilot.hasCopilot ? copilot.otherCost : null,
    hasCopilot: copilot.hasCopilot,
    contextTokens: null,
    contextWindow: null,
  };
}
