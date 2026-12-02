/**
 * 富文本复制：把渲染好的代码块 / 表格 / 整条消息变成「贴到任何别的地方还长得一样」的剪贴板载荷。
 *
 * 为什么不是直接让浏览器复制选区：高亮的颜色全在 `styles.css` 的 `.hl .hljs-*` 里，离开本页面
 * 就没了；软折行、角标、行号也会跟着一起被拖进去。这里的做法是**从源码取文本、从计算样式取颜色**，
 * 自己拼一份自带内联样式的 HTML，再配一份能直接贴进终端的纯文本。
 *
 * 这一半是纯字符串规则（node 单测能跑，见 `web/tests/richcopy-unit.mjs`）；DOM 那一半在下面，
 * 只在浏览器里被调用（`web/tests/richcopy-browser.mjs`）。两半拆开是为了让最容易出错的空白 / 转义
 * 规则有一条 CI 闸。
 *
 * 决策见 `docs/DECISIONS.md` 的 D500。
 */

/** 一次复制交给剪贴板的两份载荷：`text/html` 管「看起来一样」，`text/plain` 管「拿到手里能用」。 */
export interface RichClip {
  html: string;
  text: string;
}

/** agent 的输出永远是文本，不当标记解：五个字符全转。 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 制表符按 4 空格算 —— 粘贴目标里没有「你自己设的 tab size」这回事。 */
const TAB = "    ";

const MONO = "Consolas,Menlo,'Courier New',monospace";
const LINE_STYLE = `font-family:${MONO};font-size:12px;line-height:1.5;white-space:pre`;

/** 攒到一段连续空格该吐成什么：行首全 `&nbsp;`；行内留第一个普通空格当折行点。 */
function emitSpaces(count: number, started: boolean): string {
  const plain = started ? 1 : 0;
  return " ".repeat(plain) + "&nbsp;".repeat(count - plain);
}

/** 一段文本 → 转义 + 空白处理。`started` 是「这一行前面已经有可见字符了吗」。 */
function spaceify(text: string, started: boolean): string {
  let out = "";
  let pending = 0;
  let began = started;
  for (const ch of text.replace(/\t/g, TAB)) {
    if (ch === " ") {
      pending += 1;
      continue;
    }
    if (pending) {
      out += emitSpaces(pending, began);
      pending = 0;
    }
    out += escapeHtml(ch);
    began = true;
  }
  if (pending) out += emitSpaces(pending, began);
  return out;
}

/**
 * 一行源码 → 能进富文本编辑器的一行 HTML 文本。
 *
 * 富文本目标（Word / 飞书 / 微信 / 石墨）不吃 `white-space: pre` 里的普通空白，所以行首缩进必须
 * 变成 `&nbsp;`；但行内**全部**转掉的话这一行就再也没有折行点了（长命令在 Word 里会直接溢出页面），
 * 所以行内连续空格只留第一个当普通空格。
 */
export function indentLine(raw: string): string {
  return spaceify(raw, false);
}

/** 表格单元格 → TSV 的一个字段：制表符与换行会把一行拆成好几行，压成空格。 */
export function tsvCell(text: string): string {
  return text.replace(/[\t\r\n]+/g, " ");
}

/**
 * 一块源码 → markdown 围栏（角标右键的「复制本块的 Markdown」）。
 *
 * 围栏长度按内容里最长的反引号串走（代码块里本来就有 ``` 时不会被自己的围栏截断）。
 */
export function fenceMarkdown(text: string, lang = ""): string {
  const body = text.replace(/\n+$/, "");
  const longest = Math.max(0, ...(body.match(/`{3,}/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${body}\n${fence}`;
}

// --- DOM 那一半：只在浏览器里跑 -------------------------------------------------------------------

/** 一条带颜色的文本片段。高亮器的 span 就是靠它变成内联 `color:`。 */
interface Run {
  text: string;
  color: string;
}

/** 取一条计算样式；节点已分离或环境没有样式引擎时退回空串。 */
function css(el: Element, prop: string): string {
  try {
    return getComputedStyle(el).getPropertyValue(prop).trim();
  } catch {
    return "";
  }
}

/**
 * 取一个**可见**颜色。计算值里「没色」不是空串：透明的底色算成 `rgba(0, 0, 0, 0)`，
 * 直接 `|| 兜底` 永远不会触发（表头按透明底贴出去就是没底）。
 */
function colorOr(el: Element, prop: string, fallback: string): string {
  const value = css(el, prop);
  if (!value || value === "transparent" || /^rgba\([^)]*,\s*0(\.0+)?\)$/.test(value)) return fallback;
  return value;
}

/** 把一个节点的子树压平成「文本片段 + 它当时的颜色」。嵌套 span 取最里层的颜色。 */
function runsOf(node: Node, color: string, out: Run[]): void {
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      out.push({ text: child.nodeValue ?? "", color });
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      runsOf(child, css(child as HTMLElement, "color") || color, out);
    }
  }
}

