/** 订餐日历的日期算术（纯函数，`web/tests/sys-meal-unit.mjs` 钉着）。日期都是 `YYYY-MM-DD` 的本地日。 */

function key(y: number, m0: number, d: number): string {
  // 用 UTC 做日历运算再格式化：没有夏令时与时区换日的坑。
  return new Date(Date.UTC(y, m0, d)).toISOString().slice(0, 10);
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

/** 一个周期的每一天，按周一开头补空位（null）。 */
export function cycleCells(cycle: string): (string | null)[] {
  const [y, m] = cycle.split("-").map(Number);
  const first = key(y, m - 2, 21);
  const last = key(y, m - 1, 20);
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let i = 0, day = first; day <= last; i++, day = key(y, m - 2, 21 + i)) cells.push(day);
  return cells;
}
