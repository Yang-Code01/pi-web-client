/**
 * 默认值与参数归一化小工具：把 `a ?? b ?? c` 链集中到一处，解析函数读起来是干净的声明式调用。
 */

export function coalesce<T>(...vals: (T | null | undefined)[]): T | undefined {
  for (const v of vals) {
    if (v !== null && v !== undefined) return v;
  }
  return undefined;
}

export function defNum(v: unknown, fallback: number): number {
  const n = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function intNum(v: unknown, fallback = 0): number {
  const n = defNum(v, fallback);
  return Math.trunc(n);
}

export function defStr(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

export function nonEmptyStr(v: unknown, fallback: string): string {
  const s = defStr(v).trim();
  return s ? s : fallback;
}

export function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function orDefault<T>(v: T | null | undefined, fallback: T): T {
  return v ?? fallback;
}

/** 按数组顺序调用直到有一个返回非 undefined。 */
export function firstHit<T>(fns: (() => T | undefined)[]): T | undefined {
  for (const fn of fns) {
    const v = fn();
    if (v !== undefined) return v;
  }
  return undefined;
}
