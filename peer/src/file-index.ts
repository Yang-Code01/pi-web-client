/**
 * 收发过的文件索引（`state/files.json`）：id → 落盘路径 + 显示名 + 大小 + MIME。
 *
 * 页面点「预览 / 下载 / 打开所在位置」时只认这里的 id（不接受任意路径），见 `files.ts` 的
 * `storedPath()`。拆出来只为给 `files.ts` 的行数预算让位（D498），逻辑没变。
 */
import fs from "node:fs";
import { statePath } from "./config.ts";

/** id → 文件条目。 */
export type Stored = Record<string, { path: string; name: string; size: number; mime: string }>;

const indexFile = (): string => statePath("files.json");

/** 读一次索引；文件没有 / 坏了都当空表（第一次跑就这情况）。 */
export function loadFileIndex(): Stored {
  try {
    return JSON.parse(fs.readFileSync(indexFile(), "utf8")) as Stored;
  } catch {
    return {};
  }
}

/** 写回索引；写不进去只记一条日志，不能让一次落盘失败打断发送。 */
export function saveFileIndex(stored: Stored, log: (message: string) => void): void {
  try {
    fs.writeFileSync(indexFile(), JSON.stringify(stored));
  } catch (err) {
    log(`文件索引写不进去：${(err as Error).message}`);
  }
}
