/**
 * 结构化图的**规则**（#874–#876）：模型给的数据什么算能画、越界时降级成一句什么原因。
 *
 * 为什么单独一个文件、而不是散在每个视图里：这些上限（几层、几条、几个角色）同时被三处用到 ——
 * 提示词（`spec.md` 里写着同样的数）、读者（这里）、测试（`web/tests/learning-views-unit.mjs`）。
 * 散开写上三遍迟早对不上，而且「哪张图降级了、为什么」就成了每个视图自己一套说法。
 *
 * 两条口径：
 * - **读数据不抛错**：坏形状返回 `{ ok: false, problem }`，那一张图降级成一行原因，别的块照画。
 * - **只警告不拦**：缺一句大白话、关系词不在白名单里这类，`warns` 里记一笔，图照样画出来
 *   （页面尽量把模型给的东西显示出来，比白屏有用）。
 */
import type { Block } from "./stream.ts";

/** 一张结构化图能用的上限（`spec.md` 里写的数与这里必须一致，测试钉住）。 */
export const LIMITS = {
  /** 层级树：最多五层（根算第一层）。 */
  treeDepth: 5,
  /** 层级树：同一层最多十项。 */
  treeWidth: 10,
  /** 关联：中心最多连十条。 */
  webLinks: 10,
  /** 时序：最多五个角色。 */
  flowActors: 5,
  /** 时序：最多十步。 */
  flowSteps: 10,
  /** 对比：最少两样（一样东西不叫对比）、最多四样（窄窗再宽就挤了）。 */
  compareMin: 2,
  compareItems: 4,
  /** 对比：最多几个方面。 */
  compareRows: 8,
  /** 一层套一层：最少两层、最多六层。 */
  layersMin: 2,
  layers: 6,
  /** 实物片段：页面上最多铺几行代码（多的截掉，别把一条回答撑成一千行）。 */
  instanceLines: 24,
  /** 实物片段：最多标几行。 */
  instanceMarks: 12,
  /** 时间线：最多十件事。 */
  timelineEvents: 10,
  /** 按比例：最少两样、最多八样。 */
  scaleMin: 2,
  scaleItems: 8,
  /** 因果链：最少两环（一环不是链）、最多六环。 */
  causeMin: 2,
  cause: 6,
  /** 比喻：最多 6 对「像的地方」（再多就不是一个比喻了）。 */
  analogyPairs: 6,
  /** 公式：最多解释 8 个符号（一屏读不完就该拆成两句）。 */
  formulaParts: 8,
  /** 公式：TeX 源码上限（再长就不是一句公式）。 */
  formulaTex: 400,
} as const;

/**
 * 关联图的关系词（11 项白名单）。存 id 不存译文：id 稳定、能进三语词典，
 * 模型写中文「依赖」也对不上，所以 `spec.md` 里要求它写这些 id。
 */
export const RELS = [
  "part-of",
  "has",
  "uses",
  "depends-on",
  "causes",
  "prevents",
  "similar-to",
  "contrast",
  "before",
  "instance-of",
  "replaces",
] as const;

export type Rel = (typeof RELS)[number];

/**
 * 为什么这张图不画（前九个是**降级**的理由，后四个是**只警告**的理由）。
 * `max` / `id` 是拼那句人话要用的数。
 */
export type Problem =
  | { code: "bad-shape" }
  | { code: "no-root" }
  | { code: "too-deep"; max: number }
  | { code: "too-wide"; max: number }
  | { code: "no-center" }
  | { code: "empty" }
  | { code: "too-many"; max: number }
  | { code: "too-long"; max: number }
  | { code: "no-actors" }
  | { code: "unknown-actor"; id: string }
  | { code: "too-few"; min: number }
  | { code: "misaligned"; id: string }
  | { code: "bad-value"; id: string }
  | { code: "no-note" }
  | { code: "bad-child" }
  | { code: "unknown-rel" }
  | { code: "no-title" }
  | { code: "bad-line" }
  | { code: "no-breaks" }
  | { code: "no-parts" }
  | { code: "no-read" };

