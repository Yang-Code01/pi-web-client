/**
 * 发布弹窗来源收藏的落盘单测：增删、幂等 on/off、去重、脏数据回落。
 *
 * 跑：`node --experimental-strip-types --test bridge/tests/market-favorites-unit.mjs`
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-fav-"));
process.env.PI_WEB_STATE = tmp;

const { readMarketFavorites, toggleMarketFavorite } = await import("../src/market-favorites.ts");

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("没文件时是空名单；toggle 增删并落盘", () => {
  assert.deepEqual(readMarketFavorites(), []);
  assert.deepEqual(toggleMarketFavorite("skill:/p/a"), ["skill:/p/a"]);
  assert.deepEqual(readMarketFavorites(), ["skill:/p/a"]);

  // 显式 on 幂等：再开一次不重复。
  assert.deepEqual(toggleMarketFavorite("skill:/p/a", true), ["skill:/p/a"]);
  assert.deepEqual(toggleMarketFavorite("skill:/p/b", true), ["skill:/p/a", "skill:/p/b"]);
  // 没给 on = 取反。
  assert.deepEqual(toggleMarketFavorite("skill:/p/a"), ["skill:/p/b"]);
  assert.deepEqual(toggleMarketFavorite("skill:/p/b", false), []);

  const file = path.join(tmp, "market", "favorites.json");
  assert.equal(fs.existsSync(file), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), []);
});

test("脏 key 不写、坏文件当空、重复项读时去重", () => {
  assert.deepEqual(toggleMarketFavorite(""), []);
  assert.deepEqual(toggleMarketFavorite(123), []);
  assert.deepEqual(toggleMarketFavorite("skill:/p/a\0x"), []);

  const file = path.join(tmp, "market", "favorites.json");
  fs.writeFileSync(file, JSON.stringify(["skill:/p/a", "skill:/p/a", 7, "", "skill:/p/b"]));
  assert.deepEqual(readMarketFavorites(), ["skill:/p/a", "skill:/p/b"]);
  fs.writeFileSync(file, "{not json");
  assert.deepEqual(readMarketFavorites(), []);
});