/** 按换行把片段切成行 —— 行数必须与 `textContent` 的换行数完全一致。 */
function splitLines(runs: Run[]): Run[][] {
  const lines: Run[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    parts.forEach((part, k) => {
      if (k > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, color: run.color });
    });
  }
  return lines;
}

/** 一行 → `<div style="…">`。行首缩进靠 `spaceify` 的 `started` 状态跨 span 延续。 */
function lineHtml(runs: Run[]): string {
  let started = false;
  let pad = "";
  let body = "";
  for (const run of runs) {
    let text = run.text.replace(/\t/g, TAB);
    if (!started) {
      const lead = /^ */.exec(text)?.[0].length ?? 0;
      if (lead) {
        // 行首缩进提到 span 外面：视觉一样，但拷出来的 HTML 干净一截（也省 `&nbsp;` 被涂色）。
        pad += "&nbsp;".repeat(lead);
        text = text.slice(lead);
      }
      if (!text) continue;
      started = true;
    }
    const html = spaceify(text, true);
    body += run.color ? `<span style="color:${run.color}">${html}</span>` : html;
  }
  return `<div style="${LINE_STYLE}">${pad + body || "<br>"}</div>`;
}

/** 代码块的外壳：底色 / 描边 / 圆角 / 内距全内联，贴到别处还是一块代码而不是一堆字。 */
function codeShell(pre: HTMLElement, inner: string): string {
  // 兜底用浅色：读不到计算样式（节点已分离）时，文档的白底上不要突然冒出一块深色。
  const bg = colorOr(pre, "background-color", "rgb(246, 246, 248)");
  const line = colorOr(pre, "border-top-color", "rgb(214, 214, 220)");
  return `<div style="background:${bg};border:1px solid ${line};border-radius:8px;padding:8px 12px;margin:8px 0">${inner}</div>`;
}

/**
 * 超过这个字符数就不再逐段取色：几百次 `getComputedStyle()` 会把主线程卡住，而这种块本来就是日志，
 * 贴出去的人也不在乎它有没有上色 —— 不涂色也要能复制。
 */
const HL_MAX_COPY = 64 * 1024;

/** 代码块 → 富文本。`text` 是源码原文（逐字符），`html` 是逐行 div + 内联颜色。 */
export function codeClip(pre: HTMLElement): RichClip {
  const code = pre.querySelector("code") ?? pre;
  const source = code.textContent ?? "";
  const runs: Run[] = [];
  if (source.length > HL_MAX_COPY) {
    runs.push({ text: source, color: "" });
  } else {
    runsOf(code, css(pre, "color") || "inherit", runs);
  }
  const inner = splitLines(runs).map(lineHtml).join("");
  return { html: codeShell(pre, inner), text: source };
}

/** 代码块的 markdown 围栏版（角标的右键 / ⌥+左键）。语言名来自 `<pre data-lang>`。 */
export function fenceFor(pre: HTMLElement): string {
  const code = pre.querySelector("code") ?? pre;
  return fenceMarkdown(code.textContent ?? "", pre.dataset.lang ?? "");
}

/** 纯 markdown 原文的载荷（消息头主按钮）：`text` 是原文，`html` 是转义过的等宽文本块。 */
export function markdownClip(text: string): RichClip {
  const style = `font-family:${MONO};font-size:12px;line-height:1.5;white-space:pre-wrap`;
  return { html: `<div style="${style}">${escapeHtml(text)}</div>`, text };
}

/** 围栏版的剪贴板载荷：`text` 就是围栏本身，`html` 是转义过的等宽文本块。 */
export function fenceClip(pre: HTMLElement): RichClip {
  return markdownClip(fenceFor(pre));
}

/** 行内标签 → 包一层同义 HTML；认不出来（或 `<br>`）返回 null 由调用方原样输出。 */
function inlineTag(el: HTMLElement, inner: string): string | null {
  const tag = el.tagName.toLowerCase();
  if (tag === "br") return "<br>";
  if (tag === "strong" || tag === "b") return `<strong>${inner}</strong>`;
  if (tag === "em" || tag === "i") return `<em>${inner}</em>`;
  if (tag === "code") return `<code style="font-family:${MONO};font-size:12px">${inner}</code>`;
  if (tag === "a") return `<a href="${escapeHtml(el.getAttribute("href") ?? "")}">${inner}</a>`;
  return null;
}