/** 一个读者的结果：能用就给值（外加几条警告），不能用就说明原因。 */
export type Read<T> = { ok: true; value: T; warns: Problem[] } | { ok: false; problem: Problem };

/** 取一个字符串字段（去空白）。不是字符串就是空串 —— 别把 `null` 印成 "null"。 */
export function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 取一个对象字段；数组与 `null` 都不算对象。 */
function obj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 取一个数组字段；不是数组就是空数组。 */
function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// ---------------------------------------------------------------- 层级树

export interface TreeNode {
  name: string;
  note: string;
  children: TreeNode[];
}

export interface Tree {
  root: TreeNode;
}

/**
 * 递归读一棵树。深度超了**当场停**（不继续往下走）：模型的坏数据可能很深，
 * 读到底再报错等于先替它建一张很深的树。
 */
export function readTree(block: Block): Read<Tree> {
  const root = obj(block.root);
  if (!root || !str(root.name)) return { ok: false, problem: { code: "no-root" } };
  const warns: Problem[] = [];
  let problem: Problem | null = null;

  const walk = (raw: Record<string, unknown>, depth: number): TreeNode => {
    const out: TreeNode = { name: str(raw.name), note: str(raw.note), children: [] };
    if (depth >= LIMITS.treeDepth) {
      // 还有孩子却已经在最底层：这张图放不下，整张降级（继续读下去也没意义）。
      if (arr(raw.children).length) problem ??= { code: "too-deep", max: LIMITS.treeDepth };
      return out;
    }
    const kids = arr(raw.children);
    if (kids.length > LIMITS.treeWidth) problem ??= { code: "too-wide", max: LIMITS.treeWidth };
    for (const kid of kids.slice(0, LIMITS.treeWidth)) {
      const node = obj(kid);
      if (!node || !str(node.name)) {
        warns.push({ code: "bad-child" });
        continue;
      }
      out.children.push(walk(node, depth + 1));
    }
    return out;
  };

  const tree = { root: walk(root, 1) };
  if (!tree.root.name) return { ok: false, problem: { code: "no-root" } };
  if (problem) return { ok: false, problem };
  return { ok: true, value: tree, warns: [...warns, ...missingNotes(tree.root)] };
}

/** 缺大白话的节点：只警告，那一行照样画真术语（用户至少还看得见结构）。 */
function missingNotes(root: TreeNode): Problem[] {
  const out: Problem[] = [];
  const walk = (node: TreeNode): void => {
    if (!node.note) out.push({ code: "no-note" });
    for (const kid of node.children) walk(kid);
  };
  walk(root);
  return out;
}

// ---------------------------------------------------------------- 关联

export interface WebLink {
  name: string;
  note: string;
  /** 白名单里的 id，或者模型原样写的那个词（不在白名单时照样显示）。 */
  rel: string;
}

export interface Web {
  center: string;
  links: WebLink[];
}

export function readWeb(block: Block): Read<Web> {
  const center = str(obj(block.center)?.name);
  if (!center) return { ok: false, problem: { code: "no-center" } };
  const raw = arr(block.links);
  if (!raw.length) return { ok: false, problem: { code: "empty" } };
  if (raw.length > LIMITS.webLinks) return { ok: false, problem: { code: "too-many", max: LIMITS.webLinks } };

  const links: WebLink[] = [];
  const warns: Problem[] = [];
  for (const item of raw) {
    const link = obj(item);
    const name = str(link?.name);
    if (!name) {
      warns.push({ code: "bad-shape" });
      continue;
    }
    const rel = str(link?.rel);
    if (!rel) warns.push({ code: "bad-shape" });
    else if (!(RELS as readonly string[]).includes(rel)) warns.push({ code: "unknown-rel" });
    if (!str(link?.note)) warns.push({ code: "no-note" });
    links.push({ name, note: str(link?.note), rel });
  }
  if (!links.length) return { ok: false, problem: { code: "empty" } };
  return { ok: true, value: { center, links }, warns };
}

