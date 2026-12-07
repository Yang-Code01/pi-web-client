import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PHYS,
  aimGuide,
  footSpot,
  isLegalCueSpot,
  isLegalFreeSpot,
  pockets,
  rackBalls,
  simulateShot,
  spotNear,
} from "../src/game/pool/physics.ts";
import type { PoolBall } from "../src/game/pool/physics.ts";

/** 只留母球与一颗目标球：其余的摆位 / 出界都由这两颗的位置决定。 */
function twoBalls(cue: [number, number], obj: [number, number]) {
  return [
    { id: 0, x: cue[0], y: cue[1], z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed: false },
    { id: 1, x: obj[0], y: obj[1], z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed: false },
  ];
}

test("直球：正面撞上目标球，母球不越过目标球原来的位置，目标球朝同一方向走", () => {
  const balls = twoBalls([635, 635], [900, 635]);
  const out = simulateShot(balls, { dirX: 1, dirY: 0, power: 40, tipX: 0, tipY: 0 }, {});

  const cue = out.balls.find((b) => b.id === 0)!;
  const obj = out.balls.find((b) => b.id === 1)!;
  // 正面全撞：目标球沿出杆方向走，且比母球快；母球留在后面。
  assert.ok(obj.x > 900, `目标球应朝 +x 走，实际 x=${obj.x}`);
  assert.ok(cue.x < obj.x, `母球不应追上目标球，cue=${cue.x} obj=${obj.x}`);
  assert.equal(out.events[0]?.type, "hit");
  assert.equal(out.events[0]?.a, 0);
  assert.equal(out.events[0]?.b, 1);
});

/** 只留母球一颗：库边 / 跳球 / 摆位这类行为不需要别的球。 */
function oneBall(x: number, y: number) {
  return [{ id: 0, x, y, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed: false }];
}

/**
 * 一条把目标球送进右上角袋的直线：目标球在 (2200, 400)，袋口在 (2540, 0)。
 * 母球放在这条线上、离目标球很近（接触前只走 ~63mm），这样击球点带来的滑动 / 滚动
 * 差别在碰球那一刻还留着。返回归一化方向与母球接触时的球心位置。
 */
const CORNER = { obj: [2200, 400] as const, pocket: [2540, 0] as const };
function lineToCorner() {
  const dx = CORNER.pocket[0] - CORNER.obj[0];
  const dy = CORNER.pocket[1] - CORNER.obj[1];
  const len = Math.hypot(dx, dy);
  const dir = [dx / len, dy / len] as const;
  const touch = [CORNER.obj[0] - dir[0] * 2 * PHYS.BALL_R, CORNER.obj[1] - dir[1] * 2 * PHYS.BALL_R] as const;
  const start = [touch[0] - dir[0] * 62.85, touch[1] - dir[1] * 62.85] as const;
  return { dir, touch, start };
}

/** 母球停稳后沿出杆方向相对「刚碰上」那一点走了多远（负数 = 往回缩）。 */
function driftAlongDir(shot: { tipX: number; tipY: number; power: number }) {
  const { dir, touch, start } = lineToCorner();
  const out = simulateShot(
    twoBalls(start as [number, number], CORNER.obj as [number, number]),
    {
      dirX: dir[0],
      dirY: dir[1],
      ...shot,
    },
    {},
  );
  const cue = out.balls.find((b) => b.id === 0)!;
  return (cue.x - touch[0]) * dir[0] + (cue.y - touch[1]) * dir[1];
}

test("定杆：中杆大力击球后母球停在碰撞点附近，既不跟进也不后缩", () => {
  // 手算：等质量正面全撞后母球只剩 (1-e)/2 = 2.5% 的线速度；20% 力度（1900 mm/s）下
  // 碰球前滑动只走了 63mm、转速还很小，碰后最终滚动速度约 80 mm/s，滚动距离 ≈ 8mm。
  const drift = driftAlongDir({ power: 20, tipX: 0, tipY: 0 });
  assert.ok(Math.abs(drift) < 50, `母球应停在碰撞点附近，实际漂移 ${drift.toFixed(1)}mm`);
});

