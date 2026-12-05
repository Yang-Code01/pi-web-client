/**
 * 流式切块（#866）：模型一行一个 JSON 对象地吐，页面要边收边画。
 *
 * 输入是「目前为止收到的全部文本」（不是增量），输出两样东西：
 * - `done`：已经写完、解析成功的块，按出现顺序；
 * - `live`：末尾那个还没写完的块，补全后能解析就给（标着「这是半截的」，画不出来时静默等待），
 *   补不上就是 `null`。
 *
 * 为什么整段重扫而不是吃增量：模型偶尔会吐坏一行，而「从这段文本里能拿出哪些块」是个纯函数，
 * 纯函数才能把「切块」与「画块」分开测。一段几百行、几十 KB 重扫一遍是微秒级的事。
 *
 * 括号与引号的状态机是自己写的，不是正则：字符串里的 `}`、`\"` 都常见（图上写着 JSON 片段）。
 */
/** 一块回答：模型一行一个 JSON 对象，所以顶层永远是对象。 */
export type Block = Record<string, unknown>;

export interface ScanResult {
  /** 解析成功、写完的块。 */
  done: Block[];
  /** 末尾那半个块（补全可解析时才有）。 */
  live: Block | null;
}

/** 字符串外的最后一个逗号在哪儿；没有就是 -1。 */
function lastSafeComma(body: string): number {
  let inString = false;
  let escape = false;
  let at = -1;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === ",") at = i;
  }
  return at;
}

/**
 * 给一个没写完的对象补上引号与括号。补不上（结构已经坏了）返回 `null`。
 *
 * 尾巴上是 `:` 或 `,` 时先去掉它 —— 那说明这个键 / 这一项还没写，收紧了反而是合法的。
 */
function closeJson(body: string): string | null {
  let inString = false;
  let escape = false;
  const stack: string[] = [];
  for (const ch of body) {
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") {
      if (stack.pop() !== ch) return null; // 括号对不上：这段已经坏了，别修
    }
  }
  let out = body.trimEnd();
  if (inString) out += '"';
  // 去掉后可能又露出一个 `:`（`"a":1,` → `"a":1`），所以去掉两遍够用；再多就是结构坏了。
  out = out.replace(/[,:]\s*$/, "").replace(/[,:]\s*$/, "");
  while (stack.length) out += stack.pop();
  return out;
}

/** 尽量把没写完的对象补齐；补不成就退到上一个逗号再来一次。 */
function repair(tail: string): Block | null {
  let body = tail;
  for (let attempt = 0; attempt < 8 && body; attempt += 1) {
    const closed = closeJson(body);
    if (closed) {
      try {
        return JSON.parse(closed) as Block;
      } catch {
        /* 再退一格 */
      }
    }
    const cut = lastSafeComma(body);
    if (cut < 0) return null;
    body = body.slice(0, cut);
  }
  return null;
}

/** 空白：`{` 之后等第一个有效字符时用。 */
const SPACE = new Set([" ", "\n", "\r", "\t"]);

/** 扫到一半的状态。拆成几个小函数共用，免得一个循环里塞满分支（圈复杂度）。 */
interface Scan {
  done: Block[];
  /** 当前候选对象的起点（`{` 的下标）；-1 = 没有候选。 */
  start: number;
  depth: number;
  inString: boolean;
  escape: boolean;
  /** 刚吃掉一个 `{`，还没看见这个对象的第一个有效字符。 */
  opened: boolean;
}

/** 字符串里的字符：只关心转义与收尾引号。被吃掉返回 true。 */
function scanString(s: Scan, ch: string): boolean {
  if (!s.inString) return false;
  if (s.escape) s.escape = false;
  else if (ch === "\\") s.escape = true;
  else if (ch === '"') s.inString = false;
  return true;
}

/**
 * `{` 之后等第一个有效字符。吃掉返回 true；返回 false 表示这个字符还要交给后面的规则（引号）。
 *
 * JSON 对象的第一个字符一定是键名的引号（缩进写也一样，空白已经跳过了）。不是就当这个 `{`
 * 是正文里的（「看这段 {abc」）：丢掉它继续扫 —— 留着的话它的深度永远回不到 0，后面每一个块
 * 都会被当成它的内容，整条回答就只剩一段裸文本。
 */
function scanOpened(s: Scan, ch: string): boolean {
  if (!s.opened) return false;
  if (SPACE.has(ch)) return true;
  s.opened = false;
  if (ch === '"') return false;
  s.start = -1;
  s.depth = 0;
  return true;
}

/** 一个候选对象收尾了：切片、解析、入袋。坏的就丢掉（模型偶尔少个引号）。 */
function takeCandidate(s: Scan, text: string, end: number): void {
  const slice = text.slice(s.start, end + 1);
  s.start = -1;
  try {
    s.done.push(JSON.parse(slice) as Block);
  } catch {
    /* 坏一行就丢掉它：不该把整条回答带崩。 */
  }
}

/** 把「目前为止收到的全部文本」切成块。 */
export function scanStream(text: string): ScanResult {
  const s: Scan = { done: [], start: -1, depth: 0, inString: false, escape: false, opened: false };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (scanString(s, ch) || scanOpened(s, ch)) continue;
    if (ch === '"') s.inString = true;
    else if (ch === "{") {
      if (s.depth === 0) {
        s.start = i;
        // 只有最外层候选对象的 `{` 才等「第一个字符是引号」：嵌套的空对象（`"items":[{}]`）
        // 也置 opened 的话，紧跟着的 `}` 会被当成「这不是 JSON」把外层候选整块作废。
        s.opened = true;
      }
      s.depth += 1;
    } else if (ch === "}" && s.depth > 0) {
      s.depth -= 1;
      if (s.depth === 0) takeCandidate(s, text, i);
    }
  }
  const tail = s.start >= 0 ? text.slice(s.start) : "";
  return { done: s.done, live: tail ? repair(tail) : null };
}