/** 行内内容 → 保留语义的 HTML（加粗、斜体、等宽、链接）。不碰嵌套列表：那是 `li` 的事。 */
function inlineHtml(node: Node): string {
  let out = "";
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += escapeHtml(child.nodeValue ?? "");
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as HTMLElement;
    // `hidden` 的那部分本来就不该被看见（典型是 D462 自动评审回执里折起来的 `pre.rc-raw`）。
    if (isCopyUi(el) || el.hidden) continue;
    const tag = el.tagName.toLowerCase();
    // 嵌套列表由 `li` 分支单独渲染，这里跳过，否则子列表会被拍成父项的一段文字。
    if (tag === "ul" || tag === "ol") continue;
    const inner = inlineHtml(el);
    out += inlineTag(el, inner) ?? inner;
  }
  return out;
}

/** 表格 → 富文本：真表格（细边框 + 表头底色），配一份 TSV 兜底贴 Excel。 */
export function tableClip(wrap: HTMLElement): RichClip {
  const table = wrap.querySelector("table") ?? wrap;
  // 兜底同样用浅色（理由见 codeShell）；透明也要当没取到（见 colorOr）。
  const line = colorOr(table, "border-top-color", colorOr(wrap, "border-top-color", "rgb(214, 214, 220)"));
  const headBg = colorOr(wrap.querySelector("th") ?? wrap, "background-color", "rgb(238, 238, 242)");
  const rows = Array.from(table.querySelectorAll("tr"));
  const text = rows
    .map((tr) =>
      Array.from(tr.children)
        .map((cell) => tsvCell(cell.textContent ?? ""))
        .join("\t"),
    )
    .join("\n");
  const cellStyle = `border:1px solid ${line};padding:4px 8px;font-size:12px;vertical-align:top`;
  const html =
    `<table style="border-collapse:collapse;font-family:${MONO};margin:8px 0">` +
    rows
      .map((tr) => {
        const cells = Array.from(tr.children)
          .map((cell) => {
            const head = cell.tagName.toLowerCase() === "th";
            const style = head ? `${cellStyle};background:${headBg};font-weight:600;text-align:left` : cellStyle;
            return `<${head ? "th" : "td"} style="${style}">${inlineHtml(cell)}</${head ? "th" : "td"}>`;
          })
          .join("");
        return `<tr>${cells}</tr>`;
      })
      .join("") +
    "</table>";
  return { html, text };
}

const P_STYLE = "margin:6px 0;line-height:1.6";

/**
 * 代码块与表格走自己的序列化（内联颜色 / 真表格），其余标签返回 null 交给块规则。
 *
 * `md.ts` 的围栏外面套了一层定位容器（右上角挂复制角标），得认 `.md-code`，
 * 否则代码块会掉进兜底的 `<p>` 分支 —— 多行代码被拍成一行、颜色与底色全丢。
 */
function specialBlock(el: HTMLElement): string | null {
  if (el.classList.contains("md-code")) {
    const pre = el.querySelector("pre");
    return pre instanceof HTMLElement ? codeClip(pre).html : null;
  }
  if (el.classList.contains("md-table")) return tableClip(el).html;
  if (el.classList.contains("md-table-wrap")) {
    const wrap = el.querySelector(".md-table") ?? el;
    return tableClip(wrap instanceof HTMLElement ? wrap : el).html;
  }
  const tag = el.tagName.toLowerCase();
  if (tag === "pre") return codeClip(el).html;
  if (tag === "table") return tableClip(el).html;
  return null;
}

/** 这些节点不进复制结果：角标、分叉钮、消息头按钮（`⧉` 出现在别人的文档里最莫名其妙）。 */
function isCopyUi(el: HTMLElement): boolean {
  return el.tagName === "BUTTON" || el.classList.contains("md-copy") || el.classList.contains("msg-copy");
}

