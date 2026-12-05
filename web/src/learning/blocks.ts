/**
 * 回答里的块 → 能挂进页面的节点（#866）。
 *
 * 模型一行一个 JSON 对象（`docs/PLAN-learning.md` §8.1），`scanStream` 负责切块，这里负责画。
 * 这一版只画三种：`text`、`view/draw`、`view/steps`（11 种结构化图归 #868）。
 *
 * 两条硬规矩：
 * - **自写的图不进 `innerHTML`**：先过 `prepareSvg` 的白名单，再由 `mountSvg` 用 `DOMParser` 拿节点。
 * - **未写完的块静默**（`live`）：模型正在写第二张图时，第一张已经在屏幕上；半截那张画不出来就等它写完，
 *   不要在用户眼前闪一行「这张图没画出来」。
 *
 * 与 DOM 无关的那部分（块的种类、steps 的每一页、文本正文）单独导出：它们能在 node 里单测
 * （`web/tests/learning-blocks-unit.mjs`），不必起浏览器。
 */
import { tr } from "../i18n/index.ts";
import { mountSvg, prepareSvg } from "./agent-svg.ts";
import { el } from "./dom.ts";
import type { Block } from "./stream.ts";
import { isViewKind, renderView } from "./views/index.ts";

export type BlockKind = "text" | "draw" | "steps" | "view" | "saved" | "meta" | "other";

/** 开题（#872）那一轮里的「元信息块」：它们不上正文，页面拿去起标题 / 列资料 / 摆起步问题。 */
const META = new Set(["title", "start", "files"]);

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * 这个块归谁画。不认识的 `kind` 归 `other` —— `draw` / `steps` 是模型自己写 SVG，
 * 其余十一种结构化图（`tree` / `web` / `flow`…）由我们自己摆，名字在 `views/index.ts` 里。
 * 一个都不认的给一行占位，而不是留个窟窿。
 */
export function blockKind(block: Block): BlockKind {
  if (block.t === "text") return "text";
  if (block.t === "saved") return "saved";
  if (typeof block.t === "string" && META.has(block.t)) return "meta";
  if (block.t !== "view") return "other";
  if (block.kind === "draw" || block.kind === "steps") return block.kind;
  return isViewKind(typeof block.kind === "string" ? block.kind : "") ? "view" : "other";
}

/** `text` 块的正文。空块（模型只写了个 `{"t":"text"}`）就是空串。 */
export function blockText(block: Block): string {
  return str(block.md).trim();
}

/** 图上面那行小标题。 */
export function blockTitle(block: Block): string {
  return str(block.title).trim();
}

/** `steps` 的一页：那一句要说的话 + 这一页的图。 */
export interface StepPage {
  say: string;
  svg: string;
}

/**
 * `steps` 的每一页：那句话 + 这一页的图。
 *
 * 图优先取这一页自己的 `steps[i].svg`，没有就用顶层的那个 —— 两种写法（一张图分页说完 / 每页一整张）
 * 上游都在用，我们只负责照单全收。坏形状（`steps` 不是数组、里面不是对象）不抛错，能取几页取几页：
 * 模型少写一个括号不该让整条回答消失。
 */
export function stepPages(block: Block): StepPage[] {
  const shared = str(block.svg);
  const raw = Array.isArray(block.steps) ? block.steps : [];
  const pages: StepPage[] = [];
  for (const item of raw) {
    const step = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
    pages.push({ say: str(step.say).trim(), svg: str(step.svg) || shared });
  }
  return pages;
}

/** `view` 块的 `aria-label`：给读屏的一句话（模型写的 `alt`）。 */
export function blockAlt(block: Block): string {
  return str(block.alt).trim();
}

/** 一串字符串项（`{"t":"start","items":["…"]}`）：不是字符串的丢掉，空的不收。 */
function items(block: Block, cap: number): string[] {
  const raw = Array.isArray(block.items) ? block.items : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const value = item.trim();
    if (value) out.push(value);
    if (out.length >= cap) break;
  }
  return out;
}

/** 开题起的标题（`{"t":"title","text":"…"}`）；没有就是空串 —— 那就继续用用户写的那句。 */
export function titleOf(blocks: Block[]): string {
  for (const block of blocks) {
    if (block.t === "title" && typeof block.text === "string" && block.text.trim())
      return block.text.trim().slice(0, 120);
  }
  return "";
}

/** 起步问题（最多三个）：只在一个学习台还没有问答时摆出来。 */
export function startersOf(blocks: Block[]): string[] {
  for (const block of blocks) if (block.t === "start") return items(block, 3);
  return [];
}

