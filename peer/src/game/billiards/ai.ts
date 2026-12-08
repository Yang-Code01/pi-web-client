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

/** 安全球力度：按白球到碰点的距离给，太轻会在碰库前停住。 */
function safetyPower(dist: number): number {
  return clamp(0.38 + dist / 9000, 0.38, 0.6);
}

/** 一库安全球：把目标球沿一条库边镜像，白球先碰库再碰到它。 */
interface BilliardsBank {
  aim: BilliardsAim;
  ball: BilliardsBallView;
  dist: number;
}

interface BankMirror {
  mirror: BilliardsAiPoint;
  axis: "x" | "y";
  rail: number;
  hitInside: (v: number) => boolean;
}

function bankMirrors(aimPoint: BilliardsAiPoint, cushionX: number, cushionY: number): BankMirror[] {
  return [
    {
      mirror: { x: -2 * cushionX - aimPoint.x, y: aimPoint.y },
      axis: "x",
      rail: -cushionX,
      hitInside: (v) => Math.abs(v) <= cushionY,
    },
    {
      mirror: { x: 2 * cushionX - aimPoint.x, y: aimPoint.y },
      axis: "x",
      rail: cushionX,
      hitInside: (v) => Math.abs(v) <= cushionY,
    },
    {
      mirror: { x: aimPoint.x, y: -2 * cushionY - aimPoint.y },
      axis: "y",
      rail: -cushionY,
      hitInside: (v) => Math.abs(v) <= cushionX,
    },
    {
      mirror: { x: aimPoint.x, y: 2 * cushionY - aimPoint.y },
      axis: "y",
      rail: cushionY,
      hitInside: (v) => Math.abs(v) <= cushionX,
    },
  ];
}

function bankCandidate(
  balls: readonly BilliardsBallView[],
  cue: BilliardsAiPoint,
  { mirror, axis, rail, hitInside }: BankMirror,
  aimPoint: BilliardsAiPoint,
  target: BilliardsBallView,
): BilliardsBank | null {
  const travel = axis === "x" ? mirror.x - cue.x : mirror.y - cue.y;
  if (Math.abs(travel) < 1e-6) return null;
  const t = (rail - (axis === "x" ? cue.x : cue.y)) / travel;
  if (t <= 0 || t >= 1) return null;
  const hit = {
    x: axis === "x" ? rail : cue.x + t * (mirror.x - cue.x),
    y: axis === "y" ? rail : cue.y + t * (mirror.y - cue.y),
  };
  if (!hitInside(axis === "x" ? hit.y : hit.x)) return null;
  if (BILLIARDS_POCKETS.some((hole) => hypot(hit.x - hole.x, hit.y - hole.y) < hole.r + R)) return null;
  if (!clearPath(balls, cue, mirror, [target.number])) return null;
  if (!clearPath(balls, mirror, aimPoint, [target.number])) return null;
  const dist = hypot(mirror.x - cue.x, mirror.y - cue.y) + hypot(aimPoint.x - mirror.x, aimPoint.y - mirror.y);
  return {
    aim: {
      angle: Math.atan2(mirror.y - cue.y, mirror.x - cue.x),
      power: safetyPower(dist),
      spinX: 0,
      spinY: 0,
      elevation: 0,
    },
    ball: target,
    dist,
  };
}

