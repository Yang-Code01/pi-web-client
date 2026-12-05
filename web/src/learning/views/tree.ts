/**
 * 层级树（#874）：谁包着谁。
 *
 * 为什么用缩进列表而不是 SVG：树最常见的坏法不是「画得不好看」，而是**太深**。SVG 里得自己算
 * 每个节点的坐标，五层十个孩子就是五十个坐标，字号变大还会互相压住；缩进列表由 CSS 排版，
 * 换主题、字号 200%、窄弹窗都只是「行更宽一点」，永远不会出现两个名字叠在一起。
 *
 * 结构与数据的关系由 `validate.ts` 的 `readTree` 管（深度 ≤5、每层 ≤10），这里只管摆。
 */
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Tree, TreeNode } from "../validate.ts";
import { readTree } from "../validate.ts";
import { drawFigure } from "./shared.ts";

/** 一个节点 + 它的子树。名字是那条腿，`note` 是紧挨着的一句大白话。 */
function nodeEl(node: TreeNode): HTMLElement {
  const li = el("li", "lp-tree-node");
  const head = el("div", "lp-tree-head");
  head.append(el("span", "lp-tree-name", node.name));
  if (node.note) head.append(el("span", "lp-tree-note", node.note));
  li.append(head);
  if (node.children.length) {
    const kids = el("ul", "lp-tree-kids");
    for (const kid of node.children) kids.append(nodeEl(kid));
    li.append(kids);
  }
  return li;
}

function paintTree(tree: Tree, fig: HTMLElement): void {
  const root = el("ul", "lp-tree-kids lp-tree-root");
  root.append(nodeEl(tree.root));
  fig.append(root);
}

/** `{"t":"view","kind":"tree","root":{name,note,children[]}}` → 一个 `<figure>`。 */
export function drawTree(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readTree(block), live, "lp-tree", paintTree);
}
