/**
 * 演示文稿前端本地模型（D658）：页管理/节管理/备注先在本地改动，保存时一次性 diff 成页级写回操作。
 *
 * - `state` 是唯一真源：`slides`（原始页 + 未保存的新页）+ `sections`（有序节列表）；
 * - 每一步改动前压一份 `structuredClone` 快照进撤销栈（Ctrl+Z / Ctrl+Y 零网络）；
 * - `pendingOps()` 把「基准 meta ↔ 当前 state」的差翻译成 `SlidesPageWriteOp[]`：
 *   删除 → 调整原页顺序 → 按最终间隙插入新页（倒序插入保住先后）→ 隐藏/备注 → `setSections`；
 * - 新页的临时引用 `@nX` 让同一批 ops 里后续的隐藏/备注/节操作能指到还没落盘的页。
 */
import { tr } from "../i18n/index.ts";
import { slidesApi } from "./api.ts";
import type {
  SlidesAnimGroup,
  SlidesMeta,
  SlidesPageWriteOp,
  SlidesSlide,
  SlidesTheme,
  SlidesTransition,
  SlidesWriteResult,
} from "../../../bridge/src/slides/protocol.ts";

export interface LocalSection {
  id: string;
  name: string;
}

export interface LocalSlide {
  key: string;
  kind: "orig" | "new";
  part: string | null;
  id: number;
  title: string;
  hidden: boolean;
  transition: SlidesTransition;
  sectionId?: string;
  notesPreview: string;
  outline: { text: string; level: number; shapeId: string }[];
  commentCount: number;
  layoutPart?: string;
  dupOf?: string;
  /** null = 还没载入过正文；载入后是当前备注文本。 */
  notes: string | null;
}

interface LocalState {
  slides: LocalSlide[];
  sections: LocalSection[];
  nextTemp: number;
  nextSection: number;
}

export interface DeckSnapshot {
  meta: SlidesMeta;
  mtime: number;
  notesByPart: Record<string, string>;
}

const EMPTY_TRANSITION: SlidesTransition = { kind: "none", advClick: true };

function clone<T>(v: T): T {
  return structuredClone(v);
}

function sectionKeyOf(meta: SlidesMeta): { sections: LocalSection[]; bySlideId: Map<number, string> } {
  const bySlideId = new Map<number, string>();
  const sections: LocalSection[] = [];
  const seen = new Set<string>();
  meta.sections.forEach((sec, i) => {
    const id = sec.id || `sec:${i}:${sec.name}`;
    if (!seen.has(id)) {
      seen.add(id);
      sections.push({ id, name: sec.name });
    }
    for (const sid of sec.slideIds) bySlideId.set(sid, id);
  });
  return { sections, bySlideId };
}

function stateFromMeta(meta: SlidesMeta): LocalState {
  const { sections, bySlideId } = sectionKeyOf(meta);
  let lastSec: string | undefined;
  const slides: LocalSlide[] = meta.slides.map((s) => {
    const own = s.sectionId ?? bySlideId.get(s.id);
    if (own) lastSec = own;
    return {
      key: s.part,
      kind: "orig",
      part: s.part,
      id: s.id,
      title: s.title,
      hidden: s.hidden,
      transition: s.transition,
      sectionId: own ?? lastSec,
      notesPreview: s.notesPreview,
      outline: s.outline,
      commentCount: s.commentCount,
      notes: null,
    };
  });
  return { slides, sections, nextTemp: 1, nextSection: 1 };
}

function defaultLayoutPart(meta: SlidesMeta): string | undefined {
  const found = meta.layouts.find((l) => l.type === "tx" || l.type === "obj") ?? meta.layouts[0];
  return found?.part;
}

function titleFromOutline(outline: { text: string; level: number }[]): string {
  return outline.find((o) => o.text.trim())?.text.trim() ?? "";
}

function notesPreviewOf(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 80);
}

function origPart(s: LocalSlide): string {
  return s.part ?? s.key;
}

function refOf(key: string): string {
  return `@${key}`;
}

// ------------------------------------------------------------------ 导出渲染用幻灯片

