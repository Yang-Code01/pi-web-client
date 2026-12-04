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

export type BlockKind = "text" | "draw" | "steps" | "saved" | "meta" | "other";

/** 开题（#872）那一轮里的「元信息块」：它们不上正文，页面拿去起标题 / 列资料 / 摆起步问题。 */
const META = new Set(["title", "start", "files"]);

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * 这个块归谁画。不认识的 `kind` 归 `other` —— 这一版只认 `draw` / `steps`，
 * 11 种结构化图（`tree` / `web` / `flow`…）由 #868 补，页面先给一行占位而不是留个窟窿。
 */
export function blockKind(block: Block): BlockKind {
  if (block.t === "text") return "text";
  if (block.t === "saved") return "saved";
  if (typeof block.t === "string" && META.has(block.t)) return "meta";
  if (block.t !== "view") return "other";
  return block.kind === "draw" || block.kind === "steps" ? block.kind : "other";
}

/** `text` 块的正文。空块（模型只写了个 `{"t":"text"}`）就是空串。 */
export function blockText(block: Block): string {
  return str(block.md).trim();
}

/** 图上面那行小标题。 */
export function blockTitle(block: Block): string {
  return str(block.title).trim();
}

/** 图的 `viewBox` 宽（`prepareSvg` 已经保证有）；没有就是 0，调用方据此夹宽度。 */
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
  /** 这一块在整条回答里的序号：每张图的 id 命名空间靠它，两张图同 id 才不会串。 */
  index?: number;
}

/** 一张图：净化 + 挂载。画不出来时给一句人话（`live` 时返回 null，让调用方静默）。 */
function figure(source: string, ns: string, alt: string, live: boolean): Element | null {
  const made = prepareSvg(source, ns);
  const svg = made.ok ? mountSvg(made.markup, made.width) : null;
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
  const svg = figure(str(block.svg), ns, blockAlt(block), !!opts.live);
  if (!svg) return null;
  const fig = el("figure", "lp-fig");
  const title = blockTitle(block);
  if (title) fig.append(el("figcaption", "lp-fig-cap", title));
  fig.append(svg);
  return fig;
}

/**
 * `steps`：一页一图一句话，翻页**只切显隐**（图在翻之前就都挂好了）——
 * 翻页时不重解析 SVG，编号不会跳，正在看的图也不会闪一下白。
 */
function stepsBlock(block: Block, ns: string, opts: RenderOpts): HTMLElement | null {
  const pages = stepPages(block).slice(0, MAX_STEPS);
  const nodes: HTMLElement[] = [];
  for (const [at, page] of pages.entries()) {
    const box = el("div", "lp-page");
    const svg = page.svg ? figure(page.svg, `${ns}s${at}`, blockAlt(block), !!opts.live) : null;
    if (!svg) return null; // 半截的图：整块等它写完再说（`live` 一路都由这里兜住）
    box.append(svg);
    if (page.say) box.append(el("p", "lp-say", page.say));
    nodes.push(box);
  }
  if (!nodes.length) return null;

  const fig = el("figure", "lp-fig");
  const title = blockTitle(block);
  if (title) fig.append(el("figcaption", "lp-fig-cap", title));
  const stage = el("div", "lp-stage");
  stage.append(...nodes);
  fig.append(stage);
  // 只有一页就不摆翻页器：那不是「一步一页」，是普通一张图。
  if (nodes.length > 1) fig.append(pager(nodes));
  nodes[0].removeAttribute("hidden");
  for (const node of nodes.slice(1)) node.hidden = true;
  return fig;
}

/** 翻页器：`‹ 2 / 5 ›`。改的只是那一页的 `hidden`。 */
function pager(nodes: HTMLElement[]): HTMLElement {
  const bar = el("div", "lp-pager");
  const prev = el("button", "lp-pager-btn", "‹");
  const next = el("button", "lp-pager-btn", "›");
  for (const btn of [prev, next]) {
    btn.type = "button";
    btn.classList.add("ln-btn");
  }
  const at = el("span", "lp-pager-at");
  let current = 0;
  const paint = (): void => {
    for (const [i, node] of nodes.entries()) node.hidden = i !== current;
    at.textContent = tr("{i} / {n}", { i: current + 1, n: nodes.length });
    prev.disabled = current === 0;
    next.disabled = current === nodes.length - 1;
  };
  prev.onclick = () => {
    if (current === 0) return;
    current -= 1;
    paint();
  };
  next.onclick = () => {
    if (current === nodes.length - 1) return;
    current += 1;
    paint();
  };
  prev.title = tr("上一页");
  next.title = tr("下一页");
  bar.append(prev, at, next);
  paint();
  return bar;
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
    case "meta":
      // 标题 / 资料 / 起步问题由 `titleOf()` 那几个取走，正文里不画。
      return null;
    case "saved": {
      const where = str(block.path).trim();
      const note = str(block.note).trim();
      const line = el("p", "lp-saved", tr("存下了：{path}", { path: where || tr("（没写路径）") }));
      if (note) line.append(el("span", "lp-saved-note", ` · ${note}`));
      return line;
    }
    default: {
      // 11 种结构化图归 #868：留一行占位，别让一条回答中间凭空少一块。
      const kind = str(block.kind).trim() || str(block.t).trim();
      return el("p", "lp-note", tr("这种图还没有画法（{kind}）", { kind: kind || "?" }));
    }
  }
}