// ---------------------------------------------------------------- 时序

export interface FlowActor {
  id: string;
  name: string;
}

export interface FlowStep {
  from: string;
  to: string;
  at: string;
  title: string;
  body: string;
}

export interface Flow {
  actors: FlowActor[];
  steps: FlowStep[];
}

export function readFlow(block: Block): Read<Flow> {
  const actors = readActors(block.actors);
  if (!actors.ok) return { ok: false, problem: actors.problem };
  const steps = readSteps(block.steps, new Set(actors.value.map((actor) => actor.id)));
  if (!steps.ok) return { ok: false, problem: steps.problem };
  return { ok: true, value: { actors: actors.value, steps: steps.value }, warns: [...actors.warns, ...steps.warns] };
}

/** 角色表：≤5 个，`id` 必有（它是步骤引用的键），`name` 没写就退成 id。 */
function readActors(
  raw: unknown,
): { ok: true; value: FlowActor[]; warns: Problem[] } | { ok: false; problem: Problem } {
  const list = arr(raw);
  if (!list.length) return { ok: false, problem: { code: "no-actors" } };
  if (list.length > LIMITS.flowActors) return { ok: false, problem: { code: "too-many", max: LIMITS.flowActors } };
  const actors: FlowActor[] = [];
  const warns: Problem[] = [];
  for (const item of list) {
    const actor = obj(item);
    const id = str(actor?.id);
    if (!id) {
      warns.push({ code: "bad-shape" });
      continue;
    }
    actors.push({ id, name: str(actor?.name) || id });
  }
  if (!actors.length) return { ok: false, problem: { code: "no-actors" } };
  return { ok: true, value: actors, warns };
}

/** 步骤：≤10 步，`from` / `to` 必须在角色表里（引用不存在的那一列，整张画不出来）。 */
function readSteps(
  raw: unknown,
  known: Set<string>,
): { ok: true; value: FlowStep[]; warns: Problem[] } | { ok: false; problem: Problem } {
  const list = arr(raw);
  if (!list.length) return { ok: false, problem: { code: "empty" } };
  if (list.length > LIMITS.flowSteps) return { ok: false, problem: { code: "too-many", max: LIMITS.flowSteps } };
  const steps: FlowStep[] = [];
  const warns: Problem[] = [];
  for (const item of list) {
    const step = obj(item);
    const from = str(step?.from);
    const to = str(step?.to);
    const missing = [from, to].find((id) => id && !known.has(id));
    if (missing) return { ok: false, problem: { code: "unknown-actor", id: missing } };
    const title = str(step?.title);
    if (!title) warns.push({ code: "no-title" });
    steps.push({ from, to, at: str(step?.at), title, body: str(step?.body) });
  }
  return { ok: true, value: steps, warns };
}

// ---------------------------------------------------------------- 对比（#875）

export interface CompareItem {
  name: string;
}

export interface CompareRow {
  aspect: string;
  /** 与 `items` 一一对应（`values[i]` 是第 i 样东西在这个方面的样子）。 */
  values: string[];
}

export interface Compare {
  items: CompareItem[];
  rows: CompareRow[];
  bottom: string;
}

/** 名字也好、字符串也好，都收下：模型有时把 `items` 写成 `["内存","磁盘"]`。 */
function nameOf(raw: unknown): string {
  return str(raw) || str(obj(raw)?.name);
}