export function toRenderSlide(s: LocalSlide, data: SlidesSlide | null): SlidesSlide {
  if (!data) {
    return {
      id: s.id,
      part: origPart(s),
      index: 0,
      hidden: s.hidden,
      transition: s.transition,
      shapes: [],
      notes: s.notes ?? "",
      comments: [],
      anim: [] as SlidesAnimGroup[],
    };
  }
  return {
    ...data,
    hidden: s.hidden,
    notes: s.notes ?? data.notes,
    transition: s.transition,
    part: origPart(s),
  };
}

// ------------------------------------------------------------------ derive ops

interface DeriveInput {
  base: DeckSnapshot;
  state: LocalState;
  refs: Map<string, string>;
}

function deriveDeleteOps(d: DeriveInput, present: Set<string>): SlidesPageWriteOp[] {
  const ops: SlidesPageWriteOp[] = [];
  for (const s of d.base.meta.slides) {
    if (!present.has(s.part)) ops.push({ t: "delSlide", part: s.part });
  }
  return ops;
}

function deriveOrderOps(d: DeriveInput, present: Set<string>): SlidesPageWriteOp[] {
  const ops: SlidesPageWriteOp[] = [];
  const cur = d.base.meta.slides.map((s) => s.part).filter((p) => present.has(p));
  const finalOrder = d.state.slides.filter((s) => s.kind === "orig").map((s) => s.part!);
  let anchor: string | null = null;
  for (let i = 0; i < finalOrder.length; i++) {
    const p = finalOrder[i];
    const at = cur.indexOf(p);
    if (at !== i) {
      ops.push({ t: "moveSlide", part: p, afterPart: anchor });
      cur.splice(at, 1);
      const ins = anchor ? cur.indexOf(anchor) + 1 : 0;
      cur.splice(ins, 0, p);
    }
    anchor = p;
  }
  return ops;
}

function assignRefs(state: LocalState): Map<string, string> {
  const refs = new Map<string, string>();
  let n = 1;
  for (const s of state.slides) {
    if (s.kind !== "new") continue;
    refs.set(s.key, `n${n}`);
    n += 1;
  }
  return refs;
}

function newSlideOp(s: LocalSlide, anchorOrig: string | null, refs: Map<string, string>): SlidesPageWriteOp {
  const refId = refs.get(s.key);
  if (s.dupOf) {
    return {
      t: "newSlide",
      afterPart: anchorOrig,
      layoutPart: s.layoutPart,
      source: "duplicate",
      fromPart: s.dupOf,
      refId,
    };
  }
  return { t: "newSlide", afterPart: anchorOrig, layoutPart: s.layoutPart, refId };
}

function deriveNewSlidesOps(d: DeriveInput): SlidesPageWriteOp[] {
  const ops: SlidesPageWriteOp[] = [];
  const slides = d.state.slides;
  let anchorOrig: string | null = null;
  let i = 0;
  while (i < slides.length) {
    const s = slides[i];
    if (s.kind === "orig") {
      anchorOrig = s.part;
      i += 1;
      continue;
    }
    let end = i;
    while (end < slides.length && slides[end].kind === "new") end += 1;
    // 同一间隙里的新页倒序发 op：每次都插在锚点正后方，最终顺序才和画布一致
    for (let j = end - 1; j >= i; j--) ops.push(newSlideOp(slides[j], anchorOrig, d.refs));
    i = end;
  }
  return ops;
}

function partRefOf(s: LocalSlide, refs: Map<string, string>): string {
  return s.kind === "orig" ? origPart(s) : refOf(refs.get(s.key) ?? s.key);
}

function derivePropOps(d: DeriveInput): SlidesPageWriteOp[] {
  const ops: SlidesPageWriteOp[] = [];
  const baseHidden = new Map(d.base.meta.slides.map((s) => [s.part, s.hidden]));
  for (const s of d.state.slides) {
    const part = partRefOf(s, d.refs);
    const wasHidden = s.kind === "orig" ? (baseHidden.get(origPart(s)) ?? false) : false;
    if (s.hidden !== wasHidden) ops.push({ t: "hideSlide", part, hidden: s.hidden });
    if (s.notes === null) continue;
    const baseNotes = s.kind === "orig" ? (d.base.notesByPart[origPart(s)] ?? "") : "";
    if (s.notes !== baseNotes) ops.push({ t: "setNotes", part, text: s.notes });
  }
  return ops;
}

interface SectionGroup {
  id: string;
  name: string;
  parts: string[];
}

