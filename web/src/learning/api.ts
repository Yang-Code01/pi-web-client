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
  qa: { id: string; at: number; q: string; text?: string; interrupted?: boolean; thread?: string }[];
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

export function deleteTopic(input: { ws: string; slug: string }): Promise<{ name: string }> {
  return call(`/topics/${encodeURIComponent(input.slug)}/delete`, {
    method: "POST",
    body: JSON.stringify({ ws: input.ws }),
  });
}

export function listDeleted(input: { ws: string }): Promise<{ items: DeletedRow[] }> {
  return call(`/deleted${q({ ws: input.ws })}`);
}

export function restoreTopic(input: { ws: string; name: string }): Promise<{ slug: string }> {
  return call(`/deleted/restore`, { method: "POST", body: JSON.stringify(input) });
}

export function getSettings(): Promise<{ settings: LearningSettings }> {
  return call(`/settings`);
}

/**
 * 改设置。三项各记各的：没给的那项原地不动（`undefined` ≠ 空串 —— 空串是「清掉」）。
 */
export function saveSettings(input: {
  location?: LearningLocation;
  model?: string;
  thinking?: string;
}): Promise<{ settings: LearningSettings }> {
  return call(`/settings`, { method: "POST", body: JSON.stringify(input) });
}

export function setLocation(location: LearningLocation): Promise<{ settings: LearningSettings }> {
  return saveSettings({ location });
}