/** 一个块级子节点 → 富文本。认的标签就是 renderMarkdown 产的那几种，其余当段落处理。 */
function blockHtml(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue ?? "";
    return text.trim() ? `<p style="${P_STYLE}">${escapeHtml(text.trim())}</p>` : "";
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  if (isCopyUi(el) || el.hidden) return "";
  const special = specialBlock(el);
  if (special !== null) return special;
  const tag = el.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) return `<h3 style="font-size:15px;margin:10px 0 4px">${inlineHtml(el)}</h3>`;
  if (tag === "ul" || tag === "ol") {
    const items = Array.from(el.children)
      .map((li) => blockHtml(li))
      .join("");
    return `<${tag} style="margin:6px 0;padding-left:20px">${items}</${tag}>`;
  }
  if (tag === "li") {
    const nested = Array.from(el.children)
      .filter((child) => /^(UL|OL)$/.test(child.tagName))
      .map((child) => blockHtml(child))
      .join("");
    return `<li style="margin:2px 0;line-height:1.6">${inlineHtml(el)}${nested}</li>`;
  }
  if (tag === "blockquote") {
    return `<blockquote style="margin:6px 0;padding-left:10px;border-left:3px solid ${css(el, "border-left-color") || "currentColor"}">${inlineHtml(el)}</blockquote>`;
  }
  if (tag === "hr") return `<hr style="border:0;border-top:1px solid currentColor;opacity:.25;margin:10px 0">`;
  return `<p style="${P_STYLE}">${inlineHtml(el)}</p>`;
}

/**
 * 整条消息正文 → 富文本。
 *
 * 直接在**活的** DOM 上走（不克隆）：颜色只能从 `getComputedStyle()` 取，而脱离文档的节点算不出
 * 颜色 —— 克隆一次的话代码块会变成没上色的纯文本。所以按钮不删、改成遍历时跳过（`isCopyUi`）。
 * 消息头那行「谁说的 · 几点 · 哪个模型」不在 `.body` 里，天然不会被带上。
 */
export function messageHtml(body: HTMLElement): string {
  return Array.from(body.childNodes).map(blockHtml).join("");
}

/** 这一页有没有 Clipboard API（`http://192.168.x.x` 这种非安全上下文没有）。 */
export function hasClipboardApi(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.clipboard?.write === "function";
}

/** 降级：把 HTML 塞进一个藏起来的 contenteditable，选中它再 `execCommand("copy")`。 */
function legacyCopy(clip: RichClip): boolean {
  const host = document.createElement("div");
  host.contentEditable = "true";
  host.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
  // 这份 HTML 是我们自己拼的（每个文本段都过了 escapeHtml），但仍不用 innerHTML：
  // 先交给 DOMParser 解析成文档，再把 body 的子节点搬进来。
  const parsed = new DOMParser().parseFromString(clip.html, "text/html");
  host.append(document.importNode(parsed.body, true));
  document.body.appendChild(host);
  // `execCommand` 自己攒的 `text/plain` 是从选中的 DOM 文字推出来的：缩进用的 `&nbsp;` 会变成
  // U+00A0（不换行空格），贴进终端就是看不见的怪空格。所以复制事件里把两份数据写死 —— HTML
  // 继续保缩进，纯文本仍是能直接跑的那份源码。
  const putData = (ev: ClipboardEvent): void => {
    ev.clipboardData?.setData("text/plain", clip.text);
    ev.clipboardData?.setData("text/html", clip.html);
    ev.preventDefault();
  };
  document.addEventListener("copy", putData, true);
  const range = document.createRange();
  range.selectNodeContents(host);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const ok = copySelection();
  selection?.removeAllRanges();
  document.removeEventListener("copy", putData, true);
  host.remove();
  return ok;
}

/** `execCommand("copy")` 在不支持它的环境里直接抛，所以包一层当布尔用。 */
function copySelection(): boolean {
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  }
}

/**
 * 只写纯文本（消息头的「复制原文」，以及内网地址上拿不到 ClipboardItem 的时候）。
 *
 * 优先 `writeText`：它是老行为、也是 `/copy` 在网页侧的那一份，探针钩它检查内容；
 * 没有 Clipboard API 的地址（`http://192.168.x.x`）再退到降级那条路。
 */
export async function writePlain(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 权限被拒：往下走降级。
    }
  }
  return legacyCopy(markdownClip(text));
}

/**
 * 写一份富文本进剪贴板。两条路：ClipboardItem（安全上下文）→ `execCommand` 降级。
 * 返回 false 表示两条路都失败 —— 调用方该显示失败，别假装 ✓。
 */
export async function writeRich(clip: RichClip): Promise<boolean> {
  if (hasClipboardApi()) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([clip.html], { type: "text/html" }),
          "text/plain": new Blob([clip.text], { type: "text/plain" }),
        }),
      ]);
      return true;
    } catch {
      // 权限被拒 / 版本太老：往下走降级，别在这里放弃。
    }
  }
  return legacyCopy(clip);
}
