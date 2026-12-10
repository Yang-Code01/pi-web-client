/**
 * #384 / D556：一个会话的组成日志（ctxlog）怎么交给前端。
 *
 * D556 之前这里是「切会话就把整份推过去」：长会话 151MB / 2.8 万行，一帧 JSON 出去、前端 parse
 * 完再建视图，主线程卡两秒 —— 用户说的「切会话卡顿」。现在桥只在切会话 / 冷启时报一句「有这份
 * 日志」（`emitCtxLogMeta`），明细由上下文面板打开时经 `GET /api/context/log` 自己取。
 */
import fs from "node:fs";
import type { ServerResponse } from "node:http";

import { ctxlogFrame, type CtxlogFrame } from "./frames.ts";
import { renumberCtxLog } from "./ctxlog-seq.ts";
import { json } from "./http-io.ts";

/** #384：context-log 扩展落盘的一行（见 bridge/ext/context-log.ts）。六类行共用一个 seq：
 *  request（七类组成估算 + 条目快照）/ body（浏览器展开正文）/ usage（provider 用量）/
 *  event（压缩、换模型、注入）/ activity（工具、文件、命令）。这里只负责搬运，字段按 kind 取用，
 *  向前兼容 PR #386 初版的旧行。 */
export interface CtxLine {
  seq: number;
  ts?: number;
  v?: number;
  kind?: string;
  [key: string]: unknown;
}

/** 会话侧要的四样：id / 增量基线 / 落盘文件 / 推帧 —— 免得这个模块反过来 import Session（循环）。 */
export interface CtxLogHost {
  state: { readonly id: string };
  ctxBaseline: number | null;
  contextLogFile(): string | null;
  emitWs(payload: unknown): void;
}

/**
 * #384：把组成日志推给前端（只在 agent_end 之后推增量）。
 *
 * 基线是 null 时什么都不推 —— 那表示面板还没取过明细（或者刚切走），我们连文件都不读：
 * 一次 `readCtxLog()` 要解析十几万行，在 200ms 的心跳里跑不起。
 */
export function emitCtxLog(h: CtxLogHost): void {
  if (h.ctxBaseline === null) return;
  const lines = readCtxLog(h.contextLogFile());
  const base = h.ctxBaseline;
  if (lines.length <= base) return;
  h.ctxBaseline = lines.length;
  h.emitWs(ctxlogFrame(h.state.id, { full: false, total: lines.length, lines: lines.slice(base) }));
}

/** D556：切会话 / 冷启时只报「有这份日志」，不读文件、不数行数（面板拿到明细自己算）。 */
export function emitCtxLogMeta(h: CtxLogHost): void {
  h.ctxBaseline = null;
  // `lazy` 不在 `CtxlogFrame` 里（协议叶子不认它），但它是这帧的语义：只有「有这份日志」，没有行。
  const meta: CtxlogFrame & { lazy: true } = {
    type: "ctxlog",
    sessionId: h.state.id,
    full: true,
    total: 0,
    lines: [],
    lazy: true,
  };
  h.emitWs(meta);
}

/** D556：面板打开时取一份明细（快照），并把它当新的增量基线 —— 之后的 `emitCtxLog` 从这里接着发。 */
export function takeCtxLogSnapshot(h: CtxLogHost): CtxLine[] {
  const lines = readCtxLog(h.contextLogFile());
  h.ctxBaseline = lines.length;
  return lines;
}

/** 读整个组成日志（面板 / 增量基线）；坏行跳过，从不抛。 */
export function readCtxLog(file: string | null): CtxLine[] {
  if (!file) return [];
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: CtxLine[] = [];
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    try {
      const obj = JSON.parse(s) as CtxLine | null;
      if (obj && typeof obj === "object" && typeof obj.seq === "number" && (typeof obj.kind === "string" || obj.cats)) {
        if (!obj.kind && obj.cats) obj.kind = "request"; // PR #386 初版的日志没有 kind
        out.push(obj);
      }
    } catch {
      /* 半行（正在写）下次再收 */
    }
  }
  // 旧扩展每次 session_start 都从 seq 1 重数，同一文件里会撞号；见 ctxlog-seq.ts。
  return renumberCtxLog(out);
}

/** `GET /api/context/log?id=`：上下文面板打开时取明细。id 不认识就 404（桥不替面板猜）。 */
export function contextLogApi(
  res: ServerResponse,
  url: URL,
  sessions: { get(id: string): { takeContextLogSnapshot(): CtxLine[] } | undefined },
): void {
  const id = String(url.searchParams.get("id") ?? "");
  const session = sessions.get(id);
  const lines = session?.takeContextLogSnapshot();
  const body = session && lines ? { sessionId: id, total: lines.length, lines } : { error: "no_session" };
  json(res, session ? 200 : 404, body);
}
