// 「存储位置」页的纯计算（D658）：进度、剩余时间、报错文案、什么时候整块重画。
// 跑法：node --experimental-strip-types --test web/tests/storage-model-unit.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  diskOf,
  isBusy,
  leftText,
  oldTitle,
  percentOf,
  secondsLeft,
  shapeOf,
  storageError,
  switchFailure,
} from "../src/storage-model.ts";

const GB = 1024 ** 3;
const progress = (over = {}) => ({
  bytes: 0,
  totalBytes: 100,
  files: 0,
  totalFiles: 100,
  current: "ctxlog",
  startedAt: 0,
  ...over,
});
const snap = (over = {}) => ({
  now: 1,
  phase: "idle",
  home: "C:\\s",
  base: null,
  progress: null,
  failure: null,
  usage: null,
  measuring: false,
  free: 1,
  old: null,
  stray: [],
  last: null,
  busy: { running: 0, e2e: 0 },
  respawn: true,
  aclOk: null,
  ...over,
});

test("百分比：总量没数出来就不报数；复制途中文件变大也不超过 100", () => {
  assert.equal(percentOf(null), null);
  assert.equal(percentOf(progress({ totalBytes: 0 })), null);
  assert.equal(percentOf(progress({ bytes: 42.9 })), 42);
  assert.equal(percentOf(progress({ bytes: 130 })), 100);
});

test("剩余时间按慢的那条算：字节先跑完了，几万个小文件还在后面", () => {
  const fastBytes = progress({ bytes: 90, files: 10 });
  assert.equal(secondsLeft(fastBytes, 10_000), 90, "10 秒做了 10% 的文件，还要 90 秒");
  assert.equal(secondsLeft(fastBytes, 2_000), null, "刚开始说不准");
  assert.equal(secondsLeft(progress({ bytes: 1, files: 1 }), 10_000), null, "做得太少说不准");
  assert.equal(secondsLeft(progress({ bytes: 120, files: 120 }), 10_000), 0, "不报负数");
});

test("剩余时间的说法", () => {
  assert.equal(leftText(null), "");
  assert.equal(leftText(20), "不到 1 分钟");
  assert.equal(leftText(61), "大约还要 2 分钟");
});

test("空间不够：字节数换成人看得懂的", () => {
  const text = storageError({ code: "storage_no_space", params: { need: 15 * GB, free: 2 * GB } });
  assert.match(text, /15(\.0)? GB/);
  assert.match(text, /2(\.0)? GB/);
  assert.doesNotMatch(text, /\d{9}/);
});

test("一个目录都没切成：说出是谁挡着；切成了一部分就不算「没切成」", () => {
  const last = { at: 1, target: "D:\\x", moved: 0, stuck: [{ dir: "ctxlog", code: "EBUSY" }] };
  assert.match(switchFailure(last), /没切成.*ctxlog/);
  assert.equal(switchFailure({ ...last, moved: 3 }), "");
  assert.equal(switchFailure(null), "");
  assert.match(
    switchFailure({ ...last, stuck: [], failure: { code: "x", error: "新位置读不到，没有切换" } }),
    /没切成.*新位置读不到/,
  );
});

test("旧数据那一行：没量完说正在统计，量完是 0（盘没接上）就不提大小", () => {
  assert.match(oldTitle(null), /正在统计/);
  assert.match(oldTitle(2 * GB), /2(\.0)? GB/);
  assert.equal(oldTitle(0), "旧数据还没删");
});

test("盘符", () => {
  assert.equal(diskOf("d:\\data\\pi"), "D:");
  assert.equal(diskOf("/home/me/data"), "/home/me/data");
});

test("只有进度数字变了不整块重画（不然按钮的悬停会一直闪）；别的变了要重画", () => {
  const a = snap({ phase: "copying", progress: progress({ bytes: 1 }) });
  assert.equal(shapeOf(a), shapeOf({ ...a, progress: progress({ bytes: 50 }), free: 999, now: 2 }));
  assert.notEqual(shapeOf(a), shapeOf({ ...a, phase: "copied" }));
  assert.notEqual(shapeOf(a), shapeOf({ ...a, stray: ["ctxlog"] }));
  assert.notEqual(shapeOf(snap()), shapeOf(snap({ old: { bytes: 5, paths: ["x"] } })));
});

test("什么时候接着轮询", () => {
  assert.equal(isBusy(snap()), false);
  assert.equal(isBusy(snap({ phase: "copied" })), false);
  assert.equal(isBusy(snap({ measuring: true })), true);
  for (const phase of ["copying", "switching", "purging"]) assert.equal(isBusy(snap({ phase })), true);
});
