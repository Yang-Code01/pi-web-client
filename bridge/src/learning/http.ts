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
import { LearningError, type LearningLocation, type LearningStore } from "./store.ts";

export interface LearningHttpCtx {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  store: LearningStore;
  /** 桥的读体函数（返回 any）：这里先收进 unknown 再收窄。 */
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

const PREFIX = "/api/learning";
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
  // 只认 location：`model` 等其它字段由上层（#866）再补，写进来也不悄悄丢掉。
  const wanted = locationOf(text(body.location)) ?? ctx.store.settings().location;
  return reply(ctx, { settings: ctx.store.setLocation(wanted) });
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
