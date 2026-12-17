/**
 * 会话时间统计的纯逻辑（无 DOM）：把桥端 `/api/session/stats` 的逐条工具调用与模型请求，
 * 按「整条会话 / 仅最近一轮」过滤、按耗时降序、按类型聚合、标重复（同工具 + 同参数第 2 次起）、
 * 以及生成交给 agent 的预填提示词。
 */

export type SessionStatsRange = "all" | "recent";

export interface SessionStatCall {
  id: string;
  /** 同工具 + 同参数的稳定键，用来认定重复。 */
  key: string;
  name: string;
  program?: string;
  label: string;
  durationMs: number | null;
  status: "ok" | "error" | "running" | "unknown";
  ts: number | null;
  turn: number;
  error?: string;
}

export interface SessionStatModel {
  id: string;
  model: string;
  durationMs: number | null;
  ts: number | null;
  turn: number;
  outputTokens: number | null;
}

export interface SessionStatsPayload {
  sessionId: string;
  file: string | null;
  running: boolean;
  truncated?: boolean;
  now: number;
  turnStarts: (number | null)[];
  calls: SessionStatCall[];
  models: SessionStatModel[];
}

export interface StatCallView extends SessionStatCall {
  ord: number;
  total: number;
  repeat: boolean;
}

export interface StatGroup {
  name: string;
  n: number;
  ms: number;
}

export interface RepeatGroup {
  key: string;
  name: string;
  label: string;
  n: number;
  calls: StatCallView[];
}

export interface SessionStatsView {
  range: SessionStatsRange;
  /** 按单次耗时降序；缺耗时（null）的排最后。 */
  calls: StatCallView[];
  models: SessionStatModel[];
  toolMs: number;
  modelMs: number;
  activeMs: number;
  spanMs: number;
  byTool: StatGroup[];
  bashProgs: StatGroup[];
  failed: StatCallView[];
  repeated: StatCallView[];
  repeatGroups: RepeatGroup[];
  truncated: boolean;
}

/** 耗时文本：0.4s / 42s / 2m 47s / 1h 12m；缺值显示「—」。 */
export function fmtStatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms === 0) return "0s";
  if (ms < 60_000) return ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;
  const totalSec = Math.round(ms / 1000);
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

