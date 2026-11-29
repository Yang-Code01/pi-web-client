/**
 * D472：思考阅读框里「一段流式正文怎么变成段落」这一件事，单独放这儿（不碰 DOM，好单测）。
 *
 * 模型的思考用空行分段。流式追加时只有**最后一段**还在长，前面那些已经定稿 —— 所以切成
 * `done`（定稿的段落）与 `tail`（还在长的最后一段），对话框每来一段新正文只重画 `tail`，
 * 前面的段落一个字节都不动（整段重画会让滚动位置和选区一起抖）。
 *
 * 「定稿」的判据是空行：`\n` + 若干空格 / 制表符 + `\n`（再多几个换行也算同一个分界）。
 */

export interface ThinkingSplit {
  /** 已经结束的段落（去掉了首尾换行，空的段落不出现）。 */
  done: string[];
  /** 还在长的最后一段：下一次追加会接在它后面。 */
  tail: string;
}

/** 段落之间允许夹空格 / 制表符；三个以上的换行是同一个分界，不额外多出空段。 */
const PARA_BREAK = /\n[ \t]*\n+/;

/** 只清掉首尾的换行：段内换行是作者有意排的（短行对齐的片段、缩进），一个都不能动。 */
function trimNewlines(text: string): string {
  return text.replace(/^\n+|\n+$/g, "");
}

/** 整段正文 → 定稿段落 + 还在长的最后一段。 */
export function splitThinking(text: string): ThinkingSplit {
  const parts = text.split(PARA_BREAK);
  const tail = trimNewlines(parts.pop() ?? "");
  const done = parts.map(trimNewlines).filter((part) => part.trim() !== "");
  return { done, tail };
}

/** 一段正文里有没有可读的东西（纯空白 / 只有空行不算）。入口按钮据此决定点不点得开。 */
export function hasThinkingText(text: string): boolean {
  return text.trim() !== "";
}