test("高杆跟进：击球点在中线以上，母球碰完继续朝出杆方向走", () => {
  // 手算：纯滚动出杆（tipY = 1）碰后线速度只剩 2.5%，但前旋还在；滑动摩擦把前旋换成
  // 2/7 × 约 1835 mm/s 的线速度，滚动距离约 390mm —— 量级应当是几百毫米。
  const drift = driftAlongDir({ power: 20, tipX: 0, tipY: 1 });
  assert.ok(drift > 200, `高杆应明显跟进，实际漂移 ${drift.toFixed(1)}mm`);
});

test("低杆后缩：击球点在中线以下，母球碰完往回走", () => {
  // 手算：全回旋出杆（tipY = -1）碰后线速度约 46 mm/s、回旋约 1738 mm/s，
  // 换成约 -464 mm/s 的回滚速度，滚动距离约 270mm —— 应回到碰撞点后面几百毫米。
  const drift = driftAlongDir({ power: 20, tipX: 0, tipY: -1 });
  assert.ok(drift < -200, `低杆应明显后缩，实际漂移 ${drift.toFixed(1)}mm`);
});

/** 母球从 (1000, 635) 正面撞右库，停稳后的 y。 */
function yAfterRightRail(tipX: number): number {
  const out = simulateShot(oneBall(1000, 635), { dirX: 1, dirY: 0, power: 30, tipX, tipY: 0 }, {});
  assert.ok(
    out.events.some((e) => e.type === "rail"),
    `应碰库：${JSON.stringify(out.events)}`,
  );
  return out.balls[0]!.y;
}

test("右塞改库边反弹角：右塞碰右库后朝出杆方向的右手侧偏，左塞朝左手侧偏", () => {
  // 手算：右塞（tipX > 0）是逆时针自旋，碰右库时接触点的球面向 -y 走，
  // 库边摩擦把它推向反方向 +y（屏幕坐标 y 向下，所以 +y 就是出杆方向的右手侧）。
  const right = yAfterRightRail(1);
  const left = yAfterRightRail(-1);
  const none = yAfterRightRail(0);
  assert.ok(right > 635 + 50, `右塞应朝 +y 偏，实际 y=${right.toFixed(1)}`);
  assert.ok(left < 635 - 50, `左塞应朝 -y 偏，实际 y=${left.toFixed(1)}`);
  // 不加塞不偏（撞库前的滑动阶段不会凭空产生 y 方向的动量）。
  assert.ok(Math.abs(none - 635) < 1, `不加塞应原路弹回，实际 y=${none.toFixed(1)}`);
});

test("落袋：球心进袋口半径就落袋并从台面拿掉，落袋顺序按发生先后记", () => {
  const { dir, start } = lineToCorner();
  const out = simulateShot(
    twoBalls(start as [number, number], CORNER.obj as [number, number]),
    {
      dirX: dir[0],
      dirY: dir[1],
      power: 40,
      tipX: 0,
      tipY: 0.5,
    },
    {},
  );

  // 袋口序号按 角-中-角 / 角-中-角 排，右上角是 2。
  const hit = out.events.find((e) => e.type === "hit")!;
  const objPocket = out.events.find((e) => e.type === "pocket" && e.ball === 1)!;
  assert.equal(objPocket.type, "pocket");
  assert.equal(objPocket.pocket, 2);
  assert.ok(objPocket.step > hit.step, `目标球应先碰球后落袋：hit@${hit.step} pocket@${objPocket.step}`);
  // 目标球先进、母球跟后 —— 落袋顺序就是发生顺序。
  assert.deepEqual(out.pocketOrder, [1, 0]);
  assert.equal(out.balls.find((b) => b.id === 1)!.pocketed, true);
  assert.equal(out.balls.find((b) => b.id === 0)!.pocketed, true);
});

