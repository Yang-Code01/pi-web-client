/**
 * 撤回之后，左侧会话行不许再露出原文、也不许还挂着未读数。
 *
 * 用户 2026-12-02 的第 ② 条：「撤回的消息，在左侧头像里面还有残留显示」——`threads()` 原来把
 * 撤回当成「又一行历史」跳过（`isMessage()` 不认 recall），于是：
 *
 *   - `last` 还是那条被撤回的原文（会话行照旧显示它说了什么）；
 *   - 未读循环把被撤回的那条也算进去（头像右上角的红点数字降不下来）；
 *   - 「[紧急]」「[有人@我]」照样亮着。
 *
 * 折这玩意的逻辑收在 `summarizeTail()` 里（`History` 有构造器参数属性，`node --test` 的
 * strip-only 加载不了它），所以这里直接喂历史尾巴，跟 `threads()` 里那条路是同一个函数。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeTail as summarize } from "../src/thread-tail.ts";
import type { Entry } from "../src/history.ts";

const ME = "99999999-8888-4777-8666-555555555555";
const ZHANG = "aaaaaaaa-1111-4111-8111-111111111111";
const at = Date.now() - 60_000;

const from = (nodeId: string) => ({ nodeId, nickname: nodeId === ME ? "我" : "小张", hostname: "probe", port: 1 });

function msg(id: string, over: Partial<Entry> = {}): Entry {
  return {
    id,
    at,
    from: from(over.from?.nodeId ?? ZHANG),
    to: { kind: "node", id: ZHANG },
    kind: "text",
    text: "原文",
    ...over,
  };
}

/** 撤回是单独一行：`kind:"recall"` + `ref` 指向被撤回的那条。 */
const recall = (id: string, ref: string): Entry => ({ ...msg(id), kind: "recall", text: undefined, ref });

const tail = (...entries: Entry[]) => summarize(entries, { me: ME, meName: "我" });

test("对方撤回最后一条：会话行留在原位，但只说「撤回了一条消息」", () => {
  const t = tail(msg("m1", { text: "上一句" }), msg("m2", { text: "要撤回的" }), recall("r2", "m2"));
  assert.equal(t.last?.id, "m2", "会话不因为撤回搬家");
  assert.equal(t.last?.recalled, true);
  assert.equal(t.last?.text, undefined, "被撤回的副本不该再把原文带给页面");
  // 一条都没剩也得有个东西给页面画（`preview()` 认 recalled 就说「撤回了一条消息」）。
  const only = tail(msg("m1"), recall("r1", "m1"));
  assert.equal(only.last?.recalled, true);
});

test("撤回的副本连 parts / note / file 一起抹掉（不只是 text）", () => {
  const mixed = msg("x1", {
    kind: "mixed",
    text: undefined,
    parts: [{ kind: "text", text: "被撤回的正文" }],
  });
  const t1 = tail(mixed, recall("rx1", "x1"));
  assert.equal(t1.last?.recalled, true);
  assert.equal(t1.last?.parts, undefined, "混合消息的正文片段也要抹掉");

  const file = msg("x2", {
    kind: "file",
    text: undefined,
    file: { name: "plan-cancel.md", size: 8800, mime: "text/markdown" },
  });
  const t2 = tail(file, recall("rx2", "x2"));
  assert.equal(t2.last?.file, undefined, "文件卡不能再把文件名 / 大小带给页面");

  const note = msg("x3", {
    kind: "note",
    text: undefined,
    note: { title: "记录包", body: "<p>正文</p>", kind: "bug", status: "pending", shots: [] },
  });
  const t3 = tail(note, recall("rx3", "x3"));
  assert.equal(t3.last?.note, undefined, "记录包的正文也不能留在撤回副本里");
});

test("撤回后未读归零：红点不该挂在头像上", () => {
  assert.equal(tail(msg("n1"), msg("n2"), msg("n3")).unread, 3);
  const t = tail(msg("n1"), msg("n2"), msg("n3"), recall("r2", "n2"));
  assert.equal(t.unread, 2, "撤回的那条不该再算未读");
});

test("撤回的紧急 / @ 消息不该再顶「[紧急]」「[有人@我]」", () => {
  const before = tail(msg("u1", { text: "@我 快看", priority: "urgent" }));
  assert.equal(before.urgent, true);
  assert.equal(before.mention, true);
  const after = tail(msg("u1", { text: "@我 快看", priority: "urgent" }), recall("ru1", "u1"));
  assert.equal(after.urgent, false);
  assert.equal(after.mention, false);
  assert.equal(after.unread, 0);
});

test("自己撤回自己的消息也算；已读水位之后没撤回的照旧算未读", () => {
  const mine = msg("s1", { from: from(ME) });
  const t = tail(mine, recall("rs1", "s1"), msg("t1"), msg("t2"));
  assert.equal(t.unread, 2, "自己发的不算未读，对方两条照旧算");
  assert.equal(t.last?.id, "t2");
});