/** 开题挑的资料路径（`{"t":"files","items":[…]}`）。它们随底稿一起进后续提问的上下文。 */
export function filesOf(blocks: Block[]): string[] {
  for (const block of blocks) if (block.t === "files") return items(block, 8);
  return [];
}

/** 一页里最多画几张图：`steps` 能写多长是模型说了算，别让一条回答挂五十个图节点。 */
export const MAX_STEPS = 20;

export interface RenderOpts {
  /** 这一分块还没写完（末尾那半截）：画不出来就静默返回 null。 */
  live?: boolean;
  /** 「已存到资料」被点了（#873）：路径原样交出去，页面去读它。 */
  onSaved?: (path: string) => void;
  /** 这一块在整条回答里的序号：每张图的 id 命名空间靠它，两张图同 id 才不会串。 */
  index?: number;
}

/** 一张图：净化 + 挂载。画不出来时给一句人话（`live` 时返回 null，让调用方静默）。 */
function figure(source: string, ns: string, alt: string, live: boolean): Element | null {
  const made = prepareSvg(source, ns);
  const svg = made.ok ? mountSvg(made.markup, made.width, made.css) : null;
  if (made.ok && svg) {
    if (alt) {
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", alt);
    }
    return svg;
  }
  if (live) return null;
  // `made.ok` 但挂不上（DOM 解析失败）：这不是「被安全线拒掉」，别拼成同一句。
  if (made.ok) return el("p", "lp-note", tr("这张图没能挂到页面上"));
  return el("p", "lp-note", tr("这张图没画出来：{why}", { why: made.reason }));
}

/** `draw`：标题 + 一张图。 */
function drawBlock(block: Block, ns: string, opts: RenderOpts): HTMLElement | null {
  const svg = figure(str(block.svg), ns, blockAlt(block), opts.live === true);
  if (!svg) return null;
  const fig = el("figure", "lp-fig");
  const title = blockTitle(block);
  if (title) fig.append(el("figcaption", "lp-fig-cap", title));
  fig.append(svg);
  return fig;
}

/** 这张图该怎么翻（#867）：每页各一张图 / 共用一张图按 `data-step` 逐页露 / 根本没有标注。 */
export type StepsMode = "pages" | "progressive" | "flat";

/**
 * 三种形状各走各的路：
 * - `pages`：每一页给了自己的 `svg` → 各挂一张，翻页切 `hidden`。
 * - `progressive`：共用一张图、图里用 `data-step="N"` 标了「第 N 页才出现」→ 切显隐，不换图。
 * - `flat`：共用一张图但一处标注都没有（或者标错到没有一处在 1..N 之间）→ 降级成整张 + 一行原因。
 */
export function stepsMode(block: Block): StepsMode {
  return modeOfPages(stepPages(block));
}

/** 已经截到上限的那几页才算数：`hasStepMark` 的合法范围与截断后的页数一致，不然后几页会静默消失。 */
function modeOfPages(pages: StepPage[]): StepsMode {
  const shared = pages[0]?.svg ?? "";
  if (pages.some((page) => page.svg && page.svg !== shared)) return "pages";
  return hasStepMark(shared, pages.length) ? "progressive" : "flat";
}

/**
 * 图里有没有**能用的**页码：`data-step="N"` 且 1 ≤ N ≤ 有几页。
 *
 * 光看有没有这个属性不够 —— 标成 `0`、`-1`、`"第二页"`、或者标到第 9 页而只有三页，都等于没标：
 * 翻页时那些元素永远不出现（或永远不消失），用户看到的是一张残图。这种就整张给出来。
 */
