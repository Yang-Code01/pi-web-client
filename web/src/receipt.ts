/**
 * 自动评审修复轮的**机器回执**（D462 第 3 条，桥端 `parseVerdict` 的对面）。
 *
 * 回执本身必须原样留给桥解析，但它是给机器看的：一条回复如果整段都是
 * `{"verdicts":[…]}`，对话里就成了一坨原始 JSON。这里只做一件事 —— 把回复切成
 * 「人话小结 + 回执」两半，页面把小结照常排开、把回执折成一张卡。
 *
 * 判定要严：只认 `verdicts` / `items` / `findings` 或**顶层数组**里带已知 verdict 的对象
 * （口径与桥端 `verdictList` / `parseVerdict` 一致），普通回答里引用的 JSON 示例（配置、
 * 工具入参）不该被折走；只有路径、没有 verdict 的条目桥端会丢掉，这里也不收。
 *
 * verdict 归一化与取条目顺序直接引桥端那一份（`bridge/src/review-verdicts.ts`），
 * 别在这里再抄一张同义词表。
 */
import { normVerdict, receiptStarts, verdictFields, verdictList } from "../../bridge/src/review-verdicts.ts";
import type { VerdictKind } from "../../bridge/src/review-verdicts.ts";

export type ReceiptKind = VerdictKind;
export { normVerdict };

/**
 * 围栏行（行首 ` ``` ` / ` ```json `，允许行尾空白与 CRLF）。
 * 必须带行首锚点：桥端 `parseVerdict` 只认行首围栏，页面在这里放宽会让
 * 「小结 ```json」这种写法被折成卡、桥端却判成没回执。
 */
const FENCE_OPEN = /^[ \t]*```[^\n]*\r?\n?/gm;

interface FenceBlock {
  openStart: number;
  bodyStart: number;
  closeStart: number;
  closeEnd: number;
  closed: boolean;
}

/** 围栏按行配对：收尾的 ` ``` ` 不能当成下一块的开口。 */
function fenceBlocks(src: string): FenceBlock[] {
  const blocks: FenceBlock[] = [];
  let open: { at: number; bodyAt: number } | null = null;
  for (const m of src.matchAll(FENCE_OPEN)) {
    const at = m.index ?? 0;
    const end = at + m[0].length;
    if (!open) open = { at, bodyAt: end };
    else {
      blocks.push({ openStart: open.at, bodyStart: open.bodyAt, closeStart: at, closeEnd: end, closed: true });
      open = null;
    }
  }
  if (open) {
    blocks.push({ openStart: open.at, bodyStart: open.bodyAt, closeStart: src.length, closeEnd: src.length, closed: false });
  }
  return blocks;
}

export interface ReceiptItem {
  path: string;
  line: number;
  verdict: ReceiptKind | "";
  why: string;
}

export interface ReceiptView {
  /** 格式化后的回执 JSON，折叠卡里原样展示 */
  raw: string;
  items: ReceiptItem[];
  fixed: number;
  fp: number;
  wont: number;
  note: string;
}

export interface ReceiptSplit {
  /** 去掉回执后的正文（人话小结），已 trim；老会话里可能为空 */
  prose: string;
  receipt: ReceiptView;
}

/**
 * 把解析出来的 JSON 认成回执；不是回执形状就返回 `null`。
 *
 * 参数是自由文本里抠出来的 JSON：形状未知，只能逐层探；出口一律收口成 `ReceiptView`。
 */
export function asReceipt(raw: unknown): ReceiptView | null {
  if (!raw || typeof raw !== "object") return null;
  // verdictList 把顶层数组也当判定列表；模型只回一段 `[{path,verdict}]` 时别漏掉。
  const obj = Array.isArray(raw) ? {} : (raw as Record<string, unknown>);
  const items: ReceiptItem[] = [];
  for (const entry of verdictList<unknown>(raw)) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const { path, line, verdict, why } = verdictFields(row);
    // 与桥端 parseVerdict 同一条闸：没有可识别的 verdict 就不是判定（只有 path 的示例不算回执）
    if (!verdict) continue;
    items.push({ path, line, verdict, why });
  }
  if (!items.length) return null;
  // 计数走 VerdictKind 全集：词表新增一类时这里的 Record 少键会直接类型报错，不会静默漏计。
  const tally: Record<VerdictKind, number> = { fixed: 0, "false-positive": 0, wontfix: 0 };
  for (const it of items) if (it.verdict) tally[it.verdict] += 1;
  const counts = { fixed: tally.fixed, fp: tally["false-positive"], wont: tally.wontfix };
  return {
    raw: JSON.stringify(raw, null, 2),
    items,
    ...counts,
    note: String(obj.note ?? obj.summary ?? "").trim(),
  };
}

/**
 * 找最后一个「从顶层开始、到结尾才收拢」的 JSON 值起点。
 *
 * 从后往前数括号要设窗口，条目一多外层 `{[` 就落在窗口外；顺着扫一遍只记
 * 深度归零后重新开张的位置，O(n) 且不受条数影响。末尾还有没收拢的括号 /
 * 没闭合的字符串时返回 -1。
 *
 * 引号只在 JSON 内部（depth > 0）才当字符串边界：正文里一个落单的 `"` 会让
 * 「串到尾」的旧写法把整份回执当成字符串，反而折不回去。
 */
