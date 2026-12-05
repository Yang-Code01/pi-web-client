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
import { defaultModelRef } from "../pisettings.ts";
import {
  LearningAgent,
  type AgentAsk as AskInput,
  type AgentKey as AskKey,
  type AgentReply as AskReply,
} from "./agent.ts";
import { LearningError, type LearningLocation, type LearningStore, type QaAnchor } from "./store.ts";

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

/**
 * 锚点选文的上限（#868）：一段选文不该是整本书 —— 超了按字数截断，区间跟着夹回来。
 * 这个上限只管「存下来多少」，不影响用户选多长（超长的那次仍会用开头这一段当引子）。
 */
const ANCHOR_TEXT_MAX = 2000;

/** 线程名（追问链的 id 就是它）：保留名 `main` / `opening`，其余必须是 slug 形状。 */
const THREAD_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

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
  if (path === `${PREFIX}/files` && method === "GET") {
    // 资料（#873）：只读 AI 存进 `files/` 的东西。路径校验全在 `store.readFile` 里。
    return reply(ctx, {
      ...ctx.store.readFile({
        wsKey: text(ctx.url.searchParams.get("ws")),
        slug: text(ctx.url.searchParams.get("slug")),
        path: text(ctx.url.searchParams.get("path")),
        location: locationOf(ctx.url.searchParams.get("location")),
      }),
    });
  }
  if (path === `${PREFIX}/thoughts` && method === "GET") {
    // 思维模型（#871）：当前这一级里所有学习台收藏的那几张图，跨学习台一起给。
    return reply(ctx, {
      items: ctx.store.listThoughts({
        wsKey: text(ctx.url.searchParams.get("ws")),
        location: locationOf(ctx.url.searchParams.get("location")),
      }),
    });
  }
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
  // 「默认模型」不是学习台自己存的东西（不落盘）：它是 pi 全局设置里那对 `defaultProvider` +
  // `defaultModel`，也就是这台学习台**没挑过模型时真正在用的那一个**。页面光写「默认模型」
  // 四个字，用户不知道是谁在讲 —— 一起回过去，让 chip 直接写出模型名。
  const view = () => ({ settings: ctx.store.settings(), defaultModel: defaultModelRef() });
  if (method === "GET") return reply(ctx, view());
  if (method !== "POST") return false;
  const body = await bodyOf(ctx);
  // 三项各记各的：没给的那项原地不动（`locationOf` 对空 / 没给都返回 `undefined`）。
  const wanted = locationOf(text(body.location) || null);
  if (wanted) ctx.store.setLocation(wanted);
  if (body.model !== undefined || body.thinking !== undefined) {
    // 「没给」和「给了空串」不是一回事：前者原地不动，后者是清掉（`setModel` 按 undefined 判）。
    ctx.store.setModel({
      model: body.model === undefined ? undefined : text(body.model),
      thinking: body.thinking === undefined ? undefined : text(body.thinking),
    });
  }
  return reply(ctx, view());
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

/** `/api/learning/topics/<slug>`、`<slug>/delete` 与挂在它下面的那些动作。 */
async function topicRoute(ctx: LearningHttpCtx, method: string, rest: string): Promise<boolean> {
  const [rawSlug = "", action = "", ...tail] = rest.split("/");
  if (!rawSlug) return false;
  const slug = decodeSlug(rawSlug);
  if (action) return topicAction(ctx, method, slug, action, tail);
  if (method !== "GET") return false;
  const wsKey = text(ctx.url.searchParams.get("ws"));
  const location = locationOf(ctx.url.searchParams.get("location"));
  const { meta, qa } = ctx.store.readTopic({ wsKey, slug, location });
  // 追问链随全量一起回：页面要它们才能把问答分到卡片上，也才知道哪条链挂在哪儿。
  const chains = ctx.store.listChains({ wsKey, slug, location });
  return reply(ctx, { meta, qa, chains });
}

/** `/topics/<slug>/<动作>` 这一层：只认下面这几个，其余的还给上层去 404。 */
async function topicAction(
  ctx: LearningHttpCtx,
  method: string,
  slug: string,
  action: string,
  tail: string[],
): Promise<boolean> {
  if (method !== "POST") {
    return action === "chains" ? chainsRoute(ctx, method, slug, tail) : false;
  }
  if (action === "ask") return askRoute(ctx, slug);
  if (action === "stop") return stopRoute(ctx, slug);
  if (action === "meta") return metaRoute(ctx, slug);
  if (action === "chains") return chainsRoute(ctx, method, slug, tail);
  if (action === "qa" && tail[0]) return qaRoute(ctx, slug, decodeSlug(tail[0]));
  const body = await bodyOf(ctx);
  if (action === "delete") return reply(ctx, ctx.store.deleteTopic({ wsKey: text(body.ws), slug }));
  return false;
}

/**
 * 改写一条问答的「看法」字段（#870）：页颜色、回答里的标记、问题里的标记。
 *
 * 三项各记各的（没给的不动）；形状校验全在 `store.updateQa` 里 —— 这里只把请求体原样递过去，
 * 免得「校验写两遍，两处慢慢漂开」。
 */
async function qaRoute(ctx: LearningHttpCtx, slug: string, id: string): Promise<boolean> {
  const body = await bodyOf(ctx);
  const qa = ctx.store.updateQa({
    wsKey: text(body.ws),
    slug,
    id,
    ...(body.color !== undefined ? { color: body.color } : {}),
    marks: body.marks,
    qmarks: body.qmarks,
    kept: body.kept,
  });
  return reply(ctx, { qa });
}

