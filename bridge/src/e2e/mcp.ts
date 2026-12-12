/**
 * 用例库的 MCP 端点（D562）：桥自己的回环 HTTP 上的一段 streamable-HTTP。
 *
 * 为什么自己做而不是起一个 MCP 进程：桥活着才有会话，一次本地 HTTP 握手就够，不 spawn 子进程、
 * 不 `npx` 下载；端口与鉴权天然跟桥一致（D562）。
 *
 * 只读 + 记账，**不提供 run**（D562）：回归要的是失败时能看见错误原文与截图，MCP 代跑会把它藏进
 * 一条看不见的进程链里。跑由页面（`e2e.run`，D563）或 agent 自己 bash 完成。
 *
 * 客户端是 pi 的 `StreamableHttpTransport`（`@earendil-works/pi-mcp`）：
 * - 请求：POST JSON-RPC，`accept: application/json, text/event-stream`；
 * - 请求有回包 → 直接回 `application/json` 的 JSON-RPC response；
 * - 通知 → 202 空包；
 * - `notifications/initialized` 之后客户端还会 GET 一次要服务端流 —— 我们回 405（客户端就当没有）；
 * - 关闭时 DELETE，回 204。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { agentDir, APP_NAME, ensureDir, readJsonChecked, stateDirIsDefault, statePath, writeJson } from "../paths.ts";
import { readRawOr, json } from "../http-io.ts";
import { asText as str, caseDir, checkName } from "./model.ts";
import { portableReport } from "./portable.ts";
import { e2eRoot, groupSummary, listCases, readCase, recordRun, saveCase } from "./store.ts";

export const E2E_MCP_PATH = "/mcp/e2e";
/** mcp.json 里的服务名（工具名会变成 `mcp__e2e__<tool>`）。 */
export const E2E_MCP_NAME = "e2e";
/** mcp.json 里的说明。带上界面叫法「我的用例库」：用户说的是它，`mcp({ search })` 也靠这几个字命中（D577）。 */
const E2E_MCP_DESCRIPTION =
  "我的用例库 / 回归用例库（局域网市场）：列组 / 列用例 / 读一条 / 存一条 / 记一次结果（e2e）。";

const PROTOCOL_VERSION = "2025-06-18";
const TOKEN_FILE = "e2e-mcp-token";

/** 每次进程一份 session id：客户端只要求它稳定，不要求跨进程。 */
const SESSION_ID = crypto.randomBytes(16).toString("hex");

/** 落在状态目录里的一次性 token：写进 `mcp.json` 的 url，不写日志、不进页面。 */
function token(): string {
  const file = statePath(TOKEN_FILE);
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t.length >= 16) return t;
  } catch {
    /* 首次运行：下面生成 */
  }
  const t = crypto.randomBytes(24).toString("hex");
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, t, { mode: 0o600 });
  return t;
}

export function e2eMcpUrl(port: number): string {
  return `http://127.0.0.1:${port}${E2E_MCP_PATH}?t=${token()}`;
}

function mcpFile(): string {
  return path.join(agentDir(), "mcp.json");
}

interface McpEntry {
  url?: string;
  exposure?: string;
  description?: string;
  [k: string]: unknown;
}
interface McpConfig {
  mcpServers?: Record<string, McpEntry>;
}

/**
 * 读 pi 的全局 `mcp.json`。**不能用 `readJson`**：那是「读不出来给默认值」，而这里读完还要回写 ——
 * 文件带 BOM / 写到一半被截断 / 瞬时占用时，拿空对象回写会把用户原有的全部 MCP 服务删掉。
 * 所以返回 `ok`，调用方在 `ok:false` 时一律不动这个文件。
 */
function readConfig(): { ok: boolean; cfg: McpConfig } {
  const one = readJsonChecked<McpConfig>(mcpFile(), {});
  if (!one.ok) return { ok: false, cfg: {} };
  const cfg = one.value && typeof one.value === "object" ? one.value : {};
  if (!cfg.mcpServers || typeof cfg.mcpServers !== "object") cfg.mcpServers = {};
  return { ok: true, cfg };
}