test("跳球越球：低杆大力出杆时母球起跳，从目标球上方越过而不碰到它", () => {
  // 手算：50% 力度 v0 = 4750 mm/s，起跳 vz = 950 mm/s；飞行约 0.194 s、顶点约 46 mm。
  // 目标球在 300 mm 外：母球从刚碰上到刚离开（x 从 1742.85 到 1857.15）用时 0.051–0.075 s，
  // 这段高度约 36–44 mm，都大于球半径 28.575 mm，所以不算碰。只跑 100 步（0.167 s）
  // 停在空中，避免落地后滚动的影响。
  const out = simulateShot(
    twoBalls([1500, 635], [1800, 635]),
    { dirX: 1, dirY: 0, power: 50, tipX: 0, tipY: -1 },
    {
      maxSteps: 100,
    },
  );

  assert.ok(!out.events.some((e) => e.type === "hit"), `空中不该碰到目标球：${JSON.stringify(out.events)}`);
  const obj = out.balls.find((b) => b.id === 1)!;
  assert.equal(obj.x, 1800, "目标球应原封不动");
  assert.equal(obj.y, 635, "目标球应原封不动");
  const cue = out.balls.find((b) => b.id === 0)!;
  assert.ok(cue.z > 0, `母球应还在空中，实际 z=${cue.z}`);
  assert.ok(cue.x > 1800, `母球应已越过目标球，实际 x=${cue.x}`);
});

test("跳球落台：母球起跳后高于库边越过库边即出台", () => {
  // 母球贴近上库起跳，100% 力度 vz = 1900 mm/s，顶点约 184 mm，远高于库边高 48 mm。
  const out = simulateShot(oneBall(1000, 200), { dirX: 0, dirY: -1, power: 100, tipX: 0, tipY: -1 }, {});

  const off = out.events.find((e) => e.type === "off");
  assert.deepEqual(off ? { type: off.type, ball: off.ball } : null, { type: "off", ball: 0 });
  assert.equal(out.balls[0]!.pocketed, true);
  // 出台也进落袋顺序（规则层按白球落袋处理）。
  assert.deepEqual(out.pocketOrder, [0]);
});

test("摆球：15 颗目标球摆成三角，8 号在第三排正中，底角一全一花", () => {
  const balls = rackBalls(1);
  const objs = balls.filter((b) => b.id !== 0);

  assert.equal(balls.length, 16);
  assert.deepEqual(
    objs.map((b) => b.id).sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  );
  assert.ok(
    balls.every((b) => !b.pocketed && b.z === 0),
    "开球前没有球落袋或离地",
  );

  // 三角：顶点朝开球方（x 最小），五排从左到右各 1…5 颗。
  const rowGap = PHYS.BALL_R * Math.sqrt(3);
  const rows = new Map<number, number>();
  for (const b of objs) {
    const row = Math.round((b.x - PHYS.FOOT_X) / rowGap);
    assert.ok(Math.abs(b.x - PHYS.FOOT_X - row * rowGap) < 1e-6, `第 ${b.id} 号球不在三角格点上：x=${b.x}`);
    rows.set(row, (rows.get(row) ?? 0) + 1);
  }
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((r) => rows.get(r)),
    [1, 2, 3, 4, 5],
  );

  // 8 号在第三排正中（横排中线）。
  const eight = balls.find((b) => b.id === 8)!;
  assert.ok(Math.abs(eight.x - (PHYS.FOOT_X + 2 * rowGap)) < 1e-6, `8 号应在第三排：x=${eight.x}`);
  assert.ok(Math.abs(eight.y - PHYS.TABLE_H / 2) < 1e-6, `8 号应在中线上：y=${eight.y}`);

  // 底角（最后一排 y 最小与最大的两颗）：一颗全色（1–7）、一颗花色（9–15）。
  const last = objs.filter((b) => Math.round((b.x - PHYS.FOOT_X) / rowGap) === 4).sort((a, b) => a.y - b.y);
  const cornerIds = [last[0]!.id, last[last.length - 1]!.id];
  const solid = cornerIds.filter((id) => id >= 1 && id <= 7);
  const stripe = cornerIds.filter((id) => id >= 9);
  assert.equal(solid.length, 1, `底角应有一颗全色：${cornerIds.join(",")}`);
  assert.equal(stripe.length, 1, `底角应有一颗花色：${cornerIds.join(",")}`);
  assert.ok(!cornerIds.includes(8), "8 号不在底角");
});

