/**
 * 笔记正文搜索高亮与定位：用 CSS Custom Highlight API 画高亮层（不改 DOM、不进正文 HTML、不触发 onChange）。
 *
 * 两个命名高亮层：`note-search`（全部命中，暖色）与 `note-search-current`（当前命中，强调色实底）。
 * Range 只在单个文本节点内匹配（跨 HTML 标签的跨界词不强求），重叠区间由 findTermRanges 去重。
 */
import { createEl as el } from "../chat.ts";
import { tr } from "../i18n/index.ts";
import { icon } from "../icons.ts";
import { findTermRanges, parseNoteQuery, type TextSpan } from "./model.ts";

export const NOTE_HL_ALL = "note-search";
export const NOTE_HL_CURRENT = "note-search-current";

export interface NoteSearchBox {
  wrap: HTMLElement;
  input: HTMLInputElement;
  navEl: HTMLElement;
  countEl: HTMLElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
}

/** 顶栏搜索框 + 计数与上一处/下一处按钮；Enter 下一处、Shift+Enter 上一处。 */
export function buildNoteSearchBox(handlers: {
  onInput(raw: string): void;
  onStep(delta: number): void;
  onEscape(): void;
}): NoteSearchBox {
  const wrap = el("div", "notes-head-search-wrap");
  wrap.append(icon("search", { size: 13 }));
  const input = el("input", "notes-head-search");
  input.type = "search";
  input.placeholder = tr("搜全部笔记、正文或 #标签");
  input.setAttribute("aria-label", input.placeholder);
  input.oninput = () => handlers.onInput(input.value);
  input.onkeydown = (ev) => {
    if (ev.isComposing) return;
    if (ev.key === "Enter") {
      ev.preventDefault();
      handlers.onStep(ev.shiftKey ? -1 : 1);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      handlers.onEscape();
    }
  };
  const navEl = el("div", "nc-search-nav");
  navEl.hidden = true;
  const countEl = el("span", "nc-search-count", "0/0");
  const makeBtn = (cls: string, ic: "arrowUp" | "arrowDown", label: string): HTMLButtonElement => {
    const b = el("button", `nc-search-step ${cls}`);
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.append(icon(ic, { size: 12 }));
    return b;
  };
  const prevBtn = makeBtn("prev", "arrowUp", tr("上一处匹配（Shift+Enter）"));
  const nextBtn = makeBtn("next", "arrowDown", tr("下一处匹配（Enter）"));
  navEl.append(countEl, prevBtn, nextBtn);
  wrap.append(input, navEl);
  return { wrap, input, navEl, countEl, prevBtn, nextBtn };
}

export interface NoteSearchHighlightDeps {
  body: HTMLElement;
  scrollEl: HTMLElement;
  hintEl: HTMLElement;
  countEl: HTMLElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
}

function highlightsRegistry(): HighlightRegistry | null {
  return typeof globalThis.Highlight === "function" ? (CSS?.highlights ?? null) : null;
}

/** 收集 body 下各文本节点内的匹配区间（文档顺序），重叠已按长词优先合并。 */
export function collectBodyRanges(body: HTMLElement, query: string): Range[] {
  const parsed = parseNoteQuery(query);
  if (parsed.kind !== "terms") return [];
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    for (const span of findTermRanges(node.data, parsed.terms)) {
      ranges.push(makeRange(node, span));
    }
  }
  return ranges;
}

function makeRange(node: Text, span: TextSpan): Range {
  const range = document.createRange();
  range.setStart(node, span.start);
  range.setEnd(node, span.end);
  return range;
}

export class NoteSearchHighlight {
  private query = "";
  private ranges: Range[] = [];
  private curIdx = 0;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly deps: NoteSearchHighlightDeps;

  constructor(deps: NoteSearchHighlightDeps) {
    this.deps = deps;
    deps.prevBtn.onclick = () => this.step(-1);
    deps.nextBtn.onclick = () => this.step(1);
    // 点 ↑↓ 不抢搜索框焦点，连续按 Enter 仍然有效。
    for (const btn of [deps.prevBtn, deps.nextBtn]) {
      btn.onmousedown = (ev) => ev.preventDefault();
    }
    this.paintMeta(0);
  }

