/**
 * 数据盘没接上时怎么说（D658）。脑开机和 `scripts/start.mjs` 共用这一份。
 *
 * 单独一个文件是因为启动脚本要在起壳之前就问一句：等脑自己去发现的话，壳会每秒重拉一次、一分半钟后才停，
 * 用户看到的只是「服务起不来」。
 */
import fs from "node:fs";
import path from "node:path";
import { deadLinks, readRecord } from "./layout.ts";

/**
 * 正常是空串；读不到就是给人看的几行。
 *
 * 每行都以 `✗` 开头：桌面版启动器从日志里只挑这种行弹给用户看（`scripts/launch.mjs` 的 `fail()`）。
 */
export function missingText(): string {
  const dead = deadLinks();
  const base = readRecord().base;
  if (!dead.length && (!base || fs.existsSync(base))) return "";
  const where = base ?? path.dirname(path.dirname(dead[0].to));
  return [
    `✗ 数据在 ${where}，现在读不到这个位置（盘没接上 / 没解锁 / 盘符变了）。接好之后重新启动就行，数据没有丢。`,
    `✗ 那块盘确实没了的话，跑一次 node bridge/dist/index.js --storage-default：从空的开始，设置和口令都还在。`,
  ].join("\n");
}
