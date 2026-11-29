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
 */

export type ReceiptKind = "fixed" | "false-positive" | "wontfix";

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

const KINDS: ReceiptKind[] = ["fixed", "false-positive", "wontfix"];

/**
 * 与桥端 `normVerdict`（`bridge/src/reviewauto.ts`）同一套宽松写法：
 * `false positive` / `false_positive` / `FP` 都算误报。这里只用于计数，解析仍以桥为准。
 */
export function normVerdict(raw: unknown): ReceiptKind | "" {
  const t = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (KINDS.includes(t as ReceiptKind)) return t as ReceiptKind;
  // i18n-ignore-start 这些是模型回执里可能写的**值**（与桥端 normVerdict 同名单），不是界面文案
  if (["fp", "falsepositive", "误报", "invalid", "no"].includes(t)) return "false-positive";
  if (["fix", "fixed", "修了", "已修", "done", "yes"].includes(t)) return "fixed";
  if (["skip", "wontfix", "won-t-fix", "wont-fix", "不改", "不值得改", "later"].includes(t)) return "wontfix";
  // i18n-ignore-end
  return "";
}

/**
 * 回执条目列表：`verdicts`（数组或 path→条目 的映射）优先，其次 `items` / `findings`。
 * 与桥端 `verdictList`（`bridge/src/reviewauto.ts`）取同一批键。
 */
function entriesOf(obj: Record<string, unknown>): unknown[] {
  const verdicts = obj.verdicts;
  if (Array.isArray(verdicts)) return verdicts;
  if (verdicts && typeof verdicts === "object") return Object.values(verdicts as Record<string, unknown>);
  if (Array.isArray(obj.items)) return obj.items;
  if (Array.isArray(obj.findings)) return obj.findings;
  return [];
}

/**
 * 把解析出来的 JSON 认成回执；不是回执形状就返回 `null`。
 *
 * 参数是自由文本里抠出来的 JSON：形状未知，只能逐层探；出口一律收口成 `ReceiptView`。
 */
export function asReceipt(raw: unknown): ReceiptView | null {
  if (!raw || typeof raw !== "object") return null;
  // 桥端 verdictList 把顶层数组也当判定列表；模型只回一段 `[{path,verdict}]` 时别漏掉。
  const obj = Array.isArray(raw) ? {} : (raw as Record<string, unknown>);
  const items: ReceiptItem[] = [];
  for (const entry of Array.isArray(raw) ? raw : entriesOf(obj)) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const verdict = normVerdict(row.verdict ?? row.result ?? row.status);
    // 与桥端 parseVerdict 同一条闸：没有可识别的 verdict 就不是判定（只有 path 的示例不算回执）
    if (!verdict) continue;
    const path = typeof row.path === "string" ? row.path.trim() : "";
    const line = Number(row.line);
    items.push({
      path,
      line: Number.isFinite(line) ? line : 0,
      verdict,
      why: String(row.why ?? row.reason ?? "").trim(),
    });
  }
  if (!items.length) return null;
  const counts = { fixed: 0, fp: 0, wont: 0 };
  for (const it of items) {
    if (it.verdict === "fixed") counts.fixed += 1;
    else if (it.verdict === "false-positive") counts.fp += 1;
    else if (it.verdict === "wontfix") counts.wont += 1;
  }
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
      if (depth === 0) last = i;
      depth += 1;
    } else if (ch === "}" || ch === "]") {
      // 正文里多一个收尾符不该把整条回复作废，只当它不属于 JSON。
      if (depth > 0) depth -= 1;
    }
  }
  return depth === 0 && !inStr ? last : -1;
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

  const fences: { start: number; end: number; body: string }[] = [];
  const fence = /```[ \t]*(?:json|JSON)?[ \t]*\n([\s\S]*?)```/g;
  let hit: RegExpExecArray | null;
  while ((hit = fence.exec(src))) fences.push({ start: hit.index, end: hit.index + hit[0].length, body: hit[1] });
  for (let i = fences.length - 1; i >= 0; i -= 1) {
    const f = fences[i];
    // 回执必须落在回复末尾：正文中间的 ```json 多半是在举例 / 解释回执格式，
    // 摘掉它会把正文拆断、还多出一张看起来像真判定的卡。
    if (src.slice(f.end).trim()) continue;
    const receipt = asReceipt(tryParse(f.body));
    if (!receipt) continue;
    return { prose: (src.slice(0, f.start) + src.slice(f.end)).trim(), receipt };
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
