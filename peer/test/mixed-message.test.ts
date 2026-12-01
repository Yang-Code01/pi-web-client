import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_MIXED_ATTACHMENT_BYTES, validateMixedAttachmentSizes } from "../src/mixed-message.ts";

test("mixed message attachment aggregate accepts exactly 10 GB", () => {
  assert.equal(MAX_MIXED_ATTACHMENT_BYTES, 10 * 1024 ** 3);
  assert.equal(validateMixedAttachmentSizes([6 * 1024 ** 3, 4 * 1024 ** 3]), MAX_MIXED_ATTACHMENT_BYTES);
});

test("mixed message attachment aggregate rejects over 10 GB", () => {
  assert.throws(
    () => validateMixedAttachmentSizes([6 * 1024 ** 3, 4 * 1024 ** 3 + 1]),
    /附件总大小不能超过 10 GB/,
  );
});

test("mixed message sizes must be non-negative safe integer byte counts", () => {
  for (const sizes of [[-1], [1.5], [Number.MAX_SAFE_INTEGER + 1]]) {
    assert.throws(() => validateMixedAttachmentSizes(sizes), /附件大小无效/);
  }
});
