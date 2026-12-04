/**
 * `/api/learning/*` 的路由（#865）：列表页要的四件事 —— 列台、建台、软删 / 恢复、存储位置。
 *
 * 为什么单独一个文件：`bridge/src/index.ts` 是 `size-budget.json` 里只许变小的巨石文件（D498），
 * 而学习台以后还会有提问、流式、资料读取（#866 起），全写进去必然超预算。这里只做「认领路径 +
 * 收参数 + 转给 `store.ts`」，落盘规则一条都不在这里。
 *
 * 出错只回一个 JSON，不把异常抛回上层 —— 桥还得继续服务别的页面（「不影响既存」的第二层）。
 */
import type http from "node:http";
import { resolvePi } from "../pi.ts";
import { statePath } from "../paths.ts";
import {
  LearningAgent,
  type AgentAsk as AskInput,
  type AgentKey as AskKey,
  type AgentReply as AskReply,
} from "./agent.ts";
import { LearningError, type LearningLocation, type LearningStore } from "./store.ts";

export interface LearningHttpCtx {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  store: LearningStore;
  /** 桥的读体函数（返回 any）：这里先收进 unknown 再收窄。 */
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  /** 专用会话池（#866）。没有它就没有提问这一条路（单测里也可以不给）。 */
  agent?: LearningAskHost;
}

/** 提问用得上的那一小撮能力（真货是学习台的会话池，单测里是假的）。 */
export interface LearningAskHost {
  busy(key: AskKey): boolean;
  ask(key: AskKey, input: AskInput): Promise<AskReply>;
  stop(key: AskKey): void;
}

const PREFIX = "/api/learning";

/**
 * 开题（#872）那一轮的线程名。它**不落成问答**：开题是页面替用户跑的，底稿由页面写进
 * `topic.json` 的 `draft`；落成问答会让「还没问过」变成「已经问过」，起步问题就永远不出现，
 * 列表上还会多出一条用户没问过的「问题」。
 */
const OPENING_THREAD = "opening";
const TOPICS = `${PREFIX}/topics/`;

type Body = Record<string, unknown>;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function locationOf(raw: string | null): LearningLocation | undefined {
  if (raw === null || raw === "") return undefined;
  if (raw === "workspace" || raw === "global") return raw;
  throw new LearningError("bad-input", "存储位置只有「跟着工作区」与「全局一份」两种");
}

async function bodyOf(ctx: LearningHttpCtx): Promise<Body> {
  const raw = await ctx.readBody(ctx.req).catch(() => ({}));
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Body) : {};
}

function reply(ctx: LearningHttpCtx, payload: Body): boolean {
  ctx.json(ctx.res, 200, { ok: true, ...payload });
  return true;
}

/** 里层抛的 `LearningError` 带 code：坏路径 400、找不到 404、其余 500。 */
export function respondLearningError(ctx: LearningHttpCtx, err: unknown): void {
  const code = err instanceof LearningError ? err.code : "internal";
  const status = code === "bad-path" || code === "bad-input" ? 400 : code === "not-found" ? 404 : 500;
  ctx.json(ctx.res, status, { ok: false, code, error: (err as Error)?.message ?? String(err) });
}

/** 认领了就返回 true（响应已经写完）；不认识的路径返回 false，交回给上层的 404。 */
export async function handleLearningRoute(ctx: LearningHttpCtx): Promise<boolean> {
  const path = ctx.url.pathname;
  if (path !== PREFIX && !path.startsWith(`${PREFIX}/`)) return false;
  try {
    return await route(ctx, path);
  } catch (err) {
    respondLearningError(ctx, err);
    return true;
  }
}

async function route(ctx: LearningHttpCtx, path: string): Promise<boolean> {
  const method = ctx.req.method ?? "GET";
  if (path === `${PREFIX}/settings`) return settingsRoute(ctx, method);
  if (path === `${PREFIX}/topics`) return topicsRoute(ctx, method);
  if (path === `${PREFIX}/deleted` && method === "GET") {
    return reply(ctx, {
      items: ctx.store.listDeleted({
        wsKey: text(ctx.url.searchParams.get("ws")),
        location: locationOf(ctx.url.searchParams.get("location")),
      }),
    });
  }
  if (path === `${PREFIX}/deleted/restore` && method === "POST") {
    const body = await bodyOf(ctx);
    return reply(ctx, {
      ...ctx.store.restoreTopic({
        wsKey: text(body.ws),
        name: text(body.name),
        location: locationOf(ctx.url.searchParams.get("location")),
      }),
    });
  }
  if (path.startsWith(TOPICS)) return topicRoute(ctx, method, path.slice(TOPICS.length));
  return false;
}