function bankShot(
  balls: readonly BilliardsBallView[],
  cue: BilliardsAiPoint,
  target: BilliardsBallView,
): BilliardsBank | null {
  const cushionX = HALF_LENGTH - R;
  const cushionY = HALF_WIDTH - R;
  const tdx = target.x - cue.x;
  const tdy = target.y - cue.y;
  const tlen = hypot(tdx, tdy);
  if (tlen < 1e-6) return null;
  const nx = -tdy / tlen;
  const ny = tdx / tlen;
  let best: BilliardsBank | null = null;
  // ±1.7R 薄切：白球先碰库，再从侧面碰到目标球，不会跟着目标球进袋。
  for (const offset of [-1.7, 1.7]) {
    const aimPoint = { x: target.x + nx * R * offset, y: target.y + ny * R * offset };
    for (const m of bankMirrors(aimPoint, cushionX, cushionY)) {
      const cand = bankCandidate(balls, cue, m, aimPoint, target);
      if (!cand) continue;
      if (best && cand.dist >= best.dist) continue;
      best = cand;
    }
  }
  return best;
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

/**
 * 安全球：先找一条直线没被挡的合法目标球；全被挡住就改打一库（白球先碰库再碰球），
 * 都不行就返回 `target: null` —— 调用方别开这一杆，别把白球直接送进别人球的怀里。
 */
function safetyShot(snap: BilliardsSnapshot, seat: BilliardsSeat, cue: BilliardsAiPoint): BilliardsAiPlan {
  const balls = snap.balls;
  let direct: { ball: BilliardsBallView; dist: number } | null = null;
  for (const ball of targetsFor(snap, seat)) {
    if (!clearPath(balls, cue, ball, [ball.number])) continue;
    const dist = hypot(ball.x - cue.x, ball.y - cue.y);
    if (direct && dist >= direct.dist) continue;
    direct = { ball, dist };
  }
  if (direct) {
    return {
      aim: {
        angle: Math.atan2(direct.ball.y - cue.y, direct.ball.x - cue.x),
        power: safetyPower(direct.dist),
        spinX: 0,
        spinY: 0,
        elevation: 0,
      },
      pocket: null,
      target: direct.ball.number,
      score: -1,
    };
  }
  let bank: BilliardsBank | null = null;
  for (const ball of targetsFor(snap, seat)) {
    const candidate = bankShot(balls, cue, ball);
    if (candidate && (!bank || candidate.dist < bank.dist)) bank = candidate;
  }
  if (bank) return { aim: bank.aim, pocket: null, target: bank.ball.number, score: -1 };
  return {
    aim: { angle: 0, power: 0, spinX: 0, spinY: 0, elevation: 0 },
    pocket: null,
    target: null,
    score: -1,
  };
}

/** 只规划安全球（测试用）：不走进球线，只验证「先碰合法球/不穿过挡球」这条路径。 */
export function planBilliardsSafety(
  snap: BilliardsSnapshot,
  seat: BilliardsSeat,
  cueAt?: BilliardsAiPoint,
): BilliardsAiPlan {
  const ball = snap.balls.find((b) => b.number === 0);
  const cue = cueAt ?? (ball ? { x: ball.x, y: ball.y } : { x: 0, y: 0 });
  return safetyShot(snap, seat, cue);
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
  const fallback = { x: -HALF_LENGTH / 2, y: 0 };
  return billiardsCueSpotAllowed(balls, fallback.x, fallback.y) ? fallback : null;
}

/**
 * 连一条进球线都找不到时的兜底：朝最近的合法目标轻推一杆，别让 AI/托管空转到 60 秒球钟。
 */
function fallbackShot(table: BilliardsTable, snap: BilliardsSnapshot, seat: BilliardsSeat): boolean {
  const cue = snap.balls.find((b) => b.number === 0);
  const legal = targetsFor(snap, seat);
  if (!cue || cue.potted || legal.length === 0) return false;
  const nearest = legal.reduce((a, b) =>
    Math.hypot(b.x - cue.x, b.y - cue.y) < Math.hypot(a.x - cue.x, a.y - cue.y) ? b : a,
  );
  if (snap.seats[seat].onEight) {
    const pocket = nearestPocketTo(snap);
    if (snap.calledPocket !== pocket) table.call(pocket);
  }
  table.aim({
    angle: Math.atan2(nearest.y - cue.y, nearest.x - cue.x),
    power: 0.3,
    spinX: 0,
    spinY: 0,
    elevation: 0,
  });
  return table.shoot();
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
  if (plan.target === null) return fallbackShot(table, snap, seat);
  if (snap.seats[seat].onEight) {
    const pocket = plan.pocket ?? nearestPocketTo(snap);
    if (snap.calledPocket !== pocket) table.call(pocket);
  }
  table.aim(plan.aim);
  return table.shoot();
}
