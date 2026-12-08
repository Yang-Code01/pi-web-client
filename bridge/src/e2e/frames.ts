/**
 * 用例库的 WS 帧（D553 / D557）。
 *
 * 桥这一侧不往 `index.ts` 那条 6 千行的大 switch 里加 case：`handleE2eFrame()` 一条判据认领
 * 整族帧，实现全在这个模块里（`index.ts` 只涨一处调用）。
 *
 * 帧面故意窄：列表 / 读一条 / 存 / 删 / 改组名 / 跑 / 记结果。**没有「写 CASE.md 之外的副作用」**：
 * 跑只是建会话 + 替用户发第一句，剩下的交给 pi（D557）。
 */
import path from "node:path";
import { caseDir, looksLikeTicket, type E2eCaseMeta } from "./model.ts";
import { e2eRoot, groupSummary, listCases, readCase, recordRun, removeCase, renameGroup, saveCase } from "./store.ts";
import { e2eMcpInfo } from "./mcp.ts";

/** 只用到两个方法，不 import `Sessions` 本体：那边 5700 行、还 import 整个桥的上下文。 */
export interface E2eSessions {
  list(): { id: string; name: string; running: boolean; starting?: boolean }[];
  create(cwd: string, name?: string): Promise<{ state: { id: string }; prompt(text: string): Promise<void> }>;
}

export interface E2eFrameCtx {
  send: (payload: unknown) => void;
  sessions: E2eSessions;
  log: (line: string) => void;
  /** 发 `e2e.run` 的那条连接当前打开的是哪个会话（用例没写 cwd 时用它兜底）。 */
  currentSessionId?: string | null;
}

