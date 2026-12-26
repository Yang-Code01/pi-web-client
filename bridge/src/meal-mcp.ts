/**
 * 订餐 MCP 的极简客户端 + 回包解析（`meal.ts` 用）。
 *
 * 只实现用得到的那一小截协议：Streamable HTTP 的 initialize / initialized / tools/call。
 * 登录态挂在 `mcp-session-id` 上（`login` 之后这条会话里的其他工具直接能用），所以会话要留着复用；
 * 对面重启或会话过期后，由调用方重新开一条、重新登录。
 */

const TIMEOUT_MS = 15_000;
const PROTOCOL = "2025-03-26";

export class MealError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface ToolReply {
  text: string;
  /** 工具自己给的结构化结果；没有就是 null。 */
  data: unknown;
  isError: boolean;
}

interface RpcMessage {
  id?: unknown;
  result?: { content?: { type?: string; text?: string }[]; structuredContent?: unknown; isError?: boolean };
  error?: { message?: string };
}

/** 回包可能是普通 JSON，也可能是 SSE（一条 `data:` 一个消息）；取出 `id` 对得上的那条。 */
export function parseRpc(body: string, id: number): RpcMessage | null {
  const chunks = body.trimStart().startsWith("{")
    ? [body]
    : body.split(/\r?\n\r?\n/).map((ev) =>
        ev
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n"),
      );
  for (const chunk of chunks) {
    try {
      const msg = JSON.parse(chunk) as RpcMessage | null;
      if (msg && (msg.id === id || (msg.error && msg.id == null))) return msg;
    } catch {
      /* 空事件 / 注释行 */
    }
  }
  return null;
}

/** 会话不认了（对面重启、过期）：换一条会话重来是安全的，因为请求根本没被执行。 */
export class SessionGone extends Error {}

export class McpSession {
  private readonly url: string;
  private sid = "";
  private seq = 0;

  constructor(url: string) {
    this.url = url;
  }

  async open(): Promise<void> {
    await this.rpc("initialize", {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: "pi-web-client", version: "1" },
    });
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolReply> {
    const { result } = await this.rpc("tools/call", { name, arguments: args });
    const text = (result?.content ?? [])
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n")
      .trim();
    return { text, data: result?.structuredContent ?? null, isError: result?.isError === true };
  }

  private async rpc(method: string, params: unknown): Promise<RpcMessage> {
    const id = ++this.seq;
    const { status, body } = await this.post({ jsonrpc: "2.0", id, method, params });
    if (this.sid && method !== "initialize" && (status === 404 || status === 400)) throw new SessionGone();
    const msg = parseRpc(body, id);
    if (!msg) throw new MealError("meal_bad_reply", 502, "订餐系统的回应看不懂，检查一下 MCP 地址");
    if (msg.error) throw new MealError("meal_rpc", 502, msg.error.message ?? "订餐系统报错了");
    return msg;
  }

  private async post(payload: unknown): Promise<{ status: number; body: string }> {
    try {
      const res = await fetch(this.url, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...(this.sid ? { "mcp-session-id": this.sid } : {}),
        },
        body: JSON.stringify(payload),
        // 登录请求里有密码：不跟着重定向把它送到别的地址去。
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      this.sid = res.headers.get("mcp-session-id") ?? this.sid;
      return { status: res.status, body: await res.text() };
    } catch {
      throw new MealError("meal_offline", 502, "连不上订餐系统：确认在公司内网，MCP 地址没填错");
    }
  }
}

// ---------------------------------------------------------------- 订餐情况的解析

export interface MealDay {
  date: string;
  ordered: boolean;
  /** null = 对面没说能不能改；页面照样让点，由它来拒。 */
  editable: boolean | null;
  reason: string;
}

const DATE = /\d{4}-\d{2}-\d{2}/;

function pick(row: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) if (row[k] !== undefined && row[k] !== null) return row[k];
  return undefined;
}

function dayFromObject(row: unknown): MealDay | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const rawDate = pick(r, ["date", "day", "mealDate", "orderDate"]);
  const date = typeof rawDate === "string" ? DATE.exec(rawDate)?.[0] : undefined;
  const ordered = pick(r, ["ordered", "isOrdered", "hasOrdered", "booked"]);
  if (!date || typeof ordered !== "boolean") return null;
  const editable = pick(r, ["editable", "canEdit", "canModify", "modifiable", "canChange"]);
  const reason = pick(r, ["whyNot", "reason", "lockReason", "lockedReason", "message", "note"]);
  return {
    date,
    ordered,
    editable: typeof editable === "boolean" ? editable : null,
    reason: typeof reason === "string" ? reason : "",
  };
}

/** 在一坨 JSON 里找「每个元素都是一天」的那个数组，不管它挂在哪个字段下。 */
function daysInJson(node: unknown): MealDay[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) {
    const days = node.flatMap((row) => dayFromObject(row) ?? []);
    return days.length === node.length ? days : [];
  }
  for (const value of Object.values(node)) {
    const hit = daysInJson(value);
    if (hit.length) return hit;
  }
  return [];
}

/** 一行一天的文字：`2026-12-28 … 已订 …`。看不出订没订的行整行放弃，不猜。 */
function dayFromLine(line: string): MealDay | null {
  const date = DATE.exec(line)?.[0];
  if (!date) return null;
  const no = /未订|没订|未订餐|不订|未点/.test(line);
  const yes = /已订|已点|已预订/.test(line);
  if (no === yes) return null;
  const locked = /不能改|不可改|不可修改|不能修改|已截止|已锁|已过期|休息|节假日/.test(line);
  const open = /可改|可以改|能改|可修改/.test(line);
  const reason = locked
    ? line
        .slice(line.indexOf(date) + date.length)
        .replace(/^[\s|:：,，·\-—]+/, "")
        .trim()
    : "";
  return { date, ordered: yes, editable: locked ? false : open ? true : null, reason };
}

/** 回包本身就是一个 JSON 对象时取出来；不是就 null。 */
export function replyObject(reply: ToolReply): Record<string, unknown> | null {
  let value: unknown = reply.data;
  if (!value) {
    try {
      value = JSON.parse(reply.text);
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 先认结构化结果，再认文字里的 JSON，最后认一行一天；都不行返回空数组，页面改为显示原文。 */
export function parseMeals(reply: ToolReply): MealDay[] {
  let days = daysInJson(reply.data);
  if (!days.length) {
    try {
      days = daysInJson(JSON.parse(reply.text));
    } catch {
      days = reply.text.split(/\r?\n/).flatMap((l) => dayFromLine(l) ?? []);
    }
  }
  const byDate = new Map(days.map((d) => [d.date, d]));
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}
