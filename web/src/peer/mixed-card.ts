import { tr } from "../i18n/index.ts";
import { actBtn, h } from "./dom.ts";
import { ic } from "./icons.ts";
import { picKindOf } from "./pics.ts";

/**
 * 混合消息（一条里既有字又有图 / 文件）的两种外观（用户 2026-12-02 ④）。
 *
 * - `one`（默认）：整条画成**一张卡** —— 文字段、图片、文件行都在同一个边框里，用发丝线分节。
 *   改之前每一件各自带边框 / 间距，一条消息看着像好几条（用户报的就是这个）。
 * - `compact`：附件收成一行缩略图 + 「N 个附件」，点一下在原位展开。聊天记录最清爽。
 *
 * 两种都不改数据：片段顺序、点图看大图、文件卡的预览 / 下载 / 打开所在位置、失败重试都还在，
 * 只是外面套的壳不同。选择记在 localStorage（和 `peer.pinFold` 一样是本机偏好）。
 *
 * 为什么单独成模块：`main.ts` 已经顶到 D498 的行数预算，而且这里的「展开过哪几段」跟收发
 * 协议毫无关系。消息流每 2.5 秒整段重画，所以展开状态必须活在 DOM 外面。
 */

export interface CardFile {
  name: string;
  size: number;
  mime: string;
  w?: number;
  h?: number;
}

export type CardPart = { kind: "text"; text: string } | { kind: "file"; fileId: string; file: CardFile };
/** 这里只关心「片段列表」与「消息 id」（展开状态的键、失败重试要回传原消息）。 */
export interface CardMessage {
  id: string;
  parts?: CardPart[];
}

/** 页面把「怎么画文字 / 一张图或文件卡 / 失败重试」交进来，模块只管排版与开关。 */
export interface MixedCardHost<M extends CardMessage> {
  text(text: string): HTMLElement;
  media(message: M, fileId: string, file: CardFile, mine: boolean): HTMLElement;
  failed(messageId: string, fileId: string): boolean;
  retry(message: M, fileId: string): void;
}

export type CardView = "one" | "compact";

const KEY = "peer.cardView";

export function cardView(): CardView {
  try {
    return window.localStorage.getItem(KEY) === "compact" ? "compact" : "one";
  } catch {
    return "one";
  }
}

export function setCardView(view: CardView): void {
  try {
    window.localStorage.setItem(KEY, view);
  } catch {
    /* 隐身模式：这次点开的这一屏照样生效，只是重开就忘了 */
  }
}

/** 会话头部那颗切换按钮要的图标与提示（画由 `main.ts` 负责）。 */
export function cardViewToggle(): { icon: string; label: string } {
  return cardView() === "compact"
    ? { icon: "cards", label: tr("混合消息显示成摘要，点一下换成完整卡片") }
    : { icon: "rows", label: tr("混合消息显示成完整卡片，点一下换成摘要") };
}

/** 已经展开的附件段（键 = `消息 id:第几段`）。 */
const opened = new Set<string>();
/**
 * 上限按「插过的段」算，超出先淘汰最早插入的那条（`Set` 的迭代顺序就是插入顺序）。
 * 只加不删会跟着聊天记录一直长 —— 切会话 / 删消息之后这些键再没人用（评审 #854-2）。
 */
const MAX_OPENED = 200;