/** 页面发来的字段都是 `unknown`：帧是 JSON，字符串化在 `str()` 里统一收口。 */
interface E2eFrame {
  type?: string;
  group?: unknown;
  name?: unknown;
  from?: { group?: unknown; name?: unknown };
  to?: unknown;
  body?: unknown;
  command?: unknown;
  cwd?: unknown;
  expect?: unknown;
  jira?: unknown;
  tags?: unknown;
  result?: unknown;
  note?: unknown;
  sessionId?: unknown;
  force?: unknown;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

/** 这个帧归不归我们用（`index.ts` 里那一行判据）。 */
export function isE2eFrame(type: unknown): boolean {
  return typeof type === "string" && type.startsWith("e2e.");
}

type Handler = (msg: E2eFrame, ctx: E2eFrameCtx) => Promise<void> | void;

const HANDLERS: Record<string, Handler> = {
  "e2e.list": (_msg, ctx) => {
    const cases = listCases();
    ctx.send({ type: "e2e.library", groups: groupSummary(cases), cases, mcp: e2eMcpInfo() });
  },

  "e2e.read": (msg, ctx) => {
    const group = str(msg.group);
    const name = str(msg.name);
    const one = readCase(group, name);
    ctx.send(
      one
        ? { type: "e2e.case", ...one, dir: caseDir(e2eRoot(), group, name) }
        : { type: "e2e.case", group, name, error: "这条用例不在本机（别人的用例要先安装）" },
    );
  },

  "e2e.save": (msg, ctx) => {
    try {
      const one = saveCase({
        group: str(msg.group),
        name: str(msg.name),
        body: typeof msg.body === "string" ? msg.body : undefined,
        meta: {
          command: typeof msg.command === "string" ? msg.command : undefined,
          cwd: typeof msg.cwd === "string" ? msg.cwd : undefined,
          expect: typeof msg.expect === "string" ? msg.expect : undefined,
          jira: typeof msg.jira === "string" ? msg.jira : undefined,
          tags: Array.isArray(msg.tags) ? msg.tags.map(str) : undefined,
        },
        from: msg.from ? { group: str(msg.from.group), name: str(msg.from.name) } : undefined,
      });
      ctx.send({
        type: "e2e.saved",
        group: one.group,
        name: one.name,
        case: { ...one, dir: caseDir(e2eRoot(), one.group, one.name) },
      });
      ctx.log(`e2e.save ${one.group}/${one.name}`);
    } catch (err) {
      ctx.send({ type: "e2e.error", op: "save", message: (err as Error)?.message ?? String(err) });
    }
  },

  "e2e.delete": (msg, ctx) => {
    const group = str(msg.group);
    const name = str(msg.name);
    const ok = removeCase(group, name);
    ctx.send({ type: "e2e.deleted", group, name, ok });
    if (ok) ctx.log(`e2e.delete ${group}/${name}`);
  },

  "e2e.group.rename": (msg, ctx) => {
    try {
      const n = renameGroup(str(msg.from), str(msg.to));
      ctx.send({ type: "e2e.renamed", from: str(msg.from), to: str(msg.to), n });
    } catch (err) {
      ctx.send({ type: "e2e.error", op: "rename", message: (err as Error)?.message ?? String(err) });
    }
  },

  "e2e.record": (msg, ctx) => {
    try {
      const runs = recordRun(str(msg.group), str(msg.name), {
        result: str(msg.result) as "pass" | "fail" | "blocked",
        note: str(msg.note),
        sessionId: str(msg.sessionId) === "" ? (ctx.currentSessionId ?? "") : str(msg.sessionId),
      });
      ctx.send({ type: "e2e.recorded", group: str(msg.group), name: str(msg.name), runs });
    } catch (err) {
      ctx.send({ type: "e2e.error", op: "record", message: (err as Error)?.message ?? String(err) });
    }
  },

  "e2e.run": (msg, ctx) => runCase(msg, ctx),
};

/**
 * 处理一帧 e2e；不认识的 `e2e.*` 也认领（回一条 `e2e.error`），免得它掉进大 switch 变成静默丢弃。
 * 返回 `true` 表示这一帧已经处理。
 */
export async function handleE2eFrame(raw: unknown, ctx: E2eFrameCtx): Promise<boolean> {
  const msg = (raw ?? {}) as E2eFrame;
  if (!isE2eFrame(msg.type)) return false;
  try {
    const handler = HANDLERS[msg.type ?? ""];
    if (!handler) throw new Error("不认识这一帧");
    await handler(msg, ctx);
  } catch (err) {
    ctx.send({ type: "e2e.error", op: String(msg.type ?? ""), message: (err as Error)?.message ?? String(err) });
  }
  return true;
}

/** 自动执行（D557）：建会话 → 自动发第一句 → 页面跳过去。 */
async function runCase(msg: E2eFrame, ctx: E2eFrameCtx): Promise<void> {
  const group = str(msg.group);
  const name = str(msg.name);
  const one = readCase(group, name);
  if (!one) {
    ctx.send({ type: "e2e.error", op: "run", message: "这条用例不在本机" });
    return;
  }
  if (!one.command.trim()) {
    // 手工用例（D553）：不替用户按发送键，页面改走「交给 agent 做」。
    ctx.send({ type: "e2e.error", op: "run", message: "这是手工用例，只能交给 agent 做" });
    return;
  }
  // D557 的拦重复：同名且还在跑（含正在启动）就先问，不默默开第二份。
  const busy = ctx.sessions.list().find((s) => s.name === name && (s.running || s.starting));
  if (busy && msg.force !== true) {
    ctx.send({ type: "e2e.run.blocked", group, name, sessionId: busy.id });
    return;
  }
  const cwd = one.cwd || str(msg.cwd).trim();
  if (!cwd) {
    ctx.send({ type: "e2e.error", op: "run", message: "这条用例没有写 cwd，当前会话也没有工作目录" });
    return;
  }
  const abs = caseDir(e2eRoot(), group, name);
  let session: { state: { id: string }; prompt(text: string): Promise<void> };
  try {
    // 「再开一个」时加后缀，免得两个同名会话在列表里分不清（D557 的第二个按钮）。
    session = await ctx.sessions.create(cwd, busy ? `${name} · 2` : name);
  } catch (err) {
    ctx.send({ type: "e2e.error", op: "run", message: `开会话失败：${(err as Error)?.message ?? String(err)}` });
    return;
  }
  ctx.send({ type: "e2e.ran", group, name, sessionId: session.state.id });
  ctx.log(`e2e.run ${group}/${name} → ${session.state.id}`);
  // 会话刚 live 时 pi 还在装扩展；`prompt()` 自己会进 boot 队列（D178），所以这里直接发。
  void session.prompt(runPrompt(one, abs, cwd)).catch((err: unknown) => {
    ctx.log(`e2e.run prompt failed: ${(err as Error)?.message ?? String(err)}`);
  });
}

/** D557 定的第一句：带绝对路径 + 命令 + cwd + 失败怎么贴 + 最后记账。 */
export function runPrompt(one: E2eCaseMeta, abs: string, cwd: string): string {
  const ticket = one.jira || (looksLikeTicket(one.group) ? one.group : "");
  const lines: (string | undefined)[] = [
    `这是一条回归用例「${one.name}」（组 ${one.group}${ticket && ticket !== one.group ? `，票号 ${ticket}` : ""}）。`,
    "",
    `先读 ${path.join(abs, "CASE.md")} 与 ${path.join(abs, "case.json")}，按里面的步骤与命令跑一遍。`,
    `工作目录：${cwd}`,
    one.command ? `命令：${one.command}` : undefined,
    one.expect ? `期望：${one.expect}` : undefined,
    "",
    "失败就把错误原文（不要摘要）与截图路径贴回来，不要自己改写步骤或命令。",
    `跑完调用 MCP 工具 \`mcp__e2e__record_run\` 记一笔：group=${one.group}、name=${one.name}、result=pass|fail|blocked、note 一句话。`,
  ];
  return lines.filter((l) => l !== undefined).join("\n");
}
