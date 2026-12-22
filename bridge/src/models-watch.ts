import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { piAgentDir } from "./paths.ts";

/** 停止监听句柄；`sync()` 用于桥端自己写回文件后刷新内容基线，避免重复触发刷新。 */
export type WatchHandle = (() => void) & { sync(): void };

/** `<piAgentDir>/models.json` 改了就跑一次 `onChange`（返回值可调用停监听，`.sync()` 可同步自身写入）。 */
export function watchAgentModels(onChange: () => void): WatchHandle {
  // 用 piAgentDir()（不吃 PI_AGENT_DIR）：要看的是 pi 子进程读的那份文件，不是探针的 fixture 树。
  return watchModelsFile(path.join(piAgentDir(), "models.json"), onChange);
}

/**
 * 盯住一个文件的内容，变了就回调一次。
 *
 * 为什么需要它：bridge 把模型目录缓存了 10 分钟（`sessions.ts` 的 `MODEL_TTL_MS`），而那份目录是从
 * `models.json` 里读出来的。用户改完这个文件（加 provider、跑同步脚本、手改模型 id）之后，模型面板要
 * 等缓存过期、页面还得重连一次才看得到，表现就是「文件明明改了，点开还是老的那几个」。
 *
 * - 用 `watchFile` 轮询、不 `watch`：编辑器常常「写临时文件 → rename 覆盖」，盯 inode 的 watch 会跟着
 *   旧文件一起消失；轮询路径不受影响，文件一开始还不存在也没关系（`models.json` 是可选文件）。
 * - **每次轮询直接比内容 sha1**，不先看 `mtime` / 大小：40 KB 的文件每 2 秒读一遍可以忽略，而用
 *   `mtime + size` 短路会漏掉「长度不变、又在 mtime 同一刻度的两次写」—— 短路了，后面比内容那步
 *   根本不会执行。字节没变的重写（编辑器空保存、`git checkout` 回同一份）也就自然不算改动。
 * - 连写几次（先截断再写）只回调一次：一次刷新要起两个 pi 子进程（快/全两趟），不该连着起两轮。
 */
export function watchModelsFile(
  file: string,
  onChange: () => void,
  opts: { intervalMs?: number; debounceMs?: number } = {},
): WatchHandle {
  const interval = opts.intervalMs ?? 2000;
  const debounce = opts.debounceMs ?? 300;
  let lastHash = hashOf(file);
  let timer: NodeJS.Timeout | null = null;

  const listener = (): void => {
    const hash = hashOf(file);
    if (hash === lastHash) return;
    lastHash = hash;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, debounce);
  };

  // `persistent: false`：这条轮询不该成为进程退不掉的最后一个理由。
  fs.watchFile(file, { interval, persistent: false }, listener);

  const stop = (() => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    fs.unwatchFile(file, listener);
  }) as WatchHandle;
  stop.sync = () => {
    lastHash = hashOf(file);
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return stop;
}

function hashOf(file: string): string {
  try {
    return createHash("sha1").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return "missing";
  }
}