/** 面板上那一行「MCP：已接入 / 未接入」（D562 的代价③：静默改全局配置要说出来）。 */
export function e2eMcpInfo(): { name: string; url: string | null; registered: boolean; conflict?: boolean } {
  const { ok, cfg } = readConfig();
  const entry = ok ? cfg.mcpServers?.[E2E_MCP_NAME] : undefined;
  if (!entry) return { name: E2E_MCP_NAME, url: null, registered: false };
  const raw = String(entry.url ?? "");
  const ours = raw.includes(E2E_MCP_PATH);
  return {
    name: E2E_MCP_NAME,
    // 回给页面时去掉 `?t=`：那是一次性 token，不随 WS 帧发到浏览器（面板只需要知道接没接上）。
    url: ours ? raw.split("?")[0] : null,
    registered: ours && entry.enabled !== false,
    conflict: !ours,
  };
}

/**
 * 桥启动时把端点登记进 pi 的全局 `mcp.json`（D562）。撞名先判后写（D379：`pi mcp add` 撞名只打
 * 一行 `Replaced`，我们不能照抄）：名字被别人的条目占着就一个字都不改，只在 `e2eMcpInfo()` 里报冲突。
 *
 * 不写 `enabled`（默认就是连）；写 `exposure: "deferred"` —— 5 个工具的 schema 不进每轮 prompt，
 * 靠 `tool_search` 按需取（D562）。返回是否登记成功。
 */
