import assert from "node:assert/strict";
import { test } from "node:test";

// PollGate 只用 `window.setInterval/clearInterval`；在 Node 里把 window 指向全局即可。
globalThis.window = globalThis;
const { PollGate } = await import("../src/peer/poll-gate.ts");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("PollGate 暂停与恢复", async () => {
  const gate = new PollGate();
  try {
    let n = 0;
    gate.add(10, () => n++);
    await sleep(80);
    assert.ok(n >= 2, `定时器应当跑过至少两拍，实际 ${n}`);

    gate.pause();
    const frozen = n;
    await sleep(45);
    assert.equal(n, frozen, `暂停后不应再跑，实际多了 ${n - frozen}`);
    assert.equal(gate.isPaused, true);

    gate.resume();
    assert.ok(n > frozen, "恢复时应当立刻跑一轮，而不是等下一个周期");
    assert.equal(gate.isPaused, false);

    gate.pause();
    gate.pause();
    assert.equal(gate.isPaused, true);
    gate.resume();
    gate.resume();
    assert.equal(gate.isPaused, false);
  } finally {
    gate.pause();
  }
});

test("暂停期间新增的轮询在恢复后起表", async () => {
  const gate = new PollGate();
  try {
    gate.pause();
    let n = 0;
    gate.add(10, () => n++);
    await sleep(35);
    assert.equal(n, 0, "暂停期间不应起定时器");
    gate.resume();
    assert.ok(n >= 1, "恢复时新增的轮询应当立刻跑一轮");
    await sleep(35);
    assert.ok(n >= 2, `恢复后定时器应当继续，实际 ${n}`);
  } finally {
    gate.pause();
  }
});