function lastTopLevelStart(src: string): number {
  let depth = 0;
  let inStr = false;
  let esc = false;
  let last = -1;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      // 正文里的引号不属于 JSON，别让它把后面的回执吞进字符串。
      if (depth > 0) inStr = true;
    } else if (ch === "{" || ch === "[") {
      // 正文里孤立地提一句 `{` / `[1`（引用代码片段）不该把后面整份回执算成嵌套：
      // 只有下一颗非空白字符像 JSON 值时才当开张。
      if (depth === 0 && !looksLikeJsonStart(src, i)) continue;
      if (depth === 0) last = i;
      depth += 1;
    } else if (ch === "}" || ch === "]") {
      // 正文里多一个收尾符不该把整条回复作废，只当它不属于 JSON。
      if (depth > 0) depth -= 1;
    }
  }
  return depth === 0 && !inStr ? last : -1;
}

/** 这个括号后面（跳过空白）像不像一个 JSON 值的开头。 */
function looksLikeJsonStart(src: string, i: number): boolean {
  let j = i + 1;
  while (j < src.length && /\s/.test(src[j] ?? "")) j += 1;
  const next = src[j] ?? "";
  if (src[i] === "{") return next === '"' || next === "}";
  return next === '"' || next === "{" || next === "[" || next === "]";
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
}

/**
 * 切开一条助手回复：回执前的正文照常渲染，回执折起来。
 *
 * 认两种写法：```json 围栏（提示词要求的形状），以及光秃秃贴在最后的一段 JSON
 * （模型没按格式写、但桥照样解析得到的老回复）。围栏优先从**最后**一个试 ——
 * 模型真按提示词写的话，回执就在末尾。
 */
export function receiptIn(text: string): ReceiptSplit | null {
  const src = String(text ?? "");
  if (!src.trim()) return null;

  // 围栏按行配对后从后往前试：只认延伸到回复结尾的那一块（正文中间的示例不折）。
  // 配对而不是「最后一个 ```」：后者在回执 why/note 引围栏时才会出错，测试在压边界。
  for (const b of fenceBlocks(src).slice().reverse()) {
    if (!b.closed || src.slice(b.closeEnd).trim()) continue;
    const receipt = asReceipt(tryParse(src.slice(b.bodyStart, b.closeStart)));
    if (!receipt) continue;
    return { prose: src.slice(0, b.openStart).trim(), receipt };
  }

  const trimmed = src.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const receipt = asReceipt(tryParse(trimmed));
    if (receipt) return { prose: "", receipt };
  }

  // 没有围栏：找最后一段从顶层开始、一直到结尾才收拢的 JSON（对象或裸数组）。
  const tail = trimmed;
  const start = lastTopLevelStart(tail);
  if (start > 0) {
    const receipt = asReceipt(tryParse(tail.slice(start)));
    // 整段就是一个 JSON 的情况上面已经处理过；这里要求前面真有小话。
    if (receipt) return { prose: tail.slice(0, start).trim(), receipt };
  }
  return null;
}

/**
 * 裸回执（没有围栏）从哪里开始。
 *
 * 只取最外层：`{"verdicts":[{"path":…` 里内层数组也会命中正则，但它的前一颗
 * 非空白字符是 `:`，跳过；跳过之后拿到的就是回执起点。
 */
function bareReceiptStart(src: string): number {
  return receiptStarts(src)[0] ?? -1;
}

/**
 * 从 start 到结尾是否还在一段 JSON 里（含只写到一半）。
 * 正文中间引一句 `{"verdicts": …}` 后面又接中文时返回 false —— 那段示例不该被藏起来。
 */
function jsonTailOnly(src: string, start: number): boolean {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i] ?? "";
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{" || ch === "[") {
      depth += 1;
      continue;
    }
    if (ch === "}" || ch === "]") {
      depth -= 1;
      if (depth < 0) return false;
      continue;
    }
    // JSON 字符串外只允许数字、空白、结构符号与 true/false/null 的字母；
    // 中文等裸字符说明 JSON 已经结束、后面又接了正文。
    if (/[\s0-9.,:+\-]/.test(ch) || "truefalsn".includes(ch)) continue;
    return false;
  }
  return true;
}

/**
 * 流式期间用：末尾的回执围栏还在一行行写出来时，只画它前面的小结。
 * `delta()` 是逐段追加的，不先藏起来的话，用户在「正在修」的整段时间里看到的
 * 正是这次要消掉的那坨原始 JSON；流式中途断开时它还会一直留在气泡里。
 * 只认「回执形状」的开头（`{"verdicts":` / `[{"path":` …），正文里举例的
 * 普通代码块照旧实时显示。
 */
export function streamingProse(text: string): string | null {
  const src = String(text ?? "");
  const looksReceipt = (body: string) =>
    /^\s*\{\s*"(verdicts|items|findings)"\s*:/.test(body) || /^\s*\[\s*\{\s*"path"\s*:/.test(body);
  // 与 receiptIn 同一口径：只认延伸到回复结尾的围栏。正文中间引一份已闭合的回执示例、
  // 后面继续写小结时，不能把后面的正文一直藏着。
  for (const b of fenceBlocks(src).slice().reverse()) {
    const body = src.slice(b.bodyStart, b.closed ? b.closeStart : src.length);
    if (!looksReceipt(body)) continue;
    if (b.closed && src.slice(b.closeEnd).trim()) continue;
    return src.slice(0, b.openStart).trimEnd();
  }
  // 没有（可用的）围栏：老写法的裸 JSON 贴在末尾也得先藏，receiptIn 最终会折它。
  const at = bareReceiptStart(src);
  if (at < 0 || !jsonTailOnly(src, at)) return null;
  return src.slice(0, at).trimEnd();
}