/** 占比文本：整数百分比；小于 10% 保留一位小数。 */
export function statPct(part: number, total: number): string {
  if (!total) return "0%";
  const v = (part / total) * 100;
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)}%`;
}

/** 图上的「截至 HH:mm」（本地时间）。 */
export function formatClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 工具行的类型标签：bash 带程序名。 */
export function statToolType(c: { name: string; program?: string }): string {
  return c.name === "bash" && c.program ? `bash · ${c.program}` : c.name;
}

function addGroup(map: Map<string, StatGroup>, name: string, durationMs: number | null): void {
  const g = map.get(name) ?? { name, n: 0, ms: 0 };
  g.n += 1;
  if (durationMs != null) g.ms += durationMs;
  map.set(name, g);
}

function sortGroups(map: Map<string, StatGroup>): StatGroup[] {
  return [...map.values()].sort((a, b) => b.ms - a.ms || a.name.localeCompare(b.name));
}

function byDurationDesc(
  a: { durationMs: number | null; ts: number | null },
  b: { durationMs: number | null; ts: number | null },
): number {
  const da = a.durationMs ?? -1;
  const db = b.durationMs ?? -1;
  if (db !== da) return db - da;
  return (a.ts ?? 0) - (b.ts ?? 0);
}

function pushSpan(stamps: number[], item: { ts: number | null; durationMs: number | null }): void {
  if (item.ts == null) return;
  stamps.push(item.ts, item.ts + (item.durationMs ?? 0));
}

function turnStamps(payload: SessionStatsPayload, range: SessionStatsRange): number[] {
  const starts = range === "recent" ? payload.turnStarts.slice(-1) : payload.turnStarts;
  return starts.filter((s): s is number => s != null);
}

function spanOf(
  payload: SessionStatsPayload,
  range: SessionStatsRange,
  calls: StatCallView[],
  models: SessionStatModel[],
): number {
  const stamps = turnStamps(payload, range);
  for (const c of calls) pushSpan(stamps, c);
  for (const m of models) pushSpan(stamps, m);
  if (!stamps.length) return 0;
  let min = stamps[0];
  let max = stamps[0];
  for (const t of stamps) {
    min = Math.min(min, t);
    max = Math.max(max, t);
  }
  if (payload.running) max = Math.max(max, payload.now);
  return Math.max(0, max - min);
}

export function computeSessionStatsView(payload: SessionStatsPayload, range: SessionStatsRange): SessionStatsView {
  const lastTurn = payload.turnStarts.length;
  const inRange = (turn: number): boolean => range !== "recent" || (lastTurn > 0 && turn === lastTurn);
  const rawCalls = payload.calls.filter((c) => inRange(c.turn));
  const rawModels = payload.models.filter((m) => inRange(m.turn));

  const totals = new Map<string, number>();
  for (const c of rawCalls) totals.set(c.key, (totals.get(c.key) ?? 0) + 1);
  const seen = new Map<string, number>();
  const calls: StatCallView[] = rawCalls.map((c) => {
    const ord = (seen.get(c.key) ?? 0) + 1;
    seen.set(c.key, ord);
    const total = totals.get(c.key) ?? 1;
    return { ...c, ord, total, repeat: total > 1 && ord >= 2 };
  });

  const byToolMap = new Map<string, StatGroup>();
  const bashMap = new Map<string, StatGroup>();
  for (const c of calls) {
    addGroup(byToolMap, c.name, c.durationMs);
    if (c.name === "bash") addGroup(bashMap, c.program ?? "?", c.durationMs);
  }
  const toolMs = calls.reduce((sum, c) => sum + (c.durationMs ?? 0), 0);
  const modelMs = rawModels.reduce((sum, m) => sum + (m.durationMs ?? 0), 0);
  const models = [...rawModels].sort(byDurationDesc);
  const sortedCalls = [...calls].sort(byDurationDesc);

  const repeatGroups: RepeatGroup[] = [];
  const seenKeys = new Set<string>();
  for (const c of calls) {
    if (c.total < 2 || seenKeys.has(c.key)) continue;
    seenKeys.add(c.key);
    repeatGroups.push({
      key: c.key,
      name: c.name,
      label: c.label,
      n: c.total,
      calls: calls.filter((x) => x.key === c.key),
    });
  }

  return {
    range,
    calls: sortedCalls,
    models,
    toolMs,
    modelMs,
    activeMs: toolMs + modelMs,
    spanMs: spanOf(payload, range, calls, models),
    byTool: sortGroups(byToolMap),
    bashProgs: sortGroups(bashMap),
    failed: calls.filter((c) => c.status === "error"),
    repeated: calls.filter((c) => c.repeat),
    repeatGroups,
    truncated: payload.truncated === true,
  };
}

// i18n-ignore-start 发给模型的提示词不随界面语言变（D206 同口径）
/** 「交给 agent 优化分析」要预填进新会话输入框的文字。 */
export function buildSessionStatsPrompt(
  payload: SessionStatsPayload,
  view: SessionStatsView,
  sessionName: string,
): string {
  const scope = view.range === "recent" ? "仅最近一轮" : "整条会话";
  const top =
    view.calls
      .slice(0, 10)
      .map((c, i) => {
        const flags = [
          c.status === "error" ? "  [失败]" : c.status === "running" ? "  [进行中]" : "",
          c.repeat ? `  [重复 ×${c.ord}]` : "",
        ].join("");
        return `${i + 1}. ${fmtStatDuration(c.durationMs)}  ${statToolType(c)}  ${c.label}${flags}`;
      })
      .join("\n") || "（无）";
  const aggLines = view.byTool.map(
    (g) => `- ${g.name}  ${g.n} 次 · ${fmtStatDuration(g.ms)} · ${statPct(g.ms, view.toolMs)} 的工具耗时`,
  );
  if (view.bashProgs.length) {
    aggLines.push(
      `- bash 按程序：${view.bashProgs.map((g) => `${g.name} ×${g.n} ${fmtStatDuration(g.ms)}`).join("；")}`,
    );
  }
  const clues: string[] = [];
  for (const g of view.repeatGroups) {
    clues.push(`- 重复：${g.label} 出现 ${g.n} 次（${g.calls.map((c) => fmtStatDuration(c.durationMs)).join(" / ")}）`);
  }
  for (const f of view.failed)
    clues.push(`- 失败：${statToolType(f)} · ${f.label}（${fmtStatDuration(f.durationMs)}）`);
  const fileLine = payload.file ?? "（读不到会话文件路径）";
  return [
    "帮我分析这个会话的执行耗时，找出可以缩短后续 AI 执行时间的优化点。",
    "",
    `会话：${sessionName || payload.sessionId}`,
    `转录：${fileLine}`,
    "",
    `总览：会话跨度 ${fmtStatDuration(view.spanMs)} · AI 活跃耗时 ${fmtStatDuration(view.activeMs)} · 工具 ${fmtStatDuration(view.toolMs)} · 模型 ${fmtStatDuration(view.modelMs)}`,
    `范围：${scope}，共 ${view.calls.length} 次工具调用 / ${view.models.length} 次模型请求`,
    "",
    "最耗时的操作（前 10）：",
    top,
    "",
    "按类型聚合：",
    aggLines.join("\n") || "（无）",
    "",
    "打转 / 失败线索：",
    clues.join("\n") || "（无）",
    "",
    "请先给出按耗时降序的根因分析与优化建议清单（标明预计能省多少时间），经我确认后再修改仓库里的 AGENTS.md / skills / 脚本 / 文档；不要改 pi 本体。",
  ].join("\n");
}
// i18n-ignore-end
