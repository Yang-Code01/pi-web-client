/**
 * 换脑接管（D407）的两处等待：attach 等壳回帧的窗口，以及「老脑还没把锁交出来」时再试几次。
 *
 * 现场（2026-12-09 11:36 那次热部署）：新脑对 7 条活会话的接管全部没成，会话日志里一律
 * `===== ended: link: 壳 attached 超时 =====`，页面齐刷刷退回「只读预览」，而壳里的 pi 还在跑。
 * 壳里明明有那些子进程 —— 是脑那一刻正被 `sessions.list()` 的全盘扫描占着（985 份会话文件冷读
 * 实测 12 s），默认 15 秒的窗口被吃干净；事件循环醒来先跑已到期的定时器、再 poll，已经到齐的
 * `attached` 回帧就这样被丢掉。同一台机器上还见过另一半：老脑被卡住、5 秒强杀之后锁才消失，
 * 新脑的 `takeLock` 撞上它还活着的 pid，接管直接判失败。
 *
 * 两种都是「一次慢」，结局却是整批接管全灭。所以这条路上愿意等、愿意再试：壳里那份子进程不会
 * 跑掉，attach 又是幂等的（壳回的是未 ack 的窗口），重试既不多出写者，也不把行重放两遍。
 *
 * **总窗口必须短于 `sessions.ts` 的 `PROMPT_ACK_MS`（60 秒）**：认领没落地前，页面发来的 prompt 帧
 * 只能排在 `RpcChild.linkPending` 里，而那条 prompt 的回执窗口从写帧那一刻就开始算。接管拖过 60 秒，
 * 页面会报「这条消息没等到 pi 确认」，可接管一成它照样写给 pi 并真的跑起来 —— 提示与实际对不上。
 * 25 + 2（唯一那次重试前的间隔）+ 25 = 52 秒，留 8 秒余量。
 */
export const ADOPT_LINK_TIMEOUT_MS = 25_000;
/** attach 试几次（含首发）。两次够覆盖「醒来比第一次窗口晚一点」的那种慢。 */
export const ADOPT_LINK_ATTEMPTS = 2;
/** 拿锁试几次：锁通常几秒就交出来了，不必等那么久，也不占 prompt 的回执窗口。 */
export const ADOPT_LOCK_ATTEMPTS = 3;

/** 第 `attempt` 次重试之前等多久（测试用 `PI_WEB_ADOPT_RETRY_MS=0` 收紧，别真等）。 */
export function adoptRetryGapMs(attempt: number): number {
  const raw = process.env.PI_WEB_ADOPT_RETRY_MS;
  const value = Number(raw);
  if (raw && Number.isFinite(value) && value >= 0) return value;
  return attempt === 0 ? 2_000 : 5_000;
}

/**
 * 拿会话的写锁；拿不到就等一等再拿（换脑窗口里那一下通常几秒）。
 * 真被别的进程写着时也就是多花这几秒，页面本来就在「只读预览」上，晚一点判失败不耽误谁。
 *
 * 等的这几秒里会话可能被 close()/sleep() 关掉、也可能被别的路径接活：`wanted` 在每次真去拿之前问一遍 ——
 * 不想要了就别拿（也不白等一下轮），想要才拿。关掉之后绝不能拿锁：拿了又必须还回去（那时 `state.owned`
 * 还没置 true，close() 那条路不会替我们放），漏一次就会让终端里的 pi 永远进不来。
 */
export async function takeLockOrWait(take: () => boolean, wanted: () => boolean = () => true): Promise<boolean> {
  for (let attempt = 0; attempt < ADOPT_LOCK_ATTEMPTS; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, adoptRetryGapMs(attempt - 1)));
    if (!wanted()) return false;
    if (take()) return true;
  }
  return false;
}
