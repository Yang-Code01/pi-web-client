/**
 * 左目录与地图的「模型」（#869）：从问答与追问链算出一棵树和几块板。
 *
 * 这一层只回答「有哪几页、谁挂在谁下面、地图上有几块、每块哪几行」，不建节点也不量尺寸 ——
 * 页面那边（`toc.ts` / `map.ts`）负责摆与跳，探针负责量「点了是不是真到那儿了」。
 *
 * 为什么要单独拆：目录的缩进与地图的分块用的是**同一份层级**。两处各推一遍，迟早出现
 * 「目录里挂在 A 页下面的链，地图上跑到 B 块里」这种对不上的事。
 */
import type { ChainRow, QaRow } from "./api.ts";

/** 一条线上的一行：一次问答（地图里可以点的那一行）。 */
export interface LineRow {
  /** 问答 id：跳到这条问答用。 */
  key: string;
  q: string;
  at: number;
}

/** 左目录里的一条追问链（还能再往下长）。 */
export interface ChainNode {
  id: string;
  /** 这条链自己的第一句问题（还没有问答时是空串）。 */
  q: string;
  at: number;
  /** 缩进层级：挂在页下是 1，挂在链下再加一。 */
  depth: number;
  /** 它从哪段话长出来（目录里那行小字，也是「一眼看出出处」的那一句）。 */
  anchor: string;
  /** 那段话所在的问答（地图连线要接在这一行的中线上）。 */
  anchorQa: string;
  /** 这条线的每一行，按先后。 */
  rows: LineRow[];
  children: ChainNode[];
}

/** 左目录的一页：主干的一次问答，或者开题（底稿那一页）。 */
export interface TocPage {
  /** 页的主键：问答 id，开题是 `opening`。 */
  key: string;
  kind: "opening" | "main";
  q: string;
  at: number;
  chains: ChainNode[];
}

/** 地图的一块：一条线（底稿 / 主干 / 每条追问链），块里按先后一行一个问题。 */
export interface MapBlock {
  key: string;
  kind: "opening" | "main" | "chain";
  /** 链用它自己的第一句问题；底稿与主干由界面给名字（要过 `tr()`）。 */
  title: string;
  /** 在地图上缩进几级（主干 0，第一层链 1，再往下加）。 */
  depth: number;
  /** 它挂在哪一块下面（地图连线用）：主干的 id，或者父链的 id。没有就是根。 */
  parent?: string;
  /** 链从哪段话长出来（块头写它，行才是问题）。 */
  anchor?: string;
  /** 那段话所在的问答 id：连线接在父块那一行上。 */
  anchorQa?: string;
  rows: LineRow[];
}

export interface Outline {
  toc: TocPage[];
  blocks: MapBlock[];
  /**
   * 找不到出处的链：锚点那条问答已经不在了（那一页被删 / 落盘手改过）。目录末尾单独列出来，
   * 地图也照样给它一块 —— 链还在，就不该从页面上消失。
   */
  orphans: ChainNode[];
}

/** 缩进到这一层就不再往下画（写坏的数据 / 疯狂层叠时兜底，免得把一栏挤成一条线）。 */
const MAX_DEPTH = 8;

export function outlineOf(input: { qa: QaRow[]; chains?: ChainRow[]; hasOpening: boolean }): Outline {
  const byThread = groupByThread(input.qa ?? []);
  const chains = [...(input.chains ?? [])].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  const mainRows = rowsOf(byThread, "main");
  const { toc, pageOf } = buildPages(mainRows, input.hasOpening);
  const nodes = buildNodes(chains, byThread);
  const orphans = attach(chains, nodes, pageOf);
  assignDepth(nodes, toc, orphans);
  const blocks = buildBlocks(mainRows, toc, orphans);
  if (input.hasOpening) blocks.unshift({ key: "opening", kind: "opening", title: "", depth: 0, rows: [] });
  // 一页都没有（没开题、没主干、没链）就摆一块空板：地图上那一片空白只会让人以为坏了。
  if (!blocks.length) blocks.push({ key: "main", kind: "main", title: "", depth: 0, rows: [] });
  return { toc, blocks, orphans };
}

/** 页：开题（要的话）+ 主干每一次问答。 */
function buildPages(mainRows: LineRow[], hasOpening: boolean): { toc: TocPage[]; pageOf: Map<string, TocPage> } {
  const toc: TocPage[] = [];
  const pageOf = new Map<string, TocPage>();
  if (hasOpening) toc.push({ key: "opening", kind: "opening", q: "", at: 0, chains: [] });
  for (const row of mainRows) {
    const page: TocPage = { key: row.key, kind: "main", q: row.q, at: row.at, chains: [] };
    pageOf.set(row.key, page);
    toc.push(page);
  }
  return { toc, pageOf };
}

