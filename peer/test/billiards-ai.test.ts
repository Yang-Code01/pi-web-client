import test from "node:test";
import assert from "node:assert/strict";
import { BilliardsTable } from "../src/billiards/table.ts";
import { chooseAiShot, nextDifficulty } from "../src/billiards/ai.ts";
import { ball, simulateShot, type BallState } from "../src/billiards/physics.ts";

test("自适应难度：满 10 局才按最近 10 局胜率调档，>60% 升、<30% 降、其余不变且有上下限", () => {
  const ten = (wins: number): ("win" | "loss")[] => [
    ...Array<"win">(wins).fill("win"),
    ...Array<"loss">(10 - wins).fill("loss"),
  ];
  // 不足 10 局不调档（哪怕全胜 / 全负）
  assert.equal(nextDifficulty(1, []), 1);
  assert.equal(nextDifficulty(1, ["win", "win", "win", "win", "win"]), 1);
  assert.equal(nextDifficulty(1, ["loss", "loss", "loss", "loss", "loss"]), 1);
  // 满 10 局：>60% 升、<30% 降、30%–60% 不变
  assert.equal(nextDifficulty(1, ten(7)), 2);
  assert.equal(nextDifficulty(1, ten(6)), 1);
  assert.equal(nextDifficulty(1, ten(5)), 1);
  assert.equal(nextDifficulty(1, ten(3)), 1);
  assert.equal(nextDifficulty(1, ten(2)), 0);
  // 上下限与只看最近 10 局
  assert.equal(nextDifficulty(2, ten(10)), 2);
  assert.equal(nextDifficulty(0, ten(0)), 0);
  assert.equal(nextDifficulty(1, [...Array(10).fill("win"), "loss", "loss", "loss"]), 2);
});

test("AI 找到直线进球线路并合法首碰自己的球", () => {
  const t = new BilliardsTable({
    mode: "match",
    players: [
      { nodeId: "p0", nickname: "甲" },
      { nodeId: "p1", nickname: "乙" },
    ],
    first: 0,
    clock: () => 1_000_000,
  });
  t.startRound("s");
  // 摆一个简单局面：母球、1 号、角袋一条线，其他球拿走
  const balls: BallState[] = [ball(0, 0.4, 0), ball(1, 0.9, 0), ball(8, -0.8, 0.3)];
  t.setPracticeBalls(balls);
  t.forceTurn(0);
  t.forceGroups(["solid", "stripe"]);
  const chosen = chooseAiShot(t.snapshot(), 2, 42);
  assert.ok(chosen.params.power >= 0.06 && chosen.params.power <= 1);
  const res = simulateShot(t.snapshot().balls, chosen.params);
  assert.equal(res.firstHit, 1, "AI 必须先碰自己的球");
  assert.ok(res.pots.includes(1), "摆好的直球应当进袋");
});

test("AI 自由球会先摆白球再出杆，且不把白球摆到重叠位置", () => {
  const t = new BilliardsTable({
    mode: "match",
    players: [
      { nodeId: "p0", nickname: "甲" },
      { nodeId: "p1", nickname: "乙" },
    ],
    first: 0,
    clock: () => 1_000_000,
  });
  t.startRound("s2");
  t.setPracticeBalls([ball(0, -0.3, 0), ball(1, 0.5, 0.2), ball(8, 0.2, -0.2)]);
  t.forceTurn(0);
  t.forceGroups(["solid", "stripe"]);
  t.forceBallInHand(0);
  const snap = t.snapshot();
  const chosen = chooseAiShot(snap, 1, 7);
  assert.ok(chosen.place, "有自由球时应当返回摆位");
  const after = t.placeCue(0, chosen.place!.x, chosen.place!.z);
  const cue = after.balls.find((b) => b.num === 0)!;
  for (const b of after.balls) {
    if (b.num === 0 || b.pocketed) continue;
    assert.ok(Math.hypot(cue.x - b.x, cue.z - b.z) >= 2 * 0.028575 - 1e-3);
  }
  const res = t.strike(0, chosen.params);
  assert.notEqual(res.snapshot.lastShot?.foul, "wrongHit");
});

test("AI 没有进球线路时打安全球：先碰自己组的球，不犯规", () => {
  const t = new BilliardsTable({
    mode: "match",
    players: [
      { nodeId: "p0", nickname: "甲" },
      { nodeId: "p1", nickname: "乙" },
    ],
    first: 0,
    clock: () => 1_000_000,
  });
  t.startRound("s3");
  t.setPracticeBalls([ball(0, -0.8, 0), ball(1, 0, 0), ball(2, 0.05, 0.06), ball(8, 0.9, 0.4)]);
  t.forceTurn(0);
  t.forceGroups(["solid", "stripe"]);
  const chosen = chooseAiShot(t.snapshot(), 2, 3);
  const res = simulateShot(t.snapshot().balls, chosen.params);
  assert.ok(res.firstHit !== null && (res.firstHit === 1 || res.firstHit === 2));
});
