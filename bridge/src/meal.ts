/**
 * 本机管理 · 订餐（`/api/sys/meal*`）。
 *
 * 桥自己当公司订餐 MCP 的客户端：用存着的工号密码登录，查一个周期、订 / 退某一天。不经过 AI。
 *
 * 边界：
 * - 密码走 `dpapi.ts` 加密落盘，**不回给页面**（页面只知道存没存），也不进日志。
 * - 换 MCP 地址必须重填密码：否则改一下地址就能让桥把存着的密码发到别处去。
 * - 公网隧道一律 403：这里的动作是拿主人的工号去订餐。
 * - 登录被拒之后不自动重试，等人改设置 —— 每次刷新都拿错密码去撞，可能把账号撞锁。
 */
import type http from "node:http";
import path from "node:path";
import { SecretError, readSecret, writeSecret } from "./dpapi.ts";
import { json, readRaw } from "./http-io.ts";
import {
  McpSession,
  MealError,
  SessionGone,
  parseMeals,
  replyObject,
  type MealDay,
  type ToolReply,
} from "./meal-mcp.ts";
import { readJsonChecked, statePath, writeJson } from "./paths.ts";

const URL_DEFAULT = "http://172.28.1.90:8765/mcp";
const MAX_BODY = 8 * 1024;

interface MealConfig {
  url: string;
  userCode: string;
}

export interface MealsReply {
  days: MealDay[];
  /** 对面的原话。`days` 解析不出来时页面直接显示它。 */
  text: string;
  /** 办公室房间：null = 回包里没有这一项，"" = 没分配。 */
  room: string | null;
  /** 当天几点截止；没说就是空。 */
  deadline: string;
  /** 对面认为今天是哪天；没说就是 null。 */
  today: string | null;
}

function configFile(): string {
  return path.join(statePath("meal"), "config.json");
}

function secretFile(): string {
  return path.join(statePath("meal"), "password.secret");
}

function readConfig(): MealConfig {
  const { value } = readJsonChecked<Partial<MealConfig>>(configFile(), {});
  return {
    url: typeof value?.url === "string" && value.url ? value.url : URL_DEFAULT,
    userCode: typeof value?.userCode === "string" ? value.userCode : "",
  };
}

/** 解不开（换过 Windows 用户 / 机器）就当没存，让人重新填。 */
async function readPassword(): Promise<string> {
  try {
    return (await readSecret(secretFile()))?.secret ?? "";
  } catch (err) {
    if (err instanceof SecretError) return "";
    throw err;
  }
}

export function urlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "MCP 地址要是完整地址，形如 http://主机:端口/mcp";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "MCP 地址只支持 http / https";
  if (url.username || url.password) return "MCP 地址里不要带账号密码";
  return null;
}

// ---------------------------------------------------------------- 会话

let session: Promise<McpSession> | null = null;
/** 上次登录被拒的原因；改过设置才清。 */
let rejected = "";

async function signIn(cfg: MealConfig, password: string): Promise<McpSession> {
  const next = new McpSession(cfg.url);
  await next.open();
  const reply = await next.call("login", { userCode: cfg.userCode, password });
  if (reply.isError) throw new MealError("meal_login", 400, reply.text || "工号或密码不对");
  return next;
}

async function connect(): Promise<McpSession> {
  const cfg = readConfig();
  const password = await readPassword();
  if (!cfg.userCode || !password) throw new MealError("meal_setup", 409, "先填工号和密码");
  if (rejected) throw new MealError("meal_login", 409, rejected);
  try {
    return await signIn(cfg, password);
  } catch (err) {
    if (err instanceof MealError && err.code === "meal_login") rejected = err.message;
    throw err;
  }
}

/** 同时来几个请求只登录一次；失败的那次不留着，下次重来。 */
function currentSession(): Promise<McpSession> {
  if (!session) {
    const mine = connect();
    session = mine;
    mine.catch(() => {
      if (session === mine) session = null;
    });
  }
  return session;
}

function needsLogin(reply: ToolReply): boolean {
  return reply.isError && /认证|登录|unauthori[sz]ed|token/i.test(reply.text);
}

