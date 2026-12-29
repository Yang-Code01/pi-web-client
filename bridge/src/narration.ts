/**
 * Claude 新模型（opus-5.5 / sonnet-5.6 / fable-5.1）把工具调用之间写给用户的正文放进
 * `type: "thinking"` 的块里返回，只在签名（protobuf 的 base64）里标 `narration`，推理摘要标的是
 * `thinking`。pi-ai 按块类型原样落盘，网页主对话又不显示思考内容，这段话就整段不见了。
 *
 * 只改**怎么显示**，不改落盘的消息：下一轮请求必须把带签名的 thinking 块原样发回去。
 */
export interface ContentBlock {
  type?: unknown;
  text?: unknown;
  thinking?: unknown;
  thinkingSignature?: unknown;
}

export interface ToolCallBlock extends ContentBlock {
  type: "toolCall";
  id?: string;
  name?: string;
  arguments?: unknown;
}

export function isNarration(block: ContentBlock): boolean {
  if (block.type !== "thinking" || typeof block.thinkingSignature !== "string") return false;
  return Buffer.from(block.thinkingSignature, "base64").includes("narration");
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** 这块算给用户看的正文就返回它的文字，否则 `null`。 */
function proseOf(block: ContentBlock, narration: boolean): string | null {
  if (narration) return str(block.thinking);
  return block.type === "text" ? str(block.text) : null;
}

/** assistant 消息的内容拆成正文 / 思考 / 工具调用三份。 */
export function assistantParts(content: unknown): { text: string; thinking: string; calls: ToolCallBlock[] } {
  let text = "";
  let thinking = "";
  let afterNarration = false;
  const calls: ToolCallBlock[] = [];
  const blocks: unknown[] = Array.isArray(content) ? content : [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const c = block as ContentBlock;
    const narration = isNarration(c);
    const prose = proseOf(c, narration);
    if (prose !== null) {
      // 原生 text 块之间照旧直接相接；挨着 narration 的补一个空行，免得两段话粘成一段。
      if ((narration || afterNarration) && text && prose && !text.endsWith("\n\n")) text += "\n\n";
      text += prose;
      afterNarration = narration;
    } else if (c.type === "thinking") thinking += str(c.thinking);
    else if (c.type === "toolCall") calls.push(c as ToolCallBlock);
  }
  return { text, thinking, calls };
}
