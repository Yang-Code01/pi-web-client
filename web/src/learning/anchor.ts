/**
 * 追问链的锚点（#868）：一段选文怎么落成「哪条回答的第几个字到第几个字」。
 *
 * 锚的是**字符区间**而不是像素（与 `PLAN-learning.md` §8.5 的荧光笔标记同一套理由）：字号 80%~200%、
 * 三套主题、区域倍率都会让几何变，字符坐标不变。
 *
 * 三个纯函数，不碰 DOM —— DOM 那一侧（把 Range 换成偏移、再把区间包成能点的下划线）在
 * `anchors-dom.ts`。这样切一刀是因为「偏移对不对」可以在这里单测，而「点上去有没有反应」
 * 必须去真页面量（`probes/learning-chain.mjs`）。
 */

/** 一条追问链从哪儿长出来：哪条问答的第几个字到第几个字，以及当时的原文。 */
export interface Anchor {
  qa: string;
  start: number;
  end: number;
  /** 选中的原文：偏移对不上时按它回退查找一次。 */
  text: string;
}

/** 定位结果：落在正文里的区间（不含 `qa`/`text`，调用方要的往往只是位置）。 */
export interface Span {
  start: number;
  end: number;
}

/**
 * 在目标纯文本里找这个锚点。
 *
 * 顺序照 §8.5 立的规矩：**偏移优先，原文兜底**。偏移对得上时它比原文可靠（同一个词出现两次，
 * 按原文找会锁定到第一处）；渲染改过之后偏移就失效了，那时按原文再找一次，比彻底丢掉这根下划线好。
 */
export function locateIn(text: string, anchor: Anchor): Span | null {
  const { start, end, text: quoted } = anchor;
  if (!quoted) return null;
  if (start >= 0 && end > start && end <= text.length && text.slice(start, end) === quoted) return { start, end };
  const at = text.indexOf(quoted);
  return at < 0 ? null : { start: at, end: at + quoted.length };
}

/** 一条要画下划线的区间：`ids` 是叠在这一段上的链（点下去开最早的那一条）。 */
export interface RangeSpan extends Span {
  id: string;
  ids: string[];
}

/**
 * 把若干锚点区间收成**互不重叠**的几段。
 *
 * 为什么要合并：两根下划线叠在一起时 CSS 不会叠出两根来（后写的把前一段字包进了自己的按钮里），
 * 点上去只会命中一个 —— 与其到运行时才发现「点不到那条链」，不如在这里就定好「先长出来的那条占这段」。
 * 首尾相接（`end === start`）不算重叠：那是两段相邻的字，各自能点。
 */
export function mergeRanges(entries: { id: string; start: number; end: number }[], length: number): RangeSpan[] {
  const sorted = entries
    .map((entry) => ({
      id: entry.id,
      start: Math.max(0, Math.min(length, Math.floor(entry.start))),
      end: Math.max(0, Math.min(length, Math.floor(entry.end))),
    }))
    .filter((entry) => entry.end > entry.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out: RangeSpan[] = [];
  for (const entry of sorted) {
    const last = out[out.length - 1];
    if (last && entry.start < last.end) {
      // 叠上了：并进前一段（前一段 id 保留 —— 它是先长出来的那一条）。
      last.end = Math.max(last.end, entry.end);
      if (!last.ids.includes(entry.id)) last.ids.push(entry.id);
      continue;
    }
    out.push({ id: entry.id, start: entry.start, end: entry.end, ids: [entry.id] });
  }
  return out;
}

/**
 * 把框选出来的区间收到「真有字的那些字」上：两端空白不算。
 *
 * 桥那边存的是 `trim()` 过的选文，页面这边量出来的偏移带着随手多带上的空格 / 换行；
 * 不在这里对齐一次，`locateIn` 的「偏移优先」永远对不上，只能一路走原文兜底（同一个词出现两次就错了）。
 */
export function trimRange(text: string, start: number, end: number): Span {
  const from = Math.max(0, Math.min(text.length, Math.floor(start)));
  const to = Math.max(from, Math.min(text.length, Math.floor(end)));
  let left = from;
  let right = to;
  while (left < right && /\s/.test(text[left])) left += 1;
  while (right > left && /\s/.test(text[right - 1])) right -= 1;
  return left === right ? { start: from, end: to } : { start: left, end: right };
}

/**
 * 从一段选区造一个锚点。原文对得上偏移就用偏移，对不上按原文重算一次；都没着落就是 `null`
 * （页面据此不画那根下划线 —— 但卡片仍然在，用户问过的内容不会因为定位失败而消失）。
 */
export function anchorOf(text: string, qa: string, start: number, end: number, quoted?: string): Anchor | null {
  const found = locateIn(text, { qa, start, end, text: quoted ?? text.slice(start, end) });
  if (!found || found.end <= found.start) return null;
  return { qa, start: found.start, end: found.end, text: text.slice(found.start, found.end) };
}
