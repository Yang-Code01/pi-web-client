/**
 * D481：思考阅读框里「一段流式正文怎么变成段落」这一件事，单独放这儿（不碰 DOM，好单测）。
 *
 * 模型的思考用空行分段。流式追加时只有**最后一段**还在长，前面那些已经定稿 —— 所以切成
 * `done`（定稿的段落）与 `tail`（还在长的最后一段），对话框每来一段新正文只重画 `tail`，
 * 前面的段落一个字节都不动（整段重画会让滚动位置和选区一起抖）。
 *
 * 「定稿」的判据是空行：`\n` + 若干空格 / 制表符 + `\n`（再多几个换行也算同一个分界）。
 *
 * **tail 一个字都不许改**（D481 复审第 5 / 8 条）：对话框是拿 `上一轮的 tail + 新到的 chunk`
 * 再切一次的，流里的 chunk 边界可以落在一个换行的前后两侧 —— 这里要是把 tail 末尾的换行顺手清掉，
 * 分开到达的 `"\n"` + `"\n"` 就永远凑不成空行，两段会被拼成一段。要显示时再调 `visibleTail()`。
 */

export interface ThinkingSplit {
  /** 已经结束的段落（去掉了首尾换行，空的段落不出现）。 */
  done: string[];
  /**
   * 还在长的最后一段：**原样**（含首尾换行）。下一次追加要拿它拼上新的 chunk 再切，
   * 显示前过一次 `visibleTail()`。
   */
  tail: string;
}

/**
 * 段落分界：一个换行 + **一个或几个只有空白的行**（每行 `[ \t]*\n`）。
 *
 * 必须把整串空白行一起吃掉：`/\n[ \t]*\n+/` 只认「一个空行」，`"a\n \n  \n b"` 这种
 * 两个空白行连着的分界会在中间停住，剩下的 `"  \n"` 就被并进下一段，渲染成段首多一行。
 */
const PARA_BREAK = /\n(?:[ \t]*\n)+/;

/**
 * 一段正文用来显示的样子：开头残留的空白行、首尾的换行都不画，段内的换行与缩进一个都不动
 * （模型的思考常用短行对齐、缩进）。定稿段落与还在长的尾段用的是同一把尺子 ——
 * 分块追加出来的结果才会跟「一次给全文」长得一模一样。
 *
 * 开头的空白行是**分块**的产物：分界那一串空白行逐字到达时，先到空格、后到换行，
 * 一小段（`"  \n"`）会先落在待定的那一段里。
 */
export function visibleTail(text: string): string {
  const out = text
    .replace(/^(?:[ \t]*\n)+/, "") // 开头残留的空白行（分块产物）
    .replace(/\n[ \t]*$/, "") // 结尾那半行空白：空格先到、换行还没到（`"a\n  "`）
    .replace(/\n+$/, ""); // 结尾的换行
  return out.trim() === "" ? "" : out;
}

/**
 * 这段文字里有没有段落分界。给「分块追加」用：尾段里本来就没有分界（切完就吃掉了），
 * 新分界只可能由「尾段末尾那一串空白 + 新的这一块」拼出来，顺着这个函数只试那一小截。
 */
export function hasParagraphBreak(text: string): boolean {
  return PARA_BREAK.test(text);
}

/** 整段正文 → 定稿段落 + 还在长的最后一段（原样）。 */
export function splitThinking(text: string): ThinkingSplit {
  const parts = text.split(PARA_BREAK);
  const tail = parts.pop() ?? "";
  // 定稿段落与尾段用同一把尺子（`visibleTail`）：分块追加与整段切的结果必须一致。
  const done = parts.map(visibleTail).filter((part) => part.trim() !== "");
  return { done, tail };
}

/** 一段正文里有没有可读的东西（纯空白 / 只有空行不算）。入口按钮据此决定点不点得开。 */
export function hasThinkingText(text: string): boolean {
  return text.trim() !== "";
}
