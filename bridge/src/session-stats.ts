/**
 * 会话时间统计：从会话转录（currentBranch）算逐条工具调用与模型请求的耗时。
 *
 * 数据只用落盘转录：assistant 消息带 durationMs（模型请求耗时）、toolResult 带 durationMs
 * 与 isError（工具执行耗时）。旧会话缺字段就留 null —— 前端显示「—」且不计入合计。
 * 会话文件、路径与运行态从桥的会话名册取；不新增埋点、不改转录。
 */
import type { ServerResponse } from "node:http";
import { json } from "./http-io.ts";
import { currentBranch } from "./items.ts";
import { extractText, loadEntries, type SessionEntry } from "./sessionfile.ts";

export interface SessionStatCall {
  id: string;
  /** 同工具 + 同参数的稳定键，前端据此标「重复」。 */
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
  truncated: boolean;
  now: number;
  /** 每个用户轮次的起始时间（毫秒）；下标 = 轮次 - 1。 */
  turnStarts: (number | null)[];
  calls: SessionStatCall[];
  models: SessionStatModel[];
}

/** 转录里一条 message 里我们会读到的字段（条目是磁盘 JSON，按形状收窄）。 */
interface TranscriptMessage {
  role?: unknown;
  model?: unknown;
  durationMs?: unknown;
  usage?: { output?: unknown } | null;
  content?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  isError?: unknown;
}

interface ContentBlock {
  type?: unknown;
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

function tsMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  if (typeof value === "string" && value) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function clipText(value: string, max: number): string {
  const one = value.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function strOr(value: unknown, fallback: string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}

/** 命令行的程序名：跳过前置的 `K=V` 赋值，取第一段，去路径与 .exe。 */
export function programOf(command: unknown): string | undefined {
  if (typeof command !== "string") return undefined;
  const first = command.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (!first) return undefined;
  const m = /^(?:[A-Za-z_][\w]*=\S+\s+)*("[^"]+"|'[^']+'|\S+)/.exec(first);
  if (!m) return undefined;
  let tok = m[1].replace(/^['"]|['"]$/g, "");
  tok = tok.replace(/^.*[\\/]/, "");
  tok = tok.replace(/\.(exe|cmd|bat|ps1)$/i, "");
  return tok || undefined;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? null) ?? "null";
  } catch {
    return String(value);
  }
}

function argString(args: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) return v;
  }
  return "";
}

function commandSummary(args: Record<string, unknown>, fallback: string): { label: string; program?: string } {
  const cmd = argString(args, ["command", "cmd"]);
  const program = programOf(cmd);
  return { label: clipText(cmd, 200) || fallback, ...(program ? { program } : {}) };
}

/** 非命令类工具的摘要：subagent / grep 组合两段，其余取第一个能读的路径或参数 JSON。 */
function otherSummary(name: string, args: Record<string, unknown>): string {
  if (name === "read" || name === "edit" || name === "write") {
    return argString(args, ["path", "file_path"]);
  }
  if (name === "subagent" || name === "agent") {
    return [argString(args, ["agent"]), argString(args, ["task", "prompt"])].filter(Boolean).join(" · ");
  }
  if (name === "grep" || name === "find" || name === "ls") {
    return [argString(args, ["pattern"]), argString(args, ["path"])].filter(Boolean).join(" · ");
  }
  return "";
}

const BASH_TOOLS = new Set(["bash", "powershell", "user_bash", "smart_bash"]);

/** 把一个工具调用的参数收成一行能读的摘要，并识别 bash 的程序名。 */
export function toolSummary(name: string, rawArgs: unknown): { label: string; program?: string } {
  const args = rawArgs && typeof rawArgs === "object" ? (rawArgs as Record<string, unknown>) : {};
  if (BASH_TOOLS.has(name)) return commandSummary(args, name);
  const combo = otherSummary(name, args);
  if (combo) return { label: clipText(combo, 200) };
  if (typeof rawArgs === "string") return { label: clipText(rawArgs, 200) };
  const json = safeJson(rawArgs);
  return { label: json && json !== "{}" ? clipText(json, 200) : name };
}

interface WalkCtx {
  calls: SessionStatCall[];
  byId: Map<string, SessionStatCall>;
  models: SessionStatModel[];
  turnStarts: (number | null)[];
}

function messageOf(entry: SessionEntry): TranscriptMessage | null {
  const msg = entry.message as TranscriptMessage | null | undefined;
  return msg && typeof msg === "object" ? msg : null;
}

function contentBlocks(msg: TranscriptMessage): ContentBlock[] {
  if (!Array.isArray(msg.content)) return [];
  return msg.content.filter((b): b is ContentBlock => !!b && typeof b === "object");
}

