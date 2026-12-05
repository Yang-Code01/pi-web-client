/**
 * 记录面板的内联样式：把选中的那段包一层 `span[style]`（颜色 / 底色），或改成**绝对档位**的字号
 * （正常 / 稍大 / … / 最大）。
 *
 * 字号为什么要单独处理（#897 用户报的 bug）：em 跟着父级字号走，选区外面还套着旧字号 span 时，
 * 新包的一层会跟它相乘 —— 连点两次「最大」就是 2em × 2em，选「正常」也只是在 4em 里面再套一层
 * 1em，字回不去。所以先把选中的旧字号拆掉，再把插入点抬到最外层旧字号 span 之外，最后只包一层
 * 目标 em：无论点几次、正文里原本套了几层，结果都是「正文字号 × 档位」。
 *
 * 函数只动 DOM、返回新的选区；焦点 / onChange 由调用方（editor）管。
 * `web/src/notes/editor.ts` 有行数预算（D498），所以这块不在它里面。
 */

/** 抬到旧字号 span 外面会同时离开它身上的颜色 / 底色，所以要原样补到新包的那层上。 */
type Styles = [string, string][];

/**
 * 选中的文字原来在哪些带样式的祖先里，这些颜色 / 底色在字抬出去之后就不会再被继承了。
 * 只有整个选区都在最外层字号 span 里才需要补：跨出去时被部分选中的 span 会整段克隆进
 * fragment（颜色本来就跟着走），再补就会把 span 外的文字一起染色。颜色 / 底色同理，
 * 只取盖住整个选区的那几层：只盖住一半的彩色 span 自己会带着颜色进 fragment。
 * 从里往外取，内层覆盖外层（背景色不继承，取最近的那层最接近原样）。
 */
function inheritedStyles(range: Range, body: HTMLElement): Styles {
  const styles = new Map<string, string>();
  let outer: HTMLElement | null = null;
  let el = range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement;
  for (; el && el !== body; el = el.parentElement) {
    if (el.style?.fontSize) outer = el;
    if (!el.contains(range.endContainer)) continue;
    for (const prop of ["color", "background-color"]) {
      const value = el.style.getPropertyValue(prop);
      if (value && !styles.has(prop)) styles.set(prop, value);
    }
  }
  if (!outer?.contains(range.endContainer)) return [];
  return [...styles];
}

/**
 * 把收拢的插入点抬到最外层「带字号」的 span 外面：在插入点把它切成前后两半（后半段克隆同样的
 * 字号），新字号就不会被旧的 em 再乘一次。没有这种祖先时原样返回。
 * 返回拆出来的两块（前缀和克隆的后缀），让调用方只清理这两块里的空壳。
 */
function liftOutOfSize(range: Range, body: HTMLElement): { at: Range; leftovers: HTMLElement[] } {
  let outer: HTMLElement | null = null;
  let el = range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement;
  for (; el && el !== body; el = el.parentElement) {
    if (el.style?.fontSize) outer = el;
  }
  if (!outer) return { at: range, leftovers: [] };
  const tail = document.createRange();
  tail.setStart(range.startContainer, range.startOffset);
  tail.setEnd(outer, outer.childNodes.length);
  const rest = tail.extractContents();
  const next = outer.cloneNode(false) as HTMLElement;
  next.append(rest);
  outer.after(next);
  const at = document.createRange();
  at.setStartAfter(outer);
  at.collapse(true);
  return { at, leftovers: [outer, next] };
}

/** 拆字号本身会留下空壳：只清这次拆出来的那两块，别动正文里别人的空 span。 */
function dropIfEmpty(span: HTMLElement | null | undefined): void {
  if (!span?.isConnected) return;
  if (span.textContent) return;
  if (span.querySelector("br,[data-rich-token]")) return;
  span.remove();
}

/** 选中的片段里不许再留字号：拆掉字号，只为没有样式的空壳才整个摘掉。 */
function stripSizes(frag: DocumentFragment): void {
  for (const span of [...frag.querySelectorAll<HTMLElement>("span[style]")]) {
    span.style.removeProperty("font-size");
    const empty = !span.textContent && !span.querySelector("br,[data-rich-token]");
    if (empty || !span.getAttribute("style")) span.replaceWith(...span.childNodes);
  }
}

/**
 * 把 `range` 选中的那段套上 `prop: value`（`font-size` 走绝对档位），返回改完后的选区。
 * `range` 会被就地改掉；调用方负责把它恢复成当前选区。
 */
export function applyInlineStyle(
  range: Range,
  prop: "color" | "background-color" | "font-size",
  value: string,
  body: HTMLElement,
): Range {
  const after = document.createRange();
  if (prop === "font-size") {
    const factor = Number.parseFloat(value);
    if (!Number.isFinite(factor) || factor <= 0) return after;
    return applySize(range, factor, body);
  }
  const wrap = document.createElement("span");
  wrap.style.setProperty(prop, value);
  wrap.appendChild(range.extractContents());
  range.insertNode(wrap);
  after.selectNodeContents(wrap);
  return after;
}
function applySize(range: Range, factor: number, body: HTMLElement): Range {
  const inherited = inheritedStyles(range, body);
  const frag = range.extractContents();
  stripSizes(frag);
  const { at, leftovers } = liftOutOfSize(range, body);
  const normal = Math.abs(factor - 1) < 0.001;
  const after = document.createRange();

  if (normal && !inherited.length) {
    // 「正常」就是正文原样：拆掉字号标记，不再留一层 1em。
    const first = frag.firstChild;
    const last = frag.lastChild;
    at.insertNode(frag);
    for (const span of leftovers) dropIfEmpty(span);
    if (first && last) {
      after.setStartBefore(first);
      after.setEndAfter(last);
    } else {
      after.setStart(at.startContainer, at.startOffset);
      after.collapse(true);
    }
    return after;
  }

  const wrap = document.createElement("span");
  for (const [prop, value] of inherited) wrap.style.setProperty(prop, value);
  if (!normal) wrap.style.setProperty("font-size", `${factor}em`);
  wrap.append(frag);
  at.insertNode(wrap);
  for (const span of leftovers) dropIfEmpty(span);
  after.selectNodeContents(wrap);
  return after;
}