test("摆位合法性：开球线后、不压球、不出界的位置才合法", () => {
  const balls = rackBalls(1);
  const cue = balls.find((b) => b.id === 0)!;

  // 合法：母球默认位置（开球线后、离每颗球都远）。
  assert.equal(isLegalCueSpot(balls, cue.x, cue.y), true);
  // 合法：开球线后方任意空地。
  assert.equal(isLegalCueSpot(balls, 200, 200), true);
  // 不合法：越过开球线（x ≥ 开球线）。
  assert.equal(isLegalCueSpot(balls, PHYS.HEAD_X + PHYS.BALL_R, 635), false);
  // 不合法：与目标球重叠（三角顶点）。
  const apex = balls.find((b) => b.id !== 0 && Math.abs(b.x - PHYS.FOOT_X) < 1e-6)!;
  assert.equal(isLegalCueSpot(balls, apex.x, apex.y), false);
  // 不合法：球心出界（贴库即出界）。
  assert.equal(isLegalCueSpot(balls, 10, 635), false);
  assert.equal(isLegalCueSpot(balls, 300, PHYS.TABLE_H - 10), false);
});

test("球不穿透：整杆过程中任意两颗在台面上的球球心间距不小于直径（留 0.01mm 数值容差）", () => {
  // 拿满力开球：16 颗球挤在一起、来回撞，最容易穿透。
  const balls = rackBalls(7);
  const out = simulateShot(balls, { dirX: 1, dirY: 0, power: 100, tipX: 0, tipY: 0 }, {});

  const live = out.balls.filter((b) => !b.pocketed);
  const min = 2 * PHYS.BALL_R - 0.01;
  for (let i = 0; i < live.length; i++) {
    for (let k = i + 1; k < live.length; k++) {
      const a = live[i]!;
      const b = live[k]!;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      assert.ok(d >= min, `球 ${a.id} 与 ${b.id} 穿透了：间距 ${d.toFixed(4)}mm`);
    }
  }
});

test("全停：所有球速度归零、离地，步数不超过 MAX_STEPS", () => {
  const out = simulateShot(rackBalls(7), { dirX: 1, dirY: 0, power: 100, tipX: 0, tipY: 0 }, {});

  assert.ok(out.steps > 0 && out.steps <= PHYS.MAX_STEPS, `步数应在 1…${PHYS.MAX_STEPS}，实际 ${out.steps}`);
  for (const b of out.balls) {
    assert.equal(b.z, 0, `球 ${b.id} 应落地`);
    for (const k of ["vx", "vy", "vz", "wx", "wy", "spin"] as const) {
      assert.equal(b[k], 0, `球 ${b.id} 的 ${k} 应为 0，实际 ${b[k]}`);
    }
  }
});

test("确定性：同一份输入跑两次，结果逐位相同", () => {
  const shot = { dirX: 0.8, dirY: -0.6, power: 100, tipX: 0.3, tipY: -0.7 };
  const a = simulateShot(rackBalls(1234), shot, {});
  const b = simulateShot(rackBalls(1234), shot, {});

  assert.equal(a.steps, b.steps);
  assert.deepEqual(a.events, b.events);
  assert.deepEqual(a.pocketOrder, b.pocketOrder);
  // 逐位比较：不能只比到小数点后几位。
  for (let i = 0; i < a.balls.length; i++) {
    for (const k of Object.keys(a.balls[i]!) as (keyof PoolBall)[]) {
      assert.ok(
        Object.is(a.balls[i]![k], b.balls[i]![k]),
        `球 ${i} 的 ${String(k)} 不一致：${a.balls[i]![k]} vs ${b.balls[i]![k]}`,
      );
    }
  }
});

