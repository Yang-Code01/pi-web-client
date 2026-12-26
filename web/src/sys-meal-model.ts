/** 订餐页的日期算术与状态判断（纯函数，`web/tests/sys-meal-unit.mjs` 钉着）。日期都是 `YYYY-MM-DD` 的本地日。 */

export interface MealDay {
  date: string;
  ordered: boolean;
  /** null = 对面没说能不能改；照样让点，由它来拒。 */
  editable: boolean | null;
  reason: string;
}

/** 改了还没提交的那些天：日期 → 想要的状态。 */
export type Drafts = Map<string, boolean>;

export type DayKind = "open" | "locked" | "rest" | "closed";
export type Scope = "cycle" | "week";

function key(y: number, m0: number, d: number): string {
  // 用 UTC 做日历运算再格式化：没有夏令时与时区换日的坑。
  return new Date(Date.UTC(y, m0, d)).toISOString().slice(0, 10);
}

/** 周一 = 0 … 周日 = 6。 */
function weekday(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

function addDays(date: string, by: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return key(y, m - 1, d + by);
}

export function localToday(now = new Date()): string {
  return key(now.getFullYear(), now.getMonth(), now.getDate());
}

/** 周期 `YYYY-MM` = 上月 21 号到本月 20 号，不是自然月。 */
export function cycleOf(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return key(y, m - 1 + (d > 20 ? 1 : 0), 1).slice(0, 7);
}

export function shiftCycle(cycle: string, by: number): string {
  const [y, m] = cycle.split("-").map(Number);
  return key(y, m - 1 + by, 1).slice(0, 7);
}

export function cycleRange(cycle: string): { first: string; last: string } {
  const [y, m] = cycle.split("-").map(Number);
  return { first: key(y, m - 2, 21), last: key(y, m - 1, 20) };
}

/** 一个周期的日历格：周一开头，首尾两周补齐周期外的日子（`inside: false`）。 */
export function cycleCells(cycle: string): { date: string; inside: boolean }[] {
  const { first, last } = cycleRange(cycle);
  const end = addDays(last, 6 - weekday(last));
  const cells: { date: string; inside: boolean }[] = [];
  for (let day = addDays(first, -weekday(first)); day <= end; day = addDays(day, 1))
    cells.push({ date: day, inside: day >= first && day <= last });
  return cells;
}

/**
 * 这天属于哪一类。订餐系统只给「能不能改 + 一句原因」，锁定与休息日从原因里认；
 * 过去的周末原因写的是「已经过去」，所以没订的周六日也算休息日，别拉低订餐率。
 */
export function dayKind(day: MealDay): DayKind {
  if (day.editable !== false) return "open";
  if (day.reason.includes("锁定")) return "locked";
  if (day.reason.includes("休息日") || (!day.ordered && weekday(day.date) > 4)) return "rest";
  return "closed";
}

export function wanted(day: MealDay, drafts: Drafts): boolean {
  return drafts.get(day.date) ?? day.ordered;
}

/** 改回原样就不算修改。 */
export function setDraft(drafts: Drafts, day: MealDay, ordered: boolean): void {
  if (ordered === day.ordered) drafts.delete(day.date);
  else drafts.set(day.date, ordered);
}

/** 拿到新数据后，丢掉已经生效的、变成不能改的、不在这个周期里的草稿。 */
export function pruneDrafts(drafts: Drafts, days: MealDay[]): void {
  const byDate = new Map(days.map((d) => [d.date, d]));
  for (const [date, ordered] of [...drafts]) {
    const day = byDate.get(date);
    if (!day || day.editable === false || day.ordered === ordered) drafts.delete(date);
  }
}

/** 顶上三张卡：休息日不计入，没提交的修改算进去（跟原系统一样，点一下数字就跟着动）。 */
export function statsOf(days: MealDay[], drafts: Drafts): { ordered: number; notOrdered: number; rate: number } {
  const counted = days.filter((d) => dayKind(d) !== "rest");
  const ordered = counted.filter((d) => wanted(d, drafts)).length;
  const rate = counted.length ? Math.round((ordered / counted.length) * 100) : 0;
  return { ordered, notOrdered: counted.length - ordered, rate };
}

/** 「本月 / 本周」按钮能动的那些天；本周 = 今天所在的周一到周日。 */
export function scopeDays(days: MealDay[], scope: Scope, today: string): MealDay[] {
  const open = days.filter((d) => dayKind(d) === "open");
  if (scope === "cycle") return open;
  const monday = addDays(today, -weekday(today));
  const sunday = addDays(monday, 6);
  return open.filter((d) => d.date >= monday && d.date <= sunday);
}

export function allOrdered(days: MealDay[], drafts: Drafts): boolean {
  return days.length > 0 && days.every((d) => wanted(d, drafts));
}
