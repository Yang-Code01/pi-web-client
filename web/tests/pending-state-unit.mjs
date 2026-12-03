/**
 * 「发给离线的人」页面侧判据的纯函数测试（#882 / D521）。
 *
 * 只测两件机器判得了的事：`isOfflineThread()` 的判据（1:1 且不在在线表里；群的 `online`
 * 是「有没有人在线」，不能拿来判），以及四句文案都非空、彼此不重复。
 * 画出来长什么样在 `bridge/tests/peer-offline-ui.mjs`（要 Playwright）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cancelSendText,
  isOfflineThread,
  queuedHintText,
  queuedRowText,
  queuedStateText,
  waitingTransferText,
} from "../src/peer/pending-state.ts";

test("isOfflineThread：1:1 且对方不在在线表里才算离线", () => {
  assert.equal(isOfflineThread({ online: false }), true);
  assert.equal(isOfflineThread({ online: true }), false);
});

test("isOfflineThread：群会话一律不算（群的 online 是「有没有人在线」）", () => {
  const group = { online: false, group: { name: "群", members: [], owner: "", left: false } };
  assert.equal(isOfflineThread(group), false);
});

test("四句文案都非空，而且各说各的", () => {
  const texts = [queuedStateText(), queuedHintText(), cancelSendText(), queuedRowText(), waitingTransferText()];
  for (const text of texts) assert.ok(text.trim().length > 0, `空文案：${JSON.stringify(texts)}`);
  assert.equal(new Set(texts).size, texts.length, `有重复：${JSON.stringify(texts)}`);
  // 气泡、输入框提示、会话行三处都要说清「离线 / 等他上线」，不然人会以为卡住了。
  assert.match(queuedStateText(), /离线/);
  assert.match(queuedHintText(), /离线/);
  assert.match(queuedRowText(), /等他上线/);
  assert.match(waitingTransferText(), /等他上线/);
});
