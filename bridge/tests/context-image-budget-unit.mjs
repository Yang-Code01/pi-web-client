/**
 * Unit: `bridge/ext/context-image-budget.ts` —— 上下文图片体积守卫。
 *
 * 覆盖：无图 / 未超限时返回 null（零改动保 prompt cache）；超限时按从旧到新裁剪图片块、
 * 保留最新图片、不修改原入参、保留 toolResult/user 其它块；单张超大图片兜底裁剪；
 * 环境变量解析（含 "0" 禁用）；扩展 context 事件接线与 fail-open；
 * 以及复现 9.20 MiB 六图 413 压缩死循环场景的回归用例。
 *
 *   node --experimental-strip-types --test bridge/tests/context-image-budget-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import contextImageBudget, {
  DEFAULT_MAX_CONTEXT_BYTES,
  pruneContextImages,
  resolveMaxContextBytes,
} from "../ext/context-image-budget.ts";

const makeImageBlock = (base64Bytes, mimeType = "image/png") => ({
  type: "image",
  mimeType,
  data: "A".repeat(base64Bytes),
});

const makeToolImageMsg = (id, label, base64Bytes, mimeType = "image/png") => ({
  role: "toolResult",
  toolCallId: id,
  toolName: "read",
  content: [{ type: "text", text: `Read image file ${label} [${mimeType}]` }, makeImageBlock(base64Bytes, mimeType)],
});

test("returns null when there are no images", () => {
  const msgs = [
    { role: "user", content: "hello" },
    { role: "assistant", content: [{ type: "text", text: "world" }] },
  ];
  assert.equal(pruneContextImages(msgs, 100), null);
});

test("returns null when payload with images is within budget", () => {
  const msgs = [makeToolImageMsg("t1", "a.png", 1024)];
  assert.equal(pruneContextImages(msgs, DEFAULT_MAX_CONTEXT_BYTES), null);
});

test("prunes oldest images first, keeps newest, preserves metadata and does not mutate input", () => {
  const m1 = makeToolImageMsg("t1", "old.png", 2_000_000);
  const m2 = { role: "assistant", content: [{ type: "text", text: "mid" }] };
  const m3 = makeToolImageMsg("t2", "mid.png", 2_000_000);
  const m4 = makeToolImageMsg("t3", "new.png", 1_500_000, "image/jpeg");
  const original = [m1, m2, m3, m4];

  const res = pruneContextImages(original, 4 * 1024 * 1024);
  assert.ok(res);
  assert.equal(res.pruned, 1);
  assert.ok(res.beforeBytes > 4 * 1024 * 1024);
  assert.ok(res.afterBytes <= 4 * 1024 * 1024);

  // Oldest image replaced with text placeholder; text block and toolCallId intact.
  const prunedMsg = res.messages[0];
  assert.equal(prunedMsg.toolCallId, "t1");
  assert.equal(prunedMsg.content[0].text, "Read image file old.png [image/png]");
  assert.equal(prunedMsg.content[1].type, "text");
  assert.match(prunedMsg.content[1].text, /已省略较早的图片/);
  assert.match(prunedMsg.content[1].text, /image\/png/);

  // Newer messages remain untouched by reference.
  assert.equal(res.messages[1], m2);
  assert.equal(res.messages[2], m3);
  assert.equal(res.messages[3], m4);

  // Input must not be mutated.
  assert.equal(m1.content[1].type, "image");
});

test("prunes even the newest image if a single image alone exceeds budget", () => {
  const msgs = [makeToolImageMsg("t1", "huge.png", 4_500_000)];
  const res = pruneContextImages(msgs, 4 * 1024 * 1024);
  assert.ok(res);
  assert.equal(res.pruned, 1);
  assert.ok(res.afterBytes < 1024);
  assert.equal(res.messages[0].content[1].type, "text");
});

test("regression: 6-image 9.2MiB session (413 compact loop repro) stays strictly under 4MiB budget", () => {
  // Mirrors the exact sizes from the failing tiktok session [145..147] + [158..160]:
  // 0.19M + 2.11M + 2.17M + 0.19M + 2.11M + 2.18M = 8.95 MiB images + ~0.25 MiB text.
  const msgs = [
    { role: "user", content: "x".repeat(250_000) },
    makeToolImageMsg("c1", "preview_1.jpg", 197_784, "image/jpeg"),
    makeToolImageMsg("c2", "cover_3x4_v1.png", 2_216_320, "image/png"),
    makeToolImageMsg("c3", "cover_4x3_v1.png", 2_279_796, "image/png"),
    makeToolImageMsg("c4", "preview_2.jpg", 194_460, "image/jpeg"),
    makeToolImageMsg("c5", "cover_3x4_v2.png", 2_212_992, "image/png"),
    makeToolImageMsg("c6", "cover_4x3_v2.png", 2_286_184, "image/png"),
  ];
  const res = pruneContextImages(msgs, DEFAULT_MAX_CONTEXT_BYTES);
  assert.ok(res);
  assert.ok(res.beforeBytes > 9 * 1024 * 1024, `expected > 9MiB, got ${res.beforeBytes}`);
  assert.ok(res.afterBytes <= DEFAULT_MAX_CONTEXT_BYTES, `expected <= 4MiB, got ${res.afterBytes}`);
  // The newest cover image (c6, 2.18MiB) still fits alongside text and is preserved.
  assert.equal(res.messages[6].content[1].type, "image");
  assert.equal(res.pruned, 5);
});

test("resolveMaxContextBytes handles default, disable (0), invalid and custom values", () => {
  assert.equal(resolveMaxContextBytes({}), DEFAULT_MAX_CONTEXT_BYTES);
  assert.equal(resolveMaxContextBytes({ PI_WEB_CONTEXT_MAX_BYTES: "0" }), 0);
  assert.equal(resolveMaxContextBytes({ PI_WEB_CONTEXT_MAX_BYTES: "-5" }), DEFAULT_MAX_CONTEXT_BYTES);
  assert.equal(resolveMaxContextBytes({ PI_WEB_CONTEXT_MAX_BYTES: "abc" }), DEFAULT_MAX_CONTEXT_BYTES);
  assert.equal(resolveMaxContextBytes({ PI_WEB_CONTEXT_MAX_BYTES: "2097152" }), 2_097_152);
});

test("extension handler returns undefined when untouched, pruned messages when over budget, and fails open", async () => {
  const handlers = new Map();
  const fakePi = { on: (name, fn) => handlers.set(name, fn) };
  contextImageBudget(fakePi);
  const onContext = handlers.get("context");
  assert.equal(typeof onContext, "function");

  // Untouched -> undefined (preserves prompt cache).
  const small = await onContext({ type: "context", messages: [{ role: "user", content: "hi" }] });
  assert.equal(small, undefined);

  // Over budget -> returns { messages }.
  const prev = process.env.PI_WEB_CONTEXT_MAX_BYTES;
  try {
    process.env.PI_WEB_CONTEXT_MAX_BYTES = "1000";
    const big = await onContext({
      type: "context",
      messages: [makeToolImageMsg("t1", "a.png", 2000)],
    });
    assert.ok(big && Array.isArray(big.messages));
    assert.equal(big.messages[0].content[1].type, "text");

    // Disabled via "0" -> undefined.
    process.env.PI_WEB_CONTEXT_MAX_BYTES = "0";
    const disabled = await onContext({
      type: "context",
      messages: [makeToolImageMsg("t1", "a.png", 2000)],
    });
    assert.equal(disabled, undefined);
  } finally {
    if (prev === undefined) delete process.env.PI_WEB_CONTEXT_MAX_BYTES;
    else process.env.PI_WEB_CONTEXT_MAX_BYTES = prev;
  }

  // Fail-open on malformed event.
  assert.equal(await onContext(null), undefined);
});