export function readCompare(block: Block): Read<Compare> {
  const items = arr(block.items)
    .map(nameOf)
    .filter((name) => name);
  if (items.length < LIMITS.compareMin) return { ok: false, problem: { code: "too-few", min: LIMITS.compareMin } };
  if (items.length > LIMITS.compareItems) return { ok: false, problem: { code: "too-many", max: LIMITS.compareItems } };
  const rawRows = arr(block.rows);
  if (!rawRows.length) return { ok: false, problem: { code: "empty" } };
  if (rawRows.length > LIMITS.compareRows) return { ok: false, problem: { code: "too-many", max: LIMITS.compareRows } };

  const rows: CompareRow[] = [];
  const warns: Problem[] = [];
  for (const raw of rawRows) {
    const row = obj(raw);
    const aspect = str(row?.aspect);
    if (!aspect) {
      warns.push({ code: "bad-shape" });
      continue;
    }
    const rawValues = arr(row?.values);
    // 列数与值数必须一一对应：对不齐就说清是哪一行，别把错位的那张表画出来（读起来全是错的）。
    if (rawValues.length !== items.length) return { ok: false, problem: { code: "misaligned", id: aspect } };
    rows.push({ aspect, values: rawValues.map(str) });
  }
  if (!rows.length) return { ok: false, problem: { code: "empty" } };
  return { ok: true, value: { items: items.map((name) => ({ name })), rows, bottom: str(block.bottom) }, warns };
}

// ---------------------------------------------------------------- 一层套一层

export interface Layer {
  name: string;
  note: string;
}

export interface Layers {
  layers: Layer[];
}

export function readLayers(block: Block): Read<Layers> {
  const raw = arr(block.layers);
  if (raw.length < LIMITS.layersMin) return { ok: false, problem: { code: "too-few", min: LIMITS.layersMin } };
  if (raw.length > LIMITS.layers) return { ok: false, problem: { code: "too-many", max: LIMITS.layers } };
  const layers: Layer[] = [];
  const warns: Problem[] = [];
  for (const item of raw) {
    const note = str(obj(item)?.note);
    const name = nameOf(item);
    if (!name) {
      warns.push({ code: "bad-shape" });
      continue;
    }
    if (!note) warns.push({ code: "no-note" });
    layers.push({ name, note });
  }
  if (layers.length < LIMITS.layersMin) return { ok: false, problem: { code: "too-few", min: LIMITS.layersMin } };
  return { ok: true, value: { layers }, warns };
}

// ---------------------------------------------------------------- 实物片段

export interface InstanceMark {
  /** 从 1 起的行号（与编辑器、与模型读到的行号一致）。 */
  line: number;
  note: string;
}

export interface InstanceRow {
  label: string;
  value: string;
}

export interface Instance {
  lang: string;
  /** 代码按行拆好（页面再按 `instanceLines` 截断）。空数组 = 走「标签-值」那一套。 */
  code: string[];
  marks: InstanceMark[];
  rows: InstanceRow[];
}

export function readInstance(block: Block): Read<Instance> {
  const code = text2lines(str(block.code));
  const rows = readRows(block.rows);
  if (!code.length && !rows.length) return { ok: false, problem: { code: "empty" } };

  const raw = arr(block.marks);
  if (raw.length > LIMITS.instanceMarks) return { ok: false, problem: { code: "too-many", max: LIMITS.instanceMarks } };
  const marks: InstanceMark[] = [];
  const warns: Problem[] = [];
  for (const item of raw) {
    const line = Number(obj(item)?.line);
    const note = str(obj(item)?.note);
    // 行号必须是这段代码里真有的那一行：跳过去并警告，不连累整张代码块。
    if (!Number.isInteger(line) || line < 1 || line > code.length) {
      warns.push({ code: "bad-line" });
      continue;
    }
    if (!note) warns.push({ code: "no-note" });
    marks.push({ line, note });
  }
  return { ok: true, value: { lang: str(block.lang), code, marks, rows }, warns };
}

