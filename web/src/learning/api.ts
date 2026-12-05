/**
 * `/api/learning/*` 的 fetch 封装（#865）。
 *
 * 同一个 origin（`/learning` 与 `/` 同源），所以 cookie 自动带上，不必自己塞令牌。桥那边每个
 * handler 都兜住了异常；这里要做的只是把「桥没回话 / 回了错误」翻成一句人话，交给页面显示 ——
 * 列表页宁可写「桥没起来」，也不要白屏。
 */
import { tr } from "../i18n/index.ts";

export type LearningLocation = "workspace" | "global";

/** 列表页一行（与 `bridge/src/learning/store.ts` 的 `TopicRow` 字段一一对应）。 */
export interface TopicRow {
  slug: string;
  title: string;
  /** 用户当初写的那句话（开题跑完前 title 与它相同）。 */
  asks: string;
  lastQuestion: string | null;
  qaCount: number;
  /** 开题还在跑（列表页那一行写「准备中」）。 */
  preparing: boolean;
  updatedAt: number;
}

export interface TopicList {
  location: LearningLocation;
  topics: TopicRow[];
  /** 另一套根里还有几份（列表页那句「另有一份在 X」）。 */
  other: { location: LearningLocation; count: number };
}

export interface DeletedRow {
  name: string;
  slug: string;
  title: string;
  deletedAt: number;
}

/** `/settings` 的一份：存储位置与「用哪个模型问」（模型是 pi `--model` 认的那一串）。 */
export interface LearningSettings {
  location: LearningLocation;
  model?: string;
  /** 思考档位；没选就没这个字段。 */
  thinking?: string;
}

/**
 * `/settings` 的一页：设置本身 + **没挑过模型时真正在用的那一个**（`provider/id`）。
 *
 * 后者不落盘（它是 pi 全局设置里的 `defaultProvider` + `defaultModel`），只为了「默认模型」
 * 四个字能变成具体名字 —— 不然用户点了模型窗才知道自己在用哪个。
 */
export interface LearningSettingsView {
  settings: LearningSettings;
  defaultModel?: string;
}

/**
 * 一条追问链从哪儿长出来（#868）：哪条问答的第几个字到第几个字。
 *
 * 锚的是**字符区间**（同 `PLAN-learning.md` §8.5 的标记）：字号、主题、区域倍率都会让几何变，
 * 字符坐标不变。`text` 是当时的原文，偏移对不上时按它回退找一次。
 */
export interface QaAnchor {
  qa: string;
  start: number;
  end: number;
  text: string;
}

/** 一条追问链（`bridge/src/learning/store.ts` 的 `ChainInfo`）。`id` 就是这些问答共用的 `thread`。 */
export interface ChainRow {
  id: string;
  at: number;
  anchor: QaAnchor | null;
  /** 上一层链的 id；锚在主干的问答上就是 `null`。 */
  parent: string | null;
  qaCount: number;
  lastQuestion: string;
}

/** 回收处里的一条链（级联删进去的几条合成一条）。 */
export interface DeletedChainRow {
  name: string;
  chain: string;
  at: number;
  deletedAt: number;
  qaCount: number;
  lastQuestion: string;
}

/** 荧光笔标记（#870）：`start`/`end` 是那一段文字在渲染后的纯文本里的字符区间。 */
export interface QaMarkRow {
  start: number;
  end: number;
  text: string;
}

export interface QaRow {
  id: string;
  at: number;
  q: string;
  text?: string;
  interrupted?: boolean;
  /** 哪条线程：主干是 `main`，追问链是链 id，开题是 `opening`。 */
  thread?: string;
  /** 这一轮从哪段话长出来（链的第一轮才有）。 */
  anchor?: QaAnchor;
  /** 回答里的荧光笔标记。 */
  marks?: QaMarkRow[];
  /** 用户那句问题里的荧光笔标记。 */
  qmarks?: QaMarkRow[];
  /** 页颜色：0~17 档淡色（没有这个字段就是没标）。 */
  color?: number;
  /** 收进「思维模型」的那几张图：块序号（#871）。 */
  kept?: number[];
}

/** 思维模型里的一条：哪份学习台的哪条问答收了哪几张图（`text` 是原文，页面靠它重画）。 */
export interface ThoughtRow {
  slug: string;
  title: string;
  qaId: string;
  at: number;
  kept: number[];
  text: string;
}

export interface TopicDetail {
  meta: {
    slug: string;
    title: string;
    ask: string;
    path?: string;
    /** 开题还没跑完（`preparing: false` 时连这个字段都没有）。 */
    preparing?: boolean;
    /** 开题写下的底稿（原文，一行一个块）：之后每次提问都拼进 prompt。 */
    draft?: string;
    /** 开题失败的原因。 */
    note?: string;
    createdAt: number;
    updatedAt: number;
  };
  /** 一条问答一个文件（`qa/<id>.json`）：`text` 是模型写的原文，块结构由页面自己解析。 */
  qa: QaRow[];
  /** 这个学习台里的追问链（主干与开题不算）。旧桥可能不给这一项。 */
  chains?: ChainRow[];
}

