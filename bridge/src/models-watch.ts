import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { agentDir } from "./paths.ts";

/**
 * 盯住 `models.json` 的修改，内容真的变了就回调一次。
 *
 * 为什么需要它：bridge 把模型目录缓存了 10 分钟（`sessions.ts` 的 `MODEL_TTL_MS`），而那份目录是从
 * `models.json` 里读出来的。用户改完这个文件（加 provider、跑同步脚本、手改模型 id）之后，模型面板要
 * 等缓存过期、页面还得重连一次才看得到，表现就是「文件明明改了，点开还是老的那几个」。
 *
 * - 用 `watchFile` 轮询、不 `watch`：编辑器常常「写临时文件 → rename 覆盖」，盯 inode 的 watch 会跟着
 *   旧文件一起消失；轮询路径不受影响，文件一开始还不存在也没关系（`models.json` 是可选文件）。
 * - 先比 `mtime + size` 再比内容 sha1：`mtime` 变了但字节一模一样（编辑器保存了一次没改动、`git checkout`
 *   回同一份）不算改动 —— 一次刷新要起两个 pi 子进程（快/全两趟），不该为这种空转买单。
 * - 连写几次（先截断再写）只回调一次。
 */
/** `<agentDir>/models.json` 改了就跑一次 `onDirty`（返回值可以停掉监听）。 */
export function watchAgentModels(onDirty: () => void): () => void {
  return watchModelsFile(path.join(agentDir(), "models.json"), onDirty);
}

export function watchModelsFile(
  file: string,
  onChange: () => void,
  opts: { intervalMs?: number; debounceMs?: number } = {},
): () => void {
  const interval = opts.intervalMs ?? 2000;
  const debounce = opts.debounceMs ?? 300;
  let lastStamp = stampOf(file);
  let lastHash = hashOf(file);
  let timer: NodeJS.Timeout | null = null;

  const listener = (): void => {
    const stamp = stampOf(file);
    if (stamp === lastStamp) return;
    lastStamp = stamp;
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

  return () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    fs.unwatchFile(file, listener);
  };
}

/** `mtime + size`：Windows 上 NTFS 的修改时间按块更新，紧挨着的两次写可能拿到同一个 mtime，长度会补上。 */
function stampOf(file: string): string {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "missing";
  }
}

function hashOf(file: string): string {
  try {
    return createHash("sha1").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return "missing";
  }
}