async function settingsRoute(ctx: LearningHttpCtx, method: string): Promise<boolean> {
  if (method === "GET") return reply(ctx, { settings: ctx.store.settings() });
  if (method !== "POST") return false;
  const body = await bodyOf(ctx);
  // 三项各记各的：没给的那项原地不动（`locationOf` 对空 / 没给都返回 `undefined`）。
  const wanted = locationOf(text(body.location) || null);
  if (wanted) ctx.store.setLocation(wanted);
  if (body.model !== undefined || body.thinking !== undefined) {
    ctx.store.setModel({ model: text(body.model), thinking: text(body.thinking) });
  }
  return reply(ctx, { settings: ctx.store.settings() });
}

async function topicsRoute(ctx: LearningHttpCtx, method: string): Promise<boolean> {
  const wsKey = text(ctx.url.searchParams.get("ws"));
  if (method === "GET") {
    const location = locationOf(ctx.url.searchParams.get("location"));
    return reply(ctx, {
      location: location ?? ctx.store.settings().location,
      topics: ctx.store.listTopics({ wsKey, location }),
      other: ctx.store.otherRoot({ wsKey }),
    });
  }
  if (method === "POST") {
    const body = await bodyOf(ctx);
    return reply(ctx, { topic: ctx.store.createTopic({ wsKey: text(body.ws) || wsKey, title: text(body.title) }) });
  }
  return false;
}

/** `/api/learning/topics/<slug>` 与 `<slug>/delete`。 */
async function topicRoute(ctx: LearningHttpCtx, method: string, rest: string): Promise<boolean> {
  const [rawSlug = "", action = ""] = rest.split("/");
  if (!rawSlug) return false;
  const slug = decodeSlug(rawSlug);
  if (action === "ask" && method === "POST") return askRoute(ctx, slug);
  if (action === "stop" && method === "POST") return stopRoute(ctx, slug);
  if (action === "meta" && method === "POST") return metaRoute(ctx, slug);
  if (action === "delete" && method === "POST") {
    const body = await bodyOf(ctx);
    return reply(ctx, ctx.store.deleteTopic({ wsKey: text(body.ws), slug }));
  }
  if (!action && method === "GET") {
    const { meta, qa } = ctx.store.readTopic({
      wsKey: text(ctx.url.searchParams.get("ws")),
      slug,
      location: locationOf(ctx.url.searchParams.get("location")),
    });
    return reply(ctx, { meta, qa });
  }
  return false;
}

/** 路径里的 slug 是百分号编码过的（`%E0%A4%A` 这种非法序列会让 `decodeURIComponent` 抛 URIError）。 */
function decodeSlug(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new LearningError("bad-path", "学习台名字编码不合法");
  }
}

