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
  | { code: "no-actors" }
  | { code: "unknown-actor"; id: string }
  | { code: "no-note" }
  | { code: "bad-child" }
  | { code: "unknown-rel" }
  | { code: "no-title" };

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