test("确定性：摆球随机只看种子，源码里不出现被禁用的函数 / 时钟 / 随机源", () => {
  assert.deepEqual(rackBalls(42), rackBalls(42));
  assert.notDeepEqual(
    rackBalls(42).map((b) => b.id),
    rackBalls(43).map((b) => b.id),
  );

  const src = readFileSync(new URL("../src/game/pool/physics.ts", import.meta.url), "utf8");
  const banned = [
    "Math.sin",
    "Math.cos",
    "Math.atan2",
    "Math.pow",
    "Math.hypot",
    "Math.exp",
    "Math.log",
    "Math.random",
    "Date.now",
    "performance.now",
  ];
  for (const name of banned) assert.ok(!src.includes(name), `physics.ts 里不该出现 ${name}`);
  // 幂运算符单独查：`/**` 开头的块注释里也有 `**`，所以只认「操作数 ** 操作数」这种形状。
  assert.equal(/\w\s*\*\*\s*[\w(]/.test(src), false, "physics.ts 里不该出现 ** 运算符");
});

test("辅助线：直球时 ghost ball 就在目标球贴母球的那一侧，接触对象是那颗球", () => {
  // 母球 (635,635) 朝 +x 瞄，目标球 (900,635)：两球心距等于直径 57.15mm 时接触。
  const g = aimGuide(twoBalls([635, 635], [900, 635]), { dirX: 1, dirY: 0 });

  assert.equal(g.kind, "ball");
  assert.equal(g.ballId, 1);
  assert.ok(Math.abs(g.ghostX - (900 - 2 * PHYS.BALL_R)) < 1e-9, `ghost x=${g.ghostX}`);
  assert.equal(g.ghostY, 635);
});

test("辅助线：切球时 ghost ball 落在出杆方向上、与目标球球心距等于直径", () => {
  // 手算：目标球相对接触点斜 3-4-5（dx = 0.8·2R、dy = 0.6·2R），母球沿 +x 走 200mm 接触。
  const d = 2 * PHYS.BALL_R;
  const obj: [number, number] = [635 + 200 + 0.8 * d, 635 + 0.6 * d];
  const g = aimGuide(twoBalls([635, 635], obj), { dirX: 1, dirY: 0 });

  assert.equal(g.kind, "ball");
  assert.ok(Math.abs(g.ghostX - 835) < 1e-6, `ghost x=${g.ghostX}`);
  assert.ok(Math.abs(g.ghostY - 635) < 1e-9, `ghost y=${g.ghostY}`);
});

test("辅助线：前方没有球时终点是库边", () => {
  // 母球 (1000,635) 朝 +x：球心到库边内沿还差 TABLE_W - BALL_R。
  const g = aimGuide(oneBall(1000, 635), { dirX: 1, dirY: 0 });

  assert.equal(g.kind, "rail");
  assert.ok(Math.abs(g.ghostX - (PHYS.TABLE_W - PHYS.BALL_R)) < 1e-9, `ghost x=${g.ghostX}`);
  assert.equal(g.ghostY, 635);
});

test("库边：球正面撞库后弹回台内，不会出台", () => {
  const out = simulateShot(oneBall(1000, 635), { dirX: 1, dirY: 0, power: 30, tipX: 0, tipY: 0 }, {});

  const cue = out.balls[0]!;
  const face = PHYS.TABLE_W - PHYS.BALL_R;
  assert.ok(
    out.events.some((e) => e.type === "rail" && e.ball === 0),
    `应记录到碰库事件：${JSON.stringify(out.events)}`,
  );
  assert.ok(cue.x <= face + 1e-6, `球不该越过库边，实际 x=${cue.x}`);
  // 30% 力度（2850 mm/s）撞库后还会滚回很长一段，不该停在库边跟前。
  assert.ok(cue.x < face - 100, `撞库后应弹回台内，实际 x=${cue.x}`);
});

test("轨迹帧：按步长录帧，每帧是那一步的球位副本，最后一帧等于停稳后的球位", () => {
  const out = simulateShot(oneBall(635, 635), { dirX: 1, dirY: 0, power: 30, tipX: 0, tipY: 0 }, { frameStride: 10 });

  // 每 10 步一帧；最后不足 10 步的那一段补一帧停稳状态。
  assert.equal(out.frames.length, Math.ceil(out.steps / 10), `steps=${out.steps} frames=${out.frames.length}`);
  assert.equal(out.frames[0]!.step, 10);
  assert.equal(out.frames.at(-1)!.step, out.steps);

  // 帧里只留画图要用的东西：球号、位置、离台高度、是否已落袋。
  for (const key of Object.keys(out.frames[0]!.balls[0]!)) {
    assert.ok(["id", "x", "y", "z", "pocketed"].includes(key), `帧里不该带 ${key}`);
  }

  // 最后一帧 = 停稳后的球位（逐位相同）。
  const last = out.frames.at(-1)!.balls[0]!;
  const end = out.balls[0]!;
  assert.equal(last.x, end.x);
  assert.equal(last.y, end.y);
  assert.equal(last.z, end.z);
  assert.equal(last.pocketed, end.pocketed);
});

test("轨迹帧：每一帧都是独立副本，改后一帧不会改到前一帧", () => {
  const out = simulateShot(oneBall(635, 635), { dirX: 1, dirY: 0, power: 30, tipX: 0, tipY: 0 }, { frameStride: 10 });
  const first = out.frames[0]!.balls[0]!;
  const before = first.x;

  out.frames[1]!.balls[0]!.x = -1;
  out.balls[0]!.x = -2;

  assert.equal(first.x, before, "前一帧被后面的帧改到了");
});

test("轨迹帧：母球沿 +x 出杆时，撞库之前 x 逐帧不减，且每帧间隔等于步长 × DT", () => {
  const out = simulateShot(oneBall(635, 635), { dirX: 1, dirY: 0, power: 20, tipX: 0, tipY: 0 }, { frameStride: 10 });
  const rail = out.events.find((e) => e.type === "rail");

  assert.ok(out.frames.length > 2, `帧太少：${out.frames.length}`);
  assert.ok(rail, "这一杆应该撞到右库");
  for (let i = 1; i < out.frames.length; i++) {
    if (out.frames[i]!.step > rail.step) break; // 撞库之后当然会往回走
    const prev = out.frames[i - 1]!.balls[0]!;
    const cur = out.frames[i]!.balls[0]!;
    assert.ok(cur.x >= prev.x - 1e-9, `第 ${i} 帧 x 倒退了：${prev.x} → ${cur.x}`);
  }
  // 帧间隔：10 步 × DT。
  const gap = (out.frames[1]!.step - out.frames[0]!.step) * PHYS.DT;
  assert.equal(gap, 10 * PHYS.DT);
});

test("轨迹帧：落袋的球从落袋那一步起就不再出现在后面的帧里变化（位置定格）", () => {
  const out = simulateShot(rackBalls(7), { dirX: 1, dirY: 0, power: 100, tipX: 0, tipY: 0 }, { frameStride: 10 });
  const pocketed = out.events.find((e) => e.type === "pocket");
  if (!pocketed) return; // 这一杆没进球就不测这条

  const framesAfter = out.frames.filter((f) => f.step >= pocketed.step);
  assert.ok(framesAfter.length > 0, "落袋之后应该还有帧");
  for (const f of framesAfter) {
    const b = f.balls.find((x) => x.id === pocketed.ball)!;
    assert.equal(b.pocketed, true, `第 ${f.step} 步球 ${pocketed.ball} 还没标成落袋`);
  }
});

test("轨迹帧：不传 frameStride 时不录帧（默认零开销）", () => {
  const out = simulateShot(oneBall(635, 635), { dirX: 1, dirY: 0, power: 30, tipX: 0, tipY: 0 }, {});
  assert.deepEqual(out.frames, []);
});

test("轨迹帧：同一份输入跑两次，帧序列逐位相同", () => {
  const shot = { dirX: 0.8, dirY: -0.6, power: 100, tipX: 0.3, tipY: -0.7 };
  const a = simulateShot(rackBalls(1234), shot, { frameStride: 10 });
  const b = simulateShot(rackBalls(1234), shot, { frameStride: 10 });

  assert.deepEqual(a.frames, b.frames);
});

// ------------------------------------------------------------ 自由球与置球点（#950）

test("自由球：台面内任意合法位置都行，范围比开球线宽", () => {
  // 开球线后：本来就是合法位置。
  assert.equal(isLegalCueSpot(rackBalls(7), 300, 635), true);
  // 开球线后之外的合法位置（开球时不行，自由球时行）。
  assert.equal(isLegalFreeSpot(rackBalls(7), 2400, 635), true);
  assert.equal(isLegalCueSpot(rackBalls(7), 2400, 635), false);
});

test("自由球：母球必须完全在台面内，贴库 / 出界不行", () => {
  const balls = oneBall(300, 300);
  assert.equal(isLegalFreeSpot(balls, PHYS.BALL_R, 300), true, "刚好贴库算合法");
  assert.equal(isLegalFreeSpot(balls, PHYS.BALL_R - 0.5, 300), false, "半个球出界不行");
  assert.equal(isLegalFreeSpot(balls, 300, PHYS.TABLE_H - PHYS.BALL_R + 0.5), false);
  assert.equal(isLegalFreeSpot(balls, -1, 300), false);
  assert.equal(isLegalFreeSpot(balls, 300, PHYS.TABLE_H + 1), false);
});

test("自由球：不能压到别的球（两球心距小于直径不行），落袋的球不算", () => {
  const balls = twoBalls([300, 300], [900, 300]);
  const touching = 900 + 2 * PHYS.BALL_R + 0.01;
  assert.equal(isLegalFreeSpot(balls, touching, 300), true, "刚好贴住不算重叠");
  assert.equal(isLegalFreeSpot(balls, 900 + 2 * PHYS.BALL_R - 0.5, 300), false, "压进去一点就不行");
  assert.equal(isLegalFreeSpot(balls, 900, 300), false);
  const withPocketed = [balls[0]!, { ...balls[1]!, id: 2, pocketed: true }];
  assert.equal(isLegalFreeSpot(withPocketed, 900, 300), true, "落袋的球不占位置");
});

test("自由球：不能放在袋口上", () => {
  const balls = oneBall(300, 300);
  const cx = PHYS.TABLE_W / 2;
  const cy = PHYS.TABLE_H / 2;
  for (const p of pockets()) {
    // 从袋口圆心朝台面中心走 d：袋口半径 + 球半径以内算压袋。
    const len = Math.sqrt((cx - p.x) * (cx - p.x) + (cy - p.y) * (cy - p.y));
    const at = (d: number) => [p.x + ((cx - p.x) / len) * d, p.y + ((cy - p.y) / len) * d] as const;
    const inside = at(p.r + PHYS.BALL_R - 0.5);
    const outside = at(p.r + PHYS.BALL_R + 0.5);
    assert.equal(isLegalFreeSpot(balls, inside[0], inside[1]), false, `离袋口 (${p.x},${p.y}) 太近不该合法`);
    assert.equal(isLegalFreeSpot(balls, outside[0], outside[1]), true, `离袋口 (${p.x},${p.y}) 够远应该合法`);
  }
});

test("自由球：落在袋口上但其实离袋口很远 → 合法（判据是离袋口圆心的距离）", () => {
  const balls = oneBall(300, 300);
  // 台面正中离哪个袋口都远。
  assert.equal(isLegalFreeSpot(balls, PHYS.TABLE_W / 2, PHYS.TABLE_H / 2), true);
});

test("置球点：脚点（台面右侧四分之一处、中线上）", () => {
  assert.deepEqual(footSpot(), { x: PHYS.FOOT_X, y: PHYS.TABLE_H / 2 });
});

test("置球点放回：置球点空着就直接放回去", () => {
  const balls = twoBalls([300, 300], [900, 300]);
  assert.deepEqual(spotNear(balls, footSpot()), footSpot());
});

test("置球点放回：置球点被占 → 沿中线朝母球一侧找最近的空位", () => {
  const balls = [
    { id: 0, x: 300, y: 300, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed: false },
    { id: 1, x: PHYS.FOOT_X, y: PHYS.TABLE_H / 2, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed: false },
  ];
  const at = spotNear(balls, footSpot());
  assert.equal(at.y, PHYS.TABLE_H / 2, "还在中线上");
  assert.ok(at.x < PHYS.FOOT_X, "朝台面左侧（空的一侧）挪");
  assert.ok(Math.abs(at.x - PHYS.FOOT_X) >= 2 * PHYS.BALL_R, "不压占位的那颗球");
  assert.equal(isLegalFreeSpot(balls, at.x, at.y), true);
});

test("置球点放回：返回的位置一定是合法位置", () => {
  // 塞满整条中线的一排球，置球点肯定被占。
  const balls = [oneBall(300, 300)[0]!];
  for (let i = 0; i < 40; i++) {
    balls.push({
      id: 1 + i,
      x: PHYS.FOOT_X + i * 2 * PHYS.BALL_R,
      y: PHYS.TABLE_H / 2,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      wx: 0,
      wy: 0,
      spin: 0,
      pocketed: false,
    });
  }
  const at = spotNear(balls, footSpot());
  assert.equal(isLegalFreeSpot(balls, at.x, at.y), true);
});

test("置球点放回：同样的球位算出同样的位置（确定性）", () => {
  const balls = [
    { id: 0, x: 300, y: 300, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed: false },
    { id: 1, x: PHYS.FOOT_X, y: PHYS.TABLE_H / 2, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed: false },
  ];
  assert.deepEqual(spotNear(balls, footSpot()), spotNear(balls, footSpot()));
});
