import { renderMarkdown, type MdOptions } from "../md.ts";
import { hasRichMarkup, sanitizeRich } from "../notes/rich.ts";
import { h } from "./dom.ts";

/**
 * 气泡里的文字（内网通）：净化过的富文本，或退化成 Markdown 的旧纯文本。
 *
 * 从 `main.ts` 搬出来的（D498 的行数棘轮）：混合消息的两种外观要按段画文字，普通气泡也走
 * 同一条路，放在 6000 行的 `main.ts` 里只会挡住新功能。
 */

/**
 * 净化过的富文本 → 一个容器（气泡、记录包预览共用）。
 *
 * 净化（`sanitizeRich`）+ 外链加固（`target` / `rel`）只写这一处：两处各抄一份的话，改净化规则
 * 或外链策略时漏掉一边，记录包正文与气泡正文就会表现不一致（评审 #854-12）。
 */
export function richContent(html: string, cls: string): HTMLElement {
  // 本文件不写 innerHTML（仓库规矩，见 `web/src/md.ts` 抬头）：DOMParser 解析完再挂节点。
  const doc = new DOMParser().parseFromString(`<body>${sanitizeRich(html)}</body>`, "text/html");
  const box = h("div", cls);
  box.append(...[...doc.body.childNodes].map((node) => document.importNode(node, true)));
  for (const a of box.querySelectorAll("a")) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  }
  return box;
}

/** 富文本气泡：净化过的 HTML 落到气泡里，span 只当载体（颜色 / 字号 / 底色不跟过来）。 */
export function richBubble(html: string): HTMLElement {
  const box = richContent(html, "");
  for (const span of [...box.querySelectorAll("span")]) span.replaceWith(...span.childNodes);
  for (const head of box.querySelectorAll("h1, h2, h3")) head.classList.add("bub-h");
  return box;
}

/** 混合消息里的一段文字：富文本与 Markdown 两条分支（跟普通气泡同一套）。 */
export function mixedTextNode(text: string, opts: MdOptions): HTMLElement {
  const node = h("div", "mixed-text");
  if (hasRichMarkup(text)) {
    node.classList.add("rich");
    node.append(richBubble(text));
  } else {
    node.classList.add("md");
    node.append(renderMarkdown(text, opts));
  }
  return node;
}