function finalSectionGroups(d: DeriveInput): SectionGroup[] {
  const nameOf = new Map(d.state.sections.map((s) => [s.id, s.name]));
  const groups: SectionGroup[] = [];
  for (const s of d.state.slides) {
    if (!s.sectionId) continue;
    const part = partRefOf(s, d.refs);
    const last = groups[groups.length - 1];
    if (last?.id === s.sectionId) last.parts.push(part);
    else groups.push({ id: s.sectionId, name: nameOf.get(s.sectionId) ?? tr("新建节"), parts: [part] });
  }
  return groups;
}

function baseSectionGroups(meta: SlidesMeta): SectionGroup[] {
  const partById = new Map(meta.slides.map((s) => [s.id, s.part]));
  return meta.sections.map((sec) => ({
    id: sec.id,
    name: sec.name,
    parts: sec.slideIds.map((id) => partById.get(id)).filter((p): p is string => Boolean(p)),
  }));
}

function sameSections(a: SectionGroup[], b: SectionGroup[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function deriveSectionOp(d: DeriveInput): SlidesPageWriteOp | null {
  const groups = finalSectionGroups(d);
  if (sameSections(groups, baseSectionGroups(d.base.meta))) return null;
  return {
    t: "setSections",
    sections: groups.map((g) => ({
      id: g.id.startsWith("{") ? g.id : "",
      name: g.name,
      parts: g.parts,
    })),
  };
}

export function deriveOps(base: DeckSnapshot, state: LocalState, refs: Map<string, string>): SlidesPageWriteOp[] {
  const present = new Set(state.slides.filter((s) => s.kind === "orig").map((s) => origPart(s)));
  const d: DeriveInput = { base, state, refs };
  const ops: SlidesPageWriteOp[] = [
    ...deriveDeleteOps(d, present),
    ...deriveOrderOps(d, present),
    ...deriveNewSlidesOps(d),
    ...derivePropOps(d),
  ];
  const secOp = deriveSectionOp(d);
  if (secOp) ops.push(secOp);
  return ops;
}

// ------------------------------------------------------------------ Store

export interface StoreOpts {
  token: string;
  mtime: number;
  meta: SlidesMeta;
}

export class SlidesStore {
  readonly token: string;
  private meta: SlidesMeta;
  private mtime: number;
  private state: LocalState;
  private undoStack: LocalState[] = [];
  private redoStack: LocalState[] = [];
  private readonly baseNotes: Record<string, string> = {};
  private readonly slideCache = new Map<string, SlidesSlide>();
  private readonly loading = new Set<string>();
  private readonly listeners = new Set<() => void>();

  activeKey: string | null = null;
  private anchorKey: string | null = null;
  readonly selection = new Set<string>();

  constructor(opts: StoreOpts) {
    this.token = opts.token;
    this.meta = opts.meta;
    this.mtime = opts.mtime;
    this.state = stateFromMeta(opts.meta);
    this.activeKey = this.state.slides[0]?.key ?? null;
  }

  // ---------------------------------------------------------------- 查询

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  get readOnly(): boolean {
    return this.meta.readOnly;
  }

  get readOnlyReason(): string {
    return this.meta.readOnlyReason ?? tr("这份演示文稿只能查看，不能写回");
  }

  get format(): SlidesMeta["format"] {
    return this.meta.format;
  }

  get deckMeta(): SlidesMeta {
    return this.meta;
  }

  get deckMtime(): number {
    return this.mtime;
  }

  get width(): number {
    return this.meta.width;
  }

  get height(): number {
    return this.meta.height;
  }

  get theme(): SlidesTheme {
    return this.meta.theme;
  }

  get firstSlideNumber(): number {
    return this.meta.firstSlideNumber;
  }

  get showSettings(): SlidesMeta["show"] {
    return this.meta.show;
  }

  get slides(): LocalSlide[] {
    return this.state.slides;
  }

  get sections(): LocalSection[] {
    return this.state.sections;
  }

  slideByKey(key: string | null): LocalSlide | undefined {
    if (!key) return undefined;
    return this.state.slides.find((s) => s.key === key);
  }

  current(): LocalSlide | undefined {
    return this.slideByKey(this.activeKey);
  }

  activeIndex(): number {
    return this.state.slides.findIndex((s) => s.key === this.activeKey);
  }

  indexOf(key: string): number {
    return this.state.slides.findIndex((s) => s.key === key);
  }

  sectionName(id: string | undefined): string {
    if (!id) return "";
    return this.state.sections.find((s) => s.id === id)?.name ?? "";
  }

  sectionSlideCount(id: string): number {
    return this.state.slides.filter((s) => s.sectionId === id).length;
  }

  cachedSlide(key: string): SlidesSlide | null {
    return this.slideCache.get(key) ?? null;
  }

  renderSlide(key: string): SlidesSlide | null {
    const s = this.slideByKey(key);
    if (!s) return null;
    return toRenderSlide(s, this.slideCache.get(key) ?? null);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  private snapshot(): DeckSnapshot {
    return { meta: this.meta, mtime: this.mtime, notesByPart: { ...this.baseNotes } };
  }

  pendingOps(): SlidesPageWriteOp[] {
    return deriveOps(this.snapshot(), this.state, assignRefs(this.state));
  }

  isDirty(): boolean {
    if (this.readOnly) return false;
    return this.pendingOps().length > 0;
  }

  // ---------------------------------------------------------------- 选择

  select(key: string, ev?: { toggle?: boolean; range?: boolean }): void {
    const keys = this.state.slides.map((s) => s.key);
    const idx = keys.indexOf(key);
    if (idx < 0) return;
    if (ev?.range && this.anchorKey) {
      const a = keys.indexOf(this.anchorKey);
      const [lo, hi] = a <= idx ? [a, idx] : [idx, a];
      this.selection.clear();
      for (let i = lo; i <= hi; i++) this.selection.add(keys[i]);
      this.activeKey = key;
    } else if (ev?.toggle) {
      if (this.selection.has(key)) this.selection.delete(key);
      else this.selection.add(key);
      this.anchorKey = key;
      if (this.selection.has(key)) this.activeKey = key;
      else if (this.activeKey === key) this.activeKey = keys.find((k) => this.selection.has(k)) ?? key;
    } else {
      this.selection.clear();
      this.selection.add(key);
      this.anchorKey = key;
      this.activeKey = key;
    }
    this.emit();
    void this.ensureSlide(key);
  }

  setActive(key: string | null): void {
    if (key && !this.slideByKey(key)) return;
    this.activeKey = key;
    if (key) {
      this.selection.clear();
      this.selection.add(key);
      this.anchorKey = key;
    }
    this.emit();
    if (key) void this.ensureSlide(key);
  }

  /** 删除/撤销后把选中与当前页收回到仍存在的页上。 */
  private repairSelection(preferIndex = 0): void {
    const keys = this.state.slides.map((s) => s.key);
    const keepSelection = [...this.selection].filter((k) => keys.includes(k));
    this.selection.clear();
    for (const k of keepSelection) this.selection.add(k);
    if (!this.activeKey || !keys.includes(this.activeKey)) {
      const idx = Math.max(0, Math.min(keys.length - 1, preferIndex));
      this.activeKey = keys[idx] ?? null;
    }
    if (this.activeKey) {
      this.anchorKey = this.activeKey;
      if (!this.selection.size) this.selection.add(this.activeKey);
    }
  }

  // ---------------------------------------------------------------- 载入正文

  async ensureSlide(key: string): Promise<SlidesSlide | null> {
    const cached = this.slideCache.get(key);
    if (cached) return cached;
    const ls = this.slideByKey(key);
    if (!ls || this.loading.has(key)) return null;
    this.loading.add(key);
    try {
      const data = await this.fetchSlideData(ls);
      if (data) {
        this.slideCache.set(key, data);
        if (ls.notes === null) {
          ls.notes = data.notes ?? "";
          if (ls.kind === "orig") this.baseNotes[origPart(ls)] = ls.notes;
        }
      }
      this.emit();
      return data;
    } finally {
      this.loading.delete(key);
    }
  }

  private async fetchSlideData(ls: LocalSlide): Promise<SlidesSlide | null> {
    if (ls.kind === "orig" && ls.part) {
      try {
        const res = await slidesApi.page(this.token, ls.part);
        return res.slide;
      } catch {
        return null;
      }
    }
    if (ls.dupOf) {
      const src = this.state.slides.find((s) => s.part === ls.dupOf && s.kind === "orig");
      const data = src ? ((await this.ensureSlide(src.key)) ?? null) : null;
      if (!data) return null;
      const copy = clone(data);
      copy.id = -Math.abs(ls.id);
      copy.part = ls.key;
      copy.hidden = ls.hidden;
      copy.notes = ls.notes ?? copy.notes;
      copy.comments = [];
      return copy;
    }
    return this.virtualBlankSlide(ls);
  }

  private virtualBlankSlide(ls: LocalSlide): SlidesSlide {
    const layout = this.meta.layouts.find((l) => l.part === ls.layoutPart) ?? this.meta.layouts[0];
    const master = this.meta.masters.find((m) => m.part === layout?.masterPart) ?? this.meta.masters[0];
    const shapes = [...(master?.shapes ?? []), ...(layout?.shapes ?? [])];
    return {
      id: ls.id,
      part: origPart(ls),
      index: 0,
      hidden: ls.hidden,
      bg: layout?.bg ?? master?.bg,
      transition: ls.transition,
      shapes,
      notes: ls.notes ?? "",
      comments: [],
      anim: [],
      layoutPart: ls.layoutPart,
    };
  }

  async loadAll(): Promise<void> {
    await Promise.all(this.state.slides.map((s) => this.ensureSlide(s.key)));
  }

  /** 放映/预览用的完整幻灯片数组（按当前本地顺序，含未保存的新页与改动）。 */
  renderAll(): SlidesSlide[] {
    const out: SlidesSlide[] = [];
    this.state.slides.forEach((s, i) => {
      const r = toRenderSlide(s, this.slideCache.get(s.key) ?? null);
      r.index = i;
      out.push(r);
    });
    return out;
  }

  // ---------------------------------------------------------------- 撤销/重做

  private pushUndo(): void {
    this.undoStack.push(clone(this.state));
    this.redoStack.length = 0;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(clone(this.state));
    this.state = prev;
    this.repairSelection(this.activeIndex());
    this.emit();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(clone(this.state));
    this.state = next;
    this.repairSelection(this.activeIndex());
    this.emit();
    return true;
  }

  // ---------------------------------------------------------------- 页操作

  private guardWrite(): boolean {
    return !this.meta.readOnly;
  }

  private activeSectionIdAfter(idx: number): string | undefined {
    if (idx >= 0 && idx < this.state.slides.length) return this.state.slides[idx].sectionId;
    return this.state.slides[0]?.sectionId;
  }

  newSlide(layoutPart?: string, afterKey?: string | null): string | null {
    if (!this.guardWrite()) return null;
    this.pushUndo();
    const after = afterKey === undefined ? this.activeKey : afterKey;
    const afterIdx = after ? this.indexOf(after) : -1;
    const key = `tmp:${this.state.nextTemp}`;
    this.state.nextTemp += 1;
    const created: LocalSlide = {
      key,
      kind: "new",
      part: null,
      id: -this.state.nextTemp,
      title: "",
      hidden: false,
      transition: { ...EMPTY_TRANSITION },
      sectionId: this.activeSectionIdAfter(afterIdx),
      notesPreview: "",
      outline: [],
      commentCount: 0,
      layoutPart: layoutPart ?? defaultLayoutPart(this.meta),
      notes: "",
    };
    const insertAt = afterIdx >= 0 ? afterIdx + 1 : this.state.slides.length;
    this.state.slides.splice(insertAt, 0, created);
    this.afterInsert(key);
    return key;
  }

  duplicateSlide(key?: string): string | null {
    if (!this.guardWrite()) return null;
    const srcKey = key ?? this.activeKey;
    const src = this.slideByKey(srcKey);
    if (!src) return null;
    this.pushUndo();
    const srcIdx = this.indexOf(src.key);
    const newKey = `tmp:${this.state.nextTemp}`;
    this.state.nextTemp += 1;
    const dup: LocalSlide = {
      key: newKey,
      kind: "new",
      part: null,
      id: -this.state.nextTemp,
      title: src.title,
      hidden: src.hidden,
      transition: { ...src.transition },
      sectionId: src.sectionId,
      notesPreview: src.notesPreview,
      outline: clone(src.outline),
      commentCount: src.commentCount,
      layoutPart: src.layoutPart,
      dupOf: src.kind === "orig" ? origPart(src) : undefined,
      notes: src.notes,
    };
    this.state.slides.splice(srcIdx + 1, 0, dup);
    // 源页正文还没载入时先载入源页，复制出来的新页才能立刻画出来
    if (src.notes === null) dup.notes = null;
    this.afterInsert(newKey);
    void this.ensureSlide(newKey);
    return newKey;
  }

  private afterInsert(key: string): void {
    this.selection.clear();
    this.selection.add(key);
    this.activeKey = key;
    this.anchorKey = key;
    this.pruneSections();
    this.emit();
  }

  deleteSlides(keys?: string[]): boolean {
    if (!this.guardWrite()) return false;
    const targets = new Set(keys?.length ? keys : [...this.selection, this.activeKey ?? ""]);
    const remaining = this.state.slides.filter((s) => !targets.has(s.key));
    if (!remaining.length || remaining.length === this.state.slides.length) return false;
    this.pushUndo();
    const firstIdx = this.state.slides.findIndex((s) => targets.has(s.key));
    this.state.slides = remaining;
    for (const k of targets) this.selection.delete(k);
    if (!this.selection.size) this.selection.add(this.activeKey ?? "");
    this.repairSelection(firstIdx);
    this.pruneSections();
    this.emit();
    return true;
  }

  moveSlides(keys: string[], targetKey: string, pos: "before" | "after"): boolean {
    if (!this.guardWrite()) return false;
    const dragSet = new Set(keys);
    const dragged = this.state.slides.filter((s) => dragSet.has(s.key));
    if (!dragged.length || dragSet.has(targetKey)) return false;
    this.pushUndo();
    const remaining = this.state.slides.filter((s) => !dragSet.has(s.key));
    const tIdx = remaining.findIndex((s) => s.key === targetKey);
    const insertAt = tIdx < 0 ? (pos === "before" ? 0 : remaining.length) : tIdx + (pos === "after" ? 1 : 0);
    const neighbor = remaining[insertAt - 1] ?? remaining[insertAt];
    if (neighbor) {
      const sec = neighbor.sectionId;
      if (sec !== undefined) for (const d of dragged) d.sectionId = sec;
    }
    this.state.slides = [...remaining.slice(0, insertAt), ...dragged, ...remaining.slice(insertAt)];
    this.pruneSections();
    this.emit();
    return true;
  }

  hideSlides(keys: string[], hidden: boolean): void {
    if (!this.guardWrite()) return;
    const targets = new Set(keys.length ? keys : [this.activeKey ?? ""]);
    const affected = this.state.slides.filter((s) => targets.has(s.key));
    if (!affected.length || affected.every((s) => s.hidden === hidden)) return;
    this.pushUndo();
    for (const s of affected) s.hidden = hidden;
    this.emit();
  }

  // ---------------------------------------------------------------- 备注

  beginNotesEdit(key: string): void {
    if (!this.guardWrite()) return;
    const s = this.slideByKey(key);
    if (!s) return;
    this.pushUndo();
  }

  setNotes(key: string, text: string): void {
    if (!this.guardWrite()) return;
    const s = this.slideByKey(key);
    if (!s) return;
    if (s.notes === text) return;
    s.notes = text;
    s.notesPreview = notesPreviewOf(text);
    this.emit();
  }

  // ---------------------------------------------------------------- 节操作

  private pruneSections(): void {
    const ordered: LocalSection[] = [];
    const byId = new Map(this.state.sections.map((s) => [s.id, s]));
    const seen = new Set<string>();
    for (const sl of this.state.slides) {
      const id = sl.sectionId;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ordered.push(byId.get(id) ?? { id, name: tr("新建节") });
    }
    this.state.sections = ordered;
  }

  addSection(beforeKey?: string): string | null {
    if (!this.guardWrite()) return null;
    const key = beforeKey ?? this.activeKey;
    const idx = key ? this.indexOf(key) : -1;
    if (idx < 0) return null;
    this.pushUndo();
    const oldSec = this.state.slides[idx].sectionId;
    const id = `local:${this.state.nextSection}`;
    this.state.nextSection += 1;
    let end = idx + 1;
    while (end < this.state.slides.length && this.state.slides[end].sectionId === oldSec) end += 1;
    for (let i = idx; i < end; i++) this.state.slides[i].sectionId = id;
    const oldPos = oldSec ? this.state.sections.findIndex((s) => s.id === oldSec) : -1;
    const insertAt = oldPos >= 0 ? oldPos + 1 : this.state.sections.length;
    this.state.sections.splice(insertAt, 0, { id, name: tr("新建节") });
    this.pruneSections();
    this.emit();
    return id;
  }

  renameSection(id: string, name: string): void {
    if (!this.guardWrite()) return;
    const sec = this.state.sections.find((s) => s.id === id);
    const clean = name.trim();
    if (!sec || !clean || sec.name === clean) return;
    this.pushUndo();
    sec.name = clean;
    this.emit();
  }

  removeSection(id: string): void {
    if (!this.guardWrite()) return;
    const idx = this.state.sections.findIndex((s) => s.id === id);
    if (idx < 0) return;
    this.pushUndo();
    const inherit = this.state.sections[idx - 1]?.id ?? this.state.sections[idx + 1]?.id;
    for (const s of this.state.slides) if (s.sectionId === id) s.sectionId = inherit;
    this.state.sections.splice(idx, 1);
    this.pruneSections();
    this.emit();
  }

  moveSection(id: string, dir: -1 | 1): void {
    if (!this.guardWrite()) return;
    const idx = this.state.sections.findIndex((s) => s.id === id);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= this.state.sections.length) return;
    this.pushUndo();
    const otherId = this.state.sections[to].id;
    const blockOf = (sid: string) => {
      const start = this.state.slides.findIndex((s) => s.sectionId === sid);
      if (start < 0) return null;
      let end = start;
      while (end < this.state.slides.length && this.state.slides[end].sectionId === sid) end += 1;
      return { start, end };
    };
    const a = blockOf(id);
    const b = blockOf(otherId);
    if (a && b) {
      const first = a.start < b.start ? a : b;
      const second = a.start < b.start ? b : a;
      this.state.slides = [
        ...this.state.slides.slice(0, first.start),
        ...this.state.slides.slice(second.start, second.end),
        ...this.state.slides.slice(first.start, first.end),
        ...this.state.slides.slice(second.end),
      ];
    }
    const [sec] = this.state.sections.splice(idx, 1);
    this.state.sections.splice(to, 0, sec);
    this.pruneSections();
    this.emit();
  }

  // ---------------------------------------------------------------- 保存 / 重用

  async save(): Promise<SlidesWriteResult> {
    if (this.readOnly) throw new Error(this.readOnlyReason);
    await this.loadAll();
    const ops = this.pendingOps();
    if (!ops.length) {
      return { mtime: this.mtime, size: 0, meta: this.meta, backupPath: "" };
    }
    const keepIdx = this.activeIndex();
    const res = await slidesApi.write(this.token, this.mtime, ops);
    this.adoptResult(res.meta, res.mtime, keepIdx);
    void res.size;
    void res.backupPath;
    return res;
  }

  adoptResult(meta: SlidesMeta, mtime: number, keepIdx: number): void {
    this.meta = meta;
    this.mtime = mtime;
    this.state = stateFromMeta(meta);
    this.undoStack = [];
    this.redoStack = [];
    this.slideCache.clear();
    this.loading.clear();
    for (const k of Object.keys(this.baseNotes)) delete this.baseNotes[k];
    this.selection.clear();
    const keys = this.state.slides.map((s) => s.key);
    const idx = Math.max(0, Math.min(keys.length - 1, keepIdx));
    this.activeKey = keys[idx] ?? null;
    if (this.activeKey) {
      this.selection.add(this.activeKey);
      this.anchorKey = this.activeKey;
    }
    this.emit();
    if (this.activeKey) void this.ensureSlide(this.activeKey);
  }

  /** 跨文件重用（桥端立即落盘）：本地有未保存改动时先保存，再用新 meta 重置。 */
  applyReuseResult(meta: SlidesMeta, mtime: number, firstInsertedIdx: number): void {
    this.adoptResult(meta, mtime, firstInsertedIdx);
  }

  /** 基准是否已落后（保存冲突 409 时需要提示重开）。 */
  markStale(): void {
    this.emit();
  }
}

export { titleFromOutline };