function hasStepMark(svg: string, pageCount: number): boolean {
  for (const m of svg.matchAll(/data-step\s*=\s*["']?(-?\d+)/gi)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= Math.max(1, pageCount)) return true;
  }
  return false;
}

/**
 * `steps`：一页一图一句话，翻页**只切显隐**（图在翻之前就都挂好了）——
 * 翻页时不重解析 SVG，编号不会跳，正在看的图也不会闪一下白。
 */
function stepsBlock(block: Block, ns: string, opts: RenderOpts): HTMLElement | null {
  const pages = stepPages(block).slice(0, MAX_STEPS);
  const mode = modeOfPages(pages);
  const fig = el("figure", "lp-fig");
  const title = blockTitle(block);
  if (title) fig.append(el("figcaption", "lp-fig-cap", title));

  if (mode === "flat") {
    // 图里一处 `data-step` 都没有（或页码全写错）：整张给你看，并说清为什么没有翻页。
    const whole = figure(pages[0]?.svg ?? "", ns, blockAlt(block), opts.live === true);
    if (!whole) return null;
    fig.append(whole);
    if (pages[0]?.say) fig.append(el("p", "lp-say", pages[0].say));
    fig.append(el("p", "lp-note", tr("这张图没标出哪一步是新出现的（data-step），先整张给你看。")));
    return fig;
  }
  return mode === "progressive"
    ? progressiveBlock(fig, pages, ns, block, opts)
    : pagesBlock(fig, pages, ns, block, opts);
}

/** 共用一张图 + `data-step`：翻页只切显隐与三档透明度，图既不重画也不换。 */
function progressiveBlock(
  fig: HTMLElement,
  pages: StepPage[],
  ns: string,
  block: Block,
  opts: RenderOpts,
): HTMLElement | null {
  const svg = figure(pages[0].svg, ns, blockAlt(block), opts.live === true);
  if (!svg) return null;
  fig.append(svg);
  const say = el("p", "lp-say");
  fig.append(say);
  const bar = pager(pages.length, (at) => stepTo(svg, say, pages, at));
  // 只有一页就不摆翻页器：那不是「一步一页」，是普通一张图。
  if (pages.length > 1) {
    fig.append(bar.node);
    keysOn(fig, bar);
  }
  stepTo(svg, say, pages, 0);
  return fig;
}

/** 每页各一张图：翻页只切 `hidden`，图在翻之前就都挂好了。 */
function pagesBlock(
  fig: HTMLElement,
  pages: StepPage[],
  ns: string,
  block: Block,
  opts: RenderOpts,
): HTMLElement | null {
  const boxes: HTMLElement[] = [];
  for (const [at, page] of pages.entries()) {
    const box = el("div", "lp-page");
    const svg = page.svg ? figure(page.svg, `${ns}s${at}`, blockAlt(block), opts.live === true) : null;
    if (!svg) return null; // 半截的图：整块等它写完再说（`live` 一路都由这里兜住）
    box.append(svg);
    if (page.say) box.append(el("p", "lp-say", page.say));
    boxes.push(box);
  }
  if (!boxes.length) return null;
  const stage = el("div", "lp-stage");
  stage.append(...boxes);
  fig.append(stage);
  const show = (at: number): void => {
    for (const [i, box] of boxes.entries()) box.hidden = i !== at;
  };
  if (boxes.length > 1) {
    const bar = pager(boxes.length, show);
    fig.append(bar.node);
    keysOn(fig, bar);
  }
  show(0);
  return fig;
}

/**
 * 翻到第 `at` 页（0 起）：只切显隐与三档透明度 —— 新出现的高亮、之前的淡下去，图不重画。
 *
 * 一句话优先取「这一页新出现的元素上写的 `data-say`」（它就画在图里，正文不必重复），
 * 退一步才用 `steps[i].say`。
 */
function stepTo(svg: Element, say: HTMLElement, pages: StepPage[], at: number): void {
  const page = at + 1;
  const drawn: string[] = [];
  for (const node of svg.querySelectorAll<SVGElement>("[data-step]")) {
    const n = Number.parseInt(node.getAttribute("data-step") ?? "", 10) || 0;
    node.classList.toggle("lp-hide", n > page);
    node.classList.toggle("lp-new", n === page);
    node.classList.toggle("lp-old", n < page);
    const said = (node.getAttribute("data-say") ?? "").trim();
    if (n === page && said && !drawn.includes(said)) drawn.push(said);
  }
  say.textContent = drawn.join(" ") || (pages[at]?.say ?? "");
  say.hidden = !say.textContent;
}

/** 图上键盘翻页：← / →（`Home` / `End` 到首尾）。图自己 `tabindex=0`，Tab 得进去。 */
function keysOn(fig: HTMLElement, bar: ReturnType<typeof pager>): void {
  fig.tabIndex = 0;
  fig.addEventListener("keydown", (ev) => {
    const key = ev.key;
    if (key === "ArrowRight" || key === "PageDown") bar.next();
    else if (key === "ArrowLeft" || key === "PageUp") bar.prev();
    else if (key === "Home") bar.to(0);
    else if (key === "End") bar.to(bar.count() - 1);
    else return;
    ev.preventDefault();
  });
}

/**
 * 翻页器：「上一步 · ● ○ ○ · 下一步」。它只管页码，切什么由 `apply` 决定（两套模式共用）。
 *
 * 圆点同时也是按钮（点第几颗就翻到第几页）：一页一颗，页数多了它自己会挤，所以超过 12 页
 * 就只留页码——那种长度本来也不该逐页翻。
 */
function pager(count: number, apply: (at: number) => void) {
  const bar = el("div", "lp-pager");
  const prev = el("button", "ln-btn lp-pager-btn", tr("上一步"));
  const next = el("button", "ln-btn lp-pager-btn", tr("下一步"));
  prev.type = "button";
  next.type = "button";
  prev.dataset.act = "prev";
  next.dataset.act = "next";
  const dots = el("span", "lp-pager-dots");
  const marks: HTMLButtonElement[] = [];
  if (count <= 12) {
    for (let i = 0; i < count; i += 1) {
      const dot = el("button", "lp-pager-dot");
      dot.type = "button";
      dot.dataset.act = "dot";
      dot.dataset.at = String(i);
      dot.setAttribute("aria-label", tr("第 {i} 页", { i: i + 1 }));
      dot.title = tr("第 {i} 页", { i: i + 1 });
      dot.onclick = () => to(i);
      dots.append(dot);
      marks.push(dot);
    }
  } else {
    dots.append(el("span", "lp-pager-at"));
  }
  const at = dots.querySelector<HTMLElement>(".lp-pager-at");
  let current = 0;
  const to = (i: number): void => {
    current = Math.max(0, Math.min(count - 1, i));
    apply(current);
    if (at) at.textContent = tr("{i} / {n}", { i: current + 1, n: count });
    for (let k = 0; k < marks.length; k += 1) marks[k]?.classList.toggle("on", k === current);
    prev.disabled = current === 0;
    next.disabled = current === count - 1;
  };
  prev.onclick = () => to(current - 1);
  next.onclick = () => to(current + 1);
  bar.append(prev, dots, next);
  to(0);
  return { node: bar, to, next: () => to(current + 1), prev: () => to(current - 1), count: () => count };
}

/**
 * 一个块 → 一个节点。返回 `null` 表示「这一版不画它」（未知种类、或者半截的图）。
 *
 * `ns` 是这张图的 id 命名空间（调用方给一个稳定且唯一的前缀）：两张图都写了 `<marker id="arrow">`
 * 时，靠它不串（`prepareSvg` 会把 id 改成 `${ns}-arrow` 并改写 `url(#…)`）。
 */
export function renderBlock(block: Block, ns: string, opts: RenderOpts = {}): HTMLElement | null {
  switch (blockKind(block)) {
    case "text": {
      const body = blockText(block);
      if (!body) return null;
      // 纯文本，不走 markdown：主站那份 `md.ts` 是给**可信**内容用的，这里是模型写的。
      // 段落按空行切，行内的换行保留（`white-space: pre-wrap`）。
      const p = el("p", "lp-text");
      p.textContent = body;
      return p;
    }
    case "draw":
      return drawBlock(block, ns, opts);
    case "steps":
      return stepsBlock(block, ns, opts);
    case "view":
      // 结构化图自己摆（`views/index.ts`）：读不全 / 越界时它自己降级，`live` 时静默等写完。
      return renderView(block, opts.live === true);
    case "meta":
      // 标题 / 资料 / 起步问题由 `titleOf()` 那几个取走，正文里不画。
      return null;
    case "saved": {
      const where = str(block.path).trim();
      const note = str(block.note).trim();
      const line = el("p", "lp-saved");
      // 点得开才是「已存到资料」：只写一行字的话，用户只能去文件管理器里翻。
      if (where && opts.onSaved) {
        const hit = el("button", "lp-saved-hit", tr("已存到资料：{path}", { path: where }));
        hit.type = "button";
        hit.title = tr("点开看看存了什么");
        hit.onclick = () => opts.onSaved?.(where);
        line.append(hit);
      } else {
        line.append(el("span", "lp-saved-text", tr("存下了：{path}", { path: where || tr("（没写路径）") })));
      }
      if (note) line.append(el("span", "lp-saved-note", ` · ${note}`));
      return line;
    }
    default: {
      // 认不出的 `kind`：留一行占位，别让一条回答中间凭空少一块。
      const kind = str(block.kind).trim() || str(block.t).trim();
      return el("p", "lp-note", tr("这种图还没有画法（{kind}）", { kind: kind || "?" }));
    }
  }
}
