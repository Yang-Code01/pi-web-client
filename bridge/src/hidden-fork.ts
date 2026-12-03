/**
 * Windows：给 `child_process.fork` 的默认参数补上 `windowsHide: true`。
 *
 * **为什么**：node-pty 在 Windows 上收一个终端时会 `fork()` 一个 `conpty_console_list_agent`
 * （去枚举那个控制台里的进程，再逐个 `process.kill`），而 `fork()` 的 `windowsHide` 默认是 **false**。
 * 桥自己没有控制台时（detached 启动器 / 计划任务 / 本机测试环境的 `env.mjs` 都是 `detached: true`），
 * Windows 会给这个 agent 新分配一个**看得见**的控制台窗口 —— 用户报的「关闭终端后弹出一个命令行窗口，
 * 一闪而过」（2026-12-03）就是它，窗口标题是 `…\node.exe` 的路径。
 *
 * `peer.ts` 里那个 fork 是显式传 `windowsHide: true` 修掉的（同一条坑）；node-pty 这一次 fork 我们
 * 塞不进参数，所以在桥这一层把默认值补上：node-pty 编译后是 `child_process_1.fork(...)`，取到的就是
 * 这个模块对象的属性，改一处、所有调用方（包括我们自己）都跟着变。
 *
 * 只补默认值：调用方自己写了 `windowsHide` 的仍按它自己的来。非 Windows 上是 no-op。
 *
 * 记在 D506。验证：`.scratch/watch-console-win2.ps1`（`EnumWindows` 每 25ms 抓一次 `ConsoleWindowClass` 的新窗口）——
 * 改前每次 `term.close` 都会冒出一扇，改后不再出现。
 */
import { createRequire } from "node:module";
import type { ChildProcess } from "node:child_process";

type ForkLike = (modulePath: string, ...rest: unknown[]) => ChildProcess;

let installed = false;

/** 幂等：`terminal.ts` 与 `term-elevated-host.ts` 各调一次也没关系。 */
export function installHiddenFork(): void {
  if (installed || process.platform !== "win32") return;
  installed = true;
  const cp = createRequire(import.meta.url)("node:child_process") as { fork: ForkLike };
  const native = cp.fork;
  const hide = (opts: unknown): object =>
    opts && typeof opts === "object" && !Array.isArray(opts) ? { windowsHide: true, ...opts } : { windowsHide: true };
  cp.fork = (modulePath: string, ...rest: unknown[]): ChildProcess => {
    // `fork(path, options)` 与 `fork(path, args, options)` 两种写法都要认得。
    const [second, third] = rest;
    if (Array.isArray(second)) return native(modulePath, second, hide(third));
    return native(modulePath, hide(second));
  };
}

// 被 import 即生效：`terminal.ts` / `term-elevated-host.ts` 只写 `import "./hidden-fork.ts"`。
installHiddenFork();
