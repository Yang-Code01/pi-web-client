/**
 * `logger-epipe.test.ts` 的子进程夹具：和 peer 入口一样装好 PeerLogger + 崩溃处理器，
 * 然后持续写日志。父进程会在中途关掉 stdout 的读端，模拟「桥没了、管道断了」。
 *
 * 修好之前：console.log 写 EPIPE → uncaughtException → log() → console.log → ……
 * 一秒几千行，每行十几行调用栈；修好之后只有 boot、一行说明和 tick。
 */
import { PeerLogger } from "../../src/logger.ts";

const dir = process.argv[2];
if (!dir) process.exit(2);

const logger = new PeerLogger({ dir });
logger.guardStreams();

let crashes = 0;
process.on("uncaughtException", (err) => {
  crashes += 1;
  logger.log(`uncaughtException: ${err?.stack ?? err}`);
});
process.on("unhandledRejection", (err) => {
  crashes += 1;
  logger.log(`unhandledRejection: ${err?.stack ?? err}`);
});

logger.log("boot");
let n = 0;
const timer = setInterval(() => logger.log(`tick ${++n}`), 2);

setTimeout(() => {
  clearInterval(timer);
  logger.log(`done crashes=${crashes}`);
  process.exit(crashes === 0 ? 0 : 3);
}, 300);
