/**
 * 看图器的图清单（`pics.ts`）：混合消息里的图必须进画廊，而且要用 **fileId** 取字节 ——
 * 拿消息 id 去取 / 去对下标会落到第 0 张（打开会话里最早那张图，实测于 #847 之后）。
 *
 * Run: node --experimental-strip-types --test web/tests/pics-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { picKind, picKindOf, picRefs } from "../src/peer/pics.ts";

const pic = (name, mime = "image/png") => ({ name, mime, size: 10, w: 80, h: 60 });
const msg = (id, extra) => ({ id, kind: "text", ...extra });

test("按 mime / 扩展名认图，gif 单独一档", () => {
  assert.equal(picKindOf(pic("a.png")), "pic");
  assert.equal(picKindOf(pic("a.GIF", "application/octet-stream")), "gif");
  assert.equal(picKindOf(pic("a.txt", "text/plain")), null);
  assert.equal(picKindOf(undefined), null);
});

test("混合消息本身不算图（它的图在 parts 里）", () => {
  assert.equal(picKind(msg("m1", { kind: "mixed", file: pic("x.png") })), null);
});

test("画廊里普通图片消息按消息 id、混合消息的图按 fileId", () => {
  const msgs = [
    msg("plain", { kind: "file", file: pic("旧图.png") }),
    msg("mixed", {
      kind: "mixed",
      parts: [
        { kind: "file", fileId: "f-new", file: pic("新图.png") },
        { kind: "text", text: "<p>这个内容</p>" },
      ],
    }),
    msg("mixed-other", {
      kind: "mixed",
      parts: [
        { kind: "text", text: "<p>没图</p>" },
        { kind: "file", fileId: "f-doc", file: pic("说明.md", "text/markdown") },
      ],
    }),
  ];
  assert.deepEqual(
    picRefs(msgs).map((r) => [r.id, r.message.id, r.file.name]),
    [
      ["plain", "plain", "旧图.png"],
      ["f-new", "mixed", "新图.png"],
    ],
  );
});

test("撤回的那条不进画廊", () => {
  const msgs = [
    msg("gone", { kind: "file", file: pic("撤回的.png"), recalled: true }),
    msg("mixed-ok", { kind: "mixed", parts: [{ kind: "file", fileId: "f1", file: pic("在的.png") }] }),
  ];
  assert.deepEqual(
    picRefs(msgs).map((r) => r.id),
    ["f1"],
  );
});