/** 超过上限就淘汰最早插入的那些（`Set` 的迭代顺序就是插入顺序）。 */
function trim(set: Set<string>): void {
  while (set.size > MAX_OPENED) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

function remember(key: string): void {
  opened.add(key);
  trim(opened);
}

/**
 * 「失败段自动摊开」只做一次：渲染路径每 2.5 秒跑一遍，每次都 remember 的话用户点「收起」
 * 下一帧就被弹开，收起失败段根本做不到（评审 #854-11）。用户自己展开 / 收回走 `opened`。
 */
const autoOpened = new Set<string>();

function autoOpen(key: string): void {
  if (autoOpened.has(key)) return;
  autoOpened.add(key);
  trim(autoOpened);
  remember(key);
}

type FilePart = Extract<CardPart, { kind: "file" }>;

export function mixedCardNode<M extends CardMessage>(message: M, mine: boolean, host: MixedCardHost<M>): HTMLElement {
  const compact = cardView() === "compact";
  const wrap = h("div", `mixed-parts ${compact ? "compact" : "one"}${mine ? " mine" : ""}`);
  let run: FilePart[] = [];
  let index = 0;
  // 连续的附件算一段：一体卡里逐件摆出来，摘要里收成一条（文字按原位置插在段之间）。
  const flush = (): void => {
    if (!run.length) return;
    const key = `${message.id}:${index}`;
    index += 1;
    if (compact) wrap.append(strip(run, key, message, mine, host));
    else for (const part of run) wrap.append(media(part, message, mine, host));
    run = [];
  };
  for (const part of message.parts ?? []) {
    if (part.kind === "text") {
      flush();
      wrap.append(host.text(part.text));
      continue;
    }
    run.push(part);
  }
  flush();
  return wrap;
}

function media<M extends CardMessage>(part: FilePart, message: M, mine: boolean, host: MixedCardHost<M>): HTMLElement {
  const item = h("div", "mixed-attachment");
  item.append(host.media(message, part.fileId, part.file, mine));
  // 自己发的附件传失败时，重试照旧挂在那一件下面（D499），不跟着外观变。
  if (mine && host.failed(message.id, part.fileId)) {
    item.append(actBtn(tr("重试附件"), () => host.retry(message, part.fileId)));
  }
  return item;
}

/** 摘要那一行：缩略图 + 「N 个附件」+ 展开 / 收起；展开后附件按原顺序列在下面。 */
function strip<M extends CardMessage>(
  run: FilePart[],
  key: string,
  message: M,
  mine: boolean,
  host: MixedCardHost<M>,
): HTMLElement {
  // 自己发的附件传失败时，这一段的「重试附件」挂在每一件下面（D499）。收起状态会把它藏掉，
  // 所以失败的段一进来就摊开，摘要行上也直接写清有几件没发出去（评审 #854-1）。
  const failures = mine ? run.filter((part) => host.failed(message.id, part.fileId)).length : 0;
  if (failures) autoOpen(key);
  const summary = h("div", "mixed-summary");
  // 键盘 / 读屏也要能展开（评审 #854-3）：div + click 的话 Tab 根本到不了这里。
  summary.setAttribute("role", "button");
  summary.tabIndex = 0;
  if (failures) summary.classList.add("failed");
  const thumbs = h("span", "thumbs");
  // 22×22 的格子只做「有几件、是图还是文件」的提示，不取字节：摘要视图本来是省地方 / 省流量
  // 的那一档，为了三个小方块把原图整份拉下来（一张几 MB）不值当（评审 #854-16）。
  // 真要看图：点开展开，附件列表里还是完整的图。
  for (const part of run.slice(0, 3)) {
    const pic = picKindOf(part.file);
    const tile = h("i", pic ? "image" : "doc");
    tile.append(ic(pic ? "image" : "file"));
    thumbs.append(tile);
  }
  if (run.length > 3) thumbs.append(h("i", "extra", `+${run.length - 3}`));
  const cap = h("span", "cap", summarizeRun(run));
  if (failures) cap.append(h("span", "bad", tr("{p1} 个发送失败", { p1: String(failures) })));
  const chev = h("span", "chev");
  summary.append(thumbs, cap, chev);
  const list = h("div", "mixed-run");
  for (const part of run) list.append(media(part, message, mine, host));
  const sync = (): void => {
    const open = opened.has(key);
    list.hidden = !open;
    chev.textContent = open ? tr("收起") : tr("展开");
    // 悬停提示得跟着状态走，不能箭头说「收起」、title 还说「展开」（评审 #854-15）。
    summary.title = open ? tr("点一下收起附件") : tr("点一下展开附件");
    summary.setAttribute("aria-expanded", String(open));
  };
  const toggle = (): void => {
    if (opened.has(key)) {
      opened.delete(key);
      // 用户亲手收起过：别让下一帧的「失败自动摊开」又把它弹回来。
      autoOpened.add(key);
    } else remember(key);
    sync();
  };
  sync();
  summary.addEventListener("click", toggle);
  summary.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    ev.preventDefault();
    toggle();
  });
  const group = h("div", "mixed-group");
  group.append(summary, list);
  return group;
}

/** 「3 个文件」/「2 张图片」/「5 个附件」：只有一种时说得具体点。 */
function summarizeRun(run: FilePart[]): string {
  const pics = run.filter((part) => picKindOf(part.file)).length;
  if (!pics) return tr("{p1} 个文件", { p1: String(run.length) });
  if (pics === run.length) return tr("{p1} 张图片", { p1: String(pics) });
  return tr("{p1} 个附件", { p1: String(run.length) });
}