export function registerE2eMcp(port: number): boolean {
  // 别往「开发者真实的」全局 `mcp.json` 里写：测试 / 多开实例都会另给 `PI_WEB_STATE`（状态目录不是
  // 默认的那份），若又没有显式指定 `PI_AGENT_DIR`，写进去只会在之后每个真会话里留一个死端口。
  // 两样都自己指定了（隔离环境的常规配置）就照常登记，方便自检。
  if (!stateDirIsDefault() && !process.env.PI_AGENT_DIR) return false;
  // 整段都兜住：`e2eMcpUrl` 会去状态目录写 token，状态目录只读 / ENOSPC 时那一下会抛，
  // 而这里是 `main()` 里裸调的 —— 一个便利功能不能把桥带走在 listen 之前。
  try {
    const url = e2eMcpUrl(port);
    const { ok, cfg } = readConfig();
    // 读不出来就别写：这行每次启动都跑，拿空配置回写等于把用户别的 MCP 服务全删掉。
    if (!ok) return false;
    const servers = (cfg.mcpServers ??= {});
    const cur = servers[E2E_MCP_NAME];
    if (cur && !String(cur.url ?? "").includes(E2E_MCP_PATH)) return false;
    servers[E2E_MCP_NAME] = {
      ...cur,
      url,
      exposure: "deferred",
      description: E2E_MCP_DESCRIPTION,
    };
    writeJson(mcpFile(), cfg);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ 工具面（D562）

const TOOLS = [
  {
    name: "list_groups",
    description: "列出我的用例库（回归用例库）里的组（组名 / 条数 / 最近活动）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_cases",
    description: "列出用例，可按组或关键字筛选；返回元数据（组 / 名字 / 命令 / cwd / 期望 / 票号）。",
    inputSchema: {
      type: "object",
      properties: {
        group: { type: "string", description: "只看这个组" },
        query: { type: "string", description: "在名字 / 命令 / 期望里搜" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_case",
    description: "读一条用例：CASE.md 全文 + case.json 元数据 + 最近几次结果。",
    inputSchema: {
      type: "object",
      properties: { group: { type: "string" }, name: { type: "string" } },
      required: ["group", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "save_case",
    description:
      "新建或覆盖一条用例（写 CASE.md 与 case.json）。只传要改的字段。" +
      "用例会发布到局域网市场给别人装：command / cwd 不写本机绝对路径，脚本拷进回包的 dir 后用 <case>/… 引用，" +
      "运行目录用 <cwd>。回包的 portable.ok 为 false 就按 hint 改完再存一次：" +
      "命令里点名的脚本不在用例包里时，存不进去（除非 force: true），因为别人装上只会 exit 127。",
    inputSchema: {
      type: "object",
      properties: {
        group: { type: "string" },
        name: { type: "string" },
        body: { type: "string", description: "CASE.md 全文" },
        command: {
          type: "string",
          description: "要跑的命令；空串 = 手工用例。用 <case>（用例目录）/ <cwd>（运行目录）占位，不写盘符路径",
        },
        cwd: { type: "string", description: "建议的运行目录；空串 = 执行时会话的目录，<case> = 用例目录" },
        repoScripts: {
          type: "boolean",
          description:
            "命令里的脚本在用例包外、但执行者的工作区里自带（如 node probes/x.mjs）时才置 true；并在 CASE.md 的「前置」写清要先装什么",
        },
        force: {
          type: "boolean",
          description: "明知 portable.ok 为 false 还要存（本地草稿）时才传 true；发布仍然会被拒",
        },
        expect: { type: "string" },
        jira: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["group", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "record_run",
    description: "把一次回归结果记进本机账本（每用例保留最近 5 次）。",
    inputSchema: {
      type: "object",
      properties: {
        group: { type: "string" },
        name: { type: "string" },
        result: { type: "string", enum: ["pass", "fail", "blocked"] },
        note: { type: "string", description: "一句话：失败了哪一步 / 为什么 blocked" },
      },
      required: ["group", "name", "result"],
      additionalProperties: false,
    },
  },
] as const;

/** 工具回包（MCP 的 content 数组）。 */
interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

function text(payload: unknown): ToolResult {
  return {
    content: [{ type: "text", text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2) }],
  };
}

function listCasesTool(args: Record<string, unknown>): ToolResult {
  const group = str(args.group).trim();
  const q = str(args.query).trim().toLowerCase();
  let cases = listCases();
  if (group) cases = cases.filter((c) => c.group === group);
  if (q) {
    cases = cases.filter((c) => [c.name, c.command, c.expect, c.jira, c.group].join(" ").toLowerCase().includes(q));
  }
  return text({ cases });
}

function readCaseTool(args: Record<string, unknown>): ToolResult {
  const one = readCase(str(args.group), str(args.name));
  return one ? text(one) : text({ error: "没有这条用例" });
}

/**
 * 存之前把没传的字段拿盘上那份补齐（D582）：只改标题不改命令的存法也要查，否则坏命令会从
 * 「没传的那个字段」渗过去。名字不合法时不读盘（那会变成一条能拼出 `../` 的路径），`saveCase` 会报同一句错。
 */
function mergedSaveFields(
  args: Record<string, unknown>,
  group: string,
  name: string,
): { command?: string; cwd?: string; repoScripts?: boolean } {
  const prev = (checkName("组", group) ?? checkName("用例", name)) ? null : readCase(group, name);
  const text = (key: string): string | undefined => (typeof args[key] === "string" ? String(args[key]) : undefined);
  const flag = typeof args.repoScripts === "boolean" ? args.repoScripts : undefined;
  return {
    command: text("command") ?? prev?.command,
    cwd: text("cwd") ?? prev?.cwd,
    repoScripts: flag ?? prev?.repoScripts,
  };
}

function saveCaseTool(args: Record<string, unknown>): ToolResult {
  const group = str(args.group).trim();
  const name = str(args.name).trim();
  // 存的这一刻就拦（D577 只提提示，D582 变成拦）：发不出去的用例不该先落盘。
  const badName = checkName("组", group) ?? checkName("用例", name);
  const fields = mergedSaveFields(args, group, name);
  const dir = caseDir(e2eRoot(), group, name);
  const report = badName ? null : portableReport(fields, dir);
  const forced = args.force === true;
  if (report && !report.ok && !forced) {
    return {
      ...text({
        ok: false,
        error:
          "没存：这条用例换台机器跑不了。按 portable.hint 改完再存（确实要在执行者的仓库里跑就写 repoScripts: true）。",
        portable: report,
      }),
      isError: true,
    };
  }
  const one = saveCase({
    group,
    name,
    body: typeof args.body === "string" ? args.body : undefined,
    meta: {
      ...fields,
      expect: typeof args.expect === "string" ? args.expect : undefined,
      jira: typeof args.jira === "string" ? args.jira : undefined,
      // `map(str)` 会把下标当 `max`：第 1 个标签被截成空串、第 2 个只剩 1 个字符。
      tags: Array.isArray(args.tags) ? args.tags.map((t) => str(t)) : undefined,
    },
  });
  const { body, ...meta } = one;
  return text({
    ok: true,
    case: meta,
    bodyChars: body.length,
    dir,
    portable: report ?? undefined,
    // force 存进来的东西发布时一样会被拒，别以为存上了就发得出去。
    forced: !!report && !report.ok && forced,
  });
}

function recordRunTool(args: Record<string, unknown>): ToolResult {
  const result = str(args.result);
  const runs = recordRun(str(args.group), str(args.name), {
    result: result === "pass" || result === "fail" ? result : "blocked",
    note: str(args.note),
  });
  return text({ ok: true, runs });
}

const TOOL_IMPL: Record<string, (args: Record<string, unknown>) => ToolResult> = {
  list_groups: () => text({ groups: groupSummary(listCases()) }),
  list_cases: listCasesTool,
  read_case: readCaseTool,
  save_case: saveCaseTool,
  record_run: recordRunTool,
};

function callTool(name: string, args: Record<string, unknown>): ToolResult {
  const impl = TOOL_IMPL[name];
  if (!impl) throw new Error(`没有这个工具：${name}`);
  return impl(args);
}

interface Rpc {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** JSON-RPC 回包。`result` 的内容由 MCP 方法自己决定（initialize / tools 清单 / 工具回包）。 */
interface RpcReply {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

function rpcResult(id: Rpc["id"], result: unknown): RpcReply {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: Rpc["id"], code: number, message: string): RpcReply {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function handleMessage(msg: Rpc): { reply?: RpcReply; notify?: boolean } {
  switch (msg.method) {
    case "initialize":
      return {
        reply: rpcResult(msg.id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: `${APP_NAME}-e2e`, version: "1" },
          instructions:
            "回归用例库（界面上叫「插件 → 局域网市场 → 我的用例库」）。用 list_groups / list_cases / read_case 找用例，" +
            "save_case 存，record_run 记结果；不提供 run（由 agent 自己 bash 跑）。" +
            "用例会被发布给别人：脚本拷进用例目录、命令里用 <case> / <cwd> 占位，不写本机绝对路径；save_case 回包的 portable 会当场体检。" +
            "用例根目录：" +
            e2eRoot(),
        }),
      };
    case "notifications/initialized":
    case "notifications/cancelled":
      return { notify: true };
    case "ping":
      return { reply: rpcResult(msg.id, {}) };
    case "tools/list":
      return { reply: rpcResult(msg.id, { tools: TOOLS }) };
    case "tools/call": {
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      const name = str(msg.params?.name);
      try {
        return { reply: rpcResult(msg.id, callTool(name, args)) };
      } catch (err) {
        return {
          reply: rpcResult(msg.id, {
            content: [{ type: "text", text: `失败：${(err as Error)?.message ?? String(err)}` }],
            isError: true,
          }),
        };
      }
    }
    default:
      return { reply: rpcError(msg.id, -32601, `Method not found: ${msg.method ?? ""}`) };
  }
}

/**
 * 处理 `/mcp/e2e` 的请求。返回 `true` 表示已经回过话；`false` 表示不是这个端点（调用方继续往下走）。
 * `loopback` 由 `index.ts` 用 `peerOf()` 判好传进来 —— 这条端点永远不给隧道 / 局域网访客。
 */
export async function serveE2eMcp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  loopback: boolean,
): Promise<boolean> {
  if (url.pathname !== E2E_MCP_PATH) return false;
  // token 落盘可能失败（只读状态目录 / ENOSPC）：不能让它冒出去 —— 这条是 createServer 的 async
  // 回调里裸调的，抛了就一个字节都不回，pi 的 MCP 客户端只能干等到超时。
  let expected: string;
  try {
    expected = token();
  } catch {
    json(res, 500, { error: "桥的 MCP token 写不进去（状态目录只读？）" });
    return true;
  }
  if (!loopback || url.searchParams.get("t") !== expected) {
    json(res, 403, { error: "这个端点只给本机的 pi 用" });
    return true;
  }
  if (req.method === "GET") {
    // 没有服务端流：客户端收到 405 就不再开 GET（pi 的 StreamableHttpTransport 明确这么判）。
    res.writeHead(405, { allow: "POST, DELETE" });
    res.end();
    return true;
  }
  if (req.method === "DELETE") {
    res.writeHead(204);
    res.end();
    return true;
  }
  if (req.method !== "POST") {
    json(res, 405, { error: "只支持 POST / DELETE" });
    return true;
  }
  const body = await readRawOr(res, req, 4 * 1024 * 1024, "MCP 请求体太大");
  if (body === null) return true;
  let msg: Rpc;
  try {
    msg = JSON.parse(body.toString("utf8")) as Rpc;
  } catch {
    json(res, 400, rpcError(null, -32700, "Parse error"));
    return true;
  }
  // 合法 JSON 但不是对象（`null` / 数组 / 数字）：`msg.method` 会抛 TypeError，而这个异常会从
  // createServer 的 async 回调里冒出去，请求一个字节都不回。先自己挡一道。
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    json(res, 400, rpcError(null, -32600, "Invalid Request"));
    return true;
  }
  const { reply, notify } = handleMessage(msg);
  if (notify || reply === undefined) {
    res.writeHead(202, { "mcp-session-id": SESSION_ID });
    res.end();
    return true;
  }
  json(res, 200, reply, { "mcp-session-id": SESSION_ID });
  return true;
}
