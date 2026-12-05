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

/** 名字后面接这些字符就不算「@ 到了这个名字」：`@张三丰` 不该把 `@张三` 染上。 */
const NAME_CONTINUES = /[\u3400-\u9fffA-Za-z0-9_]/;

/**
 * 气泡正文里给 `@所有人` 与「@到我」上色（D538）。
 *
 * 只改渲染，不改消息内容、也不碰 `peer/src/thread-tail.ts` 的 `mentioned()`：提醒语义仍由协议按
 * 纯文本判定，这里多染一点少染一点都不该影响「会不会提醒」。名字按长度倒序试，`@所有人` 先于
 * 短名字命中；代码块与链接里的 `@` 不动（`@param`、`@media` 这些不是人）。
 */
export function paintMentions(root: HTMLElement, names: string[]): void {
  // 传进来的名字带不带 @ 都行（i18n 里的「@所有人 / @everyone」自带 @）。
  const wanted = [...new Set(names.filter(Boolean).map((n) => n.replace(/^@/, "")))].sort(
    (a, b) => b.length - a.length,
  );
  if (!wanted.length) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (node.nodeType !== Node.TEXT_NODE) return NodeFilter.FILTER_REJECT;
      const text = node as Text;
      const parent = text.parentElement;
      if (!parent || parent.closest("pre, code, a")) return NodeFilter.FILTER_REJECT;
      return text.data.includes("@") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const hits: Text[] = [];
  while (walker.nextNode()) hits.push(walker.currentNode as Text);
  for (const node of hits) paintText(node, wanted);
}

function paintText(node: Text, names: string[]): void {
  const text = node.data;
  const frag = document.createDocumentFragment();
  let pos = 0;
  let painted = false;
  while (pos < text.length) {
    const at = text.indexOf("@", pos);
    if (at < 0) break;
    const name = names.find((n) => {
      if (!text.startsWith(n, at + 1)) return false;
      const next = text[at + 1 + n.length];
      return !next || !NAME_CONTINUES.test(next);
    });
    if (!name) {
      pos = at + 1;
      continue;
    }
    frag.append(text.slice(pos, at));
    const span = document.createElement("span");
    span.className = "at-hit";
    span.textContent = `@${name}`;
    frag.append(span);
    pos = at + 1 + name.length;
    painted = true;
  }
  if (!painted) return;
  frag.append(text.slice(pos));
  node.replaceWith(frag);
}
