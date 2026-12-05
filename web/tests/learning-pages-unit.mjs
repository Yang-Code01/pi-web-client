/**
 * 左目录与地图的「模型」（#869）：从问答与追问链算出一棵树和几块板。
 *
 * 这一层只回答「有哪几页、谁挂在谁下面、地图上有几块、每块哪几行」，不建节点也不量尺寸 ——
 * 页面那边（`toc.ts` / `map.ts`）负责摆与跳，探针负责量「点了是不是真到那儿了」。
 *
 * 为什么要单独拆：目录的缩进与地图的分块用的是**同一份层级**。两处各推一遍，迟早出现
 * 「目录里挂在 A 页下面的链，地图上跑到 B 块里」这种对不上的事。
 *
 *   node --experimental-strip-types web/tests/learning-pages-unit.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const { outlineOf } = await import("../src/learning/pages.ts");

const qa = (id, thread, q, at) => ({ id, thread, q, at, text: "{}" });
const chain = (id, parent, qaId, text, at) => ({
  id,
  parent,
  at,
  anchor: { qa: qaId, start: 0, end: 2, text },
  qaCount: 1,
  lastQuestion: "",
});

/** 主干两页 + 一条挂在第二页的链（两轮）+ 挂在链上的第二层。 */
function sample() {
  return outlineOf({
    hasOpening: true,
    qa: [
      qa("m1", "main", "索引为什么快", 10),
      qa("m2", "main", "它和哈希表差在哪", 20),
      qa("c1-1", "c-1", "那它怎么跳", 30),
      qa("c1-2", "c-1", "跳过谁", 31),
      qa("c2-1", "c-2", "跳过的那些去哪儿了", 40),
    ],
    chains: [chain("c-1", null, "m2", "第二页那段话", 30), chain("c-2", "c-1", "c1-1", "链里那段话", 40)],
  });
}

test("目录只列页：主干每个问答一行，开题排最前", () => {
  const { toc } = sample();
  assert.deepEqual(
    toc.map((page) => [page.key, page.kind, page.q]),
    [
      ["opening", "opening", ""],
      ["m1", "main", "索引为什么快"],
      ["m2", "main", "它和哈希表差在哪"],
    ],
  );
});

test("追问链挂在它出自的那一页下：缩进一级，并带着出处原文", () => {
  const { toc } = sample();
  const first = toc.find((page) => page.key === "m1");
  const second = toc.find((page) => page.key === "m2");
  assert.deepEqual(first.chains, [], "第一页上什么都没挂");
  assert.equal(second.chains.length, 1);
  const node = second.chains[0];
  assert.equal(node.id, "c-1");
  assert.equal(node.depth, 1, "挂在页下：缩进一级");
  assert.equal(node.anchor, "第二页那段话", "目录里要能看出它从哪段话长出来");
  assert.equal(node.q, "那它怎么跳", "这一行写它自己的第一句问题");
  assert.deepEqual(
    node.rows.map((row) => row.key),
    ["c1-1", "c1-2"],
    "这条线的每一行都在，供地图与跳转用",
  );
});

test("往下再长的链：挂在父链下，缩进再进一级", () => {
  const { toc } = sample();
  const node = toc.find((page) => page.key === "m2").chains[0];
  assert.equal(node.children.length, 1);
  assert.equal(node.children[0].id, "c-2");
  assert.equal(node.children[0].depth, 2);
  assert.equal(node.children[0].anchor, "链里那段话");
});

test("地图：一条线一块，底稿在前、主干其次、链按长出顺序往后排", () => {
  const { toc, blocks } = sample();
  assert.deepEqual(
    blocks.map((block) => [block.kind, block.rows.length]),
    [
      ["opening", 0],
      ["main", 2],
      ["chain", 2],
      ["chain", 1],
    ],
  );
  assert.deepEqual(
    blocks[1].rows.map((row) => row.key),
    ["m1", "m2"],
    "主干一块里是主干的问答，按先后",
  );
  assert.equal(blocks[2].depth, 1, "链块在地图上比主干缩进一级");
  assert.equal(blocks[3].depth, 2);
  // 目录与地图用的是同一份层级：目录里第一层的链，在地图上也是第一层。
  assert.equal(toc.find((page) => page.key === "m2").chains[0].id, blocks[2].key);
});

test("没有开题就没有底稿那一块；一页都没有时目录是空的、地图上留一块空板", () => {
  const empty = outlineOf({ hasOpening: false, qa: [], chains: [] });
  assert.deepEqual(empty.toc, []);
  // 什么都不显示的话，地图上就是一片空白 —— 用户会以为它坏了。
  assert.deepEqual(
    empty.blocks.map((block) => [block.key, block.kind, block.rows.length]),
    [["main", "main", 0]],
  );
  const onlyMain = outlineOf({ hasOpening: false, qa: [qa("m1", "main", "问", 1)], chains: [] });
  assert.deepEqual(
    onlyMain.blocks.map((block) => block.kind),
    ["main"],
  );
});

test("锚点指向一条不在了的问答：那条链进「找不到出处」，不硬塞进别人的页", () => {
  const { toc, orphans, blocks } = outlineOf({
    hasOpening: false,
    qa: [qa("m1", "main", "问", 1), qa("c1-1", "c-1", "追问", 2)],
    chains: [chain("c-1", null, "m9", "已经删掉的那一页", 2)],
  });
  assert.deepEqual(
    toc.flatMap((page) => page.chains.map((node) => node.id)),
    [],
  );
  assert.deepEqual(
    orphans.map((node) => [node.id, node.depth]),
    [["c-1", 1]],
  );
  // 地图上照样给它一块：用户还能点进那条链。
  assert.deepEqual(
    blocks.map((block) => block.key),
    ["main", "c-1"],
  );
});

test("父链不存在 / 两条链互相认爹：不无限递归，也不丢节点", () => {
  const looped = outlineOf({
    hasOpening: false,
    qa: [qa("m1", "main", "问", 1), qa("a-1", "c-a", "甲", 2), qa("b-1", "c-b", "乙", 3)],
    chains: [chain("c-a", "c-b", "m1", "甲从那来", 2), chain("c-b", "c-a", "a-1", "乙从那来", 3)],
  });
  const seen = [];
  const walk = (node) => {
    seen.push(node.id);
    for (const child of node.children) walk(child);
  };
  for (const page of looped.toc) for (const node of page.chains) walk(node);
  for (const node of looped.orphans) walk(node);
  assert.deepEqual(seen.sort(), ["c-a", "c-b"], "两条都在，各出现一次");
  assert.equal(looped.blocks.length, 3, "一块主干 + 两条链");
});

test("开题那一块没有行：它是「底稿」，跳过去看的是那段底稿本身", () => {
  const { blocks } = outlineOf({ hasOpening: true, qa: [], chains: [] });
  assert.deepEqual(
    blocks.map((block) => [block.key, block.kind, block.rows.length]),
    [["opening", "opening", 0]],
  );
});
