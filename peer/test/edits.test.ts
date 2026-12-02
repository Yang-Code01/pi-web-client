import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEdit } from "../src/edit-fold.ts";
import { normalizeEdit } from "../src/edits.ts";
import type { Entry } from "../src/history.ts";

const ME = "99999999-8888-4777-8666-555555555555";
const ZHANG = "aaaaaaaa-1111-4111-8111-111111111111";

function entry(over: Partial<Entry> = {}): Entry {
  return {
    id: "m1",
    at: Date.now(),
    from: { nodeId: ME, nickname: "我", hostname: "probe", port: 1 },
    to: { kind: "node", id: ZHANG },
    kind: "text",
    text: "原文",
    ...over,
  };
}

test("文字消息：改正文，尾部空白去掉", () => {
  assert.deepEqual(normalizeEdit(entry(), { text: "  新正文  \n" }), { text: "  新正文" });
});

test("文字消息：空消息、超长都拒", () => {
  assert.throws(() => normalizeEdit(entry(), { text: "   " }), /空消息/);
  assert.throws(() => normalizeEdit(entry(), { text: "x".repeat(32 * 1024 + 1) }), /太长/);
});

test("撤回过的控制行（system / recall / react）不能编辑", () => {
  assert.throws(() => normalizeEdit(entry({ kind: "sys" }), { text: "x" }), /不能编辑/);
  assert.throws(() => normalizeEdit(entry({ kind: "react" }), { text: "x" }), /不能编辑/);
});

test("文件卡：只换显示名，空名 / 换行 / 超长都拒", () => {
  const file = entry({ kind: "file", text: undefined, file: { name: "a.md", size: 3, mime: "text/markdown" } });
  assert.deepEqual(normalizeEdit(file, { name: " plan.md " }), { name: "plan.md" });
  assert.throws(() => normalizeEdit(file, { name: "  " }), /文件名不能是空的/);
  assert.throws(() => normalizeEdit(file, { name: "a\nb" }), /不能换行/);
  assert.throws(() => normalizeEdit(file, { name: "x".repeat(121) }), /文件名太长/);
});

test("记录包：分类 / 状态白名单，截图清单沿用原文", () => {
  const note = entry({
    kind: "note",
    text: undefined,
    note: {
      title: "旧标题",
      body: "<p>旧正文</p>",
      kind: "bug",
      status: "pending",
      shots: [{ name: "a.png", size: 3, sha256: "a".repeat(64) }],
      noteCreatedAt: 123,
    },
  });
  const patch = normalizeEdit(note, { note: { title: "新标题", status: "done", shots: [] } });
  assert.equal(patch.note?.title, "新标题");
  assert.equal(patch.note?.status, "done");
  assert.equal(patch.note?.kind, "bug");
  assert.equal(patch.note?.shots.length, 1);
  assert.equal(patch.note?.noteCreatedAt, 123);
  assert.throws(() => normalizeEdit(note, { note: { kind: "nope" } }), /不认识的分类/);
  assert.throws(() => normalizeEdit(note, { note: { title: "x".repeat(201) } }), /标题太长/);
});

test("混合消息：文字随便改，附件一件都不能增删或换位", () => {
  const mixed = entry({
    kind: "mixed",
    text: undefined,
    parts: [
      { kind: "text", text: "<p>第一段</p>" },
      { kind: "file", fileId: "f1", file: { name: "a.md", size: 3, mime: "text/markdown" } },
      { kind: "file", fileId: "f2", file: { name: "b.zip", size: 4, mime: "application/zip" } },
    ],
  });
  const ok = normalizeEdit(mixed, {
    parts: [
      { kind: "text", text: "<p>改过的第一段</p>" },
      { kind: "file", fileId: "f1", file: { name: "a.md", size: 3, mime: "text/markdown" } },
      { kind: "file", fileId: "f2", file: { name: "b.zip", size: 4, mime: "application/zip" } },
      { kind: "text", text: "<p>补一段</p>" },
    ],
  });
  assert.equal(ok.parts?.length, 4);
  assert.equal(ok.parts?.[0].kind === "text" ? ok.parts[0].text : "", "<p>改过的第一段</p>");

  // 漏了一件附件
  assert.throws(
    () =>
      normalizeEdit(mixed, {
        parts: [
          { kind: "text", text: "<p>只剩一个附件</p>" },
          { kind: "file", fileId: "f1", file: { name: "a.md", size: 3, mime: "text/markdown" } },
        ],
      }),
    /附件不能增删或挪位置/,
  );
  // 换了顺序
  assert.throws(
    () =>
      normalizeEdit(mixed, {
        parts: [
          { kind: "text", text: "x" },
          { kind: "file", fileId: "f2", file: { name: "b.zip", size: 4, mime: "application/zip" } },
          { kind: "file", fileId: "f1", file: { name: "a.md", size: 3, mime: "text/markdown" } },
        ],
      }),
    /附件不能增删或挪位置/,
  );
  // 单段（退化成普通消息）
  assert.throws(() => normalizeEdit(mixed, { parts: [{ kind: "text", text: "x" }] }), /至少要有两段/);
});

test("找不到原文时按 patch 字段判形状（混合消息必须有原文才改得动）", () => {
  assert.deepEqual(normalizeEdit(null, { text: "hi" }), { text: "hi" });
  assert.throws(() => normalizeEdit(null, { parts: [] }), /找不到这条混合消息的原文/);
});

test("applyEdit：只覆盖 patch 里真带了的字段（最后一条说了算）", () => {
  const target = { text: "第一版", edited: undefined as boolean | undefined };
  applyEdit(target, { text: "第二版" });
  assert.equal(target.text, "第二版");
  assert.equal(target.edited, true);
});

test("applyEdit：文件名只换显示名，size / mime 照旧", () => {
  const target = {
    file: { name: "old.md", size: 3, mime: "text/markdown" },
    edited: undefined as boolean | undefined,
  };
  applyEdit(target, { name: "new.md" });
  assert.deepEqual(target.file, { name: "new.md", size: 3, mime: "text/markdown" });
});

test("applyEdit：记录包整份替换（截图清单跟着新那份走）", () => {
  const target = {
    note: { title: "旧", body: "", kind: "bug" as const, status: "pending" as const, shots: [] },
    edited: undefined as boolean | undefined,
  };
  applyEdit(target, { note: { title: "新", body: "", kind: "bug", status: "done", shots: [] } });
  assert.equal(target.note.status, "done");
  assert.equal(target.edited, true);
});

test("混合消息：附件的 name / size / mime 一律取原消息那份（patch 里的不认）", () => {
  const mixed = entry({
    kind: "mixed",
    text: undefined,
    parts: [
      { kind: "text", text: "<p>正文</p>" },
      { kind: "file", fileId: "f1", file: { name: "a.md", size: 3, mime: "text/markdown" } },
    ],
  });
  const patch = normalizeEdit(mixed, {
    parts: [
      { kind: "text", text: "<p>改过</p>" },
      { kind: "file", fileId: "f1", file: { name: "假名字.bin", size: 999_999, mime: "application/zip" } },
    ],
  });
  const file = patch.parts?.find((part) => part.kind === "file");
  assert.deepEqual(file?.kind === "file" ? file.file : null, { name: "a.md", size: 3, mime: "text/markdown" });
});