/** 一次只取「给了的那几项」：没给的意思是不动它（`updateTopic` 的语义）。 */
function picked(body: Body, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * 改一份元信息（开题 #872 的落点）：标题、底稿、失败原因。**「开题有结论了」由 store 判**
 * —— 给了 `draft` / `note` 就算（成功留底稿、失败留原因），调用方不必再传一遍 `preparing: false`。
 */
async function metaRoute(ctx: LearningHttpCtx, slug: string): Promise<boolean> {
  const body = await bodyOf(ctx);
  const topic = ctx.store.updateTopic({
    wsKey: text(body.ws),
    slug,
    title: picked(body, "title"),
    draft: picked(body, "draft"),
    note: picked(body, "note"),
  });
  return reply(ctx, { topic });
}

/**
 * 停止：显式一条请求，把这条追问链的会话收掉。
 *
 * 为什么不只靠「连接一断就停」：**浏览器 abort 不等于服务器看到 close**（真跑实测：用户点了停止，
 * 模型还在跑，跑完还按「没中断」落盘，同一条链随后再问直接被 409 拒掉）。所以停止走明路上报，
 * `askRoute` 里的 `res.on("close")` 只当关窗 / 网断的兜底。
 */
async function stopRoute(ctx: LearningHttpCtx, slug: string): Promise<boolean> {
  const body = await bodyOf(ctx);
  const agent = ctx.agent ?? defaultAgent();
  agent.stop({ wsKey: text(body.ws), slug, thread: text(body.thread) || "main" });
  return reply(ctx, { stopped: true });
}

/**
 * 提问：NDJSON 流（边收边发）。四类帧 —— `delta` / `status`（带 `reset`）/ `done` / `error`。
 *
 * 停下来两条路：页面点停止先打 `/stop`（见 `stopRoute`），关窗 / 网断则靠连接断开兜底。
 * 已经收到的内容照样存成「中断了」—— 中断不是失败，下一次提问还能接着问。
 */
async function askRoute(ctx: LearningHttpCtx, slug: string): Promise<boolean> {
  const body = await bodyOf(ctx);
  const wsKey = text(body.ws);
  const question = text(body.q).trim();
  if (!question) throw new LearningError("bad-input", "先写一句想问的");
  // 发给模型的可能与「显示的那一句」不同：页面会把底稿与格式说明拼在 `prompt` 里，而历史要存短的那句。
  const prompt = text(body.prompt).trim() || question;
  const agent = ctx.agent ?? defaultAgent();
  const thread = text(body.thread) || "main";
  const key = { wsKey, slug, thread };
  // 先确认真有这一份：别往不存在的学习台目录里写问答。
  ctx.store.readTopic({ wsKey, slug });
  if (agent.busy(key)) {
    ctx.json(ctx.res, 409, { ok: false, error: "这一条正在回答，等它说完再问" });
    return true;
  }

  startStream(ctx.res);
  let partial = "";
  let closed = false;
  const send = (frame: Body): void => {
    if (closed || ctx.res.writableEnded) return;
    ctx.res.write(`${JSON.stringify(frame)}\n`);
  };
  const onClose = (): void => {
    closed = true;
    agent.stop(key);
  };
  ctx.res.on("close", onClose);

  try {
    const reply = await agent.ask(key, {
      text: prompt,
      model: text(body.model) || undefined,
      thinking: text(body.thinking) || undefined,
      onDelta: (delta) => {
        partial += delta;
        send({ delta });
      },
      onReset: () => {
        partial = "";
        send({ status: "reset", reset: true });
      },
    });
    if (thread !== OPENING_THREAD) saveQa(ctx, { wsKey, slug, thread, question, reply });
    send({ done: true, text: reply.text, interrupted: reply.interrupted });
  } catch (err) {
    send({ error: true, code: "ask-failed", message: (err as Error)?.message ?? String(err), partial });
  } finally {
    ctx.res.off("close", onClose);
    try {
      if (!ctx.res.writableEnded) ctx.res.end();
    } catch {
      // 对端已经断开：这条流没人在读了，收尾失败不值得惊动任何人。
    }
  }
  return true;
}

function startStream(res: http.ServerResponse): void {
  res.writeHead(200, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-store",
    // 有反代 / 隧道时不攒包：攒了就等于「不流式」。
    "x-accel-buffering": "no",
  });
  res.flushHeaders?.();
}

/** 一次问答一个文件；`text` 是原始回答，块结构由页面自己解析（#866 之后那块归页面管）。 */
function saveQa(
  ctx: LearningHttpCtx,
  input: { wsKey: string; slug: string; thread: string; question: string; reply: AskReply },
): void {
  try {
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    ctx.store.writeQa({
      wsKey: input.wsKey,
      slug: input.slug,
      qa: {
        id,
        at: Date.now(),
        q: input.question,
        thread: input.thread,
        text: input.reply.text,
        interrupted: input.reply.interrupted,
      },
    });
  } catch {
    // 落盘失败不该把已经答完的那一轮变成一个错误：用户眼前是一段完整的回答。
  }
}

/**
 * 真的会话池：第一次提问时才建（在这之前一个 pi 子进程都没有，这正是「不开就没痕迹」）。
 * 闲置释放归池子自己管；桥退出时子进程跟着父进程走，不需要额外收尾。
 */
let realAgent: LearningAskHost | null = null;
function defaultAgent(): LearningAskHost {
  realAgent ??= new LearningAgent({
    cli: resolvePi().cli,
    sessionsRoot: statePath("learning", "sessions"),
    logDir: statePath("logs"),
  });
  return realAgent;
}
