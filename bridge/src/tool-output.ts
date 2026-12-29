/** pi RPC 事件里的工具输出 → 页面要的文字。 */

/** 运行中的输出转给页面时的上限（字符）。 */
const PARTIAL_KEEP = 8_000;

export function rpcContentText(content: unknown): string {
  if (typeof content === "string") return content;
  // rpc events come in two shapes: a bare content array, or a ToolResult wrapping one. Extension
  // tools use the wrapped form, which used to render as an empty result in the transcript.
  const wrapped = (content as { content?: unknown } | null | undefined)?.content;
  const list: unknown[] | null = Array.isArray(content) ? content : Array.isArray(wrapped) ? wrapped : null;
  if (!list) return "";
  return (list as ({ type?: unknown; text?: unknown } | null)[])
    .map((c) => (c?.type === "text" ? String((c.text ?? "") as string) : c?.type === "image" ? "[图片]" : ""))
    .filter(Boolean)
    .join("\n");
}

/** 运行中的输出只留**末尾**：最新进度在后面，取开头的话页面会停在那儿不动（#1183）。 */
export function partialToolText(partialResult: unknown): string {
  return rpcContentText(partialResult).slice(-PARTIAL_KEEP);
}
