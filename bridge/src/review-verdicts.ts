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
export function verdictFields(raw: unknown): VerdictFields {
  const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const line = Number(row.line ?? row.startLine ?? row.start_line);
  return {
    path: String(row.path ?? row.file ?? "").trim(),
    line: Number.isFinite(line) ? line : 0,
    verdict: normVerdict(row.verdict ?? row.result ?? row.status),
    why: String(row.why ?? row.reason ?? row.note ?? "").trim(),
  };
}

/** 回执 JSON 的开头形状：`{"verdicts":` / `[{"path":` 等，外层嵌套的不算。 */export function receiptStarts(src: string): number[] {
  const re = /[{[]\s*"(?:verdicts|items|findings)"\s*:|\[\s*\{\s*"path"\s*:/g;
  const out: number[] = [];
  for (const m of src.matchAll(re)) {
    const at = m.index ?? -1;
    if (at < 0) continue;
    let p = at - 1;
    while (p >= 0 && /\s/.test(src[p] ?? "")) p -= 1;
    const prev = p >= 0 ? (src[p] ?? "") : "";
    if (prev === ":" || prev === "," || prev === "{" || prev === "[") continue;
    out.push(at);
  }
  return out;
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
    blocks.push({ openStart: open.at, bodyStart: open.bodyAt, closeStart: src.length, closeEnd: src.length, closed: false });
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
  if (Array.isArray(obj.verdicts) && obj.verdicts.length) return obj.verdicts as T[];
  if (Array.isArray(obj.items) && obj.items.length) return obj.items as T[];
  if (Array.isArray(obj.findings) && obj.findings.length) return obj.findings as T[];
  if (obj.verdicts && typeof obj.verdicts === "object") {
    // 空 `verdicts` 不能遮住后面的 items / findings（模型常把占位空数组一起写上）。
    const values = Object.values(obj.verdicts) as T[];
    if (values.length) return values;
  }
  return [];
}
