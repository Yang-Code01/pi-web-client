/**
 * 球桌的几何常量与袋口（D503）。单位统一是**毫米**，坐标系原点在台面左上内角，
 * x 向右、y 向下 —— 页面上的梯形投影只负责把这两个数换成屏幕坐标，几何本身不认识屏幕。
 *
 * 这一层谁都能 import：物理内核要它算碰撞，页面要它画台面，测试要它写断言。
 */

export interface TableGeom {
  /** 台面内沿宽（长边） */
  readonly W: number;
  /** 台面内沿高（短边） */
  readonly H: number;
  /** 球半径（中式八球球径 57.15） */
  readonly R: number;
  /** 库边视觉厚度，只给画图用，不参与碰撞 */
  readonly RAIL: number;
}

export const TABLE: TableGeom = { W: 2540, H: 1270, R: 28.575, RAIL: 62 };

/** 开球线：长边的四分之一处。开球时白球只能放在它和左边库之间。 */
export const HEAD_STRING_X = TABLE.W / 4;

/** 置球点：三角框顶角压在这里。 */
export const FOOT_SPOT = { x: (TABLE.W / 4) * 3, y: TABLE.H / 2 };

export type PocketId = "tl" | "tm" | "tr" | "bl" | "bm" | "br";

export interface Pocket {
  readonly id: PocketId;
  readonly x: number;
  readonly y: number;
  /** 进袋判定半径：球**心**进这个圆就算落袋（不做袋角反弹，见 D503） */
  readonly r: number;
}

/** 角袋比中袋紧一点（中袋开口大），这是中式八球台面的样子。 */
export const POCKETS: readonly Pocket[] = [
  { id: "tl", x: 0, y: 0, r: 45 },
  { id: "tm", x: TABLE.W / 2, y: 0, r: 50 },
  { id: "tr", x: TABLE.W, y: 0, r: 45 },
  { id: "bl", x: 0, y: TABLE.H, r: 45 },
  { id: "bm", x: TABLE.W / 2, y: TABLE.H, r: 50 },
  { id: "br", x: TABLE.W, y: TABLE.H, r: 45 },
];

export function pocketById(id: PocketId): Pocket {
  const found = POCKETS.find((p) => p.id === id);
  if (!found) throw new Error(`没有这个袋口：${id}`);
  return found;
}

/** 白球可以放的范围：开球时在开球线后，手中球时全台（D502 的三条输入规则之一）。 */
export function insidePlayArea(x: number, y: number, onBreak: boolean): boolean {
  const { R, W, H } = TABLE;
  if (x < R || x > W - R || y < R || y > H - R) return false;
  return !onBreak || x <= HEAD_STRING_X;
}
