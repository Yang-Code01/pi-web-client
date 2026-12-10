import assert from "node:assert/strict";
import { test } from "node:test";
import { applyShareQuality, constraintsFor, qualityLabel, qualityOf } from "../src/peer/share-quality.ts";

test("约束只设上限，不强制放大来源", () => {
  const c = constraintsFor(qualityOf("low"));
  assert.equal(c.width?.max, 1280);
  assert.equal(c.height?.max, 720);
  assert.equal(c.frameRate?.max, 15);
  assert.equal(qualityLabel("high"), "1080p30 · 4Mbps");
});

test("未知档位按 high 处理，不命中原型链", () => {
  assert.equal(qualityOf("constructor"), qualityOf("high"));
  assert.equal(qualityLabel("toString"), "1080p30 · 4Mbps");
});

test("applyShareQuality 写码率上限", async () => {
  const calls = [];
  const sender = {
    getParameters: () => ({ encodings: [{}] }),
    setParameters: async (p) => calls.push(p),
  };
  await applyShareQuality(null, sender, "low");
  assert.equal(calls[0].encodings[0].maxBitrate, 1_500_000);
  let attempts = 0;
  const fails = {
    getParameters: () => ({ encodings: [{}] }),
    setParameters: async () => {
      attempts++;
      throw new Error("no");
    },
  };
  await applyShareQuality(null, fails, "mid");
  assert.equal(attempts, 1);
});
