/** app.ts 拆出去的几个模块共用的小函数（夹数、路径末段）。从 app.ts 原样搬出（docs/PLAN-app-split.md）。 */

/** 把一个数夹进 [min, max]；max 比 min 还小时取 min（窗口比 dialog 还窄时不出现负尺寸）。 */
export function clampNum(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(Math.max(min, max), value)));
}

/** Last segment of a path, for a tab label ("pwsh · pi-web-client"). */
export const shortDir = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
