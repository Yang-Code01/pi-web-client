/**
 * 跨对话搜索纯函数测试（D639）：对齐 `threads-recall.test.ts` 的接缝。
 * 覆盖：编辑覆盖、撤回原文排除、多词 AND、类型/发送者/对话/方向/时间过滤、分页上限、文件在盘/缺失标记。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { searchEntries, type SearchDeps } from "../src/search-core.ts";
import type { Entry } from "../src/history.ts";

const ME = "node-me";
const ZHANG = "node-zhang";
const LISI = "node-lisi";
const GRP = "grp-dev-1";

const from = (nodeId: string, nickname = nodeId) => ({ nodeId, nickname, hostname: "h", port: 1 });
const msg = (id: string, over: Partial<Entry> = {}): Entry => ({
  id,
  at: 1000,
  from: from(ZHANG, "张三"),
  to: { kind: "node", id: ME },
  kind: "text",
  text: "默认内容",
  ...over,
});

const deps = (existsMap: Record<string, boolean> = {}): SearchDeps => ({
  meId: ME,
  threadName: (id) => ({ [ME]: "自己", [ZHANG]: "张三", [LISI]: "李四", [GRP]: "研发群" })[id] ?? id,
  senderName: (id, fallback) => ({ [ME]: "我", [ZHANG]: "张三", [LISI]: "李四" })[id] ?? fallback ?? id.slice(0, 8),
  resolveFile: (fileId, fallback) => ({
    fileId,
    ...fallback,
    path: existsMap[fileId] === undefined ? null : `/inbox/${fallback.name}`,
    exists: existsMap[fileId] === true,
  }),
});

test("searchEntries：编辑覆盖后只命中新词、撤回后绝不露原文", () => {
  const threads = [
    {
      threadId: GRP,
      entries: [
        msg("m1", { at: 100, text: "今年预算 终版 先放这里", to: { kind: "group", id: GRP } }),
        msg("e1", { at: 200, kind: "edit", ref: "m1", text: "Q4 预算 正式版 定稿", from: from(ME, "我"), via: "pi" }),
        msg("m2", {
          at: 300,
          kind: "file",
          file: { name: "报价单.xlsx", size: 2048, mime: "application/vnd.ms-excel" },
        }),
        msg("r1", { at: 400, kind: "recall", ref: "m2", text: undefined }),
      ],
    },
  ];
  assert.equal(searchEntries(threads, { q: "预算 终版" }, deps()).total, 0);
  const hit = searchEntries(threads, { q: "预算 正式" }, deps());
  assert.equal(hit.total, 1);
  assert.equal(hit.hits[0].edited, true);
  assert.equal(searchEntries(threads, { q: "报价单" }, deps()).total, 0);
});

test("searchEntries：类型 / 方向 / 对话 / 发送者 / 时间过滤与缺失文件不报错", () => {
  const threads = [
    {
      threadId: ZHANG,
      entries: [
        msg("f1", {
          id: "f1",
          at: 1000,
          kind: "file",
          file: { name: "需求清单.pdf", size: 420, mime: "application/pdf" },
        }),
        msg("f2", {
          id: "f2",
          at: 2000,
          kind: "file",
          from: from(ME, "我"),
          via: "pi",
          file: { name: "月报.xlsx", size: 180, mime: "application/vnd.ms-excel" },
        }),
      ],
    },
    {
      threadId: LISI,
      entries: [
        msg("l1", { id: "l1", at: 3000, from: from(LISI, "李四"), text: "看文档 https://example.com/spec" }),
        msg("n1", {
          id: "n1",
          at: 4000,
          from: from(LISI, "李四"),
          kind: "note",
          note: {
            title: "核对清单",
            body: "检查凭据硬拒发 https://example.com/note",
            kind: "other",
            status: "open",
            shots: [],
          },
        }),
      ],
    },
  ];

  const missing = searchEntries(threads, { q: "需求" }, deps({ f1: false }));
  assert.equal(missing.total, 1);
  assert.equal(missing.hits[0].file?.exists, false);
  assert.equal(missing.hits[0].file?.path, "/inbox/需求清单.pdf");

  const outOnly = searchEntries(threads, { direction: "out" }, deps({ f2: true }));
  assert.equal(outOnly.total, 1);
  assert.equal(outOnly.hits[0].id, "f2");
  assert.equal(outOnly.hits[0].via, "pi");
  assert.equal(outOnly.hits[0].file?.exists, true);

  assert.deepEqual(
    searchEntries(threads, { kind: "link" }, deps()).hits.map((h) => h.id),
    ["n1", "l1"],
  );
  assert.equal(searchEntries(threads, { kind: "note", q: "凭据" }, deps()).hits[0].id, "n1");
  assert.equal(searchEntries(threads, { peer: ZHANG, since: 1500, until: 2500 }, deps()).total, 1);
  assert.equal(searchEntries(threads, { from: LISI }, deps()).total, 2);
});

test("searchEntries：分页与上限封顶 100", () => {
  const entries = Array.from({ length: 120 }, (_, i) => msg(`m-${i}`, { at: i + 1, text: `资料 ${i}` }));
  const page1 = searchEntries([{ threadId: ZHANG, entries }], { q: "资料", limit: 500, offset: 0 }, deps());
  assert.equal(page1.limit, 100);
  assert.equal(page1.hits.length, 100);
  assert.equal(page1.total, 120);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.hits[0].id, "m-119");

  const page2 = searchEntries([{ threadId: ZHANG, entries }], { q: "资料", limit: 30, offset: 100 }, deps());
  assert.equal(page2.hits.length, 20);
  assert.equal(page2.hasMore, false);
});

test("searchEntries：1:1 收到的文件只有 nodeId 时经 senderName 解析出昵称", () => {
  const threads = [
    {
      threadId: ZHANG,
      entries: [
        msg("recv-file", {
          at: 500,
          from: { nodeId: ZHANG },
          kind: "file",
          file: { name: "设计稿.png", size: 1024, mime: "image/png" },
        }),
      ],
    },
  ];
  const res = searchEntries(threads, { q: "设计稿" }, deps({ "recv-file": true }));
  assert.equal(res.total, 1);
  assert.equal(res.hits[0].from.nickname, "张三");
});