/** 「标签 - 值」那张表（没有代码的时候用它）。空行（标签与值都没写）直接不收。 */
function readRows(raw: unknown): InstanceRow[] {
  const rows: InstanceRow[] = [];
  for (const item of arr(raw)) {
    const label = str(obj(item)?.label);
    const value = str(obj(item)?.value);
    if (!label && !value) continue;
    rows.push({ label, value });
  }
  return rows;
}

/** 一段代码按行拆开，两端的空行不算（模型常在前面多写一个换行）。 */
function text2lines(code: string): string[] {
  if (!code.trim()) return [];
  const lines = code.split(/\r?\n/);
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

// ---------------------------------------------------------------- 时间线

export interface TimelineEvent {
  at: string;
  title: string;
  body: string;
}

export interface Timeline {
  events: TimelineEvent[];
}

export function readTimeline(block: Block): Read<Timeline> {
  const raw = arr(block.events);
  if (!raw.length) return { ok: false, problem: { code: "empty" } };
  if (raw.length > LIMITS.timelineEvents)
    return { ok: false, problem: { code: "too-many", max: LIMITS.timelineEvents } };
  const events: TimelineEvent[] = [];
  const warns: Problem[] = [];
  for (const item of raw) {
    const event = obj(item);
    const title = str(event?.title);
    if (!title) warns.push({ code: "no-title" });
    events.push({ at: str(event?.at), title, body: str(event?.body) });
  }
  if (events.every((event) => !event.title && !event.body)) return { ok: false, problem: { code: "empty" } };
  return { ok: true, value: { events }, warns };
}

// ---------------------------------------------------------------- 按比例

export interface ScaleItem {
  name: string;
  value: number;
}

export interface Scale {
  items: ScaleItem[];
  /** 最大那样东西的数值：每根条的宽度按 `value / max` 算。 */
  max: number;
}

export function readScale(block: Block): Read<Scale> {
  const raw = arr(block.items);
  if (raw.length < LIMITS.scaleMin) return { ok: false, problem: { code: "too-few", min: LIMITS.scaleMin } };
  if (raw.length > LIMITS.scaleItems) return { ok: false, problem: { code: "too-many", max: LIMITS.scaleItems } };
  const items: ScaleItem[] = [];
  const warns: Problem[] = [];
  for (const item of raw) {
    const name = nameOf(item);
    // 数字写法（`items:[3,5]`）读不出名字，下一行本就当 bad-value 降级：不给它「已兼容」的假象。
    const value = Number(obj(item)?.value ?? Number.NaN);
    // 数值是这张图的全部内容：读不出来、或者写了个负数（长度没有负的），整张不画。
    if (!name || !Number.isFinite(value) || value < 0) {
      return { ok: false, problem: { code: "bad-value", id: name || "?" } };
    }
    items.push({ name, value });
  }
  const max = items.reduce((top, item) => Math.max(top, item.value), 0);
  // 全是 0：画出来是一排空条，等于什么都没说。
  if (max <= 0) return { ok: false, problem: { code: "bad-value", id: items[0]?.name ?? "?" } };
  return { ok: true, value: { items, max }, warns };
}

// ---------------------------------------------------------------- 因果链（#876）

export interface CauseLink {
  title: string;
  note: string;
}

export interface Cause {
  links: CauseLink[];
}

/** 一环：`chain` 里写字符串也行（只记那一环的名字），写 `{name,note}` 也行。 */
export function readCause(block: Block): Read<Cause> {
  const raw = arr(block.chain);
  if (!raw.length) return { ok: false, problem: { code: "empty" } };
  if (raw.length < LIMITS.causeMin) return { ok: false, problem: { code: "too-few", min: LIMITS.causeMin } };
  if (raw.length > LIMITS.cause) return { ok: false, problem: { code: "too-many", max: LIMITS.cause } };
  const links: CauseLink[] = [];
  const warns: Problem[] = [];
  for (const item of raw) {
    const link = obj(item);
    const title = str(item) || str(link?.name) || str(link?.title) || str(link?.step);
    if (!title) {
      warns.push({ code: "bad-shape" });
      continue;
    }
    const note = str(link?.note);
    if (!note) warns.push({ code: "no-note" });
    links.push({ title, note });
  }
  if (links.length < LIMITS.causeMin) return { ok: false, problem: { code: "too-few", min: LIMITS.causeMin } };
  return { ok: true, value: { links }, warns };
}

// ---------------------------------------------------------------- 比喻（#876）

export interface AnalogyPair {
  left: string;
  right: string;
}

export interface Analogy {
  pairs: AnalogyPair[];
  /** 「哪里不像」：比喻必须写这一半，否则整张不画（只讲像的比喻会把人带偏）。 */
  breaks: string[];
}

/** 一对「像的地方」：`{left,right}` / `{a,b}` / `["左","右"]` 三种写法都收。 */
function pairOf(item: unknown): AnalogyPair | null {
  if (Array.isArray(item)) {
    const left = str(item[0]);
    return left ? { left, right: str(item[1]) } : null;
  }
  const pair = obj(item);
  const left = str(pair?.left) || str(pair?.a) || str(pair?.from);
  if (!left) return null;
  return { left, right: str(pair?.right) || str(pair?.b) || str(pair?.to) };
}

export function readAnalogy(block: Block): Read<Analogy> {
  const raw = arr(block.pairs);
  if (!raw.length) return { ok: false, problem: { code: "empty" } };
  if (raw.length > LIMITS.analogyPairs) return { ok: false, problem: { code: "too-many", max: LIMITS.analogyPairs } };
  const pairs: AnalogyPair[] = [];
  const warns: Problem[] = [];
  for (const item of raw) {
    const pair = pairOf(item);
    if (!pair) {
      warns.push({ code: "bad-shape" });
      continue;
    }
    if (!pair.right) warns.push({ code: "bad-shape" });
    pairs.push(pair);
  }
  if (!pairs.length) return { ok: false, problem: { code: "empty" } };
  const breaks = breaksOf(block.breaks);
  if (!breaks.length) return { ok: false, problem: { code: "no-breaks" } };
  return { ok: true, value: { pairs, breaks }, warns };
}

/** 「哪里不像」：一句也行、几句也行（最多四条，再多就成另一段正文了）。 */
function breaksOf(raw: unknown): string[] {
  const list = typeof raw === "string" ? [raw] : arr(raw);
  return list.map(str).filter(Boolean).slice(0, 4);
}

// ---------------------------------------------------------------- 公式（#876）

export interface FormulaPart {
  sym: string;
  means: string;
}

export interface Formula {
  tex: string;
  parts: FormulaPart[];
  /** 一句大白话：这句公式怎么念、在说什么。 */
  read: string;
}

/** 公式由 `katex` 排版（懒加载），但「每个符号什么意思」必须由模型给，不给就不画。 */
export function readFormula(block: Block): Read<Formula> {
  const tex = str(block.tex);
  if (!tex) return { ok: false, problem: { code: "empty" } };
  if (tex.length > LIMITS.formulaTex) return { ok: false, problem: { code: "too-long", max: LIMITS.formulaTex } };
  const raw = arr(block.parts);
  if (!raw.length) return { ok: false, problem: { code: "no-parts" } };
  if (raw.length > LIMITS.formulaParts) return { ok: false, problem: { code: "too-many", max: LIMITS.formulaParts } };
  const parts: FormulaPart[] = [];
  const warns: Problem[] = [];
  for (const item of raw) {
    const part = obj(item);
    const sym = str(part?.sym);
    const means = str(part?.means);
    if (!sym || !means) {
      warns.push({ code: "bad-shape" });
      continue;
    }
    parts.push({ sym, means });
  }
  if (!parts.length) return { ok: false, problem: { code: "no-parts" } };
  const read = str(block.read);
  if (!read) return { ok: false, problem: { code: "no-read" } };
  return { ok: true, value: { tex, parts, read }, warns };
}
