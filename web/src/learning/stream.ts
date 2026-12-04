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

/** 把「目前为止收到的全部文本」切成块。 */
export function scanStream(text: string): ScanResult {
  const done: Block[] = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
      continue;
    }
    if (ch !== "}" || depth === 0) continue;
    depth -= 1;
    if (depth > 0) continue;
    const slice = text.slice(start, i + 1);
    start = -1;
    try {
      done.push(JSON.parse(slice) as Block);
    } catch {
      // 坏一行就丢掉它：模型偶尔少个引号，不该把整条回答带崩。
    }
  }

  const tail = start >= 0 ? text.slice(start) : "";
  return { done, live: tail ? repair(tail) : null };
}
