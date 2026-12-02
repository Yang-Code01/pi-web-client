/**
 * 回执判定的归一化与取条目口径：桥端解析（`reviewauto.ts`）与页面折叠卡
 * （`web/src/receipt.ts`）共用这一份，别再各写一遍同义词表。
 *
 * 纯函数、零依赖：网页 bundle 也直接引这个文件。
 */

export type VerdictKind = "fixed" | "false-positive" | "wontfix";

export const VERDICT_KINDS: VerdictKind[] = ["fixed", "false-positive", "wontfix"];

/**
 * 宽松写法归一：`false positive` / `false_positive` / `FP` 都算误报。
 * 只服务于计数与解析，认不出来返回空串。
 */
export function normVerdict(raw: unknown): VerdictKind | "" {
  const t = String(raw ?? "")
    .trim()
    .toLowerCase()
    // 否定式常写成 `won't fix` / `won’t fix`：先去掉撇号，再统一空白与下划线
    .replace(/['’]/g, "")
    .replace(/[\s_]+/g, "-");
  if (VERDICT_KINDS.includes(t as VerdictKind)) return t as VerdictKind;
  // i18n-ignore-start 这些是模型回执里可能写的**值**，不是界面文案
  if (["fp", "falsepositive", "误报", "invalid", "no"].includes(t)) return "false-positive";
  if (["fix", "修了", "已修", "done", "yes"].includes(t)) return "fixed";
  if (["skip", "won-t-fix", "wont-fix", "不改", "不值得改", "later"].includes(t)) return "wontfix";
  // i18n-ignore-end
  return "";
}

export interface VerdictFields {
  path: string;
  line: number;
  verdict: VerdictKind | "";
  why: string;
}

/**
 * 从一条判定里取字段，别名口径只写这一份：桥端签收与页面折叠卡必须看到同一个位置。
 * 认不出来 verdict 时返回空串，由调用方决定收不收。
 */
/** 判定列表可能挂在这些键上；页面流式判据也引这份，别各写一张表。 */
export const LIST_KEYS: readonly string[] = ["verdicts", "items", "findings"];
/** 判定字段的别名口径：`verdictFields` 与页面流式判据共用。 */
export const PATH_KEYS: readonly string[] = ["path", "file"];
export const LINE_KEYS: readonly string[] = ["line", "startLine", "start_line"];
export const VERDICT_KEYS: readonly string[] = ["verdict", "result", "status"];
export const WHY_KEYS: readonly string[] = ["why", "reason", "note"];

function pick(row: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const k of keys) if (row[k] !== undefined && row[k] !== null) return row[k];
  return undefined;
}

export function verdictFields(raw: unknown): VerdictFields {
  const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const line = Number(pick(row, LINE_KEYS));
  return {
    path: String(pick(row, PATH_KEYS) ?? "").trim(),
    line: Number.isFinite(line) ? line : 0,
    verdict: normVerdict(pick(row, VERDICT_KEYS)),
    why: String(pick(row, WHY_KEYS) ?? "").trim(),
  };
}

/** 这个括号后面（跳过空白）像不像一个 JSON 值的开头。 */
export function looksLikeJsonStart(src: string, i: number): boolean {
  let j = i + 1;
  while (j < src.length && /\s/.test(src[j] ?? "")) j += 1;
  const next = src[j] ?? "";
  if (src[i] === "{") return next === '"' || next === "}";
  return next === '"' || next === "{" || next === "[" || next === "]";
}

export interface JsonRange {
  start: number;
  end: number;
}

interface JsonScan {
  /** 已经配平收口的顶层 JSON，按出现顺序 */
  ranges: JsonRange[];
  /** 最后一个在顶层开张的 JSON 起点（可能还没写完，流式要靠它） */
  last: number;
}

function scanJson(src: string): JsonScan {
  const ranges: JsonRange[] = [];
  let last = -1;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let start = -1;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i] ?? "";
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      // 正文里的引号不属于 JSON，别让它把后面的回执吞进字符串。
      if (depth > 0) inStr = true;
      continue;
    }
    if (ch === "{" || ch === "[") {
      if (depth === 0) {
        if (!looksLikeJsonStart(src, i)) continue;
        start = i;
        last = i;
      }
      depth += 1;
    } else if (ch === "}" || ch === "]") {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0 && start >= 0) {
        ranges.push({ start, end: i + 1 });
        start = -1;
      }
    }
  }
  // 末尾半截 JSON 不影响前面已经收口的：那些才是能解析的值。
  return { ranges, last };
}

/**
 * 一遍扫出所有顶层 JSON 值的位置（O(n)）：桥端签收与页面折卡共用，
 * 别为每个括号都往后扫一遍；正文里孤立地提一句 `{` / `[1` 不算开张。
 */
export function topLevelJsonRanges(src: string): JsonRange[] {
  return scanJson(src).ranges;
}

/**
 * 最后一个顶层 JSON 的起点，**没写完也算**（流式中途要靠它藏原始 JSON）。
 * 取最后一个而不是第一个：正文里先贴一份示例、真正的回执在后，别藏错地方。
 */
export function lastTopLevelJsonStart(src: string): number {
  return scanJson(src).last;
}

/**
 * 围栏块。桥端签收与页面折叠必须用同一份配对：都只认行首围栏，
 * 收尾的 ` ``` ` 不能当成下一块的开口。
 */
export interface FenceBlock {
  openStart: number;
  bodyStart: number;
  closeStart: number;
  closeEnd: number;
  closed: boolean;
}

const FENCE_LINE = /^[ \t]*```[^\n]*\r?\n?/gm;

export function fenceBlocks(src: string): FenceBlock[] {
  const blocks: FenceBlock[] = [];
  let open: { at: number; bodyAt: number } | null = null;
  for (const m of src.matchAll(FENCE_LINE)) {
    const at = m.index ?? 0;
    const end = at + m[0].length;
    if (!open) open = { at, bodyAt: end };
    else {
      blocks.push({ openStart: open.at, bodyStart: open.bodyAt, closeStart: at, closeEnd: end, closed: true });
      open = null;
    }
  }
  if (open) {
    blocks.push({
      openStart: open.at,
      bodyStart: open.bodyAt,
      closeStart: src.length,
      closeEnd: src.length,
      closed: false,
    });
  }
  return blocks;
}

/**
 * 从一条 JSON 里挑出判定列表（容忍模型少写一层、或者键名变体）。
 *
 * 优先级固定为：顶层数组 > `verdicts` 数组 > `items` > `findings` > `verdicts` 对象映射。
 * 桥端解析与页面计数都走这里，谁也别再自己排一遍。
 */
export function verdictList<T = unknown>(raw: unknown): T[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw as T[];
  const obj = raw as Record<string, unknown>;
  // 空 `verdicts` 不能遮住后面的 items / findings（模型常把占位空数组一起写上）。
  for (const key of LIST_KEYS) {
    const v = obj[key];
    if (Array.isArray(v) && v.length) return v as T[];
  }
  for (const key of LIST_KEYS) {
    const v = obj[key];
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const values = Object.values(v) as T[];
      if (values.length) return values;
    }
  }
  return [];
}