/** 会话没了或登录过期就重登一次再试；这两种情况对面都没执行，重试不会重复下单。 */
async function callTool(name: string, args: Record<string, unknown>): Promise<ToolReply> {
  for (let attempt = 0; ; attempt++) {
    const mine = currentSession();
    const active = await mine;
    let reply: ToolReply | null = null;
    try {
      reply = await active.call(name, args);
      if (!needsLogin(reply)) return reply;
    } catch (err) {
      if (!(err instanceof SessionGone)) throw err;
    }
    if (session === mine) session = null;
    if (attempt > 0) throw new MealError("meal_session", 502, reply?.text ?? "订餐系统的登录状态保不住，稍后再试");
  }
}

// ---------------------------------------------------------------- 动作

async function status(): Promise<unknown> {
  return { ...readConfig(), hasPassword: Boolean(await readPassword()) };
}

/** 先拿新的登录一次，成了才存：存下来的一定是能用的。 */
async function saveConfig(body: Record<string, unknown>): Promise<unknown> {
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  const url = text(body.url).trim();
  const userCode = text(body.userCode).trim();
  const typed = text(body.password);
  const problem = urlProblem(url);
  if (problem) throw new MealError("meal_url", 400, problem);
  if (!userCode) throw new MealError("meal_setup", 400, "请填工号");
  const before = readConfig();
  if (!typed && (url !== before.url || userCode !== before.userCode))
    throw new MealError("meal_setup", 400, "换了地址或工号，要重新填一次密码");
  const password = typed || (await readPassword());
  if (!password) throw new MealError("meal_setup", 400, "请填密码");
  const next = await signIn({ url, userCode }, password);
  if (typed) await writeSecret(secretFile(), typed);
  writeJson(configFile(), { url, userCode });
  rejected = "";
  session = Promise.resolve(next);
  return status();
}

async function meals(cycle: string): Promise<MealsReply> {
  if (cycle && !/^\d{4}-\d{2}$/.test(cycle)) throw new MealError("meal_cycle", 400, "周期要写成 YYYY-MM");
  const reply = await callTool("list_meals", cycle ? { cycle } : {});
  if (reply.isError) throw new MealError("meal_failed", 502, reply.text || "查不到订餐情况");
  const info = replyObject(reply) ?? {};
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    days: parseMeals(reply),
    text: reply.text,
    room: "room" in info ? text(info.room) : null,
    deadline: text(info.deadlineTime),
    today: typeof info.currentDate === "string" ? info.currentDate : null,
  };
}

async function setMeal(body: Record<string, unknown>): Promise<{ text: string }> {
  const { date, ordered } = body;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof ordered !== "boolean")
    throw new MealError("meal_args", 400, "日期或动作不对");
  const reply = await callTool("set_meal", { date, ordered });
  // 改不了的原因原样给人看，绝不当成功。
  if (reply.isError) throw new MealError("meal_refused", 409, reply.text || "订餐系统没有接受这次修改");
  // 对面改完会回查一次，`ordered` 是查到的真实状态；跟要的不一样（或没查到）就不能说成功。
  const result = replyObject(reply);
  if (result && "ordered" in result && result.ordered !== ordered)
    throw new MealError(
      "meal_refused",
      409,
      typeof result.ordered === "boolean"
        ? `${date} 没有改成，现在仍是${result.ordered ? "已订" : "未订"}`
        : `${date} 改完后没查到状态，请到订餐系统核对`,
    );
  return { text: reply.text };
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const parsed = JSON.parse((await readRaw(req, MAX_BODY)).toString("utf8")) as unknown;
    if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
  } catch {
    /* 落到下面 */
  }
  throw new MealError("meal_body", 400, "请求内容不对");
}

async function route(req: http.IncomingMessage, url: URL): Promise<unknown> {
  const what = `${req.method} ${url.pathname.slice("/api/sys/meal".length)}`;
  if (what === "GET ") return status();
  if (what === "GET /list") return meals(url.searchParams.get("cycle") ?? "");
  if (what === "POST /set") return setMeal(await readBody(req));
  if (what === "POST /config") return saveConfig(await readBody(req));
  throw new MealError("meal_action", 404, "没有这个动作");
}

/** 返回 true 表示这个请求归它管。 */
export async function handleMeal(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  publicReq: boolean,
): Promise<boolean> {
  if (url.pathname !== "/api/sys/meal" && !url.pathname.startsWith("/api/sys/meal/")) return false;
  try {
    if (publicReq) throw new MealError("public_meal", 403, "公网不能订餐；回本机操作");
    json(res, 200, await route(req, url));
  } catch (err) {
    if (err instanceof MealError) json(res, err.status, { error: err.message, code: err.code });
    else json(res, 500, { error: "订餐操作失败", code: "meal_failed" });
  }
  return true;
}
