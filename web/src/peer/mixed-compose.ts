export interface ComposeAttachment {
  key: string;
  name: string;
  size: number;
  path?: string;
  blob?: Blob;
}

export type ComposePart = { kind: "text"; text: string } | ({ kind: "file" } & ComposeAttachment);

const VOID_TAGS = new Set(["br", "hr"]);
const TOKEN_OR_TAG = /\[\[peer-file:([^\]\s]+)\]\]|<\/?([a-z][a-z0-9]*)\b[^>]*>/gi;

/** 把富文本 HTML 中的附件 token 拆成保序消息段；没有 token 的旧草稿附件追加到末尾。 */
export function splitMixedComposeHtml(html: string, attachments: readonly ComposeAttachment[]): ComposePart[] {
  const byKey = new Map(attachments.map((item) => [item.key, item]));
  const sent = new Set<string>();
  const parts: ComposePart[] = [];
  const stack: { name: string; open: string }[] = [];
  let chunk = "";
  let last = 0;

  const closeTags = (): string =>
    stack
      .slice()
      .reverse()
      .map(({ name }) => `</${name}>`)
      .join("");
  const openTags = (): string => stack.map(({ open }) => open).join("");
  const flushText = (): void => {
    const text = chunk + closeTags();
    if (hasTextContent(text)) parts.push({ kind: "text", text });
    chunk = openTags();
  };

  TOKEN_OR_TAG.lastIndex = 0;
  for (let match = TOKEN_OR_TAG.exec(html); match; match = TOKEN_OR_TAG.exec(html)) {
    chunk += html.slice(last, match.index);
    last = match.index + match[0].length;

    const key = match[1];
    if (key !== undefined) {
      const attachment = byKey.get(key);
      if (!attachment) {
        chunk += match[0];
      } else if (!sent.has(key)) {
        flushText();
        sent.add(key);
        parts.push({ kind: "file", ...attachment });
      }
      continue;
    }

    const tag = match[2]?.toLowerCase();
    if (!tag) {
      chunk += match[0];
      continue;
    }
    chunk += match[0];
    if (match[0].startsWith("</")) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]?.name === tag) {
          stack.length = i;
          break;
        }
      }
    } else if (!VOID_TAGS.has(tag) && !match[0].endsWith("/>")) {
      stack.push({ name: tag, open: match[0] });
    }
  }
  chunk += html.slice(last);
  if (hasTextContent(chunk + closeTags())) parts.push({ kind: "text", text: chunk + closeTags() });

  for (const attachment of attachments) {
    if (sent.has(attachment.key)) continue;
    sent.add(attachment.key);
    parts.push({ kind: "file", ...attachment });
  }
  return parts;
}

function hasTextContent(html: string): boolean {
  const text = html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#0*160;|&#x0*a0;/gi, " ")
    .replace(/&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]+);/gi, "x");
  return text.trim().length > 0;
}

/** 一条混合消息里的片段（页面侧只用到 text 与 file 两种）。 */
export type ComposablePart = { kind: "text"; text: string } | { kind: "file"; fileId: string; file: { name: string } };

/**
 * `splitMixedComposeHtml` 的反向：把已经发出去的片段拼回输入框的 HTML。
 *
 * 编辑一条混合消息时用它预填编辑器 —— 附件落成 `[[peer-file:<key>]]` token，编辑器会把它们
 * 画成不可编辑的小胶囊；保存时再用 `splitMixedComposeHtml` 拆回片段，顺序与附件表天然对得上。
 *
 * `keyOf` 不是装饰：编辑器只把 `s1` / `s2` 这种**暂存 key** 画成胶囊（`RichEditor.setHtml` 的
 * token 正则），直接把消息 id（uuidv7）塞进去会在输入框里露出一串原始 token（评审 #847）。
 */
export function partsToComposeHtml(parts: readonly ComposablePart[], keyOf: (fileId: string) => string): string {
  return parts.map((part) => (part.kind === "text" ? part.text : `[[peer-file:${keyOf(part.fileId)}]]`)).join("");
}
