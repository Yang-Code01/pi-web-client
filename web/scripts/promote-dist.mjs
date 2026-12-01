/**
 * web 产物的「先编到旁边、过了门禁再换上」。
 *
 * 桥直接从磁盘的 `web/dist` 提供页面（`bridge/src/index.ts` 的静态目录），所以 vite 直接写 `dist`
 * 等于「还没过类型检查就已经上线」：tsc 与 vite 并行后，tsc 失败时 dist 也早被换掉了，
 * 旧脑照跑、用户一刷新就拿到没过门禁的包（D497 评审）。
 *
 * 做法：vite 写 `dist.next`；`web/scripts/build.mjs` 在 tsc 与 vite 都过了以后调 `promoteDist()`。
 * 根目录 `scripts/build.mjs` 并行编多个包时传 `PI_WEB_DEFER_PROMOTE=1`，等**所有**包都过了再换，
 * 否则 bridge 编挂了、web 已经换新，旧脑同样会给出新页面。
 */
import fs from "node:fs";
import path from "node:path";

export const WEB_ROOT = path.resolve(import.meta.dirname, "..");
export const DIST = path.join(WEB_ROOT, "dist");
export const STAGE = path.join(WEB_ROOT, "dist.next");
const OLD = path.join(WEB_ROOT, "dist.old");

/** 把 `dist.next` 换成 `dist`。没有暂存产物时返回 false（什么都不动）。 */
export function promoteDist() {
  if (!fs.existsSync(STAGE)) return false;
  fs.rmSync(OLD, { recursive: true, force: true });
  try {
    // 两次 rename：换上去的那一下是原子的，中途失败旧产物还在。
    if (fs.existsSync(DIST)) fs.renameSync(DIST, OLD);
    fs.renameSync(STAGE, DIST);
  } catch {
    // Windows 上目录里有文件正被读（杀软、正在响应的请求）时 rename 会 EPERM/EBUSY：
    // 退回「清空再拷」，和原来 vite emptyOutDir 的行为一样。
    if (!fs.existsSync(DIST) && fs.existsSync(OLD)) fs.renameSync(OLD, DIST);
    fs.rmSync(DIST, { recursive: true, force: true });
    fs.cpSync(STAGE, DIST, { recursive: true });
    fs.rmSync(STAGE, { recursive: true, force: true });
  }
  fs.rmSync(OLD, { recursive: true, force: true });
  return true;
}

/** 构建失败：丢掉暂存产物，`dist` 原样不动。 */
export function discardStage() {
  fs.rmSync(STAGE, { recursive: true, force: true });
}