/** 每条链先立一个节点（还不挂）：行、第一句问题、出处都在这儿定下。 */
function buildNodes(chains: ChainRow[], byThread: Map<string, QaRow[]>): Map<string, ChainNode> {
  const nodes = new Map<string, ChainNode>();
  for (const chain of chains) {
    const rows = rowsOf(byThread, chain.id);
    nodes.set(chain.id, {
      id: chain.id,
      q: rows[0]?.q ?? "",
      at: chain.at,
      depth: 1,
      anchor: chain.anchor?.text ?? "",
      anchorQa: chain.anchor?.qa ?? "",
      rows,
      children: [],
    });
  }
  return nodes;
}

/**
 * 先按「父链」挂，剩下的挂到锚点所在的那一页上；两样都不成立（父链不在 / 会绕成环 / 锚点那一页没了）
 * 就是 `orphans` —— 链还在，页面不该把它藏起来。
 */
function attach(chains: ChainRow[], nodes: Map<string, ChainNode>, pageOf: Map<string, TocPage>): ChainNode[] {
  const attached = new Set<string>();
  for (const chain of chains) {
    const parent = chain.parent;
    if (!parent || parent === chain.id || !nodes.has(parent)) continue;
    if (loops(chain.id, parent, chains)) continue;
    nodes.get(parent)?.children.push(nodes.get(chain.id)!);
    attached.add(chain.id);
  }
  const orphans: ChainNode[] = [];
  for (const chain of chains) {
    if (attached.has(chain.id)) continue;
    const node = nodes.get(chain.id)!;
    const page = pageOf.get(String(chain.anchor?.qa ?? ""));
    if (page) page.chains.push(node);
    else orphans.push(node);
  }
  return orphans;
}

/** 深度在挂完之后一次算完：同一份深度既给目录缩进，也给地图分列。 */
function assignDepth(nodes: Map<string, ChainNode>, toc: TocPage[], orphans: ChainNode[]): void {
  const placed = new Set<string>();
  const place = (node: ChainNode, depth: number): void => {
    if (placed.has(node.id)) return;
    placed.add(node.id);
    node.depth = Math.min(depth, MAX_DEPTH);
    for (const child of node.children) place(child, depth + 1);
  };
  for (const page of toc) for (const node of page.chains) place(node, 1);
  // 孤儿链照常往下展开：place() 的 placed 集合挡得住环；清空 children 反而会把子链从目录和地图上揩掉。
  for (const node of orphans) place(node, 1);
  for (const node of nodes.values()) if (!placed.has(node.id)) place(node, 1);
}

/** 地图：主干一块，然后每条链一块（深度优先，父链在前；`parent` 是连线用的挂点）。 */
function buildBlocks(mainRows: LineRow[], toc: TocPage[], orphans: ChainNode[]): MapBlock[] {
  const blocks: MapBlock[] = [];
  // 一页都没有就摆一块空板：地图上那一片空白只会让人以为坏了。
  if (mainRows.length) blocks.push({ key: "main", kind: "main", title: "", depth: 0, rows: mainRows });
  const push = (node: ChainNode, parent: string): void => {
    blocks.push({
      key: node.id,
      kind: "chain",
      title: node.q,
      depth: node.depth,
      parent,
      anchor: node.anchor,
      anchorQa: node.anchorQa,
      rows: node.rows,
    });
    for (const child of node.children) push(child, node.id);
  };
  // 挂在某一页上的链：它的父块是主干那块（开题页没有问答，锚点落不上去）。
  for (const page of toc) for (const node of page.chains) push(node, "main");
  for (const node of orphans) push(node, "main");
  return blocks;
}

/** 问答按线程分组（老文件没有 `thread`，按主干算，与页面上的口径一致）。 */
function groupByThread(qa: QaRow[]): Map<string, QaRow[]> {
  const groups = new Map<string, QaRow[]>();
  for (const row of qa) {
    const thread = row.thread ?? "main";
    const rows = groups.get(thread) ?? [];
    rows.push(row);
    groups.set(thread, rows);
  }
  return groups;
}

/** 一条线的行：按时间排，时间一样就按 id（跟桥那边的顺序一致）。 */
function rowsOf(byThread: Map<string, QaRow[]>, thread: string): LineRow[] {
  return [...(byThread.get(thread) ?? [])]
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    .map((row) => ({ key: row.id, q: row.q, at: row.at }));
}

/** 把 `child` 挂到 `parent` 下面会不会绕成环：沿着 parent 的父链往上走，撞上 child 就是环。 */
function loops(child: string, parent: string, chains: ChainRow[]): boolean {
  const up = new Map(chains.map((chain) => [chain.id, chain.parent]));
  const seen = new Set<string>([parent]);
  for (let cur = up.get(parent); cur; cur = up.get(cur)) {
    if (cur === child) return true;
    if (seen.has(cur)) return false; // 上游自己已经成环：别再往下走
    seen.add(cur);
  }
  return false;
}
