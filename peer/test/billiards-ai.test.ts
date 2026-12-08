import test from "node:test";
import assert from "node:assert/strict";

const { BILLIARDS_POCKETS, BilliardsTable, billiardsCueSpotAllowed } = await import("../src/game/billiards/table.ts");
const { AI_THINK_MS, planBilliardsPlacement, planBilliardsSafety, planBilliardsShot, playBilliardsAiTurn } =
  await import("../src/game/billiards/ai.ts");
const { BilliardsMatch } = await import("../src/game/billiards/match.ts");

const SIDE_BOTTOM = 5;

/** 一台只剩这几颗球的桌面：默认按「1 号座在打自己的全色组」。 */
function tableWith(
  balls: { number: number; x: number; y: number }[],
  opts: { turn?: 0 | 1; groups?: ["solid" | "stripe" | null, "solid" | "stripe" | null]; breakShot?: boolean } = {},
): InstanceType<typeof BilliardsTable> {
  return new BilliardsTable({
    balls,
    turn: opts.turn ?? 1,
    groups: opts.groups ?? ["solid", "solid"],
    breakShot: opts.breakShot ?? false,
  });
}

const straightPot = [
  { number: 0, x: 0, y: 200 },
  { number: 3, x: 0, y: 400 },
  { number: 8, x: 0, y: -300 },
];

test("ai: 直线球找袋口、算幽灵球、力度够用", () => {
  const table = tableWith(straightPot);
  const plan = planBilliardsShot(table.snapshot(), 1);
  assert.equal(plan.target, 3, "该瞄自己的 3 号");
  assert.equal(plan.pocket, null, "不是 8 号不指袋");
  assert.equal(plan.aim.angle, Math.PI / 2, "正上方一条直线");
  assert.ok(plan.aim.power >= 0.3 && plan.aim.power <= 0.6, `力度 ${plan.aim.power}`);
  assert.equal(plan.aim.spinX, 0);
  assert.equal(plan.aim.spinY, 0);
  assert.equal(plan.aim.elevation, 0);
  assert.ok(plan.score > 0, "这是一条能进的线");
});

test("ai: 8 号阶段瞄 8 号并指袋", () => {
  const table = tableWith([
    { number: 0, x: 0, y: 200 },
    { number: 8, x: 0, y: 400 },
  ]);
  const plan = planBilliardsShot(table.snapshot(), 1);
  assert.equal(plan.target, 8);
  assert.equal(plan.pocket, SIDE_BOTTOM);
  assert.equal(BILLIARDS_POCKETS[plan.pocket!]?.y, 635);
});

test("ai: 目标球直线被挡死时改打一库，不再直接穿过 9 号", () => {
  const table = tableWith([
    { number: 0, x: 0, y: 200 },
    { number: 3, x: 0, y: 400 },
    { number: 9, x: 0, y: 300 },
  ]);
  const plan = planBilliardsShot(table.snapshot(), 1);
  assert.equal(plan.pocket, null);
  assert.equal(plan.target, 3, "一库也先碰合法的 3 号");
  assert.notEqual(plan.aim.angle, Math.PI / 2, "直线被 9 号挡着，不能还瞄直线");
  assert.ok(plan.aim.power >= 0.4, `一库力度 ${plan.aim.power}`);
  assert.ok(plan.score < 0, "没有进球线");
});

test("ai: 安全球先走清空路径，不穿过挡球送犯规", () => {
  const table = tableWith([
    { number: 0, x: 0, y: 200 },
    { number: 3, x: 400, y: 400 },
    { number: 9, x: 0, y: 300 },
  ]);
  const plan = planBilliardsSafety(table.snapshot(), 1);
  assert.equal(plan.target, 3);
  assert.ok(plan.score < 0, "安全球不走进球线");
  table.aim(plan.aim);
  assert.equal(table.shoot(), true);
  for (let i = 0; i < 40 && table.snapshot().phase === "rolling"; i++) table.advance(2);
  const snap = table.snapshot();
  assert.notEqual(snap.phase, "rolling");
  assert.equal(snap.result?.foul ?? null, null, `安全球不该犯规（${snap.result?.foul}）`);
});

test("ai: 开球先撞 1 号、满力", () => {
  const table = new BilliardsTable();
  const plan = planBilliardsShot(table.snapshot(), 0);
  assert.equal(plan.target, 1);
  assert.equal(plan.aim.power, 1);
  assert.equal(plan.pocket, null);
});

test("ai: 自由球摆位落在合法点，并且摆完真有球可打", () => {
  const table = tableWith([
    { number: 0, x: 0, y: 200 },
    { number: 3, x: 200, y: 500 },
    { number: 8, x: 0, y: -300 },
  ]);
  const snap = table.snapshot();
  const spot = planBilliardsPlacement(snap, 1);
  assert.ok(spot);
  assert.ok(billiardsCueSpotAllowed(snap.balls, spot.x, spot.y), "摆位必须在台内、不压球、不进袋");
  const plan = planBilliardsShot(snap, 1, spot);
  assert.ok(plan.target !== null);
  assert.ok(plan.score > 0, "摆下去应该有一条进球线");
});

