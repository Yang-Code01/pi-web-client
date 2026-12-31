/**
 * 数据盘没接上时怎么说（D658）。脑开机和 `scripts/start.mjs` 共用这一份。
 *
 * 单独一个文件是因为启动脚本要在起壳之前就问一句：等脑自己去发现的话，壳会每秒重拉一次、一分半钟后才停，
 * 用户看到的只是「服务起不来」。
 */
import fs from "node:fs";
import path from "node:path";
import { deadLinks, readRecord } from "./layout.ts";
import { recoverable } from "./switch.ts";

/**
 * 正常是空串；读不到就是给人看的几行。
 *
 * 每行都以 `✗` 开头：桌面版启动器从日志里只挑这种行弹给用户看（`scripts/launch.mjs` 的 `fail()`）。
 */
export function missingText(): string {
  const { base, move } = readRecord();
  // 切换没做完时，断链可能只是还差一步，或者新盘坏了、旧数据还在：放行，让搬家模式接着做完或者退回去。
  const midway =
    move?.phase === "switching"
      ? move.jobs.filter((job) => recoverable(job, move.target, move.id)).map((job) => job.logical)
      : [];
  const dead = deadLinks().filter((one) => !midway.includes(one.logical));
  if (!dead.length && (!base || fs.existsSync(base))) return "";
  // 搬到一半时两块盘上都有数据：说断了的那一块，不一定是记录里的那块。
  const where = dead.length ? path.dirname(path.dirname(dead[0].to)) : base;
  return [
    `✗ 数据在 ${where}，现在读不到这个位置（盘没接上 / 没解锁 / 盘符变了）。接好之后重新启动就行，数据没有丢。`,
    `✗ 那块盘确实没了的话，跑一次 node bridge/dist/index.js --storage-default：从空的开始，设置和口令都还在。`,
  ].join("\n");
}