function addAssistant(entry: SessionEntry, turn: number, ctx: WalkCtx): void {
  const msg = messageOf(entry);
  if (!msg) return;
  const at = tsMs(entry.timestamp);
  ctx.models.push({
    id: String(entry.id ?? `m${ctx.models.length + 1}`),
    model: typeof msg.model === "string" ? msg.model : "",
    durationMs: numOrNull(msg.durationMs),
    ts: at,
    turn,
    outputTokens: msg.usage && typeof msg.usage.output === "number" ? msg.usage.output : null,
  });
  for (const block of contentBlocks(msg)) {
    if (block.type !== "toolCall") continue;
    const name = strOr(block.name, "tool");
    const blockId = strOr(block.id, "");
    const { label, program } = toolSummary(name, block.arguments);
    const rec: SessionStatCall = {
      id: blockId || `${entry.id}:${ctx.calls.length}`,
      key: `${name}\u0000${safeJson(block.arguments)}`,
      name,
      ...(program ? { program } : {}),
      label,
      durationMs: null,
      status: "unknown",
      ts: at,
      turn,
    };
    ctx.calls.push(rec);
    if (blockId) ctx.byId.set(blockId, rec);
  }
}

function addToolResult(entry: SessionEntry, turn: number, ctx: WalkCtx): void {
  const msg = messageOf(entry);
  if (!msg) return;
  const id = strOr(msg.toolCallId, "");
  let rec = id ? ctx.byId.get(id) : undefined;
  if (!rec) {
    const name = strOr(msg.toolName, "tool");
    rec = {
      id: id || String(entry.id ?? `t${ctx.calls.length}`),
      key: `${name}\u0000`,
      name,
      label: name,
      durationMs: null,
      status: "unknown",
      ts: tsMs(entry.timestamp),
      turn,
    };
    ctx.calls.push(rec);
    if (id) ctx.byId.set(id, rec);
  }
  const dur = numOrNull(msg.durationMs);
  if (dur !== null) rec.durationMs = dur;
  const isError = Boolean(msg.isError);
  rec.status = isError ? "error" : "ok";
  if (isError) {
    const err = clipText(extractText(msg.content), 200);
    if (err) rec.error = err;
  }
}

/** 从当前分支的条目里折出逐条工具调用、模型请求与轮次起点。 */
export function statsFromEntries(
  entries: SessionEntry[],
  running: boolean,
): Pick<SessionStatsPayload, "turnStarts" | "calls" | "models"> {
  const ctx: WalkCtx = { calls: [], byId: new Map(), models: [], turnStarts: [] };
  let turn = 0;
  for (const entry of currentBranch(entries)) {
    const msg = messageOf(entry);
    if (!msg) continue;
    if (msg.role === "user") {
      turn += 1;
      ctx.turnStarts.push(tsMs(entry.timestamp));
    } else if (msg.role === "assistant") {
      addAssistant(entry, turn, ctx);
    } else if (msg.role === "toolResult") {
      addToolResult(entry, turn, ctx);
    }
  }
  if (running) {
    for (const call of ctx.calls) {
      if (call.status === "unknown" && call.durationMs === null) call.status = "running";
    }
  }
  return { turnStarts: ctx.turnStarts, calls: ctx.calls, models: ctx.models };
}

export function computeSessionStats(input: {
  sessionId: string;
  file: string | null;
  running: boolean;
  now?: number;
}): SessionStatsPayload {
  let entries: SessionEntry[] = [];
  let truncated = false;
  if (input.file) {
    try {
      const res = loadEntries(input.file);
      entries = res.entries;
      truncated = res.truncated;
    } catch {
      entries = [];
    }
  }
  const base = statsFromEntries(entries, input.running);
  return {
    sessionId: input.sessionId,
    file: input.file,
    running: input.running,
    truncated,
    now: input.now ?? Date.now(),
    ...base,
  };
}

/** `GET /api/session/stats?id=`：没这个会话 404；文件读不到也给 200（空列表 + file）。 */
export function sessionStatsApi(
  res: ServerResponse,
  url: URL,
  sessions: {
    get(id: string): { state: { running: boolean } } | undefined;
    locate(id: string): { file: string | null } | null;
  },
): void {
  const id = String(url.searchParams.get("id") ?? "");
  const where = id ? sessions.locate(id) : null;
  if (!where) return json(res, 404, { error: "no_session" });
  const running = sessions.get(id)?.state.running === true;
  json(res, 200, computeSessionStats({ sessionId: id, file: where.file, running }));
}
