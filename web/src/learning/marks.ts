/**
 * 荧光笔标记与页颜色（#870）的纯函数那一层。
 *
 * 标记锚在「纯文本里的字符偏移 + 原文」上（与追问链的点划线同一套理由）：字号 80~200%、三套主题、
 * 区域倍率都会让几何变，字符坐标不变。所以这里只做三件事 —— 定位、丢掉画不出来的、合并重叠。
 *
 * 画不出来的（偏移与原文都对不上，比如那一页被手工改过）**保留数据但不画**：
 * 用户标过的记号不该因为一次重排就被静默抹掉，他还能在下一次改回来时看见它。
 *
 *   node --experimental-strip-types web/tests/learning-marks-unit.mjs
 */
import { locateIn, mergeRanges, type Span } from "./anchor.ts";

/** 页颜色的档数（与 `bridge/src/learning/store.ts` 的 `TONE_COUNT`、`tokens.css` 的 `--tone-N` 一致）。 */
export const TONE_COUNT = 18;

/** 一条问答上最多画多少处（后端也有同一个上限：坏数据不该让一页长出几百个节点）。 */
const MARK_COUNT_MAX = 200;

/** 存储里那一条的形状（与桥端 `QaMark` 一致）。 */
export interface QaMark {
  start: number;
  end: number;
  text: string;
}

/** 页颜色 → CSS 类名（`tone-3`）；不是 0~17 的整数就是没有颜色。 */
export function toneClass(raw: unknown): string | null {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw >= TONE_COUNT) return null;
  return `tone-${raw}`;
}

/**
 * 把存储里的标记收成**能画的区间**（互不重叠、都在正文里）。
 *
 * 顺序与点划线一致：偏移优先，对不上按原文找一次；两样都不行就跳过它（数据留着，页面不画）。
 */
export function markSpans(plain: string, raw: unknown): Span[] {
  if (!Array.isArray(raw) || !plain) return [];
  const found: { id: string; start: number; end: number }[] = [];
  let index = 0;
  for (const item of raw) {
    if (found.length >= MARK_COUNT_MAX) break;
    index += 1;
    const mark = markOf(item);
    if (!mark) continue;
    const span = locateIn(plain, { qa: String(index), ...mark });
    if (!span) continue;
    found.push({ id: String(index), start: span.start, end: span.end });
  }
  return mergeRanges(found, plain.length).map((span) => ({ start: span.start, end: span.end }));
}

/** 一条标记把它收窄；形状不对返回 `null`（不是「用默认值凑一个」）。 */
function markOf(raw: unknown): QaMark | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const start = typeof value.start === "number" && Number.isFinite(value.start) ? Math.floor(value.start) : -1;
  const end = typeof value.end === "number" && Number.isFinite(value.end) ? Math.floor(value.end) : -1;
  const text = typeof value.text === "string" ? value.text : "";
  if (start < 0 || end <= start || !text.trim()) return null;
  return { start, end, text };
}

/**
 * 选中一段之后要存进磁盘的东西：偏移收在「真有字」的地方，原文取那一段。
 *
 * 与追问链的锚点是同一个口径（`anchor.ts` 的 `trimRange` / `anchorOf`），这里单独包一层是因为
 * 标记的形状就是 `{start,end,text}` —— 没有「出自哪条问答」，那条问答自己就是它所在的文件。
 */
export function markOfSelection(plain: string, start: number, end: number): QaMark | null {
  const from = Math.max(0, Math.min(plain.length, Math.floor(start)));
  const to = Math.max(from, Math.min(plain.length, Math.floor(end)));
  let left = from;
  let right = to;
  while (left < right && /\s/.test(plain[left])) left += 1;
  while (right > left && /\s/.test(plain[right - 1])) right -= 1;
  const text = plain.slice(left, right);
  if (!text.trim() || right <= left) return null;
  return { start: left, end: right, text };
}

/** 加一处标记：已经标过的就不重复加（同一段叠两遍只会让「取消」点一次没反应）。 */
export function addMark(existing: unknown, mark: QaMark): QaMark[] {
  const list = Array.isArray(existing) ? existing.filter((item): item is QaMark => markOf(item) !== null) : [];
  const overlaps = list.some((item) => mark.start < item.end && item.start < mark.end);
  return overlaps ? list : [...list, mark];
}

/** 去掉落在 `span` 上的那一处（点标记取消：点到的区间与它相交就删掉它）。 */
export function removeMark(existing: unknown, span: Span): QaMark[] {
  const list = Array.isArray(existing) ? existing.filter((item): item is QaMark => markOf(item) !== null) : [];
  return list.filter((item) => !(span.start < item.end && item.start < span.end));
}
