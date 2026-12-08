import {
  BILLIARDS_HALF_LENGTH,
  BILLIARDS_HALF_WIDTH,
  BILLIARDS_POCKETS,
  BILLIARDS_TABLE,
  billiardsCueSpotAllowed,
  type BilliardsAim,
  type BilliardsBallView,
  type BilliardsSeat,
  type BilliardsSnapshot,
  type BilliardsTable,
} from "./table.ts";
import { groupOf } from "./rules.ts";

/**
 * 中八的人机（#944）：找目标球 → 找袋口 → 算幽灵球 → 检查两条路径 → 挑力度，打不进就安全球。
 *
 * 只做几何，不碰物理也不读时钟：`BilliardsTable` 出杆后照常跑它的确定性模拟，规划器不预判结果。
 * 难度单档、零塞零杆角 —— 少一个变量，同样的局面就总是同一杆（测试和观感都更稳）。
 * 人机桌里由 `BilliardsMatch` 在约 1 秒「思考」后调 `playBilliardsAiTurn`，和人类走同一套 shoot 门。
 */

const R = BILLIARDS_TABLE.ballRadius;
const HALF_LENGTH = BILLIARDS_HALF_LENGTH;
const HALF_WIDTH = BILLIARDS_HALF_WIDTH;
/** 思考时间：留出观感，也够页面把「轮到他了」画出来。 */
export const AI_THINK_MS = 1000;
/** 切角太薄就别指望进球（cos 小于它等于蹭一下就走）。 */
const MIN_CUT = 0.18;
/** 白球到幽灵点之间留多少余量：球心离线不到一个球径就是挡住。 */
const PATH_PAD = R * 2 * 0.985;
const SAFETY_POWER = 0.34;

export interface BilliardsAiPoint {
  x: number;
  y: number;
}

export interface BilliardsAiPlan {
  aim: BilliardsAim;
  /** 这一杆要指的袋口（只有打 8 号时非空）；安全球是 null。 */
  pocket: number | null;
  /** 瞄的是哪颗球；一颗都没有时 null。 */
  target: number | null;
  /** 规划器内部打分：越大越想吃这一杆。摆自由球时拿它比点位。 */
  score: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const hypot = (x: number, y: number): number => Math.sqrt(x * x + y * y);

/** 这一座该先碰哪些球：自己组 / 清完后的 8 号 / 开放台面除 8 号以外。 */
function targetAllowed(snap: BilliardsSnapshot, seat: BilliardsSeat, number: number): boolean {
  if (number === 0) return false;
  const side = snap.seats[seat];
  if (side.onEight) return number === 8;
  if (number === 8) return false;
  if (side.group) return groupOf(number) === side.group;
  return true;
}

function targetsFor(snap: BilliardsSnapshot, seat: BilliardsSeat): BilliardsBallView[] {
  return snap.balls.filter((ball) => !ball.potted && ball.number !== 0 && targetAllowed(snap, seat, ball.number));
}

/** 从 a 到 b 的直线有没有别的活球挡着（忽略的球不算，白球不算）。 */
function clearPath(
  balls: readonly BilliardsBallView[],
  a: BilliardsAiPoint,
  b: BilliardsAiPoint,
  ignore: readonly number[],
): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = hypot(dx, dy);
  if (len < 1e-6) return true;
  const ux = dx / len;
  const uy = dy / len;
  for (const ball of balls) {
    if (ball.potted || ball.number === 0 || ignore.includes(ball.number)) continue;
    const px = ball.x - a.x;
    const py = ball.y - a.y;
    const t = px * ux + py * uy;
    if (t <= 0 || t >= len) continue;
    if (Math.abs(px * uy - py * ux) < PATH_PAD) return false;
  }
  return true;
}

/** 幽灵球必须还在台面内，白球才有地方撞它。 */
function ghostOnTable(ghost: BilliardsAiPoint): boolean {
  return Math.abs(ghost.x) <= HALF_LENGTH - R && Math.abs(ghost.y) <= HALF_WIDTH - R;
}

/** 力度只按距离和切角估：够把目标球推到袋口，别把白球送进袋。 */
function powerFor(cueDist: number, objectDist: number, cut: number): number {
  return clamp(0.3 + cueDist / 11000 + objectDist / 12000 + (1 - cut) * 0.18, 0.3, 0.92);
}

/** 一杆进球线路：白球 → 幽灵点 → 目标球 → 袋口。找不到就 null。 */
function bestPot(snap: BilliardsSnapshot, seat: BilliardsSeat, cue: BilliardsAiPoint): BilliardsAiPlan | null {
  const balls = snap.balls;
  let best: BilliardsAiPlan | null = null;
  for (const ball of targetsFor(snap, seat)) {
    for (let pocket = 0; pocket < BILLIARDS_POCKETS.length; pocket++) {
      const hole = BILLIARDS_POCKETS[pocket];
      if (!hole) continue;
      const odx = hole.x - ball.x;
      const ody = hole.y - ball.y;
      const objectDist = hypot(odx, ody);
      if (objectDist < R) continue;
      const ux = odx / objectDist;
      const uy = ody / objectDist;
      const ghost = { x: ball.x - ux * 2 * R, y: ball.y - uy * 2 * R };
      if (!ghostOnTable(ghost)) continue;
      const gdx = ghost.x - cue.x;
      const gdy = ghost.y - cue.y;
      const cueDist = hypot(gdx, gdy);
      if (cueDist < R * 0.8) continue;
      const cut = (gdx / cueDist) * ux + (gdy / cueDist) * uy;
      if (cut < MIN_CUT) continue;
      if (!clearPath(balls, cue, ghost, [ball.number])) continue;
      if (!clearPath(balls, ball, hole, [ball.number])) continue;
      const score = cut * 3.2 - cueDist / 2800 - objectDist / 2800 + (ball.number === 8 ? 0.6 : 0);
      if (best && score <= best.score) continue;
      best = {
        aim: {
          angle: Math.atan2(gdy, gdx),
          power: powerFor(cueDist, objectDist, cut),
          spinX: 0,
          spinY: 0,
          elevation: 0,
        },
        pocket: ball.number === 8 ? pocket : null,
        target: ball.number,
        score,
      };
    }
  }
  return best;
}

