import type { Entry } from "./history.ts";

/**
 * 会话行「最后说了什么 / 几条没读」，从一段历史尾巴里折出来。
 *
 * 从 `history.ts` 搬出来的（用户 2026-12-02 第 ② 条）：原来 `threads()` 把撤回当成又一行
 * 无关历史跳过 —— `isMessage()` 不认 `kind:"recall"`，于是被撤回的那条**本身**还算消息：
 *
 * - 会话行的预览照旧显示原文（撤回了却还看得见他说了什么）；
 * - 未读循环把它算进去（红点挂在头像上降不下来）；
 * - 「[紧急]」「[有人@我]」也照样亮着。
 *
 * 折法跟 `foldEntries()` 同一套：先扫一遍 recall 行拿到被撤回的 id，再跳过它们。最后一条
 * 自己就是被撤回的，也要留在列表原位（撤完把人从列表里挤下去更怪），换成带 `recalled` 的
 * 副本、原文抹掉 —— 页面 `preview()` 会说「撤回了一条消息」。
 *
 * 单独成一个没有类的模块，是为了能在 `node --test`（strip-only，不认构造器参数属性）下直接测。
 */
export interface TailSummary {
  /** 会话行预览要的那条；全被撤回时是带 `recalled: true` 的副本。 */
  last: (Entry & { recalled?: boolean }) | null;
  unread: number;
  /** 未读里有标「紧急」的消息：免打扰也照样提醒。 */
  urgent: boolean;
  /** 未读里有人 @ 我（或 @所有人）。 */
  mention: boolean;
}

export interface TailInput {
  /** 我是谁：自己发的不算未读。 */
  me: string;
  /** 我的昵称：判断未读里有没有 @ 我。 */
  meName?: string;
  /** 已读水位（D299）：比它早的都读过了。 */
  readAt?: number;
  readId?: string;
}

/**
 * 视图里要显示的**五种**「一条消息」：text / file / mixed / note / call。
 * 回执不占位，撤回也不单独占位（它把原气泡换掉）；群的系统灰条走 `kind:"sys"` 那条分支，
 * 不算消息 —— 未读与 @ 的判断都以这个清单为准。
 */
export function isMessage(entry: Entry): boolean {
  return (
    entry.kind === "text" ||
    entry.kind === "file" ||
    entry.kind === "mixed" ||
    entry.kind === "note" ||
    entry.kind === "call"
  );
}

export function summarizeTail(tail: readonly Entry[], input: TailInput): TailSummary {
  const recalled = new Set<string>();
  for (const entry of tail) if (entry.kind === "recall" && entry.ref) recalled.add(entry.ref);
  const alive = (entry: Entry): boolean => !recalled.has(entry.id);
  let last: (Entry & { recalled?: boolean }) | null = null;
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const entry = tail[i];
    if (!isMessage(entry)) continue;
    // 被撤回的那条留在原位（会话不搬家），但只留一句「撤回了一条消息」：正文与附件一起抹掉
    //（`text` 之外还有混合消息的 `parts`、记录包的 `note`、文件卡的 `file`，评审 #854-5）。
    last = alive(entry)
      ? entry
      : { ...entry, recalled: true, text: undefined, parts: undefined, note: undefined, file: undefined };
    break;
  }
  return { last, ...countUnread(tail, alive, input) };
}

/**
 * 未读那几项：对方发来的、在我水位之后的、没被撤回的消息。
 *
 * 文本与文件都算（D300 之后文件谁都能发，不计数就会出现「文件悄悄落在会话里、列表上一点
 * 动静都没有」）；回执与撤回记录不算 —— 撤回是把原消息从这两项里**摘掉**，不是再加一条。
 */
function countUnread(tail: readonly Entry[], alive: (entry: Entry) => boolean, input: TailInput) {
  let unread = 0;
  let urgent = false;
  let mention = false;
  const calls = new Set<string>();
  for (const entry of tail) {
    if (!isMessage(entry) || !alive(entry)) continue;
    if (entry.from.nodeId === input.me) continue;
    if (input.readAt !== undefined && !afterWatermark(entry, input.readAt, input.readId ?? "")) continue;
    // 同一通电话会追加多条状态（ringing/active/ended）；会话行只算一次未读。
    if (entry.kind === "call" && entry.call) {
      if (calls.has(entry.call.callId)) continue;
      calls.add(entry.call.callId);
    }
    unread += 1;
    if (entry.priority === "urgent") urgent = true;
    if (mentionsMe(entry, input.meName)) mention = true;
  }
  return { unread, urgent, mention };
}

/** 这条消息的正文里 @ 到我了吗（`@所有人` 也算；图片 / 文件卡没有正文）。 */
function mentionsMe(entry: Entry, name: string | undefined): boolean {
  if (entry.kind === "text") return mentioned(entry.text ?? "", name);
  if (entry.kind === "mixed")
    return entry.parts?.some((part) => part.kind === "text" && mentioned(part.text, name)) ?? false;
  return false;
}

/** 这段文字有没有 @ 到我（`@所有人` 也算）。正文可能是富文本 HTML，先剥标签。 */
export function mentioned(text: string, name: string | undefined): boolean {
  const plain = text.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ");
  if (plain.includes("@所有人")) return true;
  return Boolean(name) && plain.includes(`@${name}`);
}

/**
 * 一条消息在不在水位之后。
 *
 * 同毫秒没法靠时间区分（uuidv7 的随机位不保证顺序），用 id 字典序兜底：它只在本机一致，
 * 而水位本来也只在本机用 —— 不拿它跟对端对表。
 */
export function afterWatermark(entry: Pick<Entry, "at" | "id">, readAt: number, readId: string): boolean {
  if (entry.at !== readAt) return entry.at > readAt;
  return readId ? entry.id > readId : true;
}