  get total(): number {
    return this.ranges.length;
  }

  get current(): number {
    return this.ranges.length ? this.curIdx + 1 : 0;
  }

  /** 刷新高亮；scroll 为 true 时定位到当前处（或第 1 处）。 */
  update(query: string, opts: { scroll?: boolean; keepIndex?: boolean } = {}): void {
    this.cancelRefresh();
    this.query = query;
    const prevCurrent = this.current - 1;
    this.ranges = collectBodyRanges(this.deps.body, query);
    if (opts.keepIndex && this.ranges.length) {
      this.curIdx = Math.min(Math.max(prevCurrent, 0), this.ranges.length - 1);
    } else {
      this.curIdx = 0;
    }
    this.apply();
    if (opts.scroll && this.ranges.length) this.scrollToCurrent();
  }

  step(delta: number): void {
    if (!this.ranges.length) return;
    const n = this.ranges.length;
    this.curIdx = (((this.curIdx + delta) % n) + n) % n;
    this.apply();
    this.scrollToCurrent();
  }

  /** 正文输入后防抖重算（不滚动），避免 DOM 改动让旧 Range 失效。 */
  scheduleRefresh(): void {
    const parsed = parseNoteQuery(this.query);
    if (parsed.kind !== "terms") return;
    this.cancelRefresh();
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.update(this.query, { scroll: false, keepIndex: true });
    }, 150);
  }

  clear(): void {
    this.cancelRefresh();
    this.query = "";
    this.ranges = [];
    this.curIdx = 0;
    const registry = highlightsRegistry();
    registry?.delete(NOTE_HL_ALL);
    registry?.delete(NOTE_HL_CURRENT);
    this.paintMeta(0);
  }

  destroy(): void {
    this.clear();
  }

  private cancelRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
  }

  private apply(): void {
    const registry = highlightsRegistry();
    if (registry) {
      registry.delete(NOTE_HL_ALL);
      registry.delete(NOTE_HL_CURRENT);
      if (this.ranges.length) {
        const all = new Highlight(...this.ranges);
        all.priority = 1;
        const cur = new Highlight(this.ranges[this.curIdx]);
        cur.priority = 2;
        registry.set(NOTE_HL_ALL, all);
        registry.set(NOTE_HL_CURRENT, cur);
      }
    }
    this.paintMeta(this.ranges.length);
  }

  private paintMeta(total: number): void {
    const { countEl, prevBtn, nextBtn, hintEl } = this.deps;
    countEl.textContent = total ? `${this.current}/${total}` : "0/0";
    prevBtn.disabled = total === 0;
    nextBtn.disabled = total === 0;
    const parsed = parseNoteQuery(this.query);
    hintEl.hidden = true;
    hintEl.textContent = "";
    if (parsed.kind === "tag") {
      hintEl.textContent = tr("标签搜索：仅匹配标签");
      hintEl.hidden = false;
    } else if (parsed.kind === "terms" && total === 0) {
      hintEl.textContent = tr("本篇正文无命中（命中的是标题或标签）");
      hintEl.hidden = false;
    }
  }

  private scrollToCurrent(): void {
    const range = this.ranges[this.curIdx];
    if (!range) return;
    const rect = range.getBoundingClientRect();
    const hostRect = this.deps.scrollEl.getBoundingClientRect();
    if (!rect.height && !rect.width) return;
    const top = this.deps.scrollEl.scrollTop + (rect.top - hostRect.top) - this.deps.scrollEl.clientHeight * 0.3;
    this.deps.scrollEl.scrollTop = Math.max(0, top);
  }
}

/** NotesSheet 宿主接缝：让搜索控制器读写查询状态、列表过滤与正文加载，而不直接依赖 NotesSheet。 */
export interface NoteSearchSheetHost {
  bodyEl(): HTMLElement;
  scrollEl(): HTMLElement;
  hintEl(): HTMLElement;
  getQuery(): string;
  setQuery(q: string): void;
  currentNoteId(): string | null;
  loadById(id: string | null): void;
  filteredNotes(): { id: string }[];
  ensureListOpen(): void;
  repaint(): void;
  onEscapeRest(): void;
}

