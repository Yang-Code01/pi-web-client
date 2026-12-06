/**
 * 提问的 NDJSON 流（#866）：桥一次回一帧 JSON，一行一个。
 *
 * 四类帧（`bridge/src/learning/http.ts`）：`{delta}` 增量、`{status, reset:true}` 之前那句作废、
 * `{done, text, interrupted}`、`{error, message, partial}`。客户端断开 = 用户在页面上点停止 ——
 * 桥那边会杀掉会话，已经说的那半句照样落盘并标「中断了」，所以这里只管把手上已有的收好。
 *
 * 为什么不另开 WebSocket：这一页本来就只跟桥说话，一次问答是一条 `fetch` 流；关窗 / 停止
 * 只要 `abort()`，连接一断桥就收手，不需要自己发明一套「取消」帧。攒包与代理的老问题由桥那边
 * 的 `x-accel-buffering: no` 管。
 */
import { tr } from "../i18n/index.ts";

export interface AskReply {
  /** 回答全文（桥给的 `done.text` 为准，没有再用手上攒的）。 */
  text: string;
  /** 被打断了：内容还在，只是没说完。 */
  interrupted: boolean;
  /** 落盘之后那条问答的 id（刚答完的这一条要能当场被选中追问）。 */
  id?: string;
}

export interface AskHandlers {
  /** 又收到一段。调用方把它接到「目前为止的全部文本」后面，再重扫切块。 */
  onDelta?(chunk: string): void;
  /** 模型去查资料了：之前说的话作废（别让「我查一下」混进答案）。 */
  onReset?(): void;
  onDone?(reply: AskReply): void;
  /** 桥回了一句人话（含 409「这一条正在回答」）。`partial` 是已经收到的内容。 */
  onFailure?(message: string, partial: string): void;
}

export interface AskInput {
  /** 工作区 key（归一化 cwd）。 */
  ws: string;
  slug: string;
  /** 显示 / 落盘用的那一句（历史里看到的就是它）。 */
  q: string;
  /** 真正发给模型的那段：可以带底稿与格式说明；不给就用 `q`。 */
  prompt?: string;
  /** 追问链；主干就是 `main`（一链一条专用会话）。 */
  thread?: string;
  /** 这一轮从哪段话长出来（链的第一轮才有）：哪条问答的第几个字到第几个字。 */
  anchor?: { qa: string; start: number; end: number; text: string };
  /** pi `--model` 认的那一串（`provider/id`）；不传就由桥用默认。 */
  model?: string;
  /** 思考档位（`--thinking`）。 */
  thinking?: string;
  signal?: AbortSignal;
}

/** 一帧：认不出的字段一律当没有（桥以后加帧不该把这一页带崩）。 */
type Frame = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
/** 空串当成「没给」：这四样空着传过去等于把桥的默认值盖掉。 */
const opt = (value?: string): string | undefined => (value?.trim() ? value : undefined);

/**
 * 一帧的处理器。攒的全文 `text` 在这儿，因为 `reset` 要把前面那句一起作废。
 *
 * **只交代一次**：停止那一刻桥可能刚好把 `done` 发出了，两条结论不能都叫出去。
 */
interface Sink {
  frame(raw: string): void;
  finish(reply: AskReply): void;
  fail(message: string, partial: string): void;
  /** 已经有结论了没有：流干净地结束时，没结论就要补一个。 */
  settled(): boolean;
}

function makeSink(handlers: AskHandlers): Sink {
  let text = "";
  let settled = false;
  const finish = (reply: AskReply): void => {
    if (settled) return;
    settled = true;
    handlers.onDone?.(reply);
  };
  const fail = (message: string, partial: string): void => {
    if (settled) return;
    settled = true;
    handlers.onFailure?.(message, partial || text);
  };
  const frame = (raw: string): void => {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const data = parsed as Frame;
    if (str(data.delta)) {
      text += str(data.delta);
      handlers.onDelta?.(str(data.delta));
      return;
    }
    if (data.reset === true) {
      text = "";
      handlers.onReset?.();
      return;
    }
    if (data.error === true) {
      fail(str(data.message) || tr("这一句没答上来"), str(data.partial));
      return;
    }
    if (data.done === true) {
      finish({
        text: str(data.text) || text,
        interrupted: data.interrupted === true,
        ...(str(data.id) ? { id: str(data.id) } : {}),
      });
    }
  };
  return {
    finish,
    fail,
    settled: () => settled,
    frame: (raw) => {
      try {
        frame(raw);
      } catch {
        // 坏行跳过：流里夹半行不该把整条回答带崩。
      }
    },
  };
}

