import assert from "node:assert/strict";
import { test } from "node:test";
import { constraintsFor, qualityFor, qualityLabel, qualityOf } from "../src/peer/share-quality.ts";

test("人数跨档时降分辨率/帧率/码率", () => {
  assert.equal(qualityFor(8).tier, "high");
  assert.equal(qualityFor(9).tier, "mid");
  assert.equal(qualityFor(20).tier, "mid");
  assert.equal(qualityFor(21).tier, "low");
  assert.equal(qualityFor(50).tier, "low");
  assert.equal(qualityOf("low").fps, 15);
  assert.equal(qualityOf("mid").mbps, 2.5);
});

test("约束只设上限，不强制放大来源", () => {
  const c = constraintsFor(qualityOf("low"));
  assert.equal(c.width?.max, 1280);
  assert.equal(c.height?.max, 720);
  assert.equal(c.frameRate?.max, 15);
  assert.equal(qualityLabel("high"), "1080p30 · 4Mbps");
});
