import { oneLine, type Item } from "./items.ts";

/** 一页历史多少条（#218：60 是手感值 —— 一屏上下能读到几轮，首帧又不会超过两百 KB）。 */
export const HISTORY_PAGE_SIZE = 60;

/** 轮次索引里一行文字的宽度：刻度带旁边只放得下一句短话（#242）。 */
const TURN_TEXT_MAX = 80;

/**
 * 整段会话的一轮（#242）：一条用户消息算一轮，`items` 里的用户条目按原顺序各占一条。
 * 一次提问（问答卡）也算一轮 —— 用户回答问题同样是「用户的输入」，但**一份问卷只占一条**，
 * 不管它问了几题。
 */
export interface HistoryTurn {
  /** 这一轮在条目流里的 id，与 `items` 里的 id 对得上。 */
  id: string;
  /** `user` = 一条用户消息；`ask` = 一次提问（一张问答卡）。 */
  kind: "user" | "ask";
  /** 折成一行、超过 `TURN_TEXT_MAX` 截断后的正文；图片只报张数，不占字。
   *  `ask` 是**第一题的 header（没有就题面）**，网页在前面补「问卷概况：」。 */
  text: string;
  images: number;
  /** 仅 `ask`：题目数 —— 网页据此决定补不补「等 N 题」。 */
  questions?: number;
}

/** `session` 帧里跟着 `items` 一起下发的元数据。 */
export interface SessionHistory {
  hasMore: boolean;
  total: number;
  /**
   * 会话文件大到 `loadEntries()` 丢了前面的条目 —— `items` 不是从第一句话开始的。
   * 界面据此在最上面说一句「只载入了最后一段」，免得看起来像「开头的话被删了」。
   * 可选：「新前端连老桥」时没有这个字段。
   */
  truncated?: boolean;
  /**
   * 整段会话的轮次索引（#242），不只是这一页的。声明成可选是为了「新前端连老桥」：
   * 老桥没有这个字段；桥上永远填，没有轮次就是 `[]`。
   */
  turns?: HistoryTurn[];
}

/** 提问工具的三种名字（与网页 `web/src/chat.ts` 的 `isAskTool` 对齐，旧会话也认）。 */
const ASK_TOOLS = new Set(["question", "questionnaire", "ask_user_question"]);

type Fields = Record<string, unknown>;

function asFields(value: unknown): Fields | null {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Fields) : null;
}

function asArray(value: unknown): unknown[] | null {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  return Array.isArray(v) ? v : null;
}

function firstText(values: unknown[]): string {
  for (const value of values) if (typeof value === "string" && value.trim()) return value.trim();
  return "";
}

/**
 * 一条问卷在轮次索引里的那一行：第一题的 header（没有就题面）+ 题目数。
 * 形状与网页的 `askQuestions` 一致：新工具是 `questions[]`，旧 `question` 是平铺的单个问题。
 */
function askSummary(args: unknown): { title: string; questions: number } {
  const a = asFields(args);
  // 空数组按「没给 questions」处理（与网页 `askQuestions` 一致），免得载入前后标题 / 题数对不上。
  const raw = asArray(a?.questions);
  const list = raw && raw.length ? raw : a && (a.question !== undefined || a.options !== undefined) ? [a] : [];
  const first = asFields(list[0]);
  return {
    title: firstText([first?.header, first?.question, first?.prompt, first?.label]),
    questions: list.length,
  };
}

/**
 * 整段会话的轮次索引：`items` 里的用户消息按原顺序每条一轮；夹在中间的提问（问答卡）也各占一条，
 * 一份问卷只有一条（它的多道题是同一个工具调用）。
 */
function turnIndex(items: Item[]): HistoryTurn[] {
  const turns: HistoryTurn[] = [];
  for (const item of items) {
    if (item.kind === "user") {
      turns.push({ id: item.id, kind: "user", text: oneLine(item.text, TURN_TEXT_MAX), images: item.images.length });
      continue;
    }
    if (item.kind === "tool" && ASK_TOOLS.has(item.name)) {
      const ask = askSummary(item.args);
      turns.push({
        id: item.id,
        kind: "ask",
        text: oneLine(ask.title, TURN_TEXT_MAX),
        images: 0,
        questions: ask.questions,
      });
    }
  }
  return turns;
}

export interface HistoryPage extends SessionHistory {
  items: Item[];
}

/** 一帧整页历史的正文（`items` / `session` 帧共用）。 */
export interface HistoryFrame {
  items: Item[];
  history: SessionHistory;
}

/** `history.before` 的响应体（协议见 #220）。 */
export interface HistorySlice {
  items: Item[];
  hasMore: boolean;
}

function pageSize(limit: number | undefined): number {
  const n = Math.floor(Number(limit));
  if (!Number.isFinite(n)) return HISTORY_PAGE_SIZE;
  return Math.min(HISTORY_PAGE_SIZE, Math.max(1, n));
}

/**
 * 页首尽量落在用户消息上：先看 `[末页起点, end)` 里**最早**的那条用户消息；
 * 窗口里没有，就往前找最近的一条（工具调用再密，这一页也带回它开头那句用户消息，
 * 界面上不会从半句工具输出开始）；一条用户消息都没有才按条数切。
 */
function pageStart(items: Item[], end: number, limit: number): number {
  const cut = Math.max(0, end - limit);
  for (let i = cut; i < end; i++) if (items[i].kind === "user") return i;
  for (let i = cut - 1; i >= 0; i--) if (items[i].kind === "user") return i;
  return cut;
}

/**
 * 末尾一页：打开 / 切换 / 新建会话时 `session` 帧带的就是它。
 */
export function tailPage(items: Item[], limit = HISTORY_PAGE_SIZE): HistoryPage {
  const start = pageStart(items, items.length, pageSize(limit));
  return { items: items.slice(start), hasMore: start > 0, total: items.length, turns: turnIndex(items) };
}

/**
 * 整页帧的正文。普通会话是末尾一页；`full` 是随手问 —— 它没有「载入更早」的入口
 * （spec #218 Out of Scope），超过一页也只能整段下发，否则前面的话会静默消失。
 */
export function itemsFrame(items: Item[], opts: { full?: boolean; truncated?: boolean } = {}): HistoryFrame {
  // 只在真丢了头部时才有这个字段：常见情形下帧的字节与以前一字节不差（UI 用例、快照都靠这个）。
  const cut = opts.truncated ? { truncated: true as const } : {};
  if (opts.full) return { items, history: { hasMore: false, total: items.length, ...cut, turns: turnIndex(items) } };
  const page = tailPage(items);
  return { items: page.items, history: { hasMore: page.hasMore, total: page.total, ...cut, turns: page.turns } };
}

/**
 * 游标 `before`（当前页第一条的 id）之前那一页。游标找不到（会话被截断 / 换了一条）
 * 就回空页 + `hasMore: false`，不报错 —— 那是协议约定的「没有更早的了」。
 */
export function pageBefore(items: Item[], before: string, limit = HISTORY_PAGE_SIZE): HistorySlice {
  const end = items.findIndex((it) => it.id === before);
  if (end < 0) return { items: [], hasMore: false };
  const start = pageStart(items, end, pageSize(limit));
  return { items: items.slice(start, end), hasMore: start > 0 };
}