/** 笔记搜索总控：管理顶栏搜索框 + 计数按钮 + 正文高亮器，以及清空 / 换篇 / 逐个跳转的联动。 */
export class NoteSearchController {
  readonly box: NoteSearchBox;
  private readonly hl: NoteSearchHighlight;
  private readonly host: NoteSearchSheetHost;

  constructor(host: NoteSearchSheetHost) {
    this.host = host;
    this.box = buildNoteSearchBox({
      onInput: (raw) => this.onInput(raw),
      onStep: (delta) => this.hl.step(delta),
      onEscape: () => this.escape(),
    });
    this.hl = new NoteSearchHighlight({
      body: host.bodyEl(),
      scrollEl: host.scrollEl(),
      hintEl: host.hintEl(),
      countEl: this.box.countEl,
      prevBtn: this.box.prevBtn,
      nextBtn: this.box.nextBtn,
    });
  }

  /** 输入搜索词：同篇改词只更新高亮不重滚；当前篇不在结果里（或尚未打开）时自动加载首篇并滚到第一处。 */
  onInput(raw: string): void {
    const prevId = this.host.currentNoteId();
    this.host.setQuery(raw.trim());
    this.box.navEl.hidden = !this.host.getQuery();
    this.host.ensureListOpen();
    const found = this.host.filteredNotes();
    let targetId = prevId;
    if (this.host.getQuery() && !(targetId && found.some((n) => n.id === targetId))) {
      targetId = found[0]?.id ?? null;
      this.host.loadById(targetId);
    }
    this.host.repaint();
    this.hl.update(this.host.getQuery(), { scroll: targetId !== prevId });
  }

  /** 手动在列表里选中一篇后：按当前搜索词重算并滚到第一处。 */
  afterManualSelect(): void {
    this.hl.update(this.host.getQuery(), { scroll: true });
  }

  /** 正文 setHtml 换了一篇笔记后（非手动选择）：只同步高亮，不强制滚动。 */
  afterLoad(): void {
    this.hl.update(this.host.getQuery(), { scroll: false });
  }

  /** 清空搜索词、输入框值、计数控件与高亮；不动 nav / tagFilter。 */
  reset(): void {
    this.host.setQuery("");
    this.box.input.value = "";
    this.box.navEl.hidden = true;
    this.hl.clear();
  }

  /** Esc：搜索框非空则只清搜索与高亮并返回 true；为空则关闭面板并返回 true。 */
  escape(): boolean {
    if (this.host.getQuery()) {
      this.reset();
      this.host.repaint();
      return true;
    }
    this.host.onEscapeRest();
    return true;
  }

  scheduleRefresh(): void {
    this.hl.scheduleRefresh();
  }

  destroy(): void {
    this.hl.destroy();
  }
}

export interface NoteSearchSheetAdapter {
  bodyEl(): HTMLElement;
  scrollEl(): HTMLElement;
  hintEl(): HTMLElement;
  getQuery(): string;
  setQuery(q: string): void;
  currentNoteId(): string | null;
  findNote(id: string): { id: string } | undefined;
  loadNote(note: { id: string } | null): void;
  filteredNotes(): { id: string }[];
  ensureListOpen(): void;
  repaint(): void;
  closeSheet(): void;
}

export function createNoteSearchController(adapter: NoteSearchSheetAdapter): NoteSearchController {
  return new NoteSearchController({
    bodyEl: () => adapter.bodyEl(),
    scrollEl: () => adapter.scrollEl(),
    hintEl: () => adapter.hintEl(),
    getQuery: () => adapter.getQuery(),
    setQuery: (q) => adapter.setQuery(q),
    currentNoteId: () => adapter.currentNoteId(),
    loadById: (id) => adapter.loadNote(id ? (adapter.findNote(id) ?? null) : null),
    filteredNotes: () => adapter.filteredNotes(),
    ensureListOpen: () => adapter.ensureListOpen(),
    repaint: () => adapter.repaint(),
    onEscapeRest: () => adapter.closeSheet(),
  });
}
