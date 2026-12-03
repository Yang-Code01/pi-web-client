/**
 * localStorage 里的布尔开关：存 `"1"` / `"0"`，读写都包一层 try（隐身模式下会抛）。
 *
 * 从 `web/src/peer/main.ts` 搬出来的 —— 那边是 `size-budget.json` 里只许变小的巨石文件
 * （D498），游戏页要解锁口令就得读写它，正好整段搬走。
 */
export function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function writeFlag(key: string, on: boolean): void {
  try {
    window.localStorage.setItem(key, on ? "1" : "0");
  } catch {
    /* 隐身模式 */
  }
}