/** 安全球：直接瞄最近的合法目标球，力度只求「碰到球、碰完还有球碰库」。 */
function safetyShot(snap: BilliardsSnapshot, seat: BilliardsSeat, cue: BilliardsAiPoint): BilliardsAiPlan {
  const targets = targetsFor(snap, seat);
  let target: BilliardsBallView | null = null;
  let bestDist = Infinity;
  for (const ball of targets) {
    const dist = hypot(ball.x - cue.x, ball.y - cue.y);
    if (dist < bestDist) {
      bestDist = dist;
      target = ball;
    }
  }
  const aim: BilliardsAim = {
    angle: target ? Math.atan2(target.y - cue.y, target.x - cue.x) : 0,
    power: SAFETY_POWER,
    spinX: 0,
    spinY: 0,
    elevation: 0,
  };
  return { aim, pocket: null, target: target?.number ?? null, score: -1 };
}

/**
 * 给这一座规划一杆：有进球线走进球线，没有就安全球。
 * `cueAt` 只给摆自由球时试点位用 —— 白球还没上台，快照里的位置不算数。
 */
export function planBilliardsShot(
  snap: BilliardsSnapshot,
  seat: BilliardsSeat,
  cueAt?: BilliardsAiPoint,
): BilliardsAiPlan {
  const ball = snap.balls.find((b) => b.number === 0);
  const cue = cueAt ?? (ball ? { x: ball.x, y: ball.y } : { x: 0, y: 0 });
  // 开球：先把 1 号撞开，进球线留给下一杆。
  if (snap.breakShot && seat === snap.turn) {
    const apex = snap.balls.find((b) => b.number === 1 && !b.potted);
    if (apex) {
      const angle = Math.atan2(apex.y - cue.y, apex.x - cue.x);
      return {
        aim: { angle, power: 1, spinX: 0, spinY: 0, elevation: 0 },
        pocket: null,
        target: 1,
        score: 1,
      };
    }
  }
  return bestPot(snap, seat, cue) ?? safetyShot(snap, seat, cue);
}

/** 8 号没找到进球线时也得指一个袋，否则 `shoot` 根本不放行。 */
function nearestPocketTo(snap: BilliardsSnapshot): number {
  const ball = snap.balls.find((b) => b.number === 8);
  if (!ball) return 0;
  let best = 0;
  let bestDist = Infinity;
  BILLIARDS_POCKETS.forEach((hole, index) => {
    const dist = hypot(ball.x - hole.x, ball.y - hole.y);
    if (dist < bestDist) {
      bestDist = dist;
      best = index;
    }
  });
  return best;
}

/**
 * 自由球摆位：扫一台面的候选点，哪一个摆下去这一杆最有把握就摆哪。
 * 只问几何（幽灵球 + 两条路径），不模拟物理。
 */
export function planBilliardsPlacement(snap: BilliardsSnapshot, seat: BilliardsSeat): BilliardsAiPoint | null {
  const balls = snap.balls;
  let best: BilliardsAiPoint | null = null;
  let bestScore = -Infinity;
  const stepX = 160;
  const stepY = 140;
  for (let x = -HALF_LENGTH + R + 40; x <= HALF_LENGTH - R - 40; x += stepX) {
    for (let y = -HALF_WIDTH + R + 40; y <= HALF_WIDTH - R - 40; y += stepY) {
      if (!billiardsCueSpotAllowed(balls, x, y)) continue;
      const score = planBilliardsShot(snap, seat, { x, y }).score;
      if (score > bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
  }
  if (best) return best;
  // 一个候选点都站不下（极端的贴库局面）：退回最靠左的开球点。
  const fallback = { x: -635, y: 0 };
  return billiardsCueSpotAllowed(balls, fallback.x, fallback.y) ? fallback : null;
}

/**
 * 让这一座把当前这一杆打完：该摆球先摆球，该指袋先指袋，然后按计划出杆。
 * 返回是否真的动了桌子（false 时调用方只管下一拍再来，不会把桌子留在非法状态）。
 */
export function playBilliardsAiTurn(table: BilliardsTable, seat: BilliardsSeat): boolean {
  let snap = table.snapshot();
  if (snap.turn !== seat) return false;
  if (snap.phase === "placing") {
    const spot = planBilliardsPlacement(snap, seat);
    if (!spot || !table.place(spot.x, spot.y)) return false;
    snap = table.snapshot();
  }
  if (snap.phase !== "aim" || snap.turn !== seat) return false;
  const plan = planBilliardsShot(snap, seat);
  if (snap.seats[seat].onEight) {
    const pocket = plan.pocket ?? nearestPocketTo(snap);
    if (snap.calledPocket !== pocket) table.call(pocket);
  }
  table.aim(plan.aim);
  return table.shoot();
}