test("ai: 轮到电脑时整杆走 table 的 aim/call/shoot 门，8 号进指袋赢下本局", () => {
  const table = tableWith([
    { number: 0, x: 0, y: 200 },
    { number: 8, x: 0, y: 400 },
  ]);
  assert.equal(playBilliardsAiTurn(table, 1), true);
  assert.equal(table.snapshot().phase, "rolling");
  assert.equal(table.snapshot().calledPocket, SIDE_BOTTOM);
  for (let i = 0; i < 40 && table.snapshot().phase === "rolling"; i++) table.advance(2);
  const snap = table.snapshot();
  assert.equal(snap.phase, "over");
  assert.equal(snap.winner, 1);
  assert.equal(snap.reason, "eight-called");
});

test("ai: 8 号没线路也要先指袋再出杆（不会卡在 call-pocket）", () => {
  const table = tableWith([
    { number: 0, x: 0, y: 200 },
    { number: 8, x: 0, y: 400 },
    { number: 9, x: 0, y: 300 },
  ]);
  assert.equal(playBilliardsAiTurn(table, 1), true);
  const snap = table.snapshot();
  assert.notEqual(snap.calledPocket, null);
  assert.equal(snap.phase, "rolling");
});

test("ai: 不该它出杆时不动桌子", () => {
  const table = tableWith(straightPot, { turn: 0 });
  const before = table.snapshot();
  assert.equal(playBilliardsAiTurn(table, 1), false);
  assert.equal(table.snapshot().rev, before.rev);
  assert.equal(table.snapshot().phase, "aim");
});

test("ai 人机桌：电脑占 1 号座，客人坐不进来", () => {
  const match = new BilliardsMatch({ tableId: "1234", token: "tk", host: "n1", hostName: "甲", now: 0, ai: true });
  const view = match.viewFor("n1");
  assert.equal(view.ai, true);
  assert.equal(view.seats.length, 2);
  assert.equal(view.seats[1]?.nickname, "电脑");
  assert.throws(
    () => match.join("n2", "乙"),
    (err: { status?: number }) => err.status === 409,
  );
});

test("ai 人机桌：电脑想一杆再出杆，人机轮流把一局打完", () => {
  const match = new BilliardsMatch({ tableId: "1234", token: "tk", host: "n1", hostName: "甲", now: 0, ai: true });
  const host = "n1";
  let now = 0;
  let aiShots = 0;
  let humanShots = 0;
  let lastShot = 0;
  let thinkSeen = false;
  for (let i = 0; i < 20000; i++) {
    const view = match.viewFor(host);
    const snap = view.snapshot;
    if (snap.phase === "over") break;
    if (snap.phase === "placing" || snap.phase === "aim") {
      if (snap.turn === 1) {
        // 电脑那一座：只有 tick 能替它出杆，先确认它确实等了一个思考时间。
        const before = snap.shot;
        now += 300;
        match.tick(now);
        const after = match.snapshot();
        if (after.shot > before) {
          aiShots++;
          lastShot = after.shot;
        } else {
          thinkSeen = true;
        }
        continue;
      }
      const plan = planBilliardsShot(snap, 0);
      if (snap.phase === "placing") {
        const spot = planBilliardsPlacement(snap, 0);
        assert.ok(spot);
        match.act(host, { kind: "place", ...spot }, view.rev);
      } else {
        if (snap.seats[0].onEight && snap.calledPocket === null) {
          match.act(host, { kind: "call", pocket: plan.pocket ?? 0 }, view.rev);
        }
        const fresh = match.viewFor(host);
        match.act(host, { kind: "shoot", aim: plan.aim }, fresh.rev);
      }
      const after = match.snapshot();
      if (after.shot > lastShot) {
        humanShots++;
        lastShot = after.shot;
      }
      continue;
    }
    now += 16;
    match.tick(now);
  }
  const snap = match.snapshot();
  assert.equal(snap.phase, "over", `一局应该打完，停在了 ${snap.phase}`);
  assert.notEqual(snap.reason, null);
  assert.notEqual(snap.winner, null);
  assert.ok(aiShots >= 3, `电脑应该打了几杆（实际 ${aiShots}）`);
  assert.ok(humanShots >= 3, `人也应该打了几杆（实际 ${humanShots}）`);
  assert.ok(thinkSeen, "电脑出杆前应该有一拍是在「想」");
  assert.ok(AI_THINK_MS >= 900 && AI_THINK_MS <= 1200, "思考时间约 1 秒");
});
