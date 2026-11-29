/**
 * D472：思考阅读框里「一段流式正文怎么变成段落」这一件事，单独放这儿（不碰 DOM，好单测）。
 *
 * 模型的思考用空行分段。流式追加时只有**最后一段**还在长，前面那些已经定稿 —— 所以切成
 * `done`（定稿的段落）与 `tail`（还在长的最后一段），对话框每来一段新正文只重画 `tail`，
 * 前面的段落一个字节都不动（整段重画会让滚动位置和选区一起抖）。
 *
 * 「定稿」的判据是空行：`\n` + 若干空格 / 制表符 + `\n`（再多几个换行也算同一个分界）。
 *
 * **tail 一个字都不许改**（D472 复审第 5 / 8 条）：对话框是拿 `上一轮的 tail + 新到的 chunk`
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

/** 只清掉首尾的换行：段内换行是作者有意排的（短行对齐的片段、缩进），一个都不能动。 */
function trimNewlines(text: string): string {
  return text.replace(/^\n+|\n+$/g, "");
}

/** 整段正文 → 定稿段落 + 还在长的最后一段（原样）。 */
export function splitThinking(text: string): ThinkingSplit {
  const parts = text.split(PARA_BREAK);
  const tail = parts.pop() ?? "";
  const done = parts.map(trimNewlines).filter((part) => part.trim() !== "");
  return { done, tail };
}

/**
 * tail 用来显示的样子：首尾的换行不画。`pre-wrap` 里末尾那个换行会多占一行空行，
 * 而流式时正文本来就停在半行上 —— 显示的结尾不该比实际多出一行。
 */
export function visibleTail(tail: string): string {
  return trimNewlines(tail);
}

/** 一段正文里有没有可读的东西（纯空白 / 只有空行不算）。入口按钮据此决定点不点得开。 */
export function hasThinkingText(text: string): boolean {
  return text.trim() !== "";
}