/** 桥回的错误体：`{ ok:false, code, error }`。错误文案原样给页面，别自己编。 */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/learning${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
    });
  } catch {
    throw new Error(tr("桥没有回话（可能没在运行）"));
  }
  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* 不是 JSON：多半是被代理 / 登录页挡了，下面按状态码给一句话 */
  }
  if (!res.ok || body?.ok === false) {
    const said = typeof body?.error === "string" ? body.error : "";
    throw new Error(said || tr("桥回了 {status}，不是预期的答复", { status: res.status }));
  }
  // 200 但体不是 JSON（登录页 / SPA 兜底页 / 代理插的页）：以前把 `null` 当 T 交出去，
  // 调用方读 `listTopics(...).topics` 直接白屏。宁可在这里给一句人话。
  if (!body) throw new Error(tr("桥回了 {status}，不是预期的答复", { status: res.status }));
  return body as T;
}

const q = (params: Record<string, string | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : "";
};

export function listTopics(input: { ws: string; location?: LearningLocation }): Promise<TopicList> {
  return call<TopicList>(`/topics${q({ ws: input.ws, location: input.location })}`);
}

export function createTopic(input: { ws: string; title: string }): Promise<{ topic: { slug: string; title: string } }> {
  return call(`/topics`, { method: "POST", body: JSON.stringify(input) });
}

export function readTopic(input: { ws: string; slug: string; location?: LearningLocation }): Promise<TopicDetail> {
  return call<TopicDetail>(`/topics/${encodeURIComponent(input.slug)}${q({ ws: input.ws, location: input.location })}`);
}

/**
 * 改一份元信息（开题 #872 的落点）：标题、底稿、失败原因。
 *
 * 「开题有结论了」由桥那边判 —— 给了 `draft` / `note` 就算，页面不必再传一遍标记。
 */
export function saveTopicMeta(input: {
  ws: string;
  slug: string;
  title?: string;
  draft?: string;
  note?: string;
}): Promise<{ topic: TopicDetail["meta"] }> {
  return call(`/topics/${encodeURIComponent(input.slug)}/meta`, { method: "POST", body: JSON.stringify(input) });
}

/**
 * 改写一条问答的看法字段（#870）：页颜色、回答里的标记、问题里的标记。
 *
 * 三项各记各的：`color` 给 `null` 是清掉，`marks`/`qmarks` 给空数组是全删，不给就不动。
 */
export function saveQa(input: {
  ws: string;
  slug: string;
  id: string;
  color?: number | null;
  marks?: QaMarkRow[];
  qmarks?: QaMarkRow[];
  kept?: number[];
}): Promise<{ qa: QaRow }> {
  return call(`/topics/${encodeURIComponent(input.slug)}/qa/${encodeURIComponent(input.id)}`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** 思维模型（#871）：当前这一级里所有学习台收藏的那几张图，跨学习台一起给。 */
export function listThoughts(input: { ws: string }): Promise<{ items: ThoughtRow[] }> {
  return call(`/thoughts${q({ ws: input.ws })}`);
}

export function deleteTopic(input: { ws: string; slug: string }): Promise<{ name: string }> {
  return call(`/topics/${encodeURIComponent(input.slug)}/delete`, {
    method: "POST",
    body: JSON.stringify({ ws: input.ws }),
  });
}

/** 读 AI 存下的资料（#873）：只能是 `files/…` 下的相对路径。 */
export function readFile(input: { ws: string; slug: string; path: string }): Promise<{ path: string; text: string }> {
  return call(`/files${q({ ws: input.ws, slug: input.slug, path: input.path })}`);
}

export function listDeleted(input: { ws: string }): Promise<{ items: DeletedRow[] }> {
  return call(`/deleted${q({ ws: input.ws })}`);
}

/** 删一条追问链（连挂在它下面的链一起进回收处）。 */
export function deleteChain(input: {
  ws: string;
  slug: string;
  chainId: string;
}): Promise<{ name: string; qa: string[] }> {
  return call(`/topics/${encodeURIComponent(input.slug)}/chains/${encodeURIComponent(input.chainId)}/delete`, {
    method: "POST",
    body: JSON.stringify({ ws: input.ws }),
  });
}

export function listDeletedChains(input: { ws: string; slug: string }): Promise<{ items: DeletedChainRow[] }> {
  return call(`/topics/${encodeURIComponent(input.slug)}/chains/deleted${q({ ws: input.ws })}`);
}

export function restoreChain(input: { ws: string; slug: string; name: string }): Promise<{
  chain: string;
  restored: number;
  skipped: number;
}> {
  return call(`/topics/${encodeURIComponent(input.slug)}/chains/restore`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function restoreTopic(input: { ws: string; name: string }): Promise<{ slug: string }> {
  return call(`/deleted/restore`, { method: "POST", body: JSON.stringify(input) });
}

export function getSettings(): Promise<LearningSettingsView> {
  return call(`/settings`);
}

/**
 * 改设置。三项各记各的：没给的那项原地不动（`undefined` ≠ 空串 —— 空串是「清掉」）。
 */
export function saveSettings(input: {
  location?: LearningLocation;
  model?: string;
  thinking?: string;
}): Promise<LearningSettingsView> {
  return call(`/settings`, { method: "POST", body: JSON.stringify(input) });
}

export function setLocation(location: LearningLocation): Promise<{ settings: LearningSettings }> {
  return saveSettings({ location });
}