/**
 * 追问链的删与恢复（#868）：`chains/<id>/delete`、`chains/deleted`、`chains/restore`。
 *
 * 删是一条 POST、恢复也是一条 POST —— 跟学习台那对（`delete` / `deleted` + `restore`）同一个手感，
 * 但回收处按学习台分开放在 `<学习台>/_deleted/`：学习台被删走时链的备份跟着走，恢复学习台时
 * 也一起回来，不会出现「链的备份还在、台子没了」这种修不好的状态。
 */
async function chainsRoute(ctx: LearningHttpCtx, method: string, slug: string, tail: string[]): Promise<boolean> {
  const [what = "", ...more] = tail;
  if (what === "deleted" && method === "GET") {
    return reply(ctx, {
      items: ctx.store.listDeletedChains({
        wsKey: text(ctx.url.searchParams.get("ws")),
        slug,
        location: locationOf(ctx.url.searchParams.get("location")),
      }),
    });
  }
  if (what === "restore" && method === "POST") {
    const body = await bodyOf(ctx);
    return reply(ctx, {
      ...ctx.store.restoreChain({
        wsKey: text(body.ws),
        slug,
        name: text(body.name),
        location: locationOf(ctx.url.searchParams.get("location")),
      }),
    });
  }
  if (what && more[0] === "delete" && method === "POST") {
    const body = await bodyOf(ctx);
    return reply(ctx, ctx.store.deleteChain({ wsKey: text(body.ws), slug, chainId: decodeSlug(what) }));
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
 * 从请求体里收一个锚点（#868）。
 *
 * **写坏了不牵连这一句**：锚点只是「这段话是从哪儿长出来的」，丢了就没下划线、也挂不在别人下面，
 * 但问题还能答。所以形状不对一律返回 `undefined`，不抛错。真正会拒绝的只有一种：`anchor.qa`
 * 指向这份学习台里不存在的问答 —— 那会做出一个指向虚无的父链（删链级联也跟着断）。
 */
function anchorIn(body: Body, qaIds: Set<string>): QaAnchor | undefined {
  const draft = draftOfAnchor(body.anchor);
  if (!draft) return undefined;
  const { qa, text, start, end } = draft;
  if (!qa || !text || start === null || end === null) return undefined;
  // 指向不存在的问答会做出一个指向虚无的父链（删链级联也跟着断）。
  if (!qaIds.has(qa) || end <= start) return undefined;
  return { qa, start, end: Math.min(end, start + text.length), text };
}

interface AnchorDraft {
  qa: string;
  text: string;
  start: number | null;
  end: number | null;
}

/** 只把形状收齐，不判断能不能用（判断在 `anchorIn`）：两件事拆开写才看得清哪一步在拒绝。 */
function draftOfAnchor(raw: unknown): AnchorDraft | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  return {
    qa: typeof value.qa === "string" ? value.qa.trim() : "",
    // 换行符算在选文里（跨段落时本来就有），但两端空白不算：那是框选时顺手多带上的。
    text: (typeof value.text === "string" ? value.text : "").trim().slice(0, ANCHOR_TEXT_MAX),
    start: intOf(value.start),
    end: intOf(value.end),
  };
}

function intOf(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.max(0, Math.floor(raw));
}

/** 线程名：认不出来的（大写、空串、带斜杠）一律 400 —— 它会进会话目录名。 */
function threadIn(body: Body): string {
  const thread = text(body.thread).trim() || "main";
  if (thread !== OPENING_THREAD && !THREAD_RE.test(thread)) {
    throw new LearningError("bad-input", "追问链的名字不合法（小写字母、数字、减号）");
  }
  return thread;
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
  const agent = ctx.agent ?? defaultAgent(ctx.store);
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
  const agent = ctx.agent ?? defaultAgent(ctx.store);
  const thread = threadIn(body);
  const key = { wsKey, slug, thread };
  // 先确认真有这一份：别往不存在的学习台目录里写问答。
  const topic = ctx.store.readTopic({ wsKey, slug });
  // 锚点要先认出「出自哪条问答」：认不出来就只丢锚点（见 `anchorIn`）。
  const anchor = anchorIn(body, new Set(topic.qa.map((record) => String(record.id))));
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
    // 落盘之后把 id 带回页面：刚答完的这一条要能当场被选中追问（不然「选中一段」得等刷新）。
    const id = thread === OPENING_THREAD ? "" : saveQa(ctx, { wsKey, slug, thread, question, reply, anchor });
    send({ done: true, text: reply.text, interrupted: reply.interrupted, ...(id ? { id } : {}) });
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
  input: {
    wsKey: string;
    slug: string;
    thread: string;
    question: string;
    reply: AskReply;
    anchor?: QaAnchor;
  },
): string {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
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
        ...(input.anchor ? { anchor: input.anchor } : {}),
      },
    });
  } catch {
    // 落盘失败不该把已经答完的那一轮变成一个错误：用户眼前是一段完整的回答。
  }
  return id;
}

/**
 * 真的会话池：第一次提问时才建（在这之前一个 pi 子进程都没有，这正是「不开就没痕迹」）。
 * 闲置释放归池子自己管；桥退出时子进程跟着父进程走，不需要额外收尾。
 *
 * #893：池子要知道「这个学习台的 files/ 在哪儿」—— 子进程的 cwd 是它上一级，写入线扩展也拿它
 * 当唯一可写根。位置只有 store 知道（工作区 / 全局两种根），所以这里把 store 递进去。
 */
let realAgent: LearningAskHost | null = null;
function defaultAgent(store: LearningStore): LearningAskHost {
  realAgent ??= new LearningAgent({
    cli: resolvePi().cli,
    sessionsRoot: statePath("learning", "sessions"),
    logDir: statePath("logs"),
    filesDirOf: (key) => store.filesDir({ wsKey: key.wsKey, slug: key.slug }),
  });
  return realAgent;
}
