/** app.ts 拆出去的几个模块共用的小函数（夹数、路径末段）。从 app.ts 原样搬出（docs/PLAN-app-split.md）。 */

/** 把一个数夹进 [min, max]；max 比 min 还小时取 min（窗口比 dialog 还窄时不出现负尺寸）。 */
export function clampNum(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(Math.max(min, max), value)));
}

/** Last segment of a path, for a tab label ("pwsh · pi-web-client"). */
export const shortDir = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/**
 * 把文本写进剪贴板。局域网 http 下没有 `navigator.clipboard`（要安全上下文），退回 `execCommand`：
 * 老办法，但那是唯一在桥的局域网地址上还能用的。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 落到下面的兜底 */
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  document.body.append(ta);
  ta.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}