/** 发出去。失败已经翻成人话交代过了就返回 `null`（调用方不必再管）。 */
async function openStream(input: AskInput, handlers: AskHandlers): Promise<ReadableStream<Uint8Array> | null> {
  let res: Response;
  try {
    res = await fetch(`/api/learning/topics/${encodeURIComponent(input.slug)}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        // 工作区在**请求体**里：桥那边 `askRoute` 是从 body 读 `ws` 的（query 只给列表 / 读一份用）。
        ws: input.ws,
        q: input.q,
        prompt: input.prompt,
        thread: opt(input.thread),
        ...(input.anchor ? { anchor: input.anchor } : {}),
        model: opt(input.model),
        thinking: opt(input.thinking),
      }),
      signal: input.signal,
      cache: "no-store",
    });
  } catch (err) {
    // 用户按了停止：内容留在页面上，标「中断了」—— 这不是失败。
    if ((err as Error)?.name === "AbortError") handlers.onDone?.({ text: "", interrupted: true });
    else handlers.onFailure?.(tr("桥没有回话（可能没在运行）"), "");
    return null;
  }
  if (res.ok && res.body) return res.body;
  const said: unknown = res.ok ? null : await res.json().catch(() => null);
  const why = str((said as Frame | null)?.error) || tr("桥回了 {status}，不是预期的答复", { status: res.status });
  handlers.onFailure?.(res.ok ? tr("桥没有回话（可能没在运行）") : why, "");
  return null;
}

/** 一行一行喂给 sink；读流时断开（停止 / 关窗 / 网断）也算有个结论。 */
async function pump(body: ReadableStream<Uint8Array>, sink: Sink): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  const feed = (chunk: string): void => {
    rest += chunk;
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) sink.frame(line);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      feed(decoder.decode(value, { stream: true }));
    }
    feed(decoder.decode());
    if (rest.trim()) sink.frame(rest);
    // 流干净结束、但桥没发结论（桥中途重启 / 代理把响应截在块边界）：不补一个终态，
    // 卡片会永远停在「停止」、输入框一直禁用，只能关窗重开。
    if (!sink.settled()) sink.finish({ text: "", interrupted: true });
  } catch (err) {
    if ((err as Error)?.name !== "AbortError") {
      sink.fail(tr("这一句没读完：{why}", { why: (err as Error).message ?? "" }), "");
    }
    sink.finish({ text: "", interrupted: true });
  }
}

/**
 * 显式停止：告诉桥「这条链别跑了」。
 *
 * 不靠 `abort()` 代替它 —— **浏览器 abort 不等于服务器看到 close**（真跑实测：点了停止模型还在跑，
 * 跑完还按「没中断」落盘，同一条链随后再问被 409 拒掉）。fire-and-forget：它失败没关系，
 * 页面已经在本地把流掐了，只是那边可能还在烧 token。
 */
export function stopTopic(input: { ws: string; slug: string; thread?: string }): void {
  void fetch(`/api/learning/topics/${encodeURIComponent(input.slug)}/stop`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ws: input.ws, thread: opt(input.thread) }),
    cache: "no-store",
  }).catch(() => {
    /* 桥没起来 / 已经断开：停止这件事尽力就好 */
  });
}

/**
 * 发一句，边收边交给 `handlers`。**不抛错**：所有失败都翻成一句人话走 `onFailure`，
 * 调用方不必在每个地方再包一层 try/catch。
 */
export async function askTopic(input: AskInput, handlers: AskHandlers): Promise<void> {
  const body = await openStream(input, handlers);
  if (!body) return;
  await pump(body, makeSink(handlers));
}
